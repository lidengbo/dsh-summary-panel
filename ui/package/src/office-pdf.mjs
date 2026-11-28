/**
 * DOCX → PDF through the LibreOffice kit that ships with DSH Desktop.
 *
 * The kit is a Node CLI (`resources/office-cli.mjs`) driving a bundled
 * LibreOffice; it takes `convert --input X --output Y`. Nothing is installed
 * here — if the kit is missing (web build, older desktop), the caller reports
 * "PDF 不可用" instead of writing an empty file.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** Absolute path of the kit CLI, or undefined when this build has none. */
export function findOfficeCli(env = process.env, resourcesPath = process.resourcesPath, execPath = process.execPath) {
	const candidates = [
		env.SUMMARY_BRIDGE_OFFICE_CLI,
		typeof resourcesPath === 'string' ? join(resourcesPath, 'office-cli.mjs') : undefined,
		typeof execPath === 'string' ? join(dirname(execPath), 'resources', 'office-cli.mjs') : undefined,
		typeof execPath === 'string' ? join(dirname(execPath), '..', 'resources', 'office-cli.mjs') : undefined
	];
	for (const candidate of candidates) {
		if (typeof candidate === 'string' && candidate !== '' && existsSync(candidate)) return candidate;
	}
	return undefined;
}

/**
 * Convert one file; returns `{ ok:true, path }` or `{ ok:false, error }`.
 *
 * Electron's binary needs `ELECTRON_RUN_AS_NODE=1` to behave like plain Node,
 * which is how the CLI is meant to be invoked.
 */
export function convertToPdf(input, output, options = {}) {
	const cli = options.cli ?? findOfficeCli(options.env ?? process.env, options.resourcesPath, options.execPath);
	if (cli === undefined) return { ok: false, error: '没有找到 office-cli.mjs（这台机器没有 LibreOffice 套件）' };
	if (existsSync(input) === false) return { ok: false, error: '源文件不存在：' + input };
	const env = { ...(options.env ?? process.env) };
	if (options.electron === true || (process.versions !== undefined && process.versions.electron !== undefined)) env.ELECTRON_RUN_AS_NODE = '1';
	const run = (options.spawn ?? spawnSync)(options.nodePath ?? process.execPath, [cli, 'convert', '--input', input, '--output', output], {
		env,
		encoding: 'utf8',
		timeout: options.timeout ?? 120000,
		windowsHide: true
	});
	const stderr = typeof run?.stderr === 'string' ? run.stderr.trim() : '';
	if (run?.error !== undefined && run.error !== null) return { ok: false, error: String(run.error.message ?? run.error) };
	if (run?.status !== 0) return { ok: false, error: 'LibreOffice 转换失败（退出码 ' + run?.status + '）' + (stderr === '' ? '' : '：' + stderr.slice(0, 300)) };
	if (existsSync(output) === false) return { ok: false, error: '转换没有产出文件' };
	return { ok: true, path: output };
}
