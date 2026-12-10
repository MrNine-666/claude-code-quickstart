import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {BundlePayload, BundleSection} from '../../src/core/config-transfer.js';
import {createTempHome} from '../helpers/temp-home.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-rules-transfer-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});
const rules = {tool: 'agy', category: 'rules'} as const;
function seed(relative: string, content: string): string {
	const path = join(home.path, '.gemini', ...relative.split('/'));
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, content);
	return path;
}
const read = (relative: string) => readFileSync(join(home.path, '.gemini', ...relative.split('/')), 'utf8');
function payload(sections: readonly BundleSection[]): BundlePayload {
	return {
		createdAt: '2026-12-10T00:00:00Z',
		createdBy: {name: 'ccq', version: 'test', platform: 'test'},
		containsCredentials: false,
		sections
	};
}

test('系统设置服务导出多文件共享规则，预览零写、跳过保留本机、合并离线恢复', async () => {
	const {createConfigTransferService} = await import('../../src/services/config-transfer-service.js');
	seed('AGENTS.md', 'ROOT');
	seed('config/AGENTS.md', 'CONFIG');
	seed('config/rules/legacy.md', '---\ntrigger: alwaysOn\n---\nINVALID-KEPT');
	seed('config/rules/nested/deep.md', 'NESTED-NOT-EXPORTED');
	seed('config/rules/notes.txt', 'TXT-NOT-EXPORTED');
	seed('config/mcp_config.json', '{"mcpServers":{}}');
	const service = createConfigTransferService();
	const backup = join(home.path, 'rules.ccq-backup');
	expect((await service.prepareExport({categories: [rules]})).ok).toBe(true);
	expect((await service.writeExport({targetPath: backup, categories: [rules], password: '', encrypt: false})).ok).toBe(true);
	const bundle = readFileSync(backup, 'utf8');
	for (const excluded of ['NESTED-NOT-EXPORTED', 'TXT-NOT-EXPORTED', 'mcpServers'].map(text => Buffer.from(text).toString('base64')))
		expect(bundle).not.toContain(excluded.slice(0, 12));
	seed('AGENTS.md', 'LOCAL-ROOT');
	seed('config/rules/local.md', '---\ntrigger: manual\n---\nLOCAL');
	const preview = await service.loadImport({bundlePath: backup, password: ''});
	expect(preview.ok).toBe(true);
	if (!preview.ok) return;
	expect(read('AGENTS.md')).toBe('LOCAL-ROOT');
	const skipped = await service.applyImport([{...rules, action: 'skip'}]);
	expect(skipped.ok).toBe(true);
	expect(read('AGENTS.md')).toBe('LOCAL-ROOT');
	expect((await service.loadImport({bundlePath: backup, password: ''})).ok).toBe(true);
	const merged = await service.applyImport([{...rules, action: 'merge'}]);
	expect(merged.ok).toBe(true);
	if (merged.ok) expect(merged.data.status).toBe('complete');
	expect(read('AGENTS.md')).toBe('ROOT');
	expect(read('config/AGENTS.md')).toBe('CONFIG');
	expect(read('config/rules/legacy.md')).toBe('---\ntrigger: alwaysOn\n---\nINVALID-KEPT');
	expect(read('config/rules/local.md')).toContain('LOCAL');
});

