/**
 * Background conclude — runs a model call on the host, outside the conversation.
 *
 * Nothing here touches the session: the panel POSTs a task, the host reads the
 * log, asks the model, writes the file, and reports progress on a route the
 * panel polls. No user message, no assistant turn, no context growth.
 *
 * Token usage is unchanged — the call is billed like any other.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { extractQuestions } from './questions.mjs';
import { markdownToDocx } from './export-docx.mjs';
import { convertToPdf } from './office-pdf.mjs';
import { imageChunks } from './attachments.mjs';
import { deriveTitle, fileNameFor } from './render.mjs';

/** System prompt: the writing rules the kernel skill states, condensed. */
export const SYSTEM_PROMPT = [
	'你是 Markdown 笔记整理器。把给定的问答整理成一篇笔记，直接输出 Markdown 正文，不要任何开场白或收尾寒暄。',
	'要求：',
	'1. 再精炼不复制：合并重复、调整顺序、统一术语；不新增事实、不改数字、不改结论。',
	'2. 保留原回答的小标题层级、代码块、表格、数字、路径与 [已验证]/[推测] 标记。',
	'3. 不写 frontmatter，不写一级标题，只写正文（## 开始的章节即可）。',
	'4. 中文输出；代码与命令保持原文。'
].join('\n');

/** Writing styles offered in 设置; `default` is the rule set below. */
export const PROMPT_PRESETS = {
	default: SYSTEM_PROMPT,
	detail: [
		'你是 Markdown 笔记整理器。把给定的问答整理成一篇笔记，直接输出 Markdown 正文，不要任何开场白或收尾寒暄。',
		'要求：',
		'1. 保留细节优先：原文的步骤、参数、数字、路径、命令、注意事项一律保留，宁可长也不丢。',
		'2. 合并重复表述，但不得压缩信息量；同一结论的不同说法取最完整的那句。',
		'3. 保留原回答的小标题层级、代码块、表格与 [已验证]/[推测] 标记；表格不要改列。',
		'4. 不写 frontmatter，不写一级标题，只写正文（## 开始的章节即可）。',
		'5. 中文输出；代码与命令保持原文。'
	].join('\n'),
	brief: [
		'你是 Markdown 笔记整理器。把给定的问答整理成一份结论清单，直接输出 Markdown 正文。',
		'要求：',
		'1. 每问只留 1-3 句结论与关键数字/命令，不写推理过程、不写铺垫、不复述问题。',
		'2. 每节标题用「## Q<序号>｜<一句话归纳>」。',
		'3. 拿不准的结论标「[推测]」并给依据要点；没把握的数字直接省略，不许编。',
		'4. 总长度控制在原文的 20% 以内。',
		'5. 不写 frontmatter，不写一级标题；中文输出，代码保持原文。'
	].join('\n')
};

/**
 * The system prompt one run should use.
 *
 * @param {{preset?:string, custom?:string}} [options]
 */
export function resolveSystemPrompt(options = {}) {
	const preset = typeof options.preset === 'string' ? options.preset : 'default';
	if (preset === 'custom') {
		const custom = typeof options.custom === 'string' ? options.custom.trim() : '';
		return custom === '' ? SYSTEM_PROMPT : custom;
	}
	return PROMPT_PRESETS[preset] ?? SYSTEM_PROMPT;
}

/**
 * Trim one answer to `limit` characters, keeping head and tail.
 *
 * The tail matters — notes usually end with the numbers, the file list or the
 * caveat. The marker stays inside the text so the model knows it saw a partial.
 */
export function clipAnswer(text, limit) {
	const value = String(text ?? '');
	if (typeof limit !== 'number' || Number.isFinite(limit) === false || limit <= 0 || value.length <= limit) return value;
	const head = Math.max(1, Math.floor(limit * 0.7));
	const tail = Math.max(1, limit - head);
	return value.slice(0, head) + '\n\n（原文 ' + value.length + ' 字，已截断：保留前 ' + head + ' 字与末 ' + tail + ' 字）\n\n' + value.slice(value.length - tail);
}

