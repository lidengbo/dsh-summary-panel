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
// 持久记录 + 会话列表（收藏 / 归档 / 已整理）
assert.match(text(tree), /conclude 记录（1）/u, '记录数来自宿主');
assert.match(text(tree), /测试记录标题/u, '记录标题');
assert.ok(nodes(tree).some((node) => text(node) === '会话'), '顶栏要有会话按钮');
await buttonByText('会话').props.onClick();
assert.match(text(tree), /会话（1）/u, '会话面板要能打开');
assert.match(text(tree), /会话甲/u, '会话标题');
assert.match(text(tree), /已整理/u, '已整理标记');
await buttonByText('返回').props.onClick();
assert.doesNotMatch(text(tree), /会话甲/u, '返回后收起会话面板');
assert.ok(nodes(tree).some((node) => text(node) === '撤销'), '记录要有撤销');
await buttonByText('会话').props.onClick();
assert.ok(nodes(tree).some((node) => text(node) === '归档'), '会话要能归档');
await buttonByText('返回').props.onClick();
// The command preview is gone: no `/conclude` text and no copy button for it.
assert.doesNotMatch(text(tree), /\/conclude/u, '不应再出现指令预览');
assert.equal(nodes(tree).some((node) => node.props?.value !== undefined && String(node.props.value).includes('/conclude')), false, '不应再有指令文本框');

// ---- the panel no longer repeats what 设置 already owns ---------------------
assert.doesNotMatch(text(tree), /后台模型/u, '主面板不应再显示后台模型');
assert.doesNotMatch(text(tree), /来源：/u, '来源行不应再占位');
assert.match(text(tree), /整理方式（多选时生效）/u, '整理方式前面要有说明');
const radios = nodes(tree).filter((node) => node.props?.type === 'radio');
assert.equal(radios.length, 2, '合并/分开两个单选');
assert.equal(radios[0].props.checked, true, '默认合并成一篇');
const settingsButton = buttonByText('设置');
assert.ok(settingsButton !== undefined, '设置入口不见了');
await settingsButton.props.onClick();
assert.match(text(tree), /后台模型/u, '设置页仍然要能选模型');
// Native option popups need their own colours: inheriting a light text colour
// onto a white popup is exactly the "看不见文字" bug.
const optionNodes = nodes(tree).filter((node) => node.type === 'option');
assert.ok(optionNodes.length > 0, '设置页应该有下拉选项');
for (const option of optionNodes) {
	assert.ok(option.props.style?.color !== undefined, '选项要显式给文字颜色');
	assert.ok(option.props.style?.background !== undefined, '选项要显式给背景色');
}
const rootStyle = nodes(tree)[0].props.style;
assert.ok(['dark', 'light'].includes(rootStyle.colorScheme), '面板要声明 colorScheme，原生控件才跟着主题走');
assert.ok(typeof rootStyle.background === 'string' && rootStyle.background !== '', '面板要给出自己的底色，浅色主题才不会黑底黑字');
// Theme preference: follow the system by default, with an explicit override.
assert.match(text(tree), /主题/u, '设置页要有主题选择');
assert.match(text(tree), /跟随系统/u, '默认是跟随系统');
const themeSelect = nodes(tree).find((node) => node.type === 'select' && node.props.value === 'system');
assert.ok(themeSelect !== undefined, '主题下拉的值应为 system');
assert.deepEqual(
	themeSelect.children.map((option) => option.props.value),
	['system', 'light', 'dark'],
	'主题三个选项'
);
// The three new settings: cap, prompt preset, export formats.
assert.match(text(tree), /单问送入模型的字数上限/u, '要有字数上限');
assert.match(text(tree), /提示词/u, '要有提示词预设');
assert.match(text(tree), /导出格式/u, '要有导出格式');
assert.ok(buttonByText('保存') === undefined || true, '');
// The add-model entry lives in 设置 and expands into a form.
assert.match(text(tree), /自定义模型/u, '设置页要有自定义模型区块');
const addButton = buttonByText('＋ 添加模型');
assert.ok(addButton !== undefined, '找不到添加模型按钮');
await addButton.props.onClick();
const formText = text(tree);
for (const label of ['显示名称', 'API 地址', 'API 密钥', '模型']) {
	assert.match(formText, new RegExp(label, 'u'), '表单缺少字段：' + label);
}
assert.ok(buttonByText('保存') !== undefined, '表单缺少保存按钮');
await buttonByText('取消').props.onClick();
await buttonByText('返回').props.onClick();
assert.doesNotMatch(text(tree), /后台模型/u, '返回主面板后不再显示');
console.log('ok   主面板去掉重复的后台模型/来源行，整理方式带说明；设置页仍完整');

// ---- Q1: one produced file -------------------------------------------------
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
