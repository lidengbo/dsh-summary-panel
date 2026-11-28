#!/usr/bin/env node
/**
 * Render smoke test — the gap that let a ReferenceError reach the app.
 *
 * `test-client.mjs` only proves the bundle loads and registers. This one calls
 * every registered component once with a minimal DOM stub, so a broken render
 * path fails here instead of blanking the panel.
 *
 * Run: node tools/test-render.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

process.env.SUMMARY_BRIDGE_TEST = '1';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(root, 'package', 'lib', 'client.js'), 'utf8');

let captured = null;
const fakeWindow = {
	location: { reload() {} },
	addEventListener() {},
	removeEventListener() {},
	dispatchEvent: () => true,
	localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
	alert() {},
	__ModuleLoader__: { load: (definition) => (captured = definition) }
};

const noop = () => {};
let hookCalls = 0;
const React = {
	createElement: (type, props, ...children) => ({ type, props, children }),
	useState: (initial) => {
		hookCalls += 1;
		return [typeof initial === 'function' ? initial() : initial, noop];
	},
	useEffect: (fn) => {
		hookCalls += 1;
		const cleanup = fn();
		if (typeof cleanup === 'function') cleanup();
	},
	useMemo: (fn) => {
		hookCalls += 1;
		return fn();
	},
	useCallback: (fn) => {
		hookCalls += 1;
		return fn;
	},
	useRef: (value) => {
		hookCalls += 1;
		return { current: value };
	},
	memo: (component) => component
};

const requireStub = (name) => {
	if (name === 'react') return React;
	throw new Error('unexpected require: ' + name);
};

vm.runInNewContext(source, {
	window: fakeWindow,
	console,
	setTimeout,
	clearTimeout,
	setInterval,
	clearInterval,
	AbortController,
	fetch: () => Promise.reject(new Error('no network in this test')),
	CustomEvent: class {},
	navigator: {},
	globalThis: fakeWindow
});

const module = captured.factory(requireStub);
const components = [];
const services = {
	sidebarRight: { openTab: noop },
	sidebarRightTabs: { register: () => noop },
	desktopWorkbenches: { register: (definition, component) => { components.push(['workbench', component]); return noop; } },
	uiWorkspace: { pickDirectory: () => Promise.resolve(null) }
};
const ctx = {
	slots: {
		inject: (name, run) => { run(); return noop; },
		register: (definition, component) => {
			components.push([definition.name + '#' + (definition.key ?? definition.id), component]);
			return noop;
		}
	},
	inject: (names, run) => run({ get: (name) => services[name], effect: (fn) => { fn(); return noop; } }),
	effect: (fn) => { fn(); return noop; }
};

module.apply(ctx);
assert.ok(components.length >= 4, '注册的组件太少: ' + components.length);

for (const [name, component] of components) {
	const props = name.startsWith('conversation')
		? { sessionId: 's1', inputActions: { setDraft: noop, submit: noop } }
		: {};
	let tree;
	try {
		tree = component(props);
	} catch (error) {
		throw new Error(name + ' 渲染抛错: ' + error.constructor.name + ': ' + error.message);
	}
	console.log('ok   ' + name + ' → ' + (tree === null ? 'null' : (tree && tree.type) || typeof tree));
}

assert.ok(hookCalls > 8, 'hook 调用次数异常，组件可能没真正执行: ' + hookCalls);
console.log('\n渲染冒烟测试通过（hook 调用 ' + hookCalls + ' 次）');
