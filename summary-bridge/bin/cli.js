#!/usr/bin/env node
/**
 * summary-bridge CLI — the host-agnostic core.
 *
 * Every capability of the plugin is reachable from here, with no host SDK:
 *
 *   list    read a session log, print the numbered question list
 *   export  write the selected Q&A verbatim to Markdown (no model involved)
 *   batch   turn task definitions into ready-to-dispatch subagent prompts
 *   check   print environment facts this build can and cannot do
 *
 * Exit codes: 0 success, 1 usage error, 2 unreadable input.
 */
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { readSessionFile, findSessionFiles } from '../src/session-log.mjs';
import { extractQuestions, preview } from '../src/questions.mjs';
import { renderExport, renderSplit, renderBatchPrompts, fileNameFor } from '../src/render.mjs';

const require = createRequire(import.meta.url);

const USAGE = `summary-bridge — 会话问答整理内核

用法:
  node bin/cli.js list   --input <session.jsonl[.zstd]> [--json] [--keep-all]
  node bin/cli.js list   --latest <sessions-dir>        [--json] [--keep-all]
  node bin/cli.js export --input <file> --ids 1,3,5 --dir <目录> [--mode merge|split] [--dry-run]
  node bin/cli.js batch  --input <file> --tasks <tasks.json>
  node bin/cli.js check

说明:
  --ids    问题序号，逗号分隔；允许区间 1-3
  --mode   merge(默认，合成一篇) | split(每问一篇)
  --tasks  JSON: [{"ids":[1,3],"mode":"merge","dir":"D:\\\\notes","title":"可选"}]
`;

function parseArgs(argv) {
	const flags = {};
	const positionals = [];
	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (token.startsWith('--')) {
			const name = token.slice(2);
			const next = argv[index + 1];
			if (next === undefined || next.startsWith('--')) flags[name] = true;
			else {
				flags[name] = next;
				index += 1;
			}
		} else positionals.push(token);
	}
	return { flags, positionals };
}

function fail(message, code = 1) {
	process.stderr.write(message + '\n');
	process.exit(code);
}

function loadEvents(flags) {
	let path = flags.input;
	if (path === undefined) {
		const root = flags.latest;
		if (root === undefined) fail('缺少 --input 或 --latest', 1);
		const files = findSessionFiles(root);
		if (files.length === 0) fail(`在 ${root} 下没有找到会话日志`, 2);
		path = files[0];
	}
	const absolute = isAbsolute(path) ? path : resolve(path);
	if (!existsSync(absolute)) fail(`找不到会话日志: ${absolute}`, 2);
	return { path: absolute, events: readSessionFile(absolute) };
}

function parseIds(spec) {
	if (typeof spec !== 'string') return [];
	const numbers = new Set();
	for (const chunk of spec.split(',')) {
		const part = chunk.trim();
		if (part === '') continue;
		const range = part.match(/^(\d+)\s*-\s*(\d+)$/u);
		if (range !== null) {
			const start = Number(range[1]);
			const end = Number(range[2]);
			for (let value = Math.min(start, end); value <= Math.max(start, end); value += 1) numbers.add(value);
			continue;
		}
		const single = Number(part);
		if (Number.isInteger(single) && single > 0) numbers.add(single);
	}
	return [...numbers].sort((left, right) => left - right);
}

function writeAtomic(target, content) {
	mkdirSync(dirname(target), { recursive: true });
	const temporary = target + '.tmp-' + process.pid;
	writeFileSync(temporary, content, 'utf8');
	renameSync(temporary, target);
}

function commandList(flags) {
	const { path, events } = loadEvents(flags);
	const questions = extractQuestions(events, { keepAll: flags['keep-all'] === true });
	if (flags.json === true) {
		process.stdout.write(
			JSON.stringify(
				{
					source: path,
					count: questions.length,
					questions: questions.map((item) => ({
						no: item.no,
						question: item.question,
						answerChars: item.answerChars,
						images: item.images,
						seq: item.seq
					}))
				},
				null,
				2
			) + '\n'
		);
		return;
	}
	const rows = ['| # | 问题 |', '|---|---|'];
	for (const item of questions) rows.push(`| Q${item.no} | ${preview(item.question, 30)} |`);
	rows.push('', `共 ${questions.length} 问`);
	process.stdout.write(rows.join('\n') + '\n');
}

function commandExport(flags) {
	const { path, events } = loadEvents(flags);
	const questions = extractQuestions(events, { keepAll: flags['keep-all'] === true });
	const ids = parseIds(flags.ids);
	if (ids.length === 0) fail('缺少 --ids', 1);
	const picked = questions.filter((item) => ids.includes(item.no));
	const missing = ids.filter((value) => !questions.some((item) => item.no === value));
	if (missing.length > 0) fail(`序号 ${missing.join(',')} 不存在（表里只到 Q${questions.length}）`, 1);
	const dir = flags.dir;
	if (typeof dir !== 'string') fail('缺少 --dir', 1);
	const mode = flags.mode === 'split' ? 'split' : 'merge';
	const source = basename(dirname(path)) + '/' + basename(path);

	const outputs =
		mode === 'split'
			? renderSplit(picked, { source }).map((item) => ({
					file: join(dir, fileNameFor(item.title, 1)),
					text: item.text
				}))
			: (() => {
					const merged = renderExport(picked, { source });
					return [{ file: join(dir, fileNameFor(merged.title, picked.length)), text: merged.text }];
				})();

	for (const item of outputs) {
		if (flags['dry-run'] === true) {
			process.stdout.write(`[dry-run] ${item.file}\n${item.text}\n`);
			continue;
		}
		writeAtomic(item.file, item.text);
		const body = item.text.replace(/^---[\s\S]*?---\n/u, '');
		process.stdout.write(`已存：${item.file}（正文 ${body.replace(/\s/gu, '').length} 字）\n`);
	}
}

function commandBatch(flags) {
	const { events } = loadEvents(flags);
	const questions = extractQuestions(events, { keepAll: flags['keep-all'] === true });
	const spec = flags.tasks;
	if (typeof spec !== 'string') fail('缺少 --tasks <tasks.json>', 1);
	if (!existsSync(spec)) fail(`找不到任务文件: ${spec}`, 2);
	let tasks;
	try {
		tasks = JSON.parse(readFileSync(spec, 'utf8'));
	} catch (error) {
		fail('--tasks 必须是 JSON 文件: ' + String(error && error.message), 1);
	}
	if (!Array.isArray(tasks) || tasks.length === 0) fail('--tasks 必须是非空数组', 1);
	const prompts = renderBatchPrompts(tasks, questions);
	process.stdout.write(JSON.stringify(prompts, null, 2) + '\n');
}

function commandCheck() {
	const facts = {
		node: process.version,
		platform: process.platform,
		arch: process.arch,
		zstd: typeof require('node:zlib').zstdDecompressSync === 'function',
		cwd: process.cwd()
	};
	process.stdout.write(JSON.stringify(facts, null, 2) + '\n');
}

const { flags, positionals } = parseArgs(process.argv.slice(2));
const command = positionals[0];
if (command === undefined || flags.help === true) {
	process.stdout.write(USAGE);
	process.exit(command === undefined ? 1 : 0);
}
if (command === 'list') commandList(flags);
else if (command === 'export') commandExport(flags);
else if (command === 'batch') commandBatch(flags);
else if (command === 'check') commandCheck();
else fail(`未知子命令: ${command}\n\n${USAGE}`, 1);
