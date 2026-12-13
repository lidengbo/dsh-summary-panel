/**
 * Host half of the summary panel.
 *
 * Serves the panel over exact `/api` Fetch routes and runs summaries on the host
 * (`ctx.llm`), so a background run never enters the conversation.
 *
 *   GET  /api/summary-bridge/questions   ?input= | ?session= | ?list=1
 *   GET  /api/summary-bridge/progress    ?input= | ?session=
 *   GET  /api/summary-bridge/tasks
 *   GET  /api/summary-bridge/models
 *   GET  /api/summary-bridge/settings
 *   POST /api/summary-bridge/settings
 *   POST /api/summary-bridge/run
 */
import { homedir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import { existsSync, appendFileSync, statSync, readFileSync, mkdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { findSessionFiles, readSessionFile } from '../src/session-log.mjs';
import { extractQuestions } from '../src/questions.mjs';
import { extractSavedEntries, turnExtras, answerOutline } from '../src/progress.mjs';
import { runBackgroundTask } from '../src/background.mjs';
import { readProviders, writeProviders, normalizeProvider, publicProviders } from '../src/providers.mjs';
import { createCustomLlm, fetchRemoteModels } from '../src/custom-llm.mjs';
import { readRecords, addRecord, undoRecord, setArchived, publicRecords } from '../src/records.mjs';
import { readPrefs, setFlag, listSessions, sessionIdFromPath } from '../src/sessions.mjs';

export const name = 'summary-bridge-panel';

/** `connection` owns the `/api` table; `llm` runs background tasks. */
export const inject = ['connection', 'llm'];

const ROUTE = '/api/summary-bridge/questions';
const ROUTE_PROGRESS = '/api/summary-bridge/progress';
const ROUTE_TASKS = '/api/summary-bridge/tasks';
const ROUTE_MODELS = '/api/summary-bridge/models';
const ROUTE_SETTINGS = '/api/summary-bridge/settings';
const ROUTE_RUN = '/api/summary-bridge/run';
const ROUTE_UNDO = '/api/summary-bridge/undo';
const ROUTE_PROVIDERS = '/api/summary-bridge/providers';
const ROUTE_PROVIDER_MODELS = '/api/summary-bridge/provider-models';
const ROUTE_RECORDS = '/api/summary-bridge/records';
const ROUTE_SESSIONS = '/api/summary-bridge/sessions';
const ROUTE_MARKS = '/api/summary-bridge/marks';

/** Background tasks, process-local: a Harness restart forgets them. */
const tasks = new Map();
let taskSeq = 0;

/** Snapshot of background tasks (also used by tests). */
export function listTasks() {
	return [...tasks.values()];
}

/** Where DSH keeps session logs on this machine, overridable for tests. */
export function sessionsRoot(env = process.env) {
	if (typeof env.SUMMARY_BRIDGE_SESSIONS === 'string' && env.SUMMARY_BRIDGE_SESSIONS !== '') {
		return env.SUMMARY_BRIDGE_SESSIONS;
	}
	const appData = env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
	return join(appData, 'dsh-desktop', 'harness', 'sessions');
}

/** Panel preferences live in the harness home: localStorage dies with the port. */
export function settingsPath() {
	return join(homedir(), '.dsh-summary-panel', 'settings.json');
}

/** Models the user added from the panel (OpenAI-compatible endpoints). */
/** Conclude history: survives a Harness restart (the panel used to lose it). */
export function recordsPath(env = process.env) {
	// Tests point these at a temp dir so they never touch the real history.
	if (typeof env.SUMMARY_BRIDGE_RECORDS === 'string' && env.SUMMARY_BRIDGE_RECORDS !== '') return env.SUMMARY_BRIDGE_RECORDS;
	return join(homedir(), '.dsh-summary-panel', 'records.json');
}

/** Favourite / archived marks per question (key = "<sessionKey>:<seq>"). */
export function marksPath(env = process.env) {
	if (typeof env.SUMMARY_BRIDGE_MARKS === 'string' && env.SUMMARY_BRIDGE_MARKS !== '') return env.SUMMARY_BRIDGE_MARKS;
	return join(homedir(), '.dsh-summary-panel', 'questions.json');
}

/** Favourite / archived marks per session. */
export function sessionsPrefsPath(env = process.env) {
	if (typeof env.SUMMARY_BRIDGE_SESSIONS_PREFS === 'string' && env.SUMMARY_BRIDGE_SESSIONS_PREFS !== '') return env.SUMMARY_BRIDGE_SESSIONS_PREFS;
	return join(homedir(), '.dsh-summary-panel', 'sessions.json');
}

export function providersPath() {
	return join(homedir(), '.dsh-summary-panel', 'providers.json');
}

/** Find the log that belongs to one Session id, whichever workspace it lives in. */
export function pathForSession(root, sessionId) {
	if (typeof sessionId !== 'string' || sessionId === '') return undefined;
	const files = findSessionFiles(root);
	return files.find((path) => path.includes('session-' + sessionId)) ?? files.find((path) => path.includes(sessionId));
}

/** The provider/model the session itself runs on, from its last recorded request. */
export function sessionModel(events) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type === 'model/selection') {
			const data = event.data ?? {};
			if (typeof data.provider === 'string' && typeof data.model === 'string') {
				return { provider: data.provider, model: data.model };
			}
		}
		if (event?.type === 'request/header') {
			const config = event?.data?.header?.config;
			if (typeof config?.provider === 'string' && typeof config?.model === 'string') {
				return { provider: config.provider, model: config.model };
			}
		}
	}
	return undefined;
}

