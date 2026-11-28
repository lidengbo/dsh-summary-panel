#!/usr/bin/env node
/**
 * Sync the shared reader modules from the kernel into the UI package.
 *
 * The UI package must stay installable on its own, so it carries a copy of the
 * parser. Copies drift: the goal-block filter was fixed in the kernel and not in
 * the UI, and the panel then counted one phantom question. This script is the
 * single source of truth for that copy, and `--check` makes drift a test
 * failure instead of a silent difference.
 *
 *   node tools/sync-kernel.mjs          # copy kernel -> ui
 *   node tools/sync-kernel.mjs --check  # exit 1 when the copies differ
 */
import { copyFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const kernelSrc = join(root, 'summary-bridge', 'src');
const uiSrc = join(root, 'ui', 'package', 'src');

/** Modules the panel actually uses. `render.mjs` stays kernel-only. */
const SHARED = ['session-log.mjs', 'questions.mjs', 'render.mjs'];

const checkOnly = process.argv.includes('--check');

mkdirSync(uiSrc, { recursive: true });

let drift = 0;
for (const name of SHARED) {
	const from = join(kernelSrc, name);
	const to = join(uiSrc, name);
	if (!existsSync(from)) {
		console.error('missing in kernel: ' + from);
		process.exitCode = 1;
		continue;
	}
	const source = readFileSync(from);
	const target = existsSync(to) ? readFileSync(to) : null;
	if (target !== null && source.equals(target)) {
		console.log('same   ' + name);
		continue;
	}
	if (checkOnly) {
		console.error('drift  ' + name + ' (run: node tools/sync-kernel.mjs)');
		drift += 1;
		continue;
	}
	copyFileSync(from, to);
	console.log('copied ' + name);
}

if (checkOnly && drift > 0) process.exitCode = 1;
