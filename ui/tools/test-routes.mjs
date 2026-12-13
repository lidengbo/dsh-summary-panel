#!/usr/bin/env node
/**
 * Route-level integration test: mount the host half through `apply()`, then call
 * the registered handlers the way the `/api` bridge would.
 *
 * This covers the wiring the function-level tests skip — that apply() registers
 * the right paths with the right methods, and that each handler answers.
 *
 * Run: node tools/test-routes.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.SUMMARY_BRIDGE_TEST = '1';
import { apply, handleProviders, handleModels, handleRun, handleRecords, handleSessions } from '../package/dsh/index.js';

const root = mkdtempSync(join(tmpdir(), 'sb-routes-'));
const sessionDir = join(root, 'sessions', 'w', 's1');
mkdirSync(sessionDir, { recursive: true });
// A file the second turn "writes", so the detail view has something to link.
const produced = join(sessionDir, 'note.md');
writeFileSync(produced, '# note\n正文\n');
const events = [
	{ type: 'session', id: 's1' },
	{ type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '为什么天是蓝的' }] } },
	{ type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text: '## 结论\n\n瑞利散射。' }] }, usage: {} } },
	{ type: 'user/message', seq: 3, time: 3, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把它写进笔记' }] } },
	{ type: 'tool/call', seq: 4, time: 4, data: { name: 'write', arguments: JSON.stringify({ file_path: produced }) } },
	{ type: 'assistant/message', seq: 5, time: 5, data: { message: { content: [{ type: 'text', text: '已存：' + produced + '（正文 8 字）' }] }, usage: {} } }
];
writeFileSync(join(sessionDir, 'session.v4.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
process.env.SUMMARY_BRIDGE_SESSIONS = join(root, 'sessions');
// Keep test runs out of the user's real history.
process.env.SUMMARY_BRIDGE_RECORDS = join(root, 'records.json');
process.env.SUMMARY_BRIDGE_SESSIONS_PREFS = join(root, 'sessions.json');
process.env.SUMMARY_BRIDGE_MARKS = join(root, 'questions.json');

const routes = new Map();
const ctx = {
	connection: { fetch: { register: (route) => routes.set(route.path, route) } },
	llm: {
		// DSH reports provider records and takes the id — the shape 0.4.x got wrong.
		listProviders: () => [{ id: 'stub-provider', name: 'Stub 提供方' }],
		listModels: async (providerId) => (providerId === 'stub-provider' ? [{ id: 'stub-model', name: 'Stub 模型' }] : []),
		async *stream() {
			yield { type: 'text-delta', text: '## 结论\n\n散射。\n' };
			yield { type: 'finish', kind: 'ok' };
		}
	}
};

apply(ctx);

const expected = [
	['/api/summary-bridge/questions', 'GET'],
	['/api/summary-bridge/progress', 'GET'],
	['/api/summary-bridge/tasks', 'GET'],
	['/api/summary-bridge/models', 'GET'],
	['/api/summary-bridge/settings', ['GET', 'POST']],
	['/api/summary-bridge/run', 'POST'],
	['/api/summary-bridge/providers', ['GET', 'POST']],
	['/api/summary-bridge/provider-models', 'POST'],
	['/api/summary-bridge/records', ['GET', 'POST']],
	['/api/summary-bridge/sessions', ['GET', 'POST']],
	['/api/summary-bridge/undo', 'POST'],
	['/api/summary-bridge/marks', 'POST']
];
for (const [path, method] of expected) {
	assert.ok(routes.has(path), 'missing route: ' + path);
	assert.deepEqual(routes.get(path).methods, Array.isArray(method) ? method : [method], path + ' methods');
}
assert.equal(routes.size, expected.length, '注册的路由数与预期一致');

const get = async (path) => (await routes.get(path).fetch(new Request('http://x' + path))).json();

const list = await get('/api/summary-bridge/questions');
assert.equal(list.count, 2, '问题列表');
// Detail-view fields: when it was asked, when it was answered, what it wrote.
assert.equal(list.questions[0].time, 1, '提问时间');
assert.equal(list.questions[0].answeredAt, 2, '回答时间');
assert.deepEqual(list.questions[0].headings, [{ level: 2, text: '结论' }], '一级标题');
assert.deepEqual(list.questions[0].files, [], '第一问没有产出文件');
const written = list.questions[1].files;
assert.equal(written.length, 1, '第二问产出 1 个文件');
assert.equal(written[0].path, produced, '产出文件路径');
assert.equal(written[0].exists, true, '产出文件存在');
assert.ok(written[0].size > 0, '产出文件有大小');
assert.equal(written[0].chars, 8, '已存行里的字数');
const models = await get('/api/summary-bridge/models');
assert.equal(models.chosen.provider, 'stub-provider');
assert.equal(models.chosen.model, 'stub-model');
assert.equal(models.catalog[0].provider, 'stub-provider', '提供方必须是 id 字符串，不是 [object Object]');
assert.equal(models.catalog[0].name, 'Stub 提供方', '提供方显示名');
assert.deepEqual(models.catalog[0].models, ['stub-model'], '模型列表要真的列出');
console.log('routes ok: ' + routes.size + ' 条，questions=2（含时间与产出文件），模型=' + models.chosen.provider + '/' + models.chosen.model);

const out = join(root, 'out');
const runResponse = routes.get('/api/summary-bridge/run').fetch(
	new Request('http://x/api/summary-bridge/run', {
		method: 'POST',
		body: JSON.stringify({ ids: [1], mode: 'merge', dir: out })
	})
);
const started = await (await runResponse).json();
assert.equal(started.status, 'running');
assert.match(started.id, /^task-/);

await new Promise((resolve) => setTimeout(resolve, 400));
const tasks = await get('/api/summary-bridge/tasks');
assert.equal(tasks.tasks.length, 1);
assert.equal(tasks.tasks[0].status, 'done');
assert.equal(tasks.tasks[0].progress, 100);
assert.equal(readdirSync(out).length, 1);
console.log('run ok: ' + tasks.tasks[0].id + ' → done 100%，落盘 ' + readdirSync(out)[0]);

const bad = await (await routes.get('/api/summary-bridge/run').fetch(
	new Request('http://x/api/summary-bridge/run', { method: 'POST', body: JSON.stringify({ ids: [99], mode: 'merge', dir: out }) })
)).json();
await new Promise((resolve) => setTimeout(resolve, 300));
const after = await get('/api/summary-bridge/tasks');
const failed = after.tasks.find((task) => task.ids.includes(99));
assert.equal(failed.status, 'failed');
assert.match(failed.error, /序号 99/u);
console.log('越界序号 ok: ' + failed.error);

// ---- panel-added providers ------------------------------------------------
const providersFile = join(root, 'providers.json');
const sessionsRoot = join(root, 'sessions');
const listRoute = () => new Request('http://x/api/summary-bridge/providers');
const postRoute = (body) => new Request('http://x/api/summary-bridge/providers', { method: 'POST', body: JSON.stringify(body) });

const before = await (await handleProviders(listRoute(), { providersFile })).json();
assert.deepEqual(before.providers, [], '一开始没有自定义模型');

const saved = await (
	await handleProviders(
		postRoute({ action: 'save', provider: { name: '本地中转', baseURL: 'https://example.test/v1/', apiKey: 'sk-test-1234', model: 'mini-1' } }),
		{ providersFile }
	)
).json();
assert.equal(saved.providers.length, 1, '保存了一个提供方');
assert.equal(saved.providers[0].baseURL, 'https://example.test/v1', '地址去掉尾斜杠');
assert.equal(saved.providers[0].keyTail, '****1234', '只把密钥尾部发给浏览器');
assert.equal(JSON.stringify(saved).includes('sk-test-1234'), false, '响应里不能出现完整密钥');
assert.deepEqual(saved.providers[0].models, ['mini-1'], '保存的模型 id');

const withCustom = await (await handleModels(ctx, { root: sessionsRoot, providersFile })).json();
assert.equal(withCustom.catalog.some((entry) => entry.custom === true && entry.models.includes('mini-1')), true, '自定义模型进入目录');

// Re-saving without a key keeps the stored secret (the edit-without-retyping path).
const edited = await (
	await handleProviders(postRoute({ action: 'save', provider: { id: saved.providers[0].id, name: '本地中转', baseURL: 'https://example.test/v1', model: 'mini-1' } }), {
		providersFile
	})
).json();
assert.equal(edited.providers[0].hasKey, true, '不重填密钥时沿用旧的');

// A run against that provider must go through the panel's own HTTP client.
const out2 = join(root, 'out-custom');
const customFetch = async () => ({
	ok: true,
	status: 200,
	json: async () => ({ choices: [{ message: { content: '## 结论\n\n来自自定义模型。' } }] }),
	text: async () => ''
});
const customRun = await (
	await handleRun(
		ctx,
		new Request('http://x/api/summary-bridge/run', {
			method: 'POST',
			body: JSON.stringify({ ids: [1], mode: 'merge', dir: out2, modelMode: 'custom', provider: saved.saved, model: 'mini-1' })
		}),
		{ root: sessionsRoot, providersFile, llmOptions: { fetchImpl: customFetch } }
	)
).json();
assert.match(customRun.model, /mini-1/u, '任务记录里写明用的是自定义模型');
await new Promise((resolve) => setTimeout(resolve, 400));
const customTasks = await (await handleProviders(listRoute(), { providersFile })).json();
assert.equal(customTasks.providers.length, 1, '提供方仍在');
const customFile = readdirSync(out2)[0];
const customText = readFileSync(join(out2, customFile), 'utf8');
assert.match(customText, /来自自定义模型/u, '自定义模型的输出写进了文件');
console.log('自定义模型 ok: ' + customFile + ' → ' + customRun.model);

const removed = await (await handleProviders(postRoute({ action: 'delete', id: saved.saved }), { providersFile })).json();
assert.deepEqual(removed.providers, [], '删除后列表为空');

// ---- per-answer cap, prompt preset, and the exported formats --------------
const out3 = join(root, 'out-export');
let captured;
ctx.llm.stream = async function* (request) {
	captured = request;
	yield { type: 'text-delta', text: '## 结论\n\n好。' };
	yield { type: 'finish', kind: 'ok' };
};
const exportRun = await (
	await handleRun(
		ctx,
		new Request('http://x/api/summary-bridge/run', {
			method: 'POST',
			body: JSON.stringify({ ids: [1], mode: 'merge', dir: out3, answerLimit: 5, promptPreset: 'brief', formats: ['docx', 'pdf'] })
		}),
		{ root: sessionsRoot }
	)
).json();
await new Promise((resolve) => setTimeout(resolve, 3500));
const exportTasks = await (await routes.get('/api/summary-bridge/tasks').fetch(new Request('http://x/api/summary-bridge/tasks'))).json();
const exportTask = exportTasks.tasks.find((task) => task.id === exportRun.id);
assert.equal(exportTask.status, 'done', '带导出的任务应当成功');
assert.match(captured.messages[0].content[0].text, /结论清单/u, '用的是 brief 预设的 system prompt');
assert.match(captured.messages[1].content[0].text, /已截断/u, '超过字数上限要截断并标注');
const exportFiles = exportTask.files.join('|');
assert.match(exportFiles, /\.md/u, 'Markdown 总会有');
assert.match(exportFiles, /\.docx/u, 'DOCX 已生成');
assert.equal(exportTask.warnings.length === 0 || exportTask.warnings.every((line) => /PDF/u.test(line)), true, '剩下的警告只可能关于 PDF');
const docxName = exportTask.files.find((file) => file.endsWith('.docx'));
assert.ok(existsSync(docxName), 'DOCX 文件真的在盘上');
assert.equal(readFileSync(docxName).subarray(0, 2).toString(), 'PK', 'DOCX 是 zip 容器');
const pdfName = exportTask.files.find((file) => file.endsWith('.pdf'));
if (pdfName !== undefined) {
	assert.equal(readFileSync(pdfName).subarray(0, 5).toString(), '%PDF-', 'PDF 要有 %PDF- 头');
	assert.ok(readFileSync(pdfName).length > 1000, 'PDF 不是空壳');
}
console.log('导出 ok: 截断 + brief 预设 + ' + exportTask.files.map((file) => file.split('.').pop()).join('/') + (exportTask.warnings.length === 0 ? '' : '（' + exportTask.warnings.length + ' 条 PDF 警告）'));

// ---- persistent conclude records + session flags ---------------------------
const { readRecords } = await import('../package/src/records.mjs');
const recordsFile = join(root, 'records.json');
const prefsFile = join(root, 'sessions.json');

const history = await (await handleRecords(new Request('http://x/api/summary-bridge/records'), { recordsFile })).json();
assert.ok(Array.isArray(history.records), '记录接口返回数组');
assert.ok(history.records.length >= 2, '跑过的任务应当已被记进历史：' + history.records.length);
const newestRecord = history.records[0];
assert.equal(typeof newestRecord.title, 'string', '记录带标题');
assert.equal(typeof newestRecord.sessionId, 'string', '记录带会话 id');
assert.ok(Array.isArray(newestRecord.files) && newestRecord.files.length > 0, '记录带产出文件');

// 撤销：连文件一起删
const targetRecord = history.records.find((item) => item.status === 'done' && (item.files ?? []).some((file) => file.endsWith('.md')));
assert.ok(targetRecord !== undefined, '找得到一条带 md 的记录');
const mdPath = targetRecord.files.find((file) => file.endsWith('.md'));
assert.equal(existsSync(mdPath), true, '撤销前文件在');
const undone = await (await handleRecords(new Request('http://x/api/summary-bridge/records', { method: 'POST', body: JSON.stringify({ action: 'undo', id: targetRecord.id }) }), { recordsFile })).json();
assert.equal(undone.ok, true, '撤销成功');
assert.equal(existsSync(mdPath), false, '撤销要连文件一起删');
assert.equal(undone.records.some((item) => item.id === targetRecord.id), false, '记录也随之消失');

// 归档：默认列表隐藏，?archived=1 能取回
const keep = (await (await handleRecords(new Request('http://x/api/summary-bridge/records'), { recordsFile })).json()).records[0];
await handleRecords(new Request('http://x/api/summary-bridge/records', { method: 'POST', body: JSON.stringify({ action: 'archive', id: keep.id }) }), { recordsFile });
const hidden = await (await handleRecords(new Request('http://x/api/summary-bridge/records'), { recordsFile })).json();
assert.equal(hidden.records.some((item) => item.id === keep.id), false, '归档后默认不显示');
const shown = await (await handleRecords(new Request('http://x/api/summary-bridge/records?archived=1'), { recordsFile })).json();
assert.equal(shown.records.some((item) => item.id === keep.id), true, '显式要归档就能拿到');

// 会话：收藏置顶、归档隐藏、已整理打标
const sessions = await (await handleSessions(new Request('http://x/api/summary-bridge/sessions?filter=all'), { root: sessionsRoot, recordsFile, prefsFile })).json();
assert.ok(sessions.sessions.length >= 1, '会话列表非空');
const row = sessions.sessions[0];
assert.equal(typeof row.title, 'string', '会话带标题');
assert.equal(typeof row.concluded, 'boolean', '会话带已整理标记');
await handleSessions(new Request('http://x/api/summary-bridge/sessions', { method: 'POST', body: JSON.stringify({ action: 'favorite', id: row.id, value: true }) }), { root: sessionsRoot, recordsFile, prefsFile });
const starred = await (await handleSessions(new Request('http://x/api/summary-bridge/sessions?filter=all'), { root: sessionsRoot, recordsFile, prefsFile })).json();
assert.equal(starred.sessions[0].favorite, true, '收藏后置顶且带标记');
await handleSessions(new Request('http://x/api/summary-bridge/sessions', { method: 'POST', body: JSON.stringify({ action: 'archive', id: row.id, value: true }) }), { root: sessionsRoot, recordsFile, prefsFile });
const hiddenRows = await (await handleSessions(new Request('http://x/api/summary-bridge/sessions?filter=hide'), { root: sessionsRoot, recordsFile, prefsFile })).json();
assert.equal(hiddenRows.sessions.some((item) => item.id === row.id), false, '归档会话在默认视图隐藏');
// 记录 id 必须跨进程唯一：否则重启后 task-1 会被新记录覆盖
const beforeRun = readRecords(recordsFile).length;
await handleRun(ctx, new Request('http://x/api/summary-bridge/run', { method: 'POST', body: JSON.stringify({ ids: [1], mode: 'merge', dir: join(root, 'out-again') }) }), { root: sessionsRoot });
await new Promise((resolve) => setTimeout(resolve, 400));
const afterRun = readRecords(recordsFile);
assert.ok(afterRun.length > beforeRun, '新跑一次要多一条记录');
const ids = afterRun.map((item) => item.id);
assert.equal(new Set(ids).size, ids.length, '记录 id 不能重复');
console.log('记录/会话 ok: 撤销删文件 + 归档筛选 + 收藏置顶');

// 收藏第二问（seq 3），再看 /questions 有没有带上标记
await routes.get('/api/summary-bridge/marks').fetch(new Request('http://x/api/summary-bridge/marks', {
	method: 'POST',
	body: JSON.stringify({ action: 'favorite', seq: 3, value: true })
}));
await routes.get('/api/summary-bridge/marks').fetch(new Request('http://x/api/summary-bridge/marks', {
	method: 'POST',
	body: JSON.stringify({ action: 'archive', seq: 3, value: true })
}));
const afterMarks = await get('/api/summary-bridge/questions');
assert.equal(afterMarks.questions[1].favorite, true, '问答行带收藏标记');
assert.equal(afterMarks.questions[1].archived, true, '问答行带归档标记');
assert.equal(afterMarks.questions[0].concluded, true, '跑过 conclude 的那一问要标已整理');
assert.equal(afterMarks.questions[1].concluded, false, '没跑过的不要标');
console.log('\n路由级集成测试通过');
