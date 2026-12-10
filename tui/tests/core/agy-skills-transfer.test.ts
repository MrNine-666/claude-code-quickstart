import {afterEach, beforeEach, expect, type Mock, spyOn, test} from 'bun:test';
import * as childProcess from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {type BundlePayload, type BundleSection, parseBundlePayload} from '../../src/core/config-transfer.js';
import {applyConfigTransferImport, planConfigTransferExport, planConfigTransferImport} from '../../src/core/config-transfer-plan.js';
import type {ExportedSkill, SkillsSection} from '../../src/core/config-transfer-skills.js';
import {createTempHome} from '../helpers/temp-home.js';

// Antigravity Skills 离线迁移：`agy:skills` = `~/.gemini/config/skills`（App/CLI 共用唯一物理目标）。
let home: ReturnType<typeof createTempHome>;
let spawnSpy: Mock<typeof childProcess.spawn>;
const AGY = {tool: 'agy', category: 'skills'} as const;
const CCQ = {tool: 'ccq', category: 'skills'} as const;
const agyDir = () => join(home.path, '.gemini', 'config', 'skills');
const agentsDir = () => join(home.path, '.agents', 'skills');
const claudeDir = () => join(home.path, '.claude', 'skills');
const lockPath = () => join(home.path, '.agents', '.skill-lock.json');
const upstream = {source: 'o/r', sourceType: 'github', sourceUrl: 'https://github.com/o/r.git', skillFolderHash: 'h', ref: 'main'};