function json(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
	});
}

/** Resolve the log a request refers to: explicit file, session id, else newest. */
function resolveLogPath(url, root) {
	const requested = url.searchParams.get('input');
	if (requested !== null && requested !== '') {
		return isAbsolute(requested) ? requested : resolve(requested);
	}
	const bySession = pathForSession(root, url.searchParams.get('session'));
	return bySession ?? findSessionFiles(root)[0];
}

export async function handleQuestions(request, options = {}) {
	const url = new URL(request.url);
	const root = options.root ?? sessionsRoot();

	if (url.searchParams.get('list') === '1') {
		// mtime lets the panel label each candidate without decoding every log.
		const files = findSessionFiles(root)
			.slice(0, 20)
			.map((path) => {
				let mtime = null;
				try {
					mtime = statSync(path).mtime.toISOString();
				} catch {
					// The file may have rotated away.
				}
				return { path, mtime };
			});
		return json({ root, files });
	}

	const path = resolveLogPath(url, root);
	if (path === undefined) return json({ error: 'no-session-log', root }, 404);
	if (!existsSync(path)) return json({ error: 'not-found', path }, 404);

	let events;
	try {
		events = readSessionFile(path);
	} catch (error) {
		return json({ error: 'unreadable', path, message: String((error && error.message) || error) }, 500);
	}

	const questions = extractQuestions(events);
	const own = sessionModel(events);
	// Per-question marks: favourite / archived live here, "already summarised"
	// is derived from the conclude records (never stored twice).
	const sessionKey = sessionIdFromPath(path);
	const markFile = options.marksFile ?? marksPath();
	const marks = readPrefs(markFile);
	const concludedSeqs = new Set();
	for (const record of readRecords(options.recordsFile ?? recordsPath())) {
		const sameSession = record.sessionId === sessionKey || record.source === path || String(record.sessionId ?? '').includes(sessionKey);
		if (!sameSession) continue;
		for (const seq of Array.isArray(record.seqs) ? record.seqs : []) concludedSeqs.add(seq);
	}
	return json({
		source: path,
		sessionModel: own ?? null,
		count: questions.length,
		questions: questions.map((item, index) => {
			// The same turn window `extractQuestions` used, so the detail view can
			// show when the answer landed and what that turn wrote.
			const nextSeq = index + 1 < questions.length ? questions[index + 1].seq : undefined;
			const extras = turnExtras(events, item.seq, nextSeq);
			return {
				no: item.no,
				question: item.question,
				answerChars: item.answerChars,
				answerPreview: item.answer.slice(0, 180),
				images: item.images,
				imageNames: (item.imageList ?? []).map((image) => image.name || image.mediaType || '图片'),
				favorite: marks.favorites[sessionKey + ':' + item.seq] === true,
				archived: marks.archived[sessionKey + ':' + item.seq] === true,
				concluded: concludedSeqs.has(item.seq),
				seq: item.seq,
				time: typeof item.time === 'number' ? item.time : null,
				answeredAt: typeof extras.answeredAt === 'number' ? extras.answeredAt : null,
				// The detail view lists these instead of dumping the answer text.
				headings: answerOutline(item.answer),
				files: extras.files.map((file) => {
					let exists = false;
					let size = null;
					try {
						const info = statSync(file.path);
						exists = info.isFile();
						size = info.size;
					} catch {
						// A path the turn mentioned but the disk no longer has.
					}
					return { path: file.path, chars: file.chars, source: file.source, at: file.at ?? null, exists, size };
				})
			};
		})
	});
}

export async function handleProgress(request, options = {}) {
	const url = new URL(request.url);
	const root = options.root ?? sessionsRoot();
	const path = resolveLogPath(url, root);
	if (path === undefined) return json({ error: 'no-session-log', root }, 404);
	if (!existsSync(path)) return json({ error: 'not-found', path }, 404);
	const parsed = extractSavedEntries(readSessionFile(path));
	// A path that does not exist is prose or a deleted file, not a finished task.
	const verify = url.searchParams.get('verify') !== '0';
	const entries = verify ? parsed.filter((entry) => existsSync(entry.path)) : parsed;
	return json({ source: path, count: entries.length, entries, parsed: parsed.length });
}

/**
 * Providers/models, plus the model the current session runs on.
 *
 * `ctx.llm.listProviders()` yields `{id, name}` records and `listModels` takes
 * the **id** — passing the record through (as 0.4.x did) printed
 * `[object Object](0)` in the UI and listed no models at all.
 */
export async function handleModels(ctx, options = {}) {
	const root = options.root ?? sessionsRoot();
	const providers = typeof ctx.llm?.listProviders === 'function' ? ctx.llm.listProviders() : [];
	const catalog = [];
	for (const provider of providers) {
		const id = typeof provider === 'string' ? provider : provider?.id;
		const label = typeof provider === 'string' ? provider : (provider?.name ?? id);
		if (id === undefined) continue;
		// One slow adapter must not hang the panel: cap each lookup.
		const timed = new Promise((done) => setTimeout(() => done('__timeout__'), 3000));
		try {
			const models = await Promise.race([ctx.llm.listModels(id), timed]);
			if (models === '__timeout__') {
				catalog.push({ provider: id, name: label, models: [], error: 'listModels 超时（3s）' });
				continue;
			}
			catalog.push({
				provider: id,
				name: label,
				models: models.map((entry) => (typeof entry === 'string' ? entry : entry.id ?? entry.model ?? 'unknown'))
			});
		} catch (error) {
			catalog.push({ provider: id, name: label, models: [], error: String((error && error.message) || error) });
		}
	}
	// Panel-added endpoints are not in the registry; they ride along as extra
	// groups so one dropdown covers both.
	const file = options.providersFile ?? providersPath();
	for (const custom of readProviders(file)) {
		if (custom.models.length === 0) continue;
		catalog.push({ provider: custom.id, name: custom.name === '' ? custom.baseURL : custom.name, models: custom.models, custom: true });
	}
	const newest = findSessionFiles(root)[0];
	let own;
	try {
		own = newest === undefined ? undefined : sessionModel(readSessionFile(newest));
	} catch {
		own = undefined;
	}
	const chosen = await resolveModel(ctx, {});
	return json({ catalog, sessionModel: own ?? null, chosen: chosen ?? null, env: { provider: process.env.SUMBRIDGE_PROVIDER ?? null, model: process.env.SUMBRIDGE_MODEL ?? null } });
}

