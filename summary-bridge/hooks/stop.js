#!/usr/bin/env node
/**
 * Stop hook — a no-op by design.
 *
 * It exists so the hook surface matches the manifest and so a future release has
 * one place to record "the turn ended". It must never block, never write files
 * and never throw: any failure degrades to an empty JSON object.
 */
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);

function readStdin() {
	return new Promise((resolve) => {
		let buffer = '';
		if (process.stdin.isTTY) {
			resolve('');
			return;
		}
		process.stdin.setEncoding('utf8');
		process.stdin.on('data', (chunk) => {
			buffer += chunk;
			if (buffer.length > 65536) buffer = buffer.slice(0, 65536);
		});
		process.stdin.on('end', () => resolve(buffer));
		process.stdin.on('error', () => resolve(buffer));
		setTimeout(() => resolve(buffer), 2000).unref?.();
	});
}

async function main() {
	try {
		await readStdin();
	} catch {
		// Ignored: stdin is advisory.
	}
	process.stdout.write(JSON.stringify({ hook: 'summary-bridge/stop', at: here }) + '\n');
}

main().catch(() => {
	process.stdout.write('{}\n');
	process.exitCode = 0;
});