/** Split one text into chunks of `size` characters. */
export function chunkText(text, size = 4000) {
	const chunks = [];
	for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size));
	return chunks;
}

/**
 * Build the user message for one task.
 *
 * `answerLimit` caps what one answer may cost: 0 or undefined means "send it
 * whole", any positive number clips with a visible marker.
 *
 * @param {{questions: {no:number, question:string, answer:string}[]}} input
 * @param {{answerLimit?:number}} [options]
 */
export function buildUserPrompt(questions, options = {}) {
	const limit = options.answerLimit;
	const instructions = typeof options.instructions === 'string' ? options.instructions.trim() : '';
	const parts = [
		`请把下面 ${questions.length} 组问答整理成一篇笔记。`,
		'',
		'**输出格式（必须遵守）**：',
		'第一行单独写 `TITLE: <不超过 18 个字、让人一眼看懂这篇讲了什么的中文标题>`，',
		'第二行空行，然后才是正文。标题不要复制第一句提问，要概括内容。',
		''
	];
	if (instructions !== '') {
		parts.push('**这次整理的特殊要求（优先于上面的风格）**：', instructions, '');
	}
	for (const item of questions) {
		parts.push(`### Q${item.no}｜${item.question}`, '');
		if ((item.images ?? 0) > 0) {
			const names = (item.imageList ?? []).map((image) => {
				const size = image.width !== null && image.height !== null ? ' ' + image.width + '×' + image.height : '';
				return (image.name || image.mediaType || '图片') + size;
			});
			parts.push('（该提问附带 ' + item.images + ' 张图片：' + names.join('、') + '。图片本身不在文本里，请依据随后的回答判断图片内容，并在标题与该节开头用一句话说明这张图/这个界面是什么。）', '');
		}
		parts.push(item.answer.trim() === '' ? '（该问题在原会话中没有回答）' : clipAnswer(item.answer.trim(), limit), '');
	}
	return parts.join('\n');
}

/**
 * Pull the `TITLE:` line the model is asked to emit, and hand back the body.
 *
 * Naming the note after the first question produced titles like
 * "为什么这么做等2问" — a reader cannot tell what it is about. The model knows
 * the content, so it names the note and we use that name for the H1 and file.
 *
 * @returns {{title:string|undefined, body:string}}
 */
