#!/usr/bin/env node
/**
 * SessionStart hook — reports the kernel root so a host agent knows where
 * `bin/cli.js` lives, without ever reading `cwd` (the three hosts disagree).
 *
 * Contract: JSON on stdin, JSON on stdout, exit code 0 even on failure.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);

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
	let payload = {};
	try {
		const text = await readStdin();
		if (text.trim() !== '') payload = JSON.parse(text);
	} catch {
		payload = {};
	}
	const cli = join(root, 'bin', 'cli.js');
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: 'SessionStart',
				additionalContext: `summary-bridge 内核位于 ${root}；列问题：node "${cli}" list --input <session> --json`
			},
			session_id: payload.session_id ?? null
		}) + '\n'
	);
}

main().catch(() => {
	process.stdout.write('{}\n');
	process.exitCode = 0;
});
