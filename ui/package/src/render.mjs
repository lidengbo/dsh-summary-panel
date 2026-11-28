/**
 * Markdown rendering — host-agnostic.
 *
 * Two products:
 *   - an export: the selected Q&A written out verbatim (no model involved);
 *   - a batch: one ready-to-dispatch prompt per task, for a host agent that
 *     fans the work out to subagents.
 */
import { preview } from './questions.mjs';

const ILLEGAL = /[\\/:*?"<>|]/gu;

/** Declarative, 8–16 characters, never a question. */
export function deriveTitle(questions) {
	const first = questions[0];
	if (first === undefined) return '会话问答整理';
	let base = first.question
		.replace(/^>\s?/gmu, '')
		.replace(/[?？。!！]+$/u, '')
		.replace(/^(请|帮我|我想|想问一下|问一下|麻烦)/u, '')
		.replace(/(是什么|为什么|怎么|如何|可以吗|吗|呢)$/u, '')
		.replace(/\s+/gu, ' ')
		.trim();
	if (base.length < 6) base = preview(first.question, 14);
	if (base.length > 14) {
		base = base.slice(0, 14);
		// Never end a title on half an ASCII word ("…pc端" cut at "tok").
		while (base.length > 6 && /[A-Za-z0-9]$/u.test(base)) base = base.slice(0, -1);
	}
	base = base.replace(/(吗|呢|么|吧|啊)$/u, '').trim();
	return base === '' ? '会话问答整理' : base;
}

/** Windows-safe file name; collisions are the caller's problem. */
export function fileNameFor(title, count) {
	const cleaned = title.replace(ILLEGAL, '-').replace(/-+/gu, '-').replace(/^[\s-]+|[\s-]+$/gu, '');
	const suffix = count > 1 ? '等' + count + '问' : '';
	const name = (cleaned === '' ? '会话问答整理' : cleaned) + suffix;
	return (name.length > 60 ? name.slice(0, 60) : name) + '.md';
}

function stamp(date) {
	const pad = (value) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function frontmatter(tags) {
	return ['---', `date: ${stamp(new Date())}`, 'tags:', ...tags.map((tag) => `  - ${tag}`), '---', ''].join('\n');
}

/** Merge mode: one document for the selected questions. */
export function renderExport(questions, options = {}) {
	const title = options.title ?? deriveTitle(questions);
	const lines = [frontmatter(options.tags ?? ['AI']), `# ${title}`, ''];
	if (options.source !== undefined) lines.push(`> 来源：${options.source}`, '');
	for (const item of questions) {
		lines.push(`## Q${item.no}｜${item.question.replace(/\n/gu, '\n> ')}`, '');
		if (item.answer === '') {
			lines.push('> 原会话中未记录到这条问题的回答。', '');
			continue;
		}
		lines.push(item.answer.trim(), '');
	}
	return { title, text: lines.join('\n') };
}

/** Split mode: one document per question. */
export function renderSplit(questions, options = {}) {
	return questions.map((item) => {
		const single = renderExport([item], { ...options, title: undefined });
		return { question: item, title: single.title, text: single.text };
	});
}

/**
 * One subagent prompt per task.
 *
 * The main agent pastes each string into a `subagent` call; the child gets the
 * transcript slice it needs without needing the parent's context.
 */
export function renderBatchPrompts(tasks, questions) {
	const byNo = new Map(questions.map((item) => [item.no, item]));
	return tasks.map((task, index) => {
		const picked = task.ids.map((no) => byNo.get(no)).filter((item) => item !== undefined);
		const missing = task.ids.filter((no) => !byNo.has(no));
		const title = task.title ?? deriveTitle(picked);
		const mode = task.mode ?? (picked.length > 1 ? 'merge' : 'split');
		const header = [
			`任务 ${index + 1}：把下面 ${picked.length} 组问答整理成 Markdown 笔记。`,
			`模式：${mode === 'merge' ? '全部合并成一篇' : '每问各写一篇'}`,
			`输出目录：${task.dir}`,
			`建议文件名：${fileNameFor(title, picked.length)}`,
			'',
			'规则（来自 conclude skill）：',
			'- 再精炼不复制：合并重复、调整顺序、统一术语；不新增事实、不改数字、不改结论。',
			'- 保留原回答的小标题、代码块、数字、路径与 `[已验证]/[推测]` 标记。',
			'- 文件带 YAML frontmatter（date、tags 1–3 个）；一级标题与文件名一致。',
			'- 写完后回报一行：`已存：<绝对路径>（正文 N 字）`。',
			''
		];
		if (missing.length > 0) header.push(`注意：序号 ${missing.join(',')} 在会话里不存在，已跳过。`, '');
		const body = picked.map((item) => [`### Q${item.no}｜${item.question}`, '', item.answer.trim() || '（无回答）', ''].join('\n'));
		return { index: index + 1, title, mode, dir: task.dir, prompt: header.join('\n') + body.join('\n') };
	});
}
