/**
 * Session index for the panel's session list.
 *
 * The panel used to only ever look at "the current session". Reading every log
 * lets the user favourite a conversation, archive it, and see which ones already
 * produced notes — the three things the list could not answer before.
 *
 * Preferences live in the harness home (`sessions.json`); the "already
 * summarised" flag is derived from the conclude records, never stored twice.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { findSessionFiles, readSessionFile } from './session-log.mjs';

const FILE_VERSION = 1;

export function readPrefs(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8'));
		const favorites = parsed?.favorites !== null && typeof parsed?.favorites === 'object' ? parsed.favorites : {};
		const archived = parsed?.archived !== null && typeof parsed?.archived === 'object' ? parsed.archived : {};
		return { favorites, archived };
	} catch {
		return { favorites: {}, archived: {} };
	}
}

export function writePrefs(file, prefs) {
	mkdirSync(dirname(file), { recursive: true });
	const temporary = file + '.tmp-' + process.pid;
	writeFileSync(temporary, JSON.stringify({ version: FILE_VERSION, favorites: prefs.favorites ?? {}, archived: prefs.archived ?? {} }, null, 1), 'utf8');
	renameSync(temporary, file);
	return prefs;
}

/** Set one flag for one session. */
export function setFlag(file, kind, sessionId, value) {
	if (kind !== 'favorites' && kind !== 'archived') return { ok: false, error: 'unknown-kind' };
	const prefs = readPrefs(file);
	const table = { ...(prefs[kind] ?? {}) };
	if (value === true) table[sessionId] = true;
	else delete table[sessionId];
	writePrefs(file, { ...prefs, [kind]: table });
	return { ok: true };
}

/** `session <uuid>` id out of a log path. */
export function sessionIdFromPath(path) {
	const match = /session-([0-9a-f-]{16,})/iu.exec(String(path));
	return match === null ? String(path) : match[1];
}

/** Best available title: the session's own title event, else the first question. */
function titleFrom(events, fallback) {
	let title = '';
	let firstQuestion = '';
	for (const event of events) {
		if (event?.type === 'session/title') {
			const data = event.data ?? {};
			const value = data.title ?? data.value ?? data.text ?? data.name;
			if (typeof value === 'string' && value.trim() !== '') title = value.trim();
		}
		if (firstQuestion === '' && event?.type === 'user/message' && event?.data?.source?.kind === undefined) {
			const content = event?.data?.content;
			if (Array.isArray(content)) {
				const text = content.filter((part) => part?.type === 'text').map((part) => part.text).join(' ').replace(/\s+/gu, ' ').trim();
				if (text !== '') firstQuestion = text.slice(0, 60);
			}
		}
	}
	if (title !== '') return title;
	if (firstQuestion !== '') return firstQuestion;
	return fallback;
}

/**
 * The list, newest first.
 *
 * @param {{root:string, records:object[], prefs:{favorites:object, archived:object}, filter?:'hide'|'all'|'only'}} options
 */
export function listSessions(options) {
	const { root, records = [], prefs = { favorites: {}, archived: {} }, filter = 'hide' } = options;
	const concluded = new Set();
	for (const record of records) {
		if (typeof record?.sessionId === 'string') concluded.add(record.sessionId);
		if (typeof record?.source === 'string') concluded.add(sessionIdFromPath(record.source));
	}
	const list = [];
	for (const path of findSessionFiles(root).slice(0, 60)) {
		const id = sessionIdFromPath(path);
		let mtime = null;
		try {
			mtime = statSync(path).mtime.toISOString();
		} catch {
			// A rotated log still deserves a row.
		}
		let title = id.slice(0, 8);
		let events = [];
		try {
			events = readSessionFile(path);
			title = titleFrom(events, title);
		} catch {
			// Unreadable log: keep the id as the label.
		}
		list.push({
			id,
			path,
			title,
			mtime,
			concluded: concluded.has(id),
			favorite: prefs.favorites?.[id] === true,
			archived: prefs.archived?.[id] === true
		});
	}
	// Favourites float to the top; archived rows follow the selected filter.
	const filtered = list.filter((row) => (filter === 'only' ? row.archived : filter === 'all' ? true : row.archived === false));
	return filtered.sort((left, right) => {
		if (left.favorite !== right.favorite) return left.favorite ? -1 : 1;
		return String(right.mtime ?? '').localeCompare(String(left.mtime ?? ''));
	});
}
