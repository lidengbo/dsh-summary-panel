#!/usr/bin/env node
/**
 * Detail-view test — the expanded row, rendered for real.
 *
 * `test-render.mjs` only proves a component survives one render; the detail
 * block is behind a click, so nothing had ever exercised it. This one drives the
 * state: fetch fixtures, click 详情, and read the tree back.
 *
 * Run: node tools/test-detail.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

process.env.SUMMARY_BRIDGE_TEST = '1';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(root, 'package', 'lib', 'client.js'), 'utf8');

// ---- fixtures --------------------------------------------------------------
const WITH_FILE = {
	no: 1,
	question: '帮我生成一份实验材料',
	answerChars: 4200,
	answerPreview: '先算三个数…',
	images: 2,
	imageNames: ['clipboard-1.png', 'clipboard-2.png'],
	seq: 12,
	time: Date.now() - 3600_000,
	answeredAt: Date.now() - 3000_000,
	headings: [
		{ level: 2, text: '结论' },
		{ level: 2, text: '三件事分清' }
	],
	files: [{ path: 'C:\\work\\build_lab3_materials.py', chars: null, source: 'write', exists: true, size: 33_689 }]
};
const WITHOUT_FILE = {
	no: 2,
	question: '这个问题不要求生成文件',
	answerChars: 12,
	answerPreview: '好。',
	images: 0,
	seq: 40,
	time: Date.now(),
	answeredAt: null,
	files: []
};

const routes = {
	'/api/summary-bridge/questions': { source: 'x', count: 2, questions: [WITH_FILE, WITHOUT_FILE] },
	'/api/summary-bridge/models': { catalog: [], chosen: null, session: null },
	'/api/summary-bridge/settings': {},
	'/api/summary-bridge/tasks': { tasks: [] },
	'/api/summary-bridge/progress': { entries: [] },
	'/api/summary-bridge/providers': { providers: [] },
	'/api/summary-bridge/records': { records: [{ id: 'r1', at: new Date().toISOString(), title: '测试记录标题', sessionTitle: '某会话', sessionId: 's1', ids: [1], mode: 'merge', dir: 'D:\\notes', files: ['D:\\notes\\a.md'], warnings: [], status: 'done', archived: false }] },
	'/api/summary-bridge/sessions': { sessions: [{ id: 's1', path: 'D:\\x\\session.v4.jsonl', title: '会话甲', mtime: new Date().toISOString(), concluded: true, favorite: true, archived: false }] }
};

const noop = () => {};
// A stored task card, so the "任务卡" path renders and the removed command
// preview would have shown up if it were still there.
const STORED_TASK = {
	tasks: [{ id: 1, ids: [1], mode: 'merge', dir: 'D:\\notes', status: '运行中', percent: 40 }],
	dir: 'D:\\notes',
	mode: 'merge'
};
const fakeWindow = {
	location: { reload() {} },
	addEventListener() {},
	removeEventListener() {},
	dispatchEvent: () => true,
	localStorage: {
		getItem: (key) => (key === 'summary-bridge-panel.v1' ? JSON.stringify(STORED_TASK) : null),
		setItem() {},
		removeItem() {}
	},
	alert() {},
	__ModuleLoader__: { load: (definition) => (captured = definition) }
};
let captured = null;

// ---- stateful, tree-building React stand-in --------------------------------
const hookStore = [];
let hookCursor = 0;
let render = () => {};
const deferred = [];

const React = {
	createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== undefined && child !== null && child !== false) }),
	useState(initial) {
		const index = hookCursor;
		hookCursor += 1;
		if (hookStore.length <= index) hookStore[index] = typeof initial === 'function' ? initial() : initial;
		return [
			hookStore[index],
			(value) => {
				hookStore[index] = typeof value === 'function' ? value(hookStore[index]) : value;
				render();
			}
		];
	},
	useEffect(fn) {
		if (deferred.includes(fn) === false) deferred.push(fn);
	},
	useMemo: (fn) => fn(),
	useCallback: (fn) => fn,
	useRef: (value) => ({ current: value }),
	memo: (component) => component
};

const fetchStub = async (url) => {
	const base = String(url).split('?')[0];
	const body = routes[base] ?? {};
	return { ok: true, status: 200, json: async () => body };
};

vm.runInNewContext(source, {
	window: fakeWindow,
	console,
	setTimeout,
	clearTimeout,
	setInterval,
	clearInterval,
	AbortController,
	fetch: fetchStub,
	CustomEvent: class {},
	navigator: { clipboard: { writeText() {} } },
	globalThis: fakeWindow
});

const module = captured.factory((name) => {
	if (name === 'react') return React;
	throw new Error('unexpected require: ' + name);
});

let panel = null;
const ctx = {
	slots: {
		inject: (name, run) => {
			run();
			return noop;
		},
		register: (definition, component) => {
			if (definition.name === 'sidebar.right.pane.tab') panel = component;
			return noop;
		}
	},
	inject: (names, run) => run({ get: () => undefined, effect: (fn) => { fn(); return noop; } }),
	effect: (fn) => { fn(); return noop; }
};
module.apply(ctx);
assert.ok(panel !== null, '面板组件没有注册');

// ---- render loop -----------------------------------------------------------
const flush = async () => {
	for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let tree = null;
render = () => {
	hookCursor = 0;
	tree = panel({});
};

render();
const pending = deferred.splice(0);
for (const fn of pending) {
	const cleanup = fn();
	if (typeof cleanup === 'function') {
		// Effects own intervals/listeners; drop them, the assertions read one frame.
	}
}
await flush();
render();

const text = (node) => {
	if (node === null || node === undefined || typeof node === 'boolean') return '';
	if (typeof node === 'string' || typeof node === 'number') return String(node);
	if (Array.isArray(node)) return node.map(text).join('');
	return text(node.children ?? []);
};
const nodes = (node, output = []) => {
	if (node === null || node === undefined || typeof node !== 'object') return output;
	if (Array.isArray(node)) {
		for (const child of node) nodes(child, output);
		return output;
	}
	output.push(node);
	for (const child of node.children ?? []) nodes(child, output);
	return output;
};
const clickable = (label) => nodes(tree).find((node) => typeof node.props?.onClick === 'function' && text(node).includes(label));

const buttonByText = (label) => nodes(tree).find((node) => typeof node.props?.onClick === 'function' && text(node) === label);
assert.match(text(tree), /共 2 问/u, '问题列表没有渲染');
// 记录默认不占地方，点顶栏 conclude 才进入管理界面
assert.doesNotMatch(text(tree), /conclude 记录/u, '默认不显示记录');
await buttonByText('conclude').props.onClick();
assert.match(text(tree), /conclude 记录（1）/u, '点开 conclude 后显示记录');
assert.match(text(tree), /测试记录标题/u, '记录标题');
assert.ok(nodes(tree).some((node) => text(node) === '撤销'), '记录要有撤销');
assert.ok(nodes(tree).some((node) => text(node) === '归档'), '记录要能归档');
await buttonByText('返回').props.onClick();
assert.doesNotMatch(text(tree), /conclude 记录/u, '返回后收起记录');
assert.doesNotMatch(text(tree), /会话甲/u, '会话栏已移除');

const detail1 = clickable('详情');
assert.ok(detail1 !== undefined, '找不到 Q1 的详情按钮');
await detail1.props.onClick();
const q1 = nodes(tree).find((node) => text(node).includes('build_lab3_materials.py'));
assert.ok(q1 !== undefined, '详情展开后没有文件卡片');
const q1Text = text(q1);
assert.match(q1Text, /输出文件（1）/u, '输出文件标题');
assert.match(q1Text, /build_lab3_materials\.py/u, '文件名');
assert.match(q1Text, /C:\\work\\build_lab3_materials\.py/u, '完整路径');
assert.match(q1Text, /32\.9 KB/u, '文件大小');
assert.match(q1Text, /提问/u, '提问时间标签');
assert.match(q1Text, /回答/u, '回答时间标签');
// The summary is the answer's outline, not its prose.
assert.match(q1Text, /图片/u, '详情要说明附了几张图');
assert.match(q1Text, /clipboard-1\.png/u, '图名要露出来');
assert.match(q1Text, /回答摘要（2 节）/u, '回答摘要列出标题数');
assert.match(q1Text, /结论/u, '第一个一级标题');
assert.match(q1Text, /三件事分清/u, '第二个一级标题');
assert.doesNotMatch(q1Text, /先算三个数/u, '不再整段倾倒回答正文');
console.log('ok   Q1 详情：时间 + 文件卡片（名字/路径/大小）+ 标题大纲');

// ---- Q2: nothing produced --------------------------------------------------
const collapse = clickable('收起');
assert.ok(collapse !== undefined, '展开后按钮应该变成收起');
await collapse.props.onClick();
assert.doesNotMatch(text(tree), /没有输出文件/u, '收起后不应残留详情内容');

// Both rows now read 详情 again; the second one belongs to Q2.
const toggles = nodes(tree).filter((node) => typeof node.props?.onClick === 'function' && ['详情', '收起'].includes(text(node)));
assert.equal(toggles.length, 2, '每一问各有一个详情按钮');
await toggles[1].props.onClick();
const q2 = nodes(tree).find((node) => text(node).includes('没有输出文件'));
assert.ok(q2 !== undefined, '没有产出时应该显示「没有输出文件」');
assert.doesNotMatch(text(tree), /输出文件（/u, '第二问不应出现文件计数');
const q2Text = text(nodes(tree).find((node) => text(node).includes('这个问题不要求生成文件')) ?? '');
assert.match(q2Text, /回答摘要/u, '没有标题时仍给出摘要');
assert.match(q2Text, /好。/u, '没有标题时退回短预览');
assert.doesNotMatch(q2Text, /回答摘要（/u, '没有标题时不要冒充大纲');
console.log('ok   Q2 详情：没有产出时显示「没有输出文件」；没有标题时退回预览');

console.log('\n详情渲染测试通过');
// The panel owns polling intervals; this test reads one frame and leaves them
// running, so exit instead of waiting for the event loop to drain.
process.exit(0);