/** Resolve which provider/model to use: explicit > env > first listed. */
async function resolveModel(ctx, explicit) {
	if (explicit?.provider !== undefined && explicit?.model !== undefined) return { provider: explicit.provider, model: explicit.model };
	const envProvider = process.env.SUMBRIDGE_PROVIDER;
	const envModel = process.env.SUMBRIDGE_MODEL;
	if (envProvider !== undefined && envModel !== undefined) return { provider: envProvider, model: envModel };
	const providers = ctx.llm.listProviders();
	if (providers.length === 0) return undefined;
	for (const provider of providers) {
		const id = typeof provider === 'string' ? provider : provider?.id;
		if (id === undefined) continue;
		try {
			const models = await ctx.llm.listModels(id);
			const first = models[0];
			if (first === undefined) continue;
			const model = typeof first === 'string' ? first : first.id ?? first.model;
			if (model !== undefined) return { provider: id, model };
		} catch {
			// Try the next provider.
		}
	}
	return undefined;
}

/**
 * Panel-added providers.
 *
 * GET  → the list, secrets reduced to a tail.
 * POST → `{action:'save'|'delete'}`; a save keeps the stored key when the form
 *        sends an empty one (editing without retyping the secret).
 */
export async function handleProviders(request, options = {}) {
	const file = options.providersFile ?? providersPath();
	const list = readProviders(file);
	if (request.method === 'GET') return json({ providers: publicProviders(list), path: file });
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const action = typeof body?.action === 'string' ? body.action : 'save';
	if (action === 'delete') {
		const id = String(body?.id ?? '');
		const next = list.filter((entry) => entry.id !== id);
		writeProviders(file, next);
		return json({ ok: true, providers: publicProviders(next) });
	}
	if (action !== 'save') return json({ error: 'unknown-action' }, 400);
	const incoming = normalizeProvider(body?.provider ?? {}, body?.provider?.id);
	if (incoming.baseURL === '') return json({ error: 'no-base-url' }, 400);
	if (incoming.models.length === 0) return json({ error: 'no-model' }, 400);
	const existing = list.find((entry) => entry.id === incoming.id);
	if (incoming.apiKey === '' && existing !== undefined) incoming.apiKey = existing.apiKey;
	const next = existing === undefined ? [...list, incoming] : list.map((entry) => (entry.id === incoming.id ? incoming : entry));
	writeProviders(file, next);
	return json({ ok: true, saved: incoming.id, providers: publicProviders(next) });
}

/** Ask one endpoint which model ids it serves (the 刷新 button). */
export async function handleProviderModels(request, options = {}) {
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const file = options.providersFile ?? providersPath();
	const stored = readProviders(file).find((entry) => entry.id === body?.providerId);
	const baseURL = typeof body?.baseURL === 'string' && body.baseURL !== '' ? body.baseURL : stored?.baseURL;
	const apiKey = typeof body?.apiKey === 'string' && body.apiKey !== '' ? body.apiKey : stored?.apiKey;
	if (baseURL === undefined || baseURL === '') return json({ error: 'no-base-url' }, 400);
	try {
		const models = await fetchRemoteModels({ baseURL, apiKey, fetchImpl: options.fetchImpl ?? fetch });
		return json({ models });
	} catch (error) {
		return json({ error: 'fetch-failed', message: String((error && error.message) || error) }, 502);
	}
}

export async function handleSettingsGet() {
	try {
		return json(JSON.parse(readFileSync(settingsPath(), 'utf8')));
	} catch {
		return json({});
	}
}

export async function handleSettingsPost(request) {
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const target = settingsPath();
	const temporary = target + '.tmp-' + process.pid;
	try {
		mkdirSync(join(homedir(), '.dsh-summary-panel'), { recursive: true });
		writeFileSync(temporary, JSON.stringify(body, null, 1), 'utf8');
		renameSync(temporary, target);
		return json({ ok: true, path: target });
	} catch (error) {
		return json({ error: 'write-failed', message: String((error && error.message) || error) }, 500);
	}
}

/**
 * POST body: { ids, mode: 'merge'|'split', dir, session?,
 *              modelMode?: 'session'|'custom', provider?, model? }
 */
