/**
 * Progress extraction.
 *
 * The `conclude` skill reports every written file on one line:
 *
 *     已存：D:\notes\某标题.md（正文 1240 字）
 *     已存（合并 3 问）：D:\notes\…等3问.md（正文 2100 字）
 *
 * Reading those lines back is the only honest completion signal available to
 * the panel — it has no file system. One line matched per finished task.
 */

const SAVED = /^[ \t]*(?:> ?)?已存[^：\n]*：\s*(.+?\.md)[ \t]*(?:（正文\s*(\d+)\s*字）)?[ \t]*$/gmu;

/** Split mode prints a header line, then one bullet per file. */
const SPLIT_HEADER = /^[ \t]*(?:> ?)?已存[^：\n]*篇[^：\n]*：[ \t]*$/u;
const BULLET = /^[ \t]*[-*][ \t]*(.+?\.md)[ \t]*(?:（正文\s*(\d+)\s*字）)?[ \t]*$/u;

/**
 * Pull `path（正文 N 字）` pairs out of one block of text.
 *
 * Two shapes are supported:
 *   已存：D:\a.md（正文 100 字）
 *   已存 3 篇：
 *   - D:\a.md（正文 820 字）
 *   - D:\b.md（正文 610 字）
 */
export function parseSavedText(text) {
	const found = [];
	const lines = String(text).split(/\r?\n/u);
	let inSplit = false;
	for (const line of lines) {
		if (SPLIT_HEADER.test(line)) {
			inSplit = true;
			continue;
		}
		if (inSplit) {
			const bullet = BULLET.exec(line);
			if (bullet !== null) {
				found.push({ path: bullet[1].trim(), chars: bullet[2] === undefined ? null : Number(bullet[2]) });
				continue;
			}
			if (line.trim() !== '') inSplit = false;
		}
		SAVED.lastIndex = 0;
		let match = SAVED.exec(line);
		while (match !== null) {
			found.push({ path: match[1].trim(), chars: match[2] === undefined ? null : Number(match[2]) });
			match = SAVED.exec(line);
		}
	}
	return found;
}

/** Tools whose call arguments name a file they produce. */
const WRITE_TOOL = /^(write|write_file|create_file|createfile)$/u;

/** A file path out of one tool call's JSON arguments, if it names one. */
function writtenPath(event) {
	const raw = event?.data?.arguments;
	if (typeof raw !== 'string' || raw === '') return undefined;
	let args;
	try {
		args = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (args === null || typeof args !== 'object') return undefined;
	const candidate = args.file_path ?? args.path ?? args.file ?? args.filename;
	return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : undefined;
}

/**
 * What one turn produced: when its last reply landed, which files it wrote.
 *
 * The window is `afterSeq < seq < beforeSeq` — the same one `extractQuestions`
 * uses to attribute an answer, so the panel's detail view and the note agree.
 *
 * Two honest signals, nothing inferred:
 *   - `已存：` lines (the `conclude` skill's own completion report);
 *   - `write`-family tool calls, whose arguments carry the path they produced.
 *
 * @returns {{answeredAt:number|undefined, files:{path:string, chars:number|null, source:string, at:number|undefined, via:string}[]}}
 */
export function turnExtras(events, afterSeq, beforeSeq) {
	const files = [];
	const byKey = new Map();
	let answeredAt;
	const inWindow = (event) => {
		if (typeof event?.seq !== 'number') return false;
		if (typeof afterSeq === 'number' && event.seq <= afterSeq) return false;
		if (typeof beforeSeq === 'number' && event.seq >= beforeSeq) return false;
		return true;
	};
	const add = (path, chars, source, at, via) => {
		const key = path.toLowerCase();
		const existing = byKey.get(key);
		if (existing !== undefined) {
			// A `write` call names the path first; the `已存：` line that follows
			// carries the char count — upgrade instead of adding a second row.
			if ((existing.chars === null || existing.chars === undefined) && typeof chars === 'number') {
				existing.chars = chars;
				existing.source = source;
				existing.at = at;
				existing.via = via;
			}
			return;
		}
		const record = { path, chars, source, at, via };
		byKey.set(key, record);
		files.push(record);
	};
	for (const event of events) {
		if (!inWindow(event)) continue;
		if (event.type === 'assistant/message') {
			if (typeof event.time === 'number') answeredAt = event.time;
			const content = event?.data?.message?.content;
			if (!Array.isArray(content)) continue;
			for (const part of content) {
				if (part?.type !== 'text' || typeof part.text !== 'string') continue;
				for (const item of parseSavedText(part.text)) add(item.path, item.chars, 'saved', event.time, 'assistant');
			}
			continue;
		}
		if (event.type === 'tool/result') {
			const content = event?.data?.message?.content;
			const texts =
				typeof content === 'string'
					? [content]
					: Array.isArray(content)
						? content.filter((part) => part?.type === 'text').map((part) => part.text)
						: [];
			for (const text of texts) {
				if (typeof text !== 'string') continue;
				for (const item of parseSavedText(text)) add(item.path, item.chars, 'saved', event.time, 'tool');
			}
			continue;
		}
		if (event.type === 'tool/call' && WRITE_TOOL.test(String(event?.data?.name ?? ''))) {
			const path = writtenPath(event);
			if (path !== undefined) add(path, null, 'write', event.time, 'tool');
		}
	}
	return { answeredAt, files };
}

/**
 * The outline of one answer: only the top heading level it actually uses.
 *
 * A note may open with `# 标题`, or (as `/conclude` writes it) treat `##` as its
 * outermost section. Reporting "level 1" literally would show nothing for the
 * second shape, so the shallowest level present in *this* answer wins.
 * Headings inside fenced code blocks are not headings.
 *
 * @returns {{level:number, text:string}[]}
 */
export function answerOutline(text) {
	const lines = String(text ?? '').split(/\r?\n/u);
	const headings = [];
	let fenced = false;
	for (const line of lines) {
		if (/^[ \t]*(```|~~~)/u.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) continue;
		const match = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/u.exec(line);
		if (match === null) continue;
		headings.push({ level: match[1].length, text: match[2].trim() });
	}
	if (headings.length === 0) return [];
	const shallowest = Math.min(...headings.map((heading) => heading.level));
	return headings.filter((heading) => heading.level === shallowest);
}

/** @returns {{path:string, chars:number|null, at:number|undefined, via:string}[]} */
export function extractSavedEntries(events) {	const entries = [];
	const seen = new Set();
	const record = (text, at, via) => {
		for (const item of parseSavedText(text)) {
			const key = item.path + '|' + (item.chars ?? '');
			if (seen.has(key)) continue;
			seen.add(key);
			entries.push({ path: item.path, chars: item.chars, at, via });
		}
	};
	for (const event of events) {
		if (event?.type === 'assistant/message') {
			const content = event?.data?.message?.content;
			if (!Array.isArray(content)) continue;
			for (const part of content) {
				if (part?.type === 'text' && typeof part.text === 'string') record(part.text, event.time, 'assistant');
			}
			continue;
		}
		// A batch runs in subagents: their "已存：" line comes back as a tool result.
		if (event?.type === 'tool/result') {
			const message = event?.data?.message;
			const content = message?.content;
			if (typeof content === 'string') record(content, event.time, 'tool');
			else if (Array.isArray(content)) {
				for (const part of content) {
					if (part?.type === 'text' && typeof part.text === 'string') record(part.text, event.time, 'tool');
				}
			}
		}
	}
	return entries;
}
