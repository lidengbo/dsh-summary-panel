#!/usr/bin/env node
/**
 * Kernel tests — plain assertions, no test framework, zero dependencies.
 *
 * Run: node tools/test.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractQuestions, looksLikeQuestion, userMessages, preview } from '../src/questions.mjs';
import { deriveTitle, fileNameFor, renderExport, renderSplit, renderBatchPrompts } from '../src/render.mjs';
import { readSessionFile } from '../src/session-log.mjs';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const zlib = require('node:zlib');

let passed = 0;
function check(name, fn) {
	fn();
	passed += 1;
	console.log('ok   ' + name);
}

/** Build a synthetic event stream in DSH's v4 shape. */
function events() {
	const text = (kind, value, source, seq, time) => ({
		type: 'user/message',
		seq,
		time,
		data: { content: [{ type: 'text', text: value }], source: source === undefined ? undefined : { kind: source } }
	});
	return [
		{ type: 'session', id: 's', delegationDepth: 0 },
		text('x', 'The user changed the approval policy', 'user-approval', 1, 1),
		text('x', '你了解我的 /list skill 吗', 'user', 2, 2),
		{
			type: 'assistant/message',
			seq: 3,
			time: 3,
			data: { message: { content: [{ type: 'text', text: '了解。它在 skills 目录里。' }] }, usage: {} }
		},
		text('x', 'Current runtime context. This snapshot…', 'runtime-context', 4, 4),
		text('x', '好', 'user', 5, 5),
		text('x', '/conclude 1 3', 'user', 6, 6),
		text('x', '为什么 C51 不需要装驱动', 'user', 7, 7),
		{
			type: 'assistant/message',
			seq: 8,
			time: 8,
			data: { message: { content: [{ type: 'text', text: '因为 8051 内核的寄存器映射固定。' }] }, usage: {} }
		},
		text('x', '<system-reminder> injected block', 'user', 9, 9)
	];
}

check('注入来源被过滤，只留真实提问', () => {
	const list = extractQuestions(events());
	assert.equal(list.length, 2);
	assert.equal(list[0].question, '你了解我的 /list skill 吗');
	assert.equal(list[1].question, '为什么 C51 不需要装驱动');
	assert.deepEqual(
		list.map((item) => item.no),
		[1, 2]
	);
});

check('答案按序号归属，字数正确', () => {
	const list = extractQuestions(events());
	assert.match(list[0].answer, /skills 目录/u);
	assert.equal(list[0].answerChars, list[0].answer.length);
	assert.match(list[1].answer, /8051/u);
});

check('确认句与斜杠命令不算提问', () => {
	assert.equal(looksLikeQuestion('好'), false);
	assert.equal(looksLikeQuestion('可以。'), false);
	assert.equal(looksLikeQuestion('/conclude 1'), false);
	assert.equal(looksLikeQuestion('为什么这么慢'), true);
});

check('keepAll 保留被过滤的确认句与命令', () => {
	// 7 条 user/message 里，3 条是注入来源/系统块；剩下 4 条是用户真打的。
	assert.equal(userMessages(events()).length, 4);
	const all = extractQuestions(events(), { keepAll: true });
	assert.equal(all.length, 4, 'keepAll 只放宽疑问句判定，不放宽注入来源过滤');
	assert.deepEqual(
		all.map((item) => item.question),
		['你了解我的 /list skill 吗', '好', '/conclude 1 3', '为什么 C51 不需要装驱动']
	);
});

check('标题是陈述式，不带问号与疑问尾巴', () => {
	const list = extractQuestions(events());
	for (const item of list) {
		const title = deriveTitle([item]);
		assert.ok(title.length >= 2 && title.length <= 14, '长度合理: ' + title);
		assert.equal(/[?？]$/u.test(title), false, '不以问号结尾: ' + title);
		assert.equal(/[吗呢]$/u.test(title), false, '不带疑问语气词: ' + title);
	}
});

check('文件名安全且带合并后缀', () => {
	assert.equal(fileNameFor('a/b:c', 1), 'a-b-c.md');
	assert.equal(fileNameFor('标题', 3), '标题等3问.md');
	assert.ok(fileNameFor('长'.repeat(80), 1).length <= 63);
});

check('合并导出含 frontmatter、标题与每一个 Q', () => {
	const list = extractQuestions(events());
	const merged = renderExport(list, { source: 's' });
	assert.match(merged.text, /^---\ndate: \d{4}-\d{2}-\d{2}\ntags:/u);
	assert.match(merged.text, /## Q1｜/u);
	assert.match(merged.text, /## Q2｜/u);
	assert.match(merged.text, /来源：s/u);
});

check('分开导出每问一篇', () => {
	const list = extractQuestions(events());
	const parts = renderSplit(list, { source: 's' });
	assert.equal(parts.length, 2);
	for (const part of parts) {
		assert.equal((part.text.match(/^## Q\d/mu) ?? []).length, 1);
	}
});

check('批量 prompt 内嵌问答与回报格式', () => {
	const list = extractQuestions(events());
	const prompts = renderBatchPrompts([{ ids: [1, 2], mode: 'merge', dir: 'D:\\notes' }], list);
	assert.equal(prompts.length, 1);
	assert.match(prompts[0].prompt, /D:\\notes/u);
	assert.match(prompts[0].prompt, /你了解我的 \/list skill 吗/u);
	assert.match(prompts[0].prompt, /已存：/u);
	assert.match(prompts[0].prompt, /8051/u);
});

check('越界序号在 prompt 里被点名', () => {
	const list = extractQuestions(events());
	const prompts = renderBatchPrompts([{ ids: [1, 42], mode: 'split', dir: 'D:\\n' }], list);
	assert.match(prompts[0].prompt, /序号 42/u);
});

check('多帧 zstd 日志可以整体解码', () => {
	if (typeof zlib.zstdCompressSync !== 'function') {
		console.log('skip 本机 node 无 zstdCompressSync，改用真实会话日志覆盖该路径');
		return;
	}
	const dir = mkdtempSync(join(tmpdir(), 'sb-test-'));
	const file = join(dir, 'session.v4.jsonl.zstd');
	const frames = [JSON.stringify({ type: 'session', id: 'a' }), JSON.stringify({ type: 'session', id: 'b' })];
	writeFileSync(file, Buffer.concat(frames.map((frame) => zlib.zstdCompressSync(Buffer.from(frame + '\n', 'utf8')))));
	const decoded = readSessionFile(file);
	assert.equal(decoded.length, 2);
	assert.equal(decoded[1].id, 'b');
});

check('preview 截断但不丢内容', () => {
	assert.equal(preview('abcdefghij', 4), 'abcd…');
	assert.equal(preview('abc', 4), 'abc');
});

console.log(`\n${passed} 项通过`);