export async function handleRun(ctx, request, options = {}) {
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const ids = Array.isArray(body.ids) ? body.ids.filter((value) => Number.isInteger(value)) : [];
	const dir = typeof body.dir === 'string' ? body.dir.trim() : '';
	const mode = body.mode === 'split' ? 'split' : 'merge';
	if (ids.length === 0) return json({ error: 'no-ids' }, 400);
	if (dir === '') return json({ error: 'no-dir' }, 400);
	// One answer may cost a lot: the panel sends the cap it shows in 设置.
	const rawLimit = Number(body.answerLimit);
	const answerLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined;
	const preset = ['default', 'detail', 'brief', 'custom'].includes(body.promptPreset) ? body.promptPreset : 'default';
	const customPrompt = typeof body.customPrompt === 'string' ? body.customPrompt : '';
	const instructions = typeof body.instructions === 'string' ? body.instructions.slice(0, 4000) : '';
	const formats = Array.isArray(body.formats) ? body.formats.filter((value) => value === 'docx' || value === 'pdf') : [];

	const root = options.root ?? sessionsRoot();
	const target = pathForSession(root, body.session);
	const path = target ?? findSessionFiles(root)[0];
	if (path === undefined) return json({ error: 'no-session-log', root }, 404);

	const events = readSessionFile(path);
	// Event seqs of the chosen questions: the stable key for "已整理".
	const pickedSeqs = ids
		.map((no) => extractQuestions(events).find((item) => item.no === no)?.seq)
		.filter((seq) => typeof seq === 'number');
	// A named custom preset ships its whole system prompt from the panel.
	const systemPrompt = typeof body.systemPrompt === 'string' && body.systemPrompt.trim() !== '' ? body.systemPrompt : undefined;
	const wanted = body.modelMode === 'custom' ? { provider: body.provider, model: body.model } : sessionModel(events);
	let picked = (wanted?.provider !== undefined && wanted?.model !== undefined ? wanted : undefined) ?? (await resolveModel(ctx, {}));

	// A panel-added provider is not in DSH's registry: run it through the
	// OpenAI-compatible facade instead of ctx.llm.
	let runner = ctx.llm;
	const custom = picked === undefined ? undefined : readProviders(options.providersFile ?? providersPath()).find((entry) => entry.id === picked.provider);
	if (custom !== undefined) {
		runner = createCustomLlm(custom, options.llmOptions ?? {});
		if (typeof picked.model !== 'string' || picked.model === '') picked = { provider: custom.id, model: custom.models[0] };
	}

	const sessionId = typeof body.session === 'string' && body.session !== '' ? body.session : sessionIdFromPath(path);
	let sessionTitle = '';
	for (const event of events) {
		if (event?.type !== 'session/title') continue;
		const value = event?.data?.title ?? event?.data?.value ?? event?.data?.text;
		if (typeof value === 'string' && value.trim() !== '') sessionTitle = value.trim();
	}
	const recordsFile = options.recordsFile ?? recordsPath();
	const id = 'task-' + String(++taskSeq);
	// History id: must stay unique across Harness restarts, where taskSeq resets.
	const recordId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
	const record = {
		id,
		ids,
		mode,
		dir,
		status: 'running',
		progress: 5,
		message: '已排队',
		model: picked === undefined ? 'raw-export' : picked.provider + '/' + picked.model,
		startedAt: new Date().toISOString(),
		files: []
	};
	tasks.set(id, record);

	// Run detached: the POST returns immediately, the panel polls /tasks.
	runBackgroundTask({
		events,
		ids,
		mode,
		dir,
		source: path,
		llm: picked === undefined ? null : runner,
		provider: picked?.provider,
		model: picked?.model,
		systemPrompt,
		answerLimit,
		preset,
		customPrompt,
		instructions,
		formats,
		vision: body.vision === true,
		attachmentsRoot: process.env.SUMMARY_BRIDGE_ATTACHMENTS ?? undefined,
		onProgress: (progress, message) => {
			record.progress = progress;
			record.message = message;
		}
	})
		.then((result) => {
			if (result.ok === false) {
				record.status = 'failed';
				record.error = result.error;
				record.progress = 100;
				try {
					addRecord(recordsFile, { id: recordId, at: new Date().toISOString(), title: record.title ?? '', sessionId, sessionTitle, ids, seqs: pickedSeqs, mode, dir, model: record.model, files: [], warnings: [], status: 'failed', error: result.error });
				} catch {
					// History write must not mask the failure itself.
				}
				return;
			}
			record.status = 'done';
			record.progress = 100;
			record.message = '已写盘';
			record.files = result.files;
			record.warnings = result.warnings ?? [];
			try {
				addRecord(recordsFile, {
					id: recordId,
					at: new Date().toISOString(),
					title: result.title ?? '',
					sessionId,
					sessionTitle,
					ids,
					seqs: pickedSeqs,
					mode,
					dir,
					model: record.model,
					files: record.files,
					warnings: record.warnings,
					status: 'done'
				});
			} catch {
				// A history write must never fail the run itself.
			}
			record.title = result.title;
			record.degraded = result.degraded === true;
			record.savedAt = new Date().toISOString();
		})
		.catch((error) => {
			record.status = 'failed';
			record.error = String((error && error.message) || error);
			record.progress = 100;
		});

	return json({ id, status: 'running', model: record.model }, 202);
}

/**
 * Undo one record: delete the Markdown files it produced.
 *
 * Only absolute `.md` paths are accepted, and only files that exist; anything
 * else is reported back rather than guessed at.
 */
export async function handleUndo(request) {
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const paths = Array.isArray(body.paths) ? body.paths : [];
	const deleted = [];
	const failed = [];
	for (const raw of paths) {
		if (typeof raw !== 'string' || raw.trim() === '') {
			failed.push({ path: String(raw), reason: 'bad-path' });
			continue;
		}
		const target = isAbsolute(raw) ? raw : resolve(raw);
		if (target.toLowerCase().endsWith('.md') === false) {
			failed.push({ path: target, reason: 'not-markdown' });
			continue;
		}
		try {
			if (existsSync(target) === false) {
				failed.push({ path: target, reason: 'missing' });
				continue;
			}
			unlinkSync(target);
			deleted.push(target);
		} catch (error) {
			failed.push({ path: target, reason: String((error && error.message) || error) });
		}
	}
	return json({ deleted, failed });
}

/**
 * Conclude history.
 *
 * GET  ?archived=1 → include archived rows
 * POST {action:'undo'|'archive'|'unarchive', id}
 */
export async function handleRecords(request, options = {}) {
	const file = options.recordsFile ?? recordsPath();
	if (request.method === 'GET') {
		const url = new URL(request.url);
		return json({ records: publicRecords(readRecords(file), { includeArchived: url.searchParams.get('archived') === '1' }) });
	}
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const id = typeof body?.id === 'string' ? body.id : '';
	if (id === '') return json({ error: 'no-id' }, 400);
	const action = body?.action;
	if (action === 'undo') {
		const result = undoRecord(file, id);
		if (result.ok === false) return json({ error: result.error }, 404);
		return json({ ok: true, removed: result.removed, records: publicRecords(readRecords(file)) });
	}
	if (action === 'archive' || action === 'unarchive') {
		const result = setArchived(file, id, action === 'archive');
		if (result.ok === false) return json({ error: result.error }, 404);
		return json({ ok: true, records: publicRecords(readRecords(file)) });
	}
	return json({ error: 'unknown-action' }, 400);
}

/**
 * Sessions, so the panel can favourite / archive / mark summarised ones.
 *
 * GET  ?filter=hide|all|only
 * POST {action:'favorite'|'archive', id, value:true|false}
 */
export async function handleSessions(request, options = {}) {
	const root = options.root ?? sessionsRoot();
	const prefsFile = options.prefsFile ?? sessionsPrefsPath();
	if (request.method === 'GET') {
		const url = new URL(request.url);
		const filter = ['hide', 'all', 'only'].includes(url.searchParams.get('filter')) ? url.searchParams.get('filter') : 'hide';
		const records = readRecords(options.recordsFile ?? recordsPath());
		return json({ sessions: listSessions({ root, records, prefs: readPrefs(prefsFile), filter }) });
	}
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const id = typeof body?.id === 'string' ? body.id : '';
	if (id === '') return json({ error: 'no-id' }, 400);
	const kind = body?.action === 'favorite' ? 'favorites' : body?.action === 'archive' ? 'archived' : undefined;
	if (kind === undefined) return json({ error: 'unknown-action' }, 400);
	setFlag(prefsFile, kind, id, body?.value === true);
	return json({ ok: true });
}