export function splitTitle(text) {
	const value = String(text ?? '');
	const lines = value.split(/\r?\n/u);
	for (let index = 0; index < Math.min(lines.length, 3); index += 1) {
		const match = /^\s*(?:\*\*)?TITLE(?:\*\*)?\s*[:：]\s*(.+?)\s*$/iu.exec(lines[index]);
		if (match === null) continue;
		const title = match[1].replace(/^[*"'“”]+|[*"'“”]+$/gu, '').trim();
		const body = lines.slice(index + 1).join('\n').replace(/^\s*\n/u, '');
		return { title: title === '' ? undefined : title.slice(0, 40), body };
	}
	return { title: undefined, body: value };
}

/**
 * Obsidian's Dataview plugin treats an inline code span that begins with "="
 * (or "$=") as an inline query: ```= this.file.name```. Our notes contain
 * code spans like ```<=``` or ```=``` when the answer compares operators, and
 * Dataview renders those as "Error: -- PARSING FAILED" text.
 *
 * CommonMark strips one leading and trailing space from a code span when both
 * are present, so padding the content keeps the rendered text identical while
 * no longer starting with "=".
 */
export function escapeObsidianInline(markdown) {
	const lines = String(markdown ?? '').split(/\r?\n/u);
	let fenced = false;
	const fixed = lines.map((line) => {
		if (/^[ \t]*(?:```|~~~)/u.test(line)) {
			fenced = !fenced;
			return line;
		}
		if (fenced) return line;
		return line.replace(/`([^`\n]*)`/gu, (whole, inner) => {
			if ((inner.startsWith('=') || inner.startsWith('$=')) && /`/u.test(inner) === false) return '` ' + inner + ' `';
			return whole;
		});
	});
	return fixed.join('\n');
}

/** Assemble the final file text from the model output. */
export function assembleNote(title, body, source) {
	const date = new Date();
	const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	const trimmed = escapeObsidianInline(body.replace(/^\s*#\s+.*\n/u, '').trim());
	return ['---', `date: ${stamp}`, 'tags:', '  - AI', '---', '', `# ${title}`, '', `> 来源：${source}`, '', trimmed, ''].join('\n');
}

/**
 * Run one task against a streaming model.
 *
 * `llm` is anything with `stream(options)` returning an async iterable of
 * chunks; the real one is `ctx.llm`. Chunks carry `{type:'text-delta',text}`
 * and end with `{type:'finish'}` (or `{kind:'error'}` on the service path).
 */
/**
 * Degraded path: no provider configured, so write the Q&A verbatim.
 * Truthful labelling matters more than a nicer filename here.
 */
export function buildRawBody(questions) {
	const parts = [];
	for (const item of questions) {
		parts.push(`## Q${item.no}｜${item.question}`, '');
		parts.push(item.answer.trim() === '' ? '（该问题在原会话中没有回答）' : item.answer.trim(), '');
	}
	return escapeObsidianInline(parts.join('\n'));
}
/**
 * Write the Markdown note, then the extra formats asked for.
 *
 * DOCX is generated here; PDF goes through DSH's bundled LibreOffice kit. A PDF
 * that cannot be produced is reported, never faked — the Markdown stays usable.
 *
 * @returns {{files:string[], warnings:string[]}}
 */
export function exportNote(file, note, title, formats = []) {
	const files = [file];
	const warnings = [];
	const wanted = Array.isArray(formats) ? formats : [];
	if (wanted.length === 0 || !/\.md$/u.test(file)) return { files, warnings };
	const base = file.replace(/\.md$/u, '');
	let docxPath;
	if (wanted.includes('docx') || wanted.includes('pdf')) {
		docxPath = base + '.docx';
		try {
			writeFileSync(docxPath, markdownToDocx(note, { title }));
			files.push(docxPath);
		} catch (error) {
			warnings.push('DOCX 生成失败：' + String((error && error.message) || error));
			docxPath = undefined;
		}
	}
	if (wanted.includes('pdf') && docxPath !== undefined) {
		const pdfPath = base + '.pdf';
		const result = convertToPdf(docxPath, pdfPath);
		if (result.ok === true) files.push(pdfPath);
		else warnings.push('PDF 导出失败：' + result.error);
	}
	return { files, warnings };
}

export async function runBackgroundTask(options) {
	const { events, ids, mode, dir, source, llm, provider, model, onProgress } = options;
	const preset = typeof options.preset === 'string' ? options.preset : 'default';
	const customPrompt = typeof options.customPrompt === 'string' ? options.customPrompt : '';
	const systemPrompt = typeof options.systemPrompt === 'string' ? options.systemPrompt : resolveSystemPrompt({ preset, custom: customPrompt });
	const answerLimit = options.answerLimit;
	const instructions = typeof options.instructions === 'string' ? options.instructions : '';
	const formats = Array.isArray(options.formats) ? options.formats : [];
	// Only when the chosen model accepts images; otherwise the metadata text is
	// all the model gets (the default, and what 0.8.1 did).
	const vision = options.vision === true;
	const all = extractQuestions(events);
	const byNo = new Map(all.map((item) => [item.no, item]));
	const missing = ids.filter((no) => !byNo.has(no));
	if (missing.length > 0) {
		return { ok: false, error: `序号 ${missing.join(',')} 不存在（表里只到 Q${all.length}）` };
	}
	const picked = ids.map((no) => byNo.get(no));
	const title = options.title ?? deriveTitle(picked);

	// Split mode never needs the combined body: writing it first would silently
	// double the token spend, so branch before the first model call.
	if (mode === 'split' && picked.length > 1) {
		onProgress?.(15, '已取到问答');
		const written = [];
		const warnings = [];
		for (const item of picked) {
			const single = await runSingle(item, llm, provider, model, { systemPrompt, answerLimit, instructions: options.instructions });
			if (single.ok === false) return single;
			const parsed = splitTitle(single.text);
			const singleTitle = parsed.title ?? deriveTitle([item]);
			const file = join(dir, fileNameFor(singleTitle, 1));
			const note = assembleNote(singleTitle, parsed.body, source);
			writeAtomic(file, note);
			const exported = exportNote(file, note, singleTitle, formats);
			written.push(...exported.files);
			warnings.push(...exported.warnings);
			onProgress?.(15 + Math.round((75 * written.length) / picked.length), '已写 ' + written.length + '/' + picked.length);
		}
		return { ok: true, title, files: written, warnings, mode };
	}

	const user = buildUserPrompt(picked, { answerLimit, instructions });
	onProgress?.(15, '已取到问答');

	// No provider available: still deliver a file, labelled as a raw export.
	if (llm === null || llm === undefined) {
		const file = join(dir, fileNameFor(title, picked.length));
		const note = assembleNote(title, buildRawBody(picked), source + '（原文导出，未调用模型）');
		writeAtomic(file, note);
		const exported = exportNote(file, note, title, formats);
		onProgress?.(95, '已按原文导出');
		return { ok: true, title, files: exported.files, warnings: exported.warnings, mode, degraded: true };
	}
	const imageContent = [];
	const imageWarnings = [];
	if (vision) {
		for (const item of picked) {
			if ((item.images ?? 0) === 0) continue;
			const made = imageChunks(item.imageList ?? [], { root: options.attachmentsRoot });
			imageContent.push(...made.chunks);
			imageWarnings.push(...made.skipped.map((line) => 'Q' + item.no + ' ' + line));
		}
	}
	const chunks = [];
	try {
		for await (const chunk of llm.stream({
			provider,
			model,
			messages: [
				{ role: 'system', content: [{ type: 'text', text: systemPrompt }] },
				{ role: 'user', content: [{ type: 'text', text: user }, ...imageContent] }
			]
		})) {
			if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') chunks.push(chunk.text);
			else if (chunk?.type === 'finish' && chunk.kind === 'error') {
				return { ok: false, error: 'model failed: ' + (chunk.failure?.code ?? 'UNKNOWN') };
			}
		}
	} catch (error) {
		return { ok: false, error: 'model call threw: ' + String((error && error.message) || error) };
	}
	onProgress?.(70, '已收到模型输出');

	const parsed = splitTitle(chunks.join(''));
	const finalTitle = options.title ?? parsed.title ?? title;
	const file = join(dir, fileNameFor(finalTitle, picked.length));
	const note = assembleNote(finalTitle, parsed.body, source);
	onProgress?.(88, '正在写入 Markdown');
	writeAtomic(file, note);
	const exported = exportNote(file, note, finalTitle, formats);
	onProgress?.(98, '已写盘');
	return { ok: true, title: finalTitle, files: exported.files, warnings: [...exported.warnings, ...imageWarnings], mode };
}

async function runSingle(item, llm, provider, model, options = {}) {
	const chunks = [];
	const systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT;
	try {
		for await (const chunk of llm.stream({
			provider,
			model,
			messages: [
				{ role: 'system', content: [{ type: 'text', text: systemPrompt }] },
				{ role: 'user', content: [{ type: 'text', text: buildUserPrompt([item], { answerLimit: options.answerLimit, instructions: options.instructions }) }] }
			]
		})) {
			if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') chunks.push(chunk.text);
			else if (chunk?.type === 'finish' && chunk.kind === 'error') {
				return { ok: false, error: 'model failed: ' + (chunk.failure?.code ?? 'UNKNOWN') };
			}
		}
	} catch (error) {
		return { ok: false, error: 'model call threw: ' + String((error && error.message) || error) };
	}
	return { ok: true, text: chunks.join('') };
}

/** Write through a temp file so a crash never leaves a half-written note. */
export function writeAtomic(target, content) {
	mkdirSync(dirname(target), { recursive: true });
	const temporary = target + '.tmp-' + process.pid;
	writeFileSync(temporary, content, 'utf8');
	renameSync(temporary, target);
	return target;
}
