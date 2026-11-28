#!/usr/bin/env node
/**
 * Acceptance checks for the kernel (spec §4.1, §4.2, §4.6).
 *
 * Deliberately dependency-free: the frontmatter used by these skills is flat
 * `key: value` plus one indented `metadata:` block, so a strict line parser is
 * enough and keeps the package at zero runtime dependencies.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];
const notes = [];

function fail(message) {
	problems.push(message);
}

function parseFrontmatter(text) {
	if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return { data: null, body: text };
	const lines = text.split(/\r?\n/);
	const end = lines.indexOf('---', 1);
	if (end === -1) return { data: null, body: text };
	const data = {};
	let currentKey = null;
	for (const line of lines.slice(1, end)) {
		if (line.trim() === '') continue;
		if (/^\s+/.test(line) && currentKey !== null) {
			const nested = line.trim();
			const colon = nested.indexOf(':');
			if (colon !== -1) {
				if (typeof data[currentKey] !== 'object' || data[currentKey] === null) data[currentKey] = {};
				data[currentKey][nested.slice(0, colon).trim()] = nested.slice(colon + 1).trim();
			}
			continue;
		}
		const colon = line.indexOf(':');
		if (colon === -1) continue;
		const key = line.slice(0, colon).trim();
		const value = line.slice(colon + 1).trim();
		data[key] = value;
		currentKey = key;
	}
	return { data, body: lines.slice(end + 1).join('\n') };
}

// ---- skills ---------------------------------------------------------------
const skillsDir = join(root, 'skills');
if (!existsSync(skillsDir)) fail('缺少 skills/ 目录');
else {
	for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const file = join(skillsDir, entry.name, 'SKILL.md');
		if (!existsSync(file)) {
			fail(`skills/${entry.name} 缺少 SKILL.md`);
			continue;
		}
		const { data } = parseFrontmatter(readFileSync(file, 'utf8'));
		if (data === null) {
			fail(`skills/${entry.name}/SKILL.md 没有可解析的 frontmatter`);
			continue;
		}
		if (data.name === undefined) fail(`skills/${entry.name}: 缺 name`);
		else {
			if (data.name !== entry.name) fail(`skills/${entry.name}: name "${data.name}" 与目录名不一致`);
			if (data.name.length > 64) fail(`skills/${entry.name}: name 超过 64 字符`);
			if (!/^[a-z0-9-]+$/u.test(data.name)) fail(`skills/${entry.name}: name 只能含 a-z 0-9 -`);
			if (data.name.startsWith('-') || data.name.endsWith('-')) fail(`skills/${entry.name}: name 不能以 - 开头或结尾`);
			if (data.name.includes('--')) fail(`skills/${entry.name}: name 不能含连续 --`);
		}
		if (data.description === undefined || data.description === '') fail(`skills/${entry.name}: 缺 description`);
		else if (data.description.length > 1024) fail(`skills/${entry.name}: description 超过 1024 字符`);
		if (data.compatibility !== undefined && data.compatibility.length > 500) {
			fail(`skills/${entry.name}: compatibility 超过 500 字符`);
		}
		notes.push(`skill ${entry.name}: name/description 合法`);
	}
}

// ---- package.json ---------------------------------------------------------
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (typeof manifest.name !== 'string' || manifest.name === '') fail('package.json: 缺 name');
if (!/^\d+\.\d+\.\d+$/u.test(String(manifest.version))) fail('package.json: version 必须是完整 SemVer');
if (manifest.dsh?.bundle?.patch === undefined) fail('package.json: 缺 dsh.bundle.patch');
if (manifest.dependencies !== undefined && Object.keys(manifest.dependencies).length > 0) {
	fail('package.json: 运行时应零依赖，dependencies 必须为空');
}
if (manifest.engines?.dsh === undefined) notes.push('未声明 engines.dsh（按规范回退 peerDependencies，需在 README 记录）');

// ---- cordis.patch.yml -----------------------------------------------------
const patch = join(root, 'cordis.patch.yml');
if (!existsSync(patch)) fail('缺 cordis.patch.yml');
else {
	const text = readFileSync(patch, 'utf8');
	if (!/-\s*insert:/u.test(text)) fail('cordis.patch.yml 缺少 insert 行');
	if (!text.includes(manifest.name)) fail('cordis.patch.yml 的 name 与包名不一致');
}

// ---- hooks ----------------------------------------------------------------
const hooksFile = join(root, 'hooks', 'hooks.json');
if (!existsSync(hooksFile)) fail('缺 hooks/hooks.json');
else {
	const hooks = JSON.parse(readFileSync(hooksFile, 'utf8'));
	for (const name of Object.keys(hooks.hooks ?? {})) {
		if (!['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'].includes(name)) {
			fail(`hooks.json: 未知事件 ${name}`);
		}
	}
	for (const script of ['session-start.js', 'stop.js']) {
		if (!existsSync(join(root, 'hooks', script))) fail(`缺 hooks/${script}`);
	}
}

// ---- report ---------------------------------------------------------------
for (const note of notes) console.log('OK   ' + note);
if (problems.length === 0) {
	console.log('\n全部检查通过');
	process.exitCode = 0;
} else {
	for (const problem of problems) console.log('FAIL ' + problem);
	console.log(`\n${problems.length} 项未通过`);
	process.exitCode = 1;
}
void statSync;
void basename;