function writeSkill(dir: string, name: string, body: string): string {
	const path = join(dir, name);
	mkdirSync(path, {recursive: true});
	writeFileSync(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\n${body}\n`);
	return path;
}
const link = (target: string, path: string) => {
	mkdirSync(join(path, '..'), {recursive: true});
	symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
};
const writeLock = (value: unknown) => {
	mkdirSync(join(lockPath(), '..'), {recursive: true});
	writeFileSync(lockPath(), JSON.stringify(value));
};
const readLock = () => JSON.parse(readFileSync(lockPath(), 'utf8'));
const body = (dir: string, name: string) => readFileSync(join(dir, name, 'SKILL.md'), 'utf8');

function payloadOf(sections: readonly BundleSection[]): BundlePayload {
	const parsed = parseBundlePayload({
		createdAt: 'now',
		createdBy: {name: 'ccq', version: 'test', platform: process.platform},
		containsCredentials: false,
		sections
	});
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.data;
}

async function exportSections(categories: readonly {tool: 'agy' | 'ccq' | 'cc'; category: 'skills'}[]) {
	const exported = await planConfigTransferExport({categories, includeCredentials: true});
	if (!exported.ok) throw new Error(exported.error);
	return exported.data;
}

const skillsOf = (section: BundleSection | undefined): readonly ExportedSkill[] =>
	(section?.data as SkillsSection | undefined)?.skills ?? [];

function switchHome(): void {
	home.restore();
	home.cleanup();
	home = createTempHome('ccq-agy-skills-target-');
}

beforeEach(() => {
	home = createTempHome('ccq-agy-skills-transfer-');
	spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => {
		throw new Error('spawn forbidden in transfer tests');
	});
});

afterEach(() => {
	const calls = spawnSpy.mock.calls.length;
	spawnSpy.mockRestore();
	home.restore();
	home.cleanup();
	// 迁移完全离线：不调用 npx skills / git。
	expect(calls).toBe(0);
});

test('系统设置服务导出 Antigravity Skills，预览零写、跳过保留本机、合并离线恢复内容与来源', async () => {
	const {createConfigTransferService} = await import('../../src/services/config-transfer-service.js');
	writeSkill(agyDir(), 'pdf', 'agy-v1');
	writeSkill(agyDir(), 'local-only', 'no-source');
	writeLock({version: 3, skills: {pdf: upstream}});
	const service = createConfigTransferService();
	const backup = join(home.path, 'agy-skills.ccq-backup');
	const prepared = await service.prepareExport({categories: [AGY]});
	expect(prepared.ok).toBe(true);
	if (!prepared.ok) return;
	expect(prepared.data.categories).toMatchObject([{tool: 'agy', category: 'skills', itemCount: 2}]);
	expect(prepared.data.warnings).toContain('Antigravity Skill 无官方来源记录，仅导出内容：local-only');
	expect((await service.writeExport({targetPath: backup, categories: [AGY], password: '', encrypt: false})).ok).toBe(true);
	const bundleBytes = readFileSync(backup);
	switchHome();

	writeSkill(agyDir(), 'pdf', 'target-old');
	writeSkill(agyDir(), 'keep', 'target-keep');
	writeSkill(agentsDir(), 'unrelated', 'canonical');
	writeLock({version: 3, skills: {unrelated: upstream}});
	const lockBefore = readFileSync(lockPath(), 'utf8');
	const target = join(home.path, 'agy-skills.ccq-backup');
	writeFileSync(target, bundleBytes);

	const preview = await service.loadImport({bundlePath: target, password: ''});
	expect(preview.ok).toBe(true);
	if (!preview.ok) return;
	expect(preview.data.items).toMatchObject([{tool: 'agy', category: 'skills', status: 'replace', defaultAction: 'merge'}]);
	expect(body(agyDir(), 'pdf')).toContain('target-old');
	expect(readFileSync(lockPath(), 'utf8')).toBe(lockBefore);

	const skipped = await service.applyImport([{...AGY, action: 'skip'}]);
	expect(skipped.ok && skipped.data.skipped).toEqual([AGY]);
	expect(body(agyDir(), 'pdf')).toContain('target-old');
	expect(readFileSync(lockPath(), 'utf8')).toBe(lockBefore);

	expect((await service.loadImport({bundlePath: target, password: ''})).ok).toBe(true);
	const merged = await service.applyImport([{...AGY, action: 'merge'}]);
	expect(merged.ok && merged.data.status).toBe('complete');
	expect(body(agyDir(), 'pdf')).toContain('agy-v1');
	expect(body(agyDir(), 'local-only')).toContain('no-source');
	expect(body(agyDir(), 'keep')).toContain('target-keep');
	// 只写 Antigravity 目标：不创建 Codex/Pi、Claude Code 副本。
	expect(existsSync(join(agentsDir(), 'pdf'))).toBe(false);
	expect(existsSync(join(claudeDir(), 'pdf'))).toBe(false);
	expect(lstatSync(join(agyDir(), 'pdf')).isDirectory()).toBe(true);
	expect(readLock().skills).toEqual({unrelated: upstream, pdf: upstream});

	const again = await service.loadImport({bundlePath: target, password: ''});
	expect(again.ok && again.data.items.map(item => item.status)).toEqual(['unchanged']);
});

test('按名称共享的来源：任一其他根同名不同内容时只导出内容；同内容或链接到同一本体时保留来源', async () => {
	writeLock({version: 3, skills: {pdf: upstream}});
	writeSkill(agyDir(), 'pdf', 'agy-side');
	writeSkill(agentsDir(), 'pdf', 'canonical-side');
	let exported = await exportSections([CCQ, AGY]);
	for (const section of exported.sections) {
		expect(skillsOf(section)[0]?.tracking).toBeNull();
	}
	expect(exported.warnings).toContain('Antigravity Skill 与另一侧同名 Skill 内容不同，无法确定官方来源归属，仅导出内容：pdf');
	expect(exported.warnings).toContain('Codex / Pi Skill 与另一侧同名 Skill 内容不同，无法确定官方来源归属，仅导出内容：pdf');

	rmSync(join(agyDir(), 'pdf'), {recursive: true});
	link(join(agentsDir(), 'pdf'), join(agyDir(), 'pdf'));
	exported = await exportSections([AGY]);
	expect(skillsOf(exported.sections[0])[0]?.tracking).toEqual({kind: 'global-lock-v3', entry: upstream});
});

test('跨目标保护：名称级来源补丁、经链接改写与分类/根不符在预览阻断且零写；同批一致提案放行', async () => {
	writeLock({version: 3, skills: {pdf: upstream}});
	writeSkill(agyDir(), 'pdf', 'agy-v1');
	writeSkill(agentsDir(), 'pdf', 'agy-v1');
	const {sections} = await exportSections([CCQ, AGY]);
	const [ccq, agy] = sections;
	switchHome();

	// Codex/Pi 侧同名不同内容：单独导入 Antigravity 需改写共享来源 -> 阻断。
	writeSkill(agentsDir(), 'pdf', 'canonical-other');
	let plan = await planConfigTransferImport(payloadOf([agy!]));
	expect(plan.ok && plan.data.items).toMatchObject([
		{tool: 'agy', status: 'blocked', reason: 'Codex / Pi 中已有不同内容的同名 Skill：pdf'}
	]);
	expect(existsSync(join(agyDir(), 'pdf'))).toBe(false);
	expect(existsSync(lockPath())).toBe(false);

	// 同批 Codex/Pi 分类给出一致来源提案：两侧各自恢复。
	const both = payloadOf([ccq!, agy!]);
	plan = await planConfigTransferImport(both);
	expect(plan.ok && plan.data.items.map(item => item.status)).toEqual(['replace', 'add']);
	if (!plan.ok) return;
	const outcome = await applyConfigTransferImport(both, plan.data);
	expect(outcome.ok && outcome.data.status).toBe('complete');
	expect(body(agyDir(), 'pdf')).toContain('agy-v1');
	expect(readLock().skills.pdf).toEqual(upstream);

	// Antigravity 旧链接指向 canonical：替换会拆散共享，反向 canonical 更新会经链接改写 Antigravity。
	rmSync(join(agyDir(), 'pdf'), {recursive: true});
	writeSkill(agentsDir(), 'pdf', 'canonical-other');
	link(join(agentsDir(), 'pdf'), join(agyDir(), 'pdf'));
	plan = await planConfigTransferImport(payloadOf([agy!]));
	expect(plan.ok && plan.data.items[0]?.status).toBe('blocked');
	plan = await planConfigTransferImport(payloadOf([ccq!]));
	expect(plan.ok && plan.data.items[0]).toMatchObject({status: 'blocked', reason: 'Antigravity 中已有不同内容的同名 Skill：pdf'});
	expect(body(agentsDir(), 'pdf')).toContain('canonical-other');

	// 与 agy:rules 一致：`~/.gemini/config` 是链接时写入会落到受管树外，阻断。
	const external = join(home.path, 'external-config');
	mkdirSync(external);
	rmSync(join(home.path, '.gemini', 'config'), {recursive: true});
	link(external, join(home.path, '.gemini', 'config'));
	plan = await planConfigTransferImport(payloadOf([agy!]));
	expect(plan.ok && plan.data.items[0]?.status).toBe('blocked');
	expect(existsSync(join(external, 'skills'))).toBe(false);

	// 分类与包内 root 不符：不写未选择的根。
	plan = await planConfigTransferImport(
		payloadOf([
			{tool: 'agy', category: 'skills', data: ccq!.data},
			{tool: 'ccq', category: 'skills', data: agy!.data}
		])
	);
	expect(plan.ok && plan.data.items.map(item => [item.tool, item.status, item.reason])).toEqual([
		['ccq', 'blocked', 'Skills 分类内容与所选目标不符'],
		['agy', 'blocked', 'Skills 分类内容与所选目标不符']
	]);
});

test('写入中途失败：只回滚 Antigravity Skills 实际写集与 lock，前序规则分类保留', async () => {
	writeSkill(agyDir(), 'aa', 'pkg-a');
	writeSkill(agyDir(), 'zz', 'pkg-z');
	writeLock({version: 3, skills: {aa: upstream}});
	mkdirSync(join(home.path, '.gemini'), {recursive: true});
	writeFileSync(join(home.path, '.gemini', 'GEMINI.md'), 'RULES-FROM-PKG');
	const {sections} = await exportSections([AGY]);
	const rules = await planConfigTransferExport({categories: [{tool: 'agy', category: 'rules'}], includeCredentials: false});
	if (!rules.ok) throw new Error(rules.error);
	switchHome();

	writeSkill(agyDir(), 'keep', 'local');
	writeLock({version: 3, skills: {keep: upstream}});
	const lockBytes = readFileSync(lockPath());
	const payload = payloadOf([...rules.data.sections, ...sections]);
	const plan = await planConfigTransferImport(payload);
	if (!plan.ok) throw new Error(plan.error);
	// 注入：staging 落在第二个 Skill 的目标内，第一个已写入后才失败。
	const outcome = await applyConfigTransferImport(payload, plan.data, [], {skills: {tempDir: join(agyDir(), 'zz', 'staging')}});
	expect(outcome.ok && outcome.data).toMatchObject({
		status: 'partial',
		completed: [{tool: 'agy', category: 'rules'}],
		failed: [{tool: 'agy', category: 'skills', error: 'Skill 导入临时目录不得与 Skills 安装树重叠', restored: true}]
	});
	expect(readFileSync(join(home.path, '.gemini', 'GEMINI.md'), 'utf8')).toBe('RULES-FROM-PKG');
	expect(existsSync(join(agyDir(), 'aa'))).toBe(false);
	expect(existsSync(join(agyDir(), 'zz'))).toBe(false);
	expect(body(agyDir(), 'keep')).toContain('local');
	expect(readFileSync(lockPath()).equals(lockBytes)).toBe(true);
});

test('导出排除 Skill 内认证文件，不采集 Antigravity 登录态与 gcp；旧包没有 agy:skills 时不产生动作', async () => {
	const sentinel = 'FAKE-SECRET-SENTINEL-7f3a';
	const dir = writeSkill(agyDir(), 'pdf', 'content');
	writeFileSync(join(dir, '.env'), `TOKEN=${sentinel}`);
	writeFileSync(join(dir, 'oauth.json'), sentinel);
	writeFileSync(join(home.path, '.gemini', 'oauth_creds.json'), sentinel);
	mkdirSync(join(home.path, '.gemini', 'config', 'gcp'), {recursive: true});
	writeFileSync(join(home.path, '.gemini', 'config', 'gcp', 'adc.json'), sentinel);
	const exported = await exportSections([AGY]);
	const text = JSON.stringify(exported);
	expect(text).not.toContain(sentinel);
	expect(text).not.toContain(Buffer.from(`TOKEN=${sentinel}`).toString('base64'));
	expect(text).not.toContain(Buffer.from(sentinel).toString('base64'));
	expect(skillsOf(exported.sections[0])[0]?.files.map(file => file.path)).toEqual(['pdf/SKILL.md']);

	switchHome();
	const old = await planConfigTransferImport(payloadOf([{tool: 'ccq', category: 'system-settings', data: {autoUpdate: true}}]));
	expect(old.ok && old.data.items.some(item => item.tool === 'agy')).toBe(false);
	expect(existsSync(agyDir())).toBe(false);
});

test('取消落在分类边界：前序 Skills 分类保留，Antigravity 未执行且零写', async () => {
	writeSkill(agentsDir(), 'pdf', 'v1');
	link(join(agentsDir(), 'pdf'), join(claudeDir(), 'pdf'));
	writeSkill(agyDir(), 'pdf', 'v1');
	const {sections} = await exportSections([CCQ, {tool: 'cc', category: 'skills'}, AGY]);
	switchHome();

	const payload = payloadOf(sections);
	const plan = await planConfigTransferImport(payload);
	if (!plan.ok) throw new Error(plan.error);
	const controller = new AbortController();
	const outcome = await applyConfigTransferImport(payload, plan.data, [], {
		signal: controller.signal,
		skills: {
			createProjection: () => {
				controller.abort();
				throw new Error('cancelled during projection');
			}
		}
	});
	expect(outcome.ok && outcome.data).toMatchObject({
		status: 'partial',
		cancelled: true,
		completed: [CCQ],
		failed: [{tool: 'cc', category: 'skills', restored: true}],
		notExecuted: [AGY]
	});
	expect(body(agentsDir(), 'pdf')).toContain('v1');
	expect(existsSync(join(claudeDir(), 'pdf'))).toBe(false);
	expect(existsSync(join(agyDir(), 'pdf'))).toBe(false);
});