test('覆盖只删除受管 standalone 与直接模块规则，保留嵌套、非规则文件与其他 Agent 规则', async () => {
	const {planConfigTransferImport, applyConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	seed('GEMINI.md', 'REMOVE');
	seed('config/rules/old.md', '---\ntrigger: always_on\n---\nREMOVE');
	seed('config/rules/nested/deep.md', 'KEEP');
	seed('config/rules/notes.txt', 'KEEP');
	const claude = join(home.path, '.claude/CLAUDE.md');
	mkdirSync(dirname(claude), {recursive: true});
	writeFileSync(claude, 'CLAUDE-KEEP');
	const incoming = payload([
		{
			tool: 'agy',
			category: 'rules',
			data: {
				entries: [
					{
						kind: 'file',
						root: 'gemini',
						path: 'config/rules/new.md',
						contentBase64: Buffer.from('---\ntrigger: manual\n---\n').toString('base64'),
						mode: 0o644
					}
				]
			}
		}
	]);
	const plan = await planConfigTransferImport(incoming);
	expect(plan.ok).toBe(true);
	if (!plan.ok) return;
	expect([...(plan.data.items[0]?.replace?.identities.removed ?? [])].sort()).toEqual(['GEMINI.md', 'config/rules/old.md']);
	const applied = await applyConfigTransferImport(incoming, plan.data, [{...rules, action: 'replace'}]);
	expect(applied.ok).toBe(true);
	if (applied.ok) expect(applied.data.status).toBe('complete');
	expect(existsSync(join(home.path, '.gemini/GEMINI.md'))).toBe(false);
	expect(existsSync(join(home.path, '.gemini/config/rules/old.md'))).toBe(false);
	expect(read('config/rules/new.md')).toContain('manual');
	expect(read('config/rules/nested/deep.md')).toBe('KEEP');
	expect(read('config/rules/notes.txt')).toBe('KEEP');
	expect(readFileSync(claude, 'utf8')).toBe('CLAUDE-KEEP');
});

test('导出跳过链接规则并如实提示，不把外部目标打包', async () => {
	const {planConfigTransferExport} = await import('../../src/core/config-transfer-plan.js');
	seed('AGENTS.md', 'ROOT');
	const external = join(home.path, 'external');
	mkdirSync(join(external, 'rules'), {recursive: true});
	writeFileSync(join(external, 'AGENTS.md'), 'EXTERNAL-SECRET');
	symlinkSync(external, join(home.path, '.gemini/config'), process.platform === 'win32' ? 'junction' : 'dir');
	const exported = await planConfigTransferExport({categories: [rules], includeCredentials: false});
	expect(exported.ok).toBe(true);
	if (!exported.ok) return;
	const section = exported.data.sections[0]?.data as {entries: {path: string}[]} | undefined;
	expect(section?.entries.map(entry => entry.path)).toEqual(['AGENTS.md']);
	expect(exported.data.summaries[0]?.warnings.join('\n')).toContain('config/AGENTS.md');
	expect(JSON.stringify(exported.data)).not.toContain(Buffer.from('EXTERNAL-SECRET').toString('base64'));
});

test('包外路径与链接目录阻断规则导入；旧包没有 agy 规则分类时不产生动作', async () => {
	const {planConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const entry = (path: string) => ({kind: 'file', root: 'gemini', path, contentBase64: Buffer.from('X').toString('base64'), mode: 0o644});
	for (const path of ['config/mcp_config.json', 'config/rules/nested/x.md', 'config/plugins/p/rules/x.md']) {
		const blocked = await planConfigTransferImport(payload([{tool: 'agy', category: 'rules', data: {entries: [entry(path)]}}]));
		expect(blocked.ok).toBe(true);
		if (blocked.ok) expect(blocked.data.items[0]?.status).toBe('blocked');
	}
	const alias = await planConfigTransferImport(
		payload([{tool: 'agy', category: 'rules', data: {entries: [entry('CONFIG/rules/x.md')]}}])
	);
	expect(alias.ok).toBe(true);
	if (alias.ok) expect(alias.data.items[0]?.status).toBe('blocked');
	const external = join(home.path, 'external');
	seed('config/AGENTS.md', 'EXTERNAL');
	renameSync(join(home.path, '.gemini/config'), external);
	symlinkSync(external, join(home.path, '.gemini/config'), process.platform === 'win32' ? 'junction' : 'dir');
	const linked = await planConfigTransferImport(
		payload([{tool: 'agy', category: 'rules', data: {entries: [entry('config/AGENTS.md')]}}])
	);
	expect(linked.ok).toBe(true);
	if (linked.ok) expect(linked.data.items[0]?.status).toBe('blocked');
	expect(readFileSync(join(external, 'AGENTS.md'), 'utf8')).toBe('EXTERNAL');
	const old = await planConfigTransferImport(payload([{tool: 'pi', category: 'rules', data: {entries: []}}]));
	expect(old.ok).toBe(true);
	if (old.ok) expect(old.data.items.some(item => item.tool === 'agy')).toBe(false);
});
