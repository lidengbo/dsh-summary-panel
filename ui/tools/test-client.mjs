#!/usr/bin/env node
/**
 * Client-bundle smoke test — proves the shipped `lib/client.js` can be loaded by
 * DSH's module-loader protocol and registers everything it claims, without a
 * browser. It does not render: rendering is verified in the real UI.
 *
 * Run: node tools/test-client.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(root, 'package', 'lib', 'client.js'), 'utf8');

let captured = null;
const fakeWindow = {
	location: { reload() {} },
	__ModuleLoader__: {
		load(definition) {
			captured = definition;
		}
	}
};

const noop = () => {};
const React = {
	createElement: () => null,
	useState: (initial) => [initial, noop],
	useEffect: noop,
	useMemo: (factory) => factory(),
	useCallback: (factory) => factory,
	useRef: (value) => ({ current: value }),
	memo: (component) => component
};

const requireStub = (name) => {
	if (name === 'react') return React;
	throw new Error('unexpected require: ' + name);
};

vm.runInNewContext(source, { window: fakeWindow, console, setTimeout, clearTimeout });

assert.ok(captured !== null, '模块加载器没有被调用');
assert.equal(captured.id, 'summary-bridge-panel', 'loader id 必须等于包名');

const module = captured.factory(requireStub);
const log = [];

const disposer = () => noop;
const services = {
	sidebarRight: { openTab: (kind) => log.push('openTab:' + kind) },
	sidebarRightTabs: { register: (definition) => { log.push('tabType:' + definition.kind); return disposer; } },
	desktopWorkbenches: { register: (definition, component) => { log.push('workbench:' + definition.title + '/' + (typeof component)); return disposer; } }
};

const effectImpl = (fn, label) => {
	log.push('effect:' + label);
	fn();
	return disposer;
};

const ctx = {
	slots: {
		inject(name, run) {
			log.push('slot:' + name);
			run();
			return disposer;
		},
		register(definition, component) {
			log.push('register:' + definition.name + '#' + (definition.key ?? definition.id) + '/' + (typeof component));
			return disposer;
		}
	},
	inject(names, run) {
		log.push('service:' + names.join('+'));
		// A Cordis child context exposes both the service lookup and `effect`.
		run({ get: (name) => services[name], effect: effectImpl });
	},
	effect: effectImpl
};

module.apply(ctx);

const expected = [
	'service:sidebarRight',
	'service:sidebarRightTabs',
	'effect:summary-bridge-panel: sidebar tab type',
	'tabType:summary',
	'service:desktopWorkbenches',
	'effect:summary-bridge-panel: workbench panel',
	'workbench:总结/function',
	'slot:conversation.composer.dock',
	'register:conversation.composer.dock#summary-bridge-panel-bridge/function',
	'slot:conversation.input.left',
	'register:conversation.input.left#summary-bridge-panel-button/function',
	'slot:sidebar.right.pane.tab',
	'register:sidebar.right.pane.tab#summary-bridge-panel/summary/function'
];

for (const entry of expected) {
	assert.ok(log.includes(entry), 'missing: ' + entry + '\n  got: ' + log.join('\n       '));
}

assert.equal(typeof module.apply, 'function');
// Cross-realm array: compare by value, not by prototype identity.
assert.equal(JSON.stringify(Array.from(module.inject)), JSON.stringify(['slots']));

console.log(log.map((line) => '  ' + line).join('\n'));
console.log('\n客户端包加载与注册全部通过');

// ---- progress parsing -----------------------------------------------------
import { extractSavedEntries } from '../package/src/progress.mjs';

const savedEvents = [
	{ type: 'assistant/message', time: 1, data: { message: { content: [{ type: 'text', text: '已存：D:\\notes\\A.md（正文 100 字）' }] } } },
	{ type: 'tool/result', time: 2, data: { message: { content: [{ type: 'text', text: '子代理回报：\n已存：E:\\学习\\B.md（正文 250 字）' }] } } },
	{ type: 'assistant/message', time: 3, data: { message: { content: [{ type: 'text', text: '例如正文里写 已存：D:\\notes\\假.md 不算' }] } } },
	{ type: 'tool/result', time: 4, data: { message: { content: '已存：D:\\notes\\A.md（正文 100 字）' } } }
];
const saved = extractSavedEntries(savedEvents);
assert.deepEqual(saved.map((entry) => entry.path), ['D:\\notes\\A.md', 'E:\\学习\\B.md']);
assert.deepEqual(saved.map((entry) => entry.via), ['assistant', 'tool']);
console.log('progress: 行首锚定 + 工具结果 + 去重 全部通过');

// ---- one turn's extras (detail view) ---------------------------------------
import { turnExtras } from '../package/src/progress.mjs';

const turnEvents = [
	{ type: 'user/message', seq: 10, time: 100, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '写一篇笔记' }] } },
	{ type: 'tool/call', seq: 11, time: 110, data: { name: 'write', arguments: JSON.stringify({ file_path: 'D:\\notes\\C.md' }) } },
	{ type: 'assistant/message', seq: 12, time: 120, data: { message: { content: [{ type: 'text', text: '已存：D:\\notes\\C.md（正文 42 字）' }] } } },
	{ type: 'user/message', seq: 20, time: 200, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '下一问' }] } },
	{ type: 'write/marker', seq: 21, time: 210, data: {} }
];
const first = turnExtras(turnEvents, 10, 20);
assert.equal(first.answeredAt, 120, '取窗口内最后一条回答的时间');
assert.equal(first.files.length, 1, 'write 与已存行合并成一条');
assert.equal(first.files[0].chars, 42, '已存行补上字数');
assert.equal(first.files[0].source, 'saved', '有字数时以已存行为准');
const second = turnExtras(turnEvents, 20, undefined);
assert.deepEqual(second.files, [], '窗口外的写入不算这一问的产出');
assert.equal(second.answeredAt, undefined);
console.log('turnExtras: 时间归属 + 产出文件合并 全部通过');

// ---- answer outline (the 回答摘要 block) ------------------------------------
import { answerOutline } from '../package/src/progress.mjs';

const outlineSample = ['## 结论', '', '正文', '', '```', '# 代码里的井号', '```', '', '### 更深的层', '', '## 三件事分清'].join('\n');
assert.deepEqual(
	answerOutline(outlineSample).map((heading) => heading.text),
	['结论', '三件事分清'],
	'只取该篇最浅一级的标题，代码块里的不算'
);
assert.deepEqual(
	answerOutline('# 总标题\n## 小节').map((heading) => `${heading.level}:${heading.text}`),
	['1:总标题'],
	'文档用 # 开头时只列 #'
);
assert.deepEqual(answerOutline('没有标题的段落'), [], '没有标题时返回空');
console.log('answerOutline: 只列最浅一级标题 全部通过');

// ---- panel-added providers -------------------------------------------------
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { normalizeProvider, readProviders, writeProviders, maskKey, publicProviders } from '../package/src/providers.mjs';
import { chatURL, modelsURL, toApiMessages, createCustomLlm } from '../package/src/custom-llm.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sb-providers-'));
const file = join(dir, 'providers.json');
assert.deepEqual(readProviders(file), [], '文件不存在时是空列表');

const normalized = normalizeProvider({ name: ' 中转 ', baseURL: 'https://x.test/v1/', model: ' mini-1 ' });
assert.equal(normalized.baseURL, 'https://x.test/v1', '地址去掉尾斜杠');
assert.equal(normalized.name, '中转', '名称去掉空白');
assert.deepEqual(normalized.models, ['mini-1'], '单模型写法也归一成数组');

writeProviders(file, [normalized]);
const restored = readProviders(file);
assert.equal(restored.length, 1, '写读往返');
assert.equal(restored[0].apiKey, '', '没填密钥就是空');
assert.equal(maskKey('sk-abcdef1234'), '****1234', '只露尾部');
assert.equal(JSON.stringify(publicProviders(restored)).includes('sk-abcdef1234'), false, '公开列表不含密钥');
rmSync(dir, { recursive: true, force: true });

assert.equal(chatURL('https://x.test/v1'), 'https://x.test/v1/chat/completions');
assert.equal(chatURL('https://x.test/v1/chat/completions'), 'https://x.test/v1/chat/completions');
assert.equal(modelsURL('https://x.test/v1/chat/completions'), 'https://x.test/v1/models');
assert.deepEqual(
	toApiMessages([{ role: 'system', content: [{ type: 'text', text: '甲' }, { type: 'text', text: '乙' }] }]),
	[{ role: 'system', content: '甲\n乙' }],
	'块内容摊平成字符串'
);

const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '## 结论\n\n好' } }] }) });
const llm = createCustomLlm({ baseURL: 'https://x.test/v1', apiKey: 'k' }, { fetchImpl: okFetch });
const chunks = [];
for await (const chunk of llm.stream({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: '写' }] }] })) chunks.push(chunk);
assert.equal(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join(''), '## 结论\n\n好', '文本按 text-delta 吐出');
assert.equal(chunks[chunks.length - 1].type, 'finish', '以 finish 结束');

const failFetch = async () => ({ ok: false, status: 401, text: async () => 'nope' });
const failing = createCustomLlm({ baseURL: 'https://x.test/v1' }, { fetchImpl: failFetch });
const failChunks = [];
for await (const chunk of failing.stream({ model: 'm', messages: [] })) failChunks.push(chunk);
assert.equal(failChunks[failChunks.length - 1].failure.code, 'HTTP_401', '失败要带状态码');
console.log('providers/custom-llm: 存取 + 密钥脱敏 + OpenAI 兼容调用 全部通过');

// ---- prompt presets, per-answer cap, docx export ---------------------------
import { resolveSystemPrompt, PROMPT_PRESETS, clipAnswer } from '../package/src/background.mjs';
import { markdownToDocx, docxParts } from '../package/src/export-docx.mjs';
import { findOfficeCli } from '../package/src/office-pdf.mjs';

const long = 'A'.repeat(70) + 'Z'.repeat(30);
const clipped = clipAnswer(long, 40);
assert.ok(clipped.length > 40, '截断后要带说明文字');
assert.match(clipped, /原文 100 字，已截断/u, '说明里要写清原文长度');
assert.equal(clipped.startsWith('A'.repeat(28)), true, '保留头 70%');
assert.equal(clipped.endsWith('Z'.repeat(12)), true, '保留尾 30%');
assert.equal(clipAnswer(long, 0), long, '0 = 不限制');
assert.equal(clipAnswer(long, 500), long, '没超上限就原样');
console.log('clipAnswer: 保留头尾 + 标注原文长度 全部通过');

assert.equal(resolveSystemPrompt({ preset: 'brief' }), PROMPT_PRESETS.brief, '预设 brief');
assert.equal(resolveSystemPrompt({ preset: 'detail' }), PROMPT_PRESETS.detail, '预设 detail');
assert.equal(resolveSystemPrompt({ preset: 'custom', custom: '  只要结论  ' }), '只要结论', '自定义会去掉首尾空白');
assert.equal(resolveSystemPrompt({ preset: 'custom', custom: '' }), PROMPT_PRESETS.default, '自定义空则回落默认');
assert.equal(resolveSystemPrompt({ preset: '不存在' }), PROMPT_PRESETS.default, '未知预设回落默认');
console.log('resolveSystemPrompt: 三种预设 + 自定义回落 全部通过');

const parts = docxParts('## 结论\n\n用 **粗体** 和 `code`，还有 <尖括号> & 符号。', { title: '标题一' });
const xml = parts.find((part) => part.name === 'word/document.xml').data.toString('utf8');
assert.match(xml, /^<\?xml/u, 'document.xml 要有声明');
assert.match(xml, /<\/w:document>$/u, 'document.xml 要闭合');
assert.match(xml, /结论/u, '标题文字进了文档');
assert.match(xml, /<w:b\/>/u, '粗体成了 run 属性');
assert.match(xml, /Consolas/u, '行内代码用等宽字体');
assert.match(xml, /&lt;尖括号&gt; &amp; 符号/u, 'XML 特殊字符要转义');
const buffer = markdownToDocx('## 甲\n\n乙', { title: '丙' });
assert.equal(buffer.subarray(0, 2).toString(), 'PK', 'DOCX 是 zip');
const cli = findOfficeCli();
assert.ok(cli === undefined || /office-cli\.mjs$/u.test(cli), 'office cli 探测结果要么没有，要么指向 CLI');

// ---- TITLE line, 本次要求, image-only questions -----------------------------
import { splitTitle, buildUserPrompt } from '../package/src/background.mjs';
import { extractQuestions } from '../package/src/questions.mjs';

const titled = splitTitle('TITLE: 运放滤波器实测取舍\n\n## 结论\n\n好。');
assert.equal(titled.title, '运放滤波器实测取舍');
assert.equal(titled.body.startsWith('## 结论'), true, 'TITLE 行要从正文里剔掉');
assert.equal(splitTitle('**TITLE：** 加粗写法\n正文').title, '加粗写法', '容忍加粗与全角冒号');
assert.equal(splitTitle('## 结论\n正文').title, undefined, '没有 TITLE 行就不猜');
assert.equal(splitTitle('## 结论\n正文').body, '## 结论\n正文', '没有 TITLE 行时正文原样');

const prompt = buildUserPrompt([{ no: 1, question: '问', answer: '答' }], { answerLimit: 0, instructions: '只保留结论' });
assert.match(prompt, /TITLE:/u, '提示词要求模型先给标题');
assert.match(prompt, /只保留结论/u, '本次要求写进了提示词');

const imageOnly = extractQuestions([
	{ type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [{ type: 'image', source: { type: 'base64' } }] } },
	{ type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text: '看到了。' }] } } }
]);
assert.equal(imageOnly.length, 1, '只发图片的提问也要进列表');
assert.equal(imageOnly[0].images, 1);
assert.match(imageOnly[0].question, /图片/u, '给一个可读的占位文本');
assert.equal(imageOnly[0].imageList.length, 1, '每张图都留一条元数据');
assert.equal(imageOnly[0].imageList[0].name, '', '没有名字时留空而不是编造');
const withMeta = extractQuestions([
	{ type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [
		{ type: 'text', text: '看这张图' },
		{ type: 'image', attachment: { attachmentId: 'sha256:aa', mediaType: 'image/png', width: 900, height: 600, bytes: 1234, name: 'shot.png' } }
	] } }
]);
assert.equal(withMeta[0].images, 1);
assert.equal(withMeta[0].imageList[0].name, 'shot.png', '图片名要留下来');
assert.equal(withMeta[0].imageList[0].width, 900, '尺寸要留下来');
// ---- 附件 → 图片 chunk ------------------------------------------------------
import { mkdirSync, writeFileSync as wf, rmSync as rm } from 'node:fs';
import { attachmentPath, attachmentDataUrl, imageChunks } from '../package/src/attachments.mjs';

const store = mkdtempSync(join(tmpdir(), 'sb-att-'));
const hex = 'ab'.repeat(32);
const target = join(store, 'ab', hex);
mkdirSync(join(store, 'ab'), { recursive: true });
wf(target, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
assert.equal(attachmentPath('sha256:' + hex, store), target, 'sha256:… 映射到 objects/<前两位>/<hex>');
assert.equal(attachmentPath('nope', store), undefined, '非法 id 返回 undefined');
const read = attachmentDataUrl('sha256:' + hex, { root: store, mediaType: 'image/png' });
assert.equal(read.ok, true);
assert.equal(read.dataUrl.startsWith('data:image/png;base64,'), true, 'data URL 前缀');
assert.equal(Buffer.from(read.dataUrl.split(',')[1], 'base64').length, 4, '字节原样回读');
const missing = attachmentDataUrl('sha256:' + 'cd'.repeat(32), { root: store });
assert.equal(missing.ok, false, '不存在的附件要报错而不是空图');
const built = imageChunks([
	{ attachmentId: 'sha256:' + hex, name: 'a.png' },
	{ attachmentId: 'sha256:' + 'ef'.repeat(32), name: 'b.png' }
], { root: store, maxImages: 2 });
assert.equal(built.chunks.length, 1, '只把读得到的图送出去');
assert.equal(built.chunks[0].type, 'image');
assert.equal(built.skipped.length, 1, '读不到的要记一条跳过原因');
rm(store, { recursive: true, force: true });
console.log('附件: 路径解析 + data URL + 跳过不可读 全部通过');
// ---- Obsidian Dataview：以 = 开头的行内代码会被当查询 ------------------------
import { escapeObsidianInline } from '../package/src/background.mjs';
const dtLine = '注意按名字一一对应，`<` 对 `<`、`=` 对 `=`、`>` 对 `>`。';
const escapedLine = escapeObsidianInline(dtLine);
assert.equal(escapedLine.includes('`=`'), false, '不再产出会被 Dataview 当查询的 `=`');
assert.equal(escapedLine.includes('` = `'), true, '改成带空格的行内代码（CommonMark 会去掉两侧空格）');
assert.equal(escapeObsidianInline('`= this.file.name`'), '` = this.file.name `', '内联 DQL 也避开');
assert.equal(escapeObsidianInline('`$= dv.pages()`'), '` $= dv.pages() `', 'dataviewjs 也避开');
const fencedKeep = escapeObsidianInline('```\n`=`\n```');
assert.equal(fencedKeep.includes('`=`'), true, '代码块里的内容原样保留');
assert.equal(escapeObsidianInline('`<=`'), '`<=`', '不是以 = 开头的代码段不动它');
console.log('TITLE / 本次要求 / 图片提问 全部通过');
console.log('docx 导出: 结构 + 转义 + 粗体/代码 全部通过' + (cli === undefined ? '（本机无 LibreOffice，PDF 会被跳过）' : '（发现 LibreOffice：PDF 可用）'));