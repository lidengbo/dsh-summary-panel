/**
 * User-added model providers, owned by the panel.
 *
 * DSH's own provider registry is built from the profile's config and only
 * changes after a restart. Adding a model here is a panel-local thing: it
 * stores an OpenAI-compatible endpoint and calls it directly from the host, so
 * the new model shows up in the dropdown and can be used by `/run` immediately.
 *
 * The file is plain JSON under the harness home. The API key is stored as typed
 * — masking happens only on the way out to the browser.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

const STYLE = 'chat';

/** Trim, drop empties, and give the record a stable id. */
export function normalizeProvider(raw, fallbackId) {
	const source = raw === null || typeof raw !== 'object' ? {} : raw;
	const id = typeof source.id === 'string' && source.id.trim() !== '' ? source.id.trim() : (fallbackId ?? 'custom-' + Date.now().toString(36));
	const models = Array.isArray(source.models)
		? source.models.map((model) => String(model).trim()).filter((model) => model !== '')
		: typeof source.model === 'string' && source.model.trim() !== ''
			? [source.model.trim()]
			: [];
	return {
		id,
		name: typeof source.name === 'string' && source.name.trim() !== '' ? source.name.trim() : '',
		baseURL: typeof source.baseURL === 'string' ? source.baseURL.trim().replace(/\/+$/u, '') : '',
		apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
		models,
		style: STYLE
	};
}

/** Read the provider list; a missing or broken file is an empty list. */
export function readProviders(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8'));
		const list = Array.isArray(parsed?.providers) ? parsed.providers : [];
		return list.map((entry) => normalizeProvider(entry)).filter((entry) => entry.baseURL !== '');
	} catch {
		return [];
	}
}

/** Replace the provider list atomically. */
export function writeProviders(file, providers) {
	const list = (Array.isArray(providers) ? providers : []).map((entry) => normalizeProvider(entry)).filter((entry) => entry.baseURL !== '');
	const target = file;
	mkdirSync(dirname(target), { recursive: true });
	const temporary = target + '.tmp-' + process.pid;
	writeFileSync(temporary, JSON.stringify({ version: 1, providers: list }, null, 1), 'utf8');
	renameSync(temporary, target);
	return list;
}

/** Only the tail of a key ever reaches the browser. */
export function maskKey(key) {
	if (typeof key !== 'string' || key === '') return '';
	return key.length <= 4 ? '****' : '****' + key.slice(-4);
}

/** The shape `/providers` returns: everything but the secret. */
export function publicProviders(providers) {
	return (Array.isArray(providers) ? providers : []).map((entry) => ({
		id: entry.id,
		name: entry.name === '' ? entry.baseURL : entry.name,
		baseURL: entry.baseURL,
		models: entry.models,
		hasKey: entry.apiKey !== '',
		keyTail: maskKey(entry.apiKey)
	}));
}
