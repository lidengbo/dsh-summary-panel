#!/usr/bin/env node
/**
 * One command for the whole suite.
 *
 *   node tools/verify.mjs
 *
 * Runs, in order: shared-module drift check, kernel manifest check, kernel
 * tests, client-bundle tests. Exits non-zero on the first failure.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const node = process.execPath;

const steps = [
	['共享模块漂移检查', join(root, 'tools', 'sync-kernel.mjs'), ['--check'], root],
	['内核清单检查', join(root, 'summary-bridge', 'tools', 'check.mjs'), [], join(root, 'summary-bridge')],
	['内核测试', join(root, 'summary-bridge', 'tools', 'test.mjs'), [], join(root, 'summary-bridge')],
	['客户端包测试', join(root, 'ui', 'tools', 'test-client.mjs'), [], join(root, 'ui')],
	['渲染冒烟测试', join(root, 'ui', 'tools', 'test-render.mjs'), [], join(root, 'ui')],
	['详情渲染测试', join(root, 'ui', 'tools', 'test-detail.mjs'), [], join(root, 'ui')],
	['路由级集成测试', join(root, 'ui', 'tools', 'test-routes.mjs'), [], join(root, 'ui')]
];

for (const [label, script, args, cwd] of steps) {
	process.stdout.write(`\n== ${label} ==\n`);
	try {
		execFileSync(node, [script, ...args], { cwd, stdio: 'inherit' });
	} catch {
		console.error(`\nFAILED: ${label}`);
		process.exit(1);
	}
}
console.log('\n全部通过');
