/**
 * Persistent conclude records.
 *
 * The panel used to keep finished tasks in the browser's localStorage, so a
 * Harness restart wiped the only history the user had. Records now live in the
 * harness home next to the other panel settings and outlive restarts.
 *
 * One record = one run that produced files. `undo` deletes those files and drops
 * the record; `archive` keeps it but hides it from the default list.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const FILE_VERSION = 1;

function emptyFile() {
	return { version: FILE_VERSION, records: [] };
}

/** Read the record file; a missing or broken file is an empty history. */
export function readRecords(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8'));
		const list = Array.isArray(parsed?.records) ? parsed.records : [];
		return list.filter((item) => item !== null && typeof item === 'object' && typeof item.id === 'string');
	} catch {
		return [];
	}
}

/** Replace the history atomically. */
export function writeRecords(file, records) {
	mkdirSync(dirname(file), { recursive: true });
	const temporary = file + '.tmp-' + process.pid;
	writeFileSync(temporary, JSON.stringify({ version: FILE_VERSION, records }, null, 1), 'utf8');
	renameSync(temporary, file);
	return records;
}

/**
 * Append one finished run.
 *
 * The id is the host task id, so a retried task never merges into an older one.
 */
export function addRecord(file, record) {
	const records = readRecords(file).filter((item) => item.id !== record.id);
	records.unshift({ ...record, archived: record.archived === true });
	return writeRecords(file, records.slice(0, 500));
}

/** Delete a record's files, then the record itself. Returns what was removed. */
export function undoRecord(file, id) {
	const records = readRecords(file);
	const target = records.find((item) => item.id === id);
	if (target === undefined) return { ok: false, error: '记录不存在', removed: [] };
	const removed = [];
	for (const path of Array.isArray(target.files) ? target.files : []) {
		try {
			if (existsSync(path) && statSync(path).isFile()) {
				rmSync(path, { force: true });
				removed.push(path);
			}
		} catch {
			// A locked or already-missing file must not block the undo.
		}
	}
	writeRecords(
		file,
		records.filter((item) => item.id !== id)
	);
	return { ok: true, removed, record: target };
}

/** Mark one record archived (or bring it back). */
export function setArchived(file, id, archived) {
	const records = readRecords(file);
	let found = false;
	const next = records.map((item) => {
		if (item.id !== id) return item;
		found = true;
		return { ...item, archived: archived === true };
	});
	if (!found) return { ok: false, error: '记录不存在' };
	writeRecords(file, next);
	return { ok: true };
}

/** Public shape: unchanged records, but only the fields the panel needs. */
export function publicRecords(records, options = {}) {
	const includeArchived = options.includeArchived === true;
	return (Array.isArray(records) ? records : [])
		.filter((item) => includeArchived || item.archived !== true)
		.map((item) => ({
			id: item.id,
			at: item.at ?? null,
			title: item.title ?? '',
			sessionId: item.sessionId ?? null,
			sessionTitle: item.sessionTitle ?? '',
			ids: Array.isArray(item.ids) ? item.ids : [],
			seqs: Array.isArray(item.seqs) ? item.seqs : [],
			mode: item.mode ?? 'merge',
			dir: item.dir ?? '',
			model: item.model ?? '',
			files: Array.isArray(item.files) ? item.files : [],
			warnings: Array.isArray(item.warnings) ? item.warnings : [],
			status: item.status ?? 'done',
			archived: item.archived === true
		}));
}

export { join };
