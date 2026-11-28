/**
 * Session log reader — host-agnostic.
 *
 * Supported inputs:
 *   - plain JSONL (one event per line)
 *   - `.jsonl.zstd` written by DSH, which is a CONCATENATION of independent
 *     zstd frames (one per appended batch). `zstdDecompressSync` only decodes
 *     the first frame, so the buffer is split on the frame magic and decoded
 *     frame by frame.
 *
 * No host SDK is imported here: only `node:` builtins.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const zlib = require('node:zlib');

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function parseLines(text) {
	const events = [];
	for (const line of text.split(/\r?\n/)) {
		if (line.trim() === '') continue;
		try {
			events.push(JSON.parse(line));
		} catch {
			// A truncated tail is normal while a session is being written.
		}
	}
	return events;
}

function decodeZstdFrames(buffer) {
	if (typeof zlib.zstdDecompressSync !== 'function') {
		throw new Error(
			'node:zlib.zstdDecompressSync is unavailable on this Node build; upgrade to Node 22.15+/23.8+ or pass an already-decompressed .jsonl'
		);
	}
	const starts = [];
	for (let index = 0; index <= buffer.length - 4; index += 1) {
		if (
			buffer[index] === ZSTD_MAGIC[0] &&
			buffer[index + 1] === ZSTD_MAGIC[1] &&
			buffer[index + 2] === ZSTD_MAGIC[2] &&
			buffer[index + 3] === ZSTD_MAGIC[3]
		) {
			starts.push(index);
		}
	}
	const chunks = [];
	for (let index = 0; index < starts.length; index += 1) {
		const start = starts[index];
		const end = index + 1 < starts.length ? starts[index + 1] : buffer.length;
		try {
			chunks.push(zlib.zstdDecompressSync(buffer.subarray(start, end)).toString('utf8'));
		} catch {
			// A partial trailing frame is expected on a live session.
		}
	}
	return chunks.join('');
}

/** Read and parse one session log file. */
export function readSessionFile(path) {
	const buffer = readFileSync(path);
	if (path.endsWith('.zstd') || (buffer.length > 3 && buffer.subarray(0, 4).equals(ZSTD_MAGIC))) {
		return parseLines(decodeZstdFrames(buffer));
	}
	return parseLines(buffer.toString('utf8'));
}

/** Collect every session log under a directory, newest first. */
export function findSessionFiles(root) {
	const found = [];
	const walk = (directory) => {
		let entries;
		try {
			entries = readdirSync(directory, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zstd')) found.push(path);
		}
	};
	walk(root);
	found.sort((left, right) => {
		try {
			return statSync(right).mtimeMs - statSync(left).mtimeMs;
		} catch {
			return 0;
		}
	});
	return found;
}