/**
 * Per-question marks.
 *
 * POST {action:'favorite'|'archive', value:true|false, seq, session?|input?}
 * The key is "<sessionKey>:<seq>", so a mark follows the turn even if the list
 * is renumbered after a new question arrives.
 */
export async function handleMarks(request, options = {}) {
	const file = options.marksFile ?? marksPath();
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'bad-json' }, 400);
	}
	const seq = Number(body?.seq);
	if (!Number.isFinite(seq)) return json({ error: 'no-seq' }, 400);
	const kind = body?.action === 'favorite' ? 'favorites' : body?.action === 'archive' ? 'archived' : undefined;
	if (kind === undefined) return json({ error: 'unknown-action' }, 400);
	const root = options.root ?? sessionsRoot();
	const path =
		(typeof body?.input === 'string' && body.input !== '' ? body.input : undefined) ??
		pathForSession(root, body?.session) ??
		findSessionFiles(root)[0];
	if (path === undefined) return json({ error: 'no-session-log' }, 404);
	const key = sessionIdFromPath(path) + ':' + seq;
	setFlag(file, kind, key, body?.value === true);
	return json({ ok: true, key });
}

export function apply(ctx) {
	let registered = 'ok';
	try {
		ctx.connection.fetch.register({ path: ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: (request) => handleQuestions(request) });
		ctx.connection.fetch.register({ path: ROUTE_PROGRESS, methods: ['GET'], requestBody: 'buffered', fetch: (request) => handleProgress(request) });
		ctx.connection.fetch.register({ path: ROUTE_TASKS, methods: ['GET'], requestBody: 'buffered', fetch: () => json({ tasks: listTasks() }) });
		ctx.connection.fetch.register({ path: ROUTE_MODELS, methods: ['GET'], requestBody: 'buffered', fetch: () => handleModels(ctx) });
		ctx.connection.fetch.register({
			path: ROUTE_SETTINGS,
			methods: ['GET', 'POST'],
			requestBody: 'buffered',
			fetch: (request) => (request.method === 'POST' ? handleSettingsPost(request) : handleSettingsGet())
		});
		ctx.connection.fetch.register({ path: ROUTE_RUN, methods: ['POST'], requestBody: 'buffered', fetch: (request) => handleRun(ctx, request) });
		ctx.connection.fetch.register({ path: ROUTE_UNDO, methods: ['POST'], requestBody: 'buffered', fetch: (request) => handleUndo(request) });
		ctx.connection.fetch.register({
			path: ROUTE_PROVIDERS,
			methods: ['GET', 'POST'],
			requestBody: 'buffered',
			fetch: (request) => handleProviders(request)
		});
		ctx.connection.fetch.register({ path: ROUTE_PROVIDER_MODELS, methods: ['POST'], requestBody: 'buffered', fetch: (request) => handleProviderModels(request) });
		ctx.connection.fetch.register({ path: ROUTE_RECORDS, methods: ['GET', 'POST'], requestBody: 'buffered', fetch: (request) => handleRecords(request) });
		ctx.connection.fetch.register({ path: ROUTE_SESSIONS, methods: ['GET', 'POST'], requestBody: 'buffered', fetch: (request) => handleSessions(request) });
		ctx.connection.fetch.register({ path: ROUTE_MARKS, methods: ['POST'], requestBody: 'buffered', fetch: (request) => handleMarks(request) });
	} catch (error) {
		registered = 'failed: ' + String((error && error.message) || error);
	}
	try {
		// Tests mount apply() too; keep their temp roots out of the real log.
		if (process.env.SUMMARY_BRIDGE_TEST !== '1') {
			appendFileSync(
				join(homedir(), '.dsh-summary-panel.log'),
				`[${new Date().toISOString()}] apply ${registered} routes=${[ROUTE, ROUTE_PROGRESS, ROUTE_TASKS, ROUTE_MODELS, ROUTE_SETTINGS, ROUTE_RUN, ROUTE_PROVIDERS, ROUTE_PROVIDER_MODELS, ROUTE_RECORDS, ROUTE_SESSIONS].join(',')} root=${sessionsRoot()}\n`,
				'utf8'
			);
		}
	} catch {
		// A missing log must never break mounting.
	}
}
