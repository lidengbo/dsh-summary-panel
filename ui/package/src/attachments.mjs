/**
 * Attachments → image content chunks.
 *
 * A session event stores images by reference (`attachmentId: sha256:…`), and the
 * bytes live in the harness attachment store. For a vision model to look at the
 * picture, the panel has to read those bytes back and hand the model a content
 * chunk it understands.
 *
 * Chunk shape follows the harness' own content model: `{type:'image', imageUrl}`
 * where `imageUrl` is a data URL. Adapters remap that field per provider
 * (Mistral: `image_url`), so one shape serves every wire format.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** Where DSH keeps attachment objects; overridable for tests. */
export function attachmentsRoot(env = process.env) {
	if (typeof env.SUMMARY_BRIDGE_ATTACHMENTS === 'string' && env.SUMMARY_BRIDGE_ATTACHMENTS !== '') return env.SUMMARY_BRIDGE_ATTACHMENTS;
	const appData = env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
	return join(appData, 'dsh-desktop', 'harness', 'attachments', 'v1', 'objects');
}

/** `sha256:<hex>` (or a bare hex id) → absolute object path, or undefined. */
export function attachmentPath(attachmentId, root = attachmentsRoot()) {
	const match = /^(?:sha256:)?([0-9a-f]{8,})$/iu.exec(String(attachmentId ?? '').trim());
	if (match === null) return undefined;
	const hex = match[1].toLowerCase();
	return join(root, hex.slice(0, 2), hex);
}

/**
 * Read one attachment as a data URL.
 *
 * @returns {{ok:true, dataUrl:string, bytes:number} | {ok:false, error:string}}
 */
export function attachmentDataUrl(attachmentId, options = {}) {
	const root = options.root ?? attachmentsRoot(options.env ?? process.env);
	const path = attachmentPath(attachmentId, root);
	if (path === undefined) return { ok: false, error: '附件 id 无效' };
	if (!existsSync(path)) return { ok: false, error: '附件不存在：' + path };
	const limit = options.maxBytes ?? 4 * 1024 * 1024;
	let size = 0;
	try {
		size = statSync(path).size;
	} catch {
		return { ok: false, error: '附件不可读' };
	}
	if (size > limit) return { ok: false, error: '附件过大（' + Math.round(size / 1024) + ' KB）' };
	try {
		const base64 = readFileSync(path).toString('base64');
		const mediaType = typeof options.mediaType === 'string' && options.mediaType !== '' ? options.mediaType : 'image/png';
		return { ok: true, dataUrl: 'data:' + mediaType + ';base64,' + base64, bytes: size };
	} catch (error) {
		return { ok: false, error: String((error && error.message) || error) };
	}
}

/**
 * Turn a question's attachments into image chunks.
 *
 * @returns {{chunks:object[], skipped:string[]}}
 */
export function imageChunks(imageList, options = {}) {
	const maxImages = options.maxImages ?? 2;
	const chunks = [];
	const skipped = [];
	const list = Array.isArray(imageList) ? imageList : [];
	for (const image of list.slice(0, maxImages)) {
		const read = attachmentDataUrl(image.attachmentId, options);
		if (read.ok === false) {
			skipped.push((image.name || image.attachmentId || '图片') + '：' + read.error);
			continue;
		}
		chunks.push({ type: 'image', imageUrl: read.dataUrl });
	}
	if (list.length > maxImages) skipped.push('只送前 ' + maxImages + ' 张（共 ' + list.length + ' 张）');
	return { chunks, skipped };
}
