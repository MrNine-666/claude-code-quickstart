import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import {existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {transitionSkillAgents} from '../../src/services/skills-adoption.js';
import {groupInstalledSkillItems} from '../../src/core/skills-installed.js';
import {createTempHome} from '../helpers/temp-home.js';
import {detectInstalledSkillItems, itemAvailableOn} from '../../src/core/skills-installed.js';
import {installSearchResultsToTargets, uninstallSkillInstance, updateSkillInstances} from '../../src/services/skills-service.js';
import type {SkillsExecFn} from '../../src/core/skills-actions.js';
import {
	createInitialSkillsViewState,
	managedAgentTargetsOfItem,
	pendingSourceReplacements,
	reduceSkillsViewState,
	SKILLS_INSTALL_TARGET_ORDER,
	targetRootsOfDraft
} from '../../src/state/skills-view-state.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-skills-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});

const markdown = '---\nname: demo\ndescription: test\n---\n# custom content\n';
function seed(root: 'agents' | 'agy') {
	const dir = root === 'agy' ? join(home.path, '.gemini', 'config', 'skills', 'demo') : join(home.path, '.agents', 'skills', 'demo');
	mkdirSync(dir, {recursive: true});
	writeFileSync(join(dir, 'SKILL.md'), markdown);
	return dir;
}
function installed(root: 'agents' | 'agy') {
	return groupInstalledSkillItems([
		{
			name: 'demo',
			path: root === 'agy' ? join(home.path, '.gemini', 'config', 'skills', 'demo') : join(home.path, '.agents', 'skills', 'demo'),
			scope: 'global',
			agents: root === 'agy' ? ['Antigravity CLI'] : ['Pi'],
			source: 'owner/repo'
		}
	])[0]!;
}

function fixtureCli(calls: string[][]): SkillsExecFn {
	return async (_command, args) => {
		calls.push([...args]);
		const paths = {
			codex: join(home.path, '.agents', 'skills', 'demo'),
			'claude-code': join(home.path, '.claude', 'skills', 'demo'),
			'antigravity-cli': join(home.path, '.gemini', 'config', 'skills', 'demo')
		};
		const present = (path: string) => {
			try {
				return lstatSync(path);
			} catch {
				return undefined;
			}
		};
		if (args.includes('add')) {
			const agents = args.flatMap((arg, i) => (arg === '--agent' ? [args[i + 1]!] : []));
			const source = args[3]!;
			const local = join(source, 'demo', 'SKILL.md');
			const content = existsSync(local) ? readFileSync(local, 'utf8') : markdown;
			for (const agent of agents) {
				const path = paths[agent as keyof typeof paths];
				const fact = present(path);
				if (fact?.isSymbolicLink()) unlinkSync(path);
				else if (fact) rmSync(path, {recursive: true});
				mkdirSync(join(path, '..'), {recursive: true});
				if (agent === 'claude-code' && agents.includes('codex') && !args.includes('--copy'))
					symlinkSync(paths.codex, path, process.platform === 'win32' ? 'junction' : 'dir');
				else {
					mkdirSync(path, {recursive: true});
					writeFileSync(join(path, 'SKILL.md'), content);
				}
			}
		}
		const records = Object.entries(paths)
			.filter(([, path]) => existsSync(join(path, 'SKILL.md')))
			.map(([agent, path]) => ({
				name: 'demo',
				path,
				scope: 'global',
				agents: [agent === 'codex' ? 'Pi' : agent === 'claude-code' ? 'Claude Code' : 'Antigravity CLI'],
				source: 'owner/repo'
			}));
		return {code: 0, stderr: '', stdout: args.includes('list') ? JSON.stringify(records) : ''};
	};
}

describe('Antigravity Skills 公共检测与生命周期', () => {
	test('CLI 折叠为单 path 时，App/CLI 的覆盖确认仍列出其目标，不凭磁盘补充安装行', () => {
		const [item] = groupInstalledSkillItems([
			{
				name: 'demo',
				path: join(home.path, '.agents', 'skills', 'demo'),
				scope: 'global',
				agents: ['Pi', 'Antigravity'],
				source: 'owner/repo'
			}
		]);
		const result = {name: 'new/repo@demo', description: 'Demo', source: 'new/repo', url: 'https://skills.sh/new/repo/demo'};
		const state = {
			...createInitialSkillsViewState(),
			installed: [item!],
			results: [result],
			pendingInstallKeys: [JSON.stringify(['new/repo', 'demo'])],
			installDraft: {cc: false, cx: false, agy: true}
		};
		expect(pendingSourceReplacements(state).map(value => value.projections.map(p => p.root))).toEqual([['agy']]);
	});
	test('未选择 App/CLI 时，同名 canonical 替换不能通过现有 App/CLI 链接改写它；来源更新不加此限制', async () => {
		const canonical = seed('agents');
		const agy = join(home.path, '.gemini', 'config', 'skills', 'demo');
		mkdirSync(join(agy, '..'), {recursive: true});
		symlinkSync(canonical, agy, process.platform === 'win32' ? 'junction' : 'dir');
		let called = false;
		const outcome = await installSearchResultsToTargets(
			[{name: 'new/repo@demo', description: 'Demo', source: 'new/repo', url: 'https://skills.sh/new/repo/demo'}],
			['cx'],
			undefined,
			async () => {
				called = true;
				return {code: 0, stdout: '', stderr: ''};
			},
			{installed: [installed('agents')], storage: {homeDir: home.path, tempDir: join(home.path, 'snapshots')}}
		);
		expect(called).toBe(false);
		expect(outcome.batches[0]?.result.success).toBe(false);
		expect(readFileSync(join(agy, 'SKILL.md'), 'utf8')).toBe(markdown);
	});
	test('三目标集合变更与移除：只删已确认目标，最终身份由完整 CLI list 重读', async () => {
		seed('agy');
		const calls: string[][] = [];
		const exec = fixtureCli(calls);
		for (const target of [
			{cc: false, cx: true, agy: true},
			{cc: true, cx: true, agy: true},
			{cc: true, cx: false, agy: true},
			{cc: false, cx: false, agy: true},
			{cc: true, cx: false, agy: false},
			{cc: true, cx: true, agy: false},
			{cc: false, cx: true, agy: true},
			{cc: false, cx: true, agy: false}
		]) {
			const before = await detectInstalledSkillItems(exec);
			const current = before[0]!;
			const result = await transitionSkillAgents(current, target, undefined, exec, {
				homeDir: home.path,
				tempDir: join(home.path, 'snapshots'),
				installed: before
			});
			expect(result).toMatchObject({success: true, outcome: 'complete'});
			const after = await detectInstalledSkillItems(exec);
			expect(after).toHaveLength(1);
			expect(managedAgentTargetsOfItem(after[0]!)).toEqual(target);
		}
	});
	test('CLI 安装退出 0 但目标缺失不算成功；已有内容保留并提供恢复快照', async () => {
		const canonical = seed('agents');
		const result = await transitionSkillAgents(
			installed('agents'),
			{cc: false, cx: true, agy: true},
			undefined,
			async () => ({code: 0, stdout: 'done', stderr: ''}),
			{homeDir: home.path, tempDir: join(home.path, 'snapshots')}
		);
		expect(result).toMatchObject({success: false, mutated: true, outcome: 'partial'});
		expect(existsSync(result.recoveryPath!)).toBe(true);
		expect(readFileSync(join(canonical, 'SKILL.md'), 'utf8')).toBe(markdown);
	});
	test('未知来源 App/CLI 实体保持安全删除能力，同名其他来源保留', async () => {
		const canonical = seed('agents');
		const agy = seed('agy');
		const unknown = groupInstalledSkillItems([{name: 'demo', path: agy, scope: 'global', agents: ['Antigravity']}])[0]!;
		expect(unknown.capabilities).toEqual({update: false, manageAgents: false, migrate: false, delete: true});
		let called = false;
		const result = await uninstallSkillInstance(
			unknown,
			[unknown, installed('agents')],
			undefined,
			async () => {
				called = true;
				throw new Error('不应触发广域删除');
			},
			{homeDir: home.path}
		);
		expect(result).toEqual({outcome: 'complete', mutated: true});
		expect(called).toBe(false);
		expect(existsSync(agy)).toBe(false);
		expect(readFileSync(join(canonical, 'SKILL.md'), 'utf8')).toBe(markdown);
	});
	test('来源更新仍为一个无 Agent selector 的名称级命令，不为 App/CLI 虚构独立版本', async () => {
		const item = installed('agy');
		const calls: string[][] = [];
		const result = await updateSkillInstances([item, {...item, id: 'other-projection'}], undefined, async (_cmd, args) => {
			calls.push([...args]);
			return {code: 0, stdout: 'updated', stderr: ''};
		});
		expect(result.updatedNames).toEqual(['demo']);
		expect(calls).toEqual([['--yes', 'skills@latest', 'update', 'demo', '-g', '-y']]);
	});
	test('已报告同名 Codex/Pi 不授权覆盖未报告的 App/CLI 目录', async () => {
		seed('agents');
		const agy = seed('agy');
		let called = false;
		const result = await installSearchResultsToTargets(
			[{name: 'new/repo@demo', description: 'Demo', source: 'new/repo', url: 'https://skills.sh/new/repo/demo'}],
			['agy'],
			undefined,
			async () => {
				called = true;
				return {code: 0, stdout: '', stderr: ''};
			},
			{installed: [installed('agents')], storage: {homeDir: home.path, tempDir: join(home.path, 'snapshots')}}
		);
		expect(called).toBe(false);
		expect(result.batches[0]?.result.success).toBe(false);
		expect(readFileSync(join(agy, 'SKILL.md'), 'utf8')).toBe(markdown);
	});
	test('管理已有来源：增加 Antigravity 目标使用原生 add，既有 Codex/Pi 内容不变', async () => {
		const canonical = seed('agents');
		const calls: string[][] = [];
		const item = installed('agents');
		const exec: SkillsExecFn = async (_cmd, args) => {
			calls.push([...args]);
			seed('agy');
			return {code: 0, stdout: '', stderr: ''};
		};
		const result = await transitionSkillAgents(item, {cc: false, cx: true, agy: true}, undefined, exec, {homeDir: home.path});
		expect(result).toMatchObject({success: true, mutated: true, outcome: 'complete'});
		expect(calls).toHaveLength(1);
		expect(calls[0]).toContain('antigravity-cli');
		expect(calls[0]).not.toContain('codex');
		expect(calls[0]?.[3]).toBe('owner/repo');
		expect(readFileSync(join(canonical, 'SKILL.md'), 'utf8')).toBe(markdown);
		expect(existsSync(join(home.path, '.gemini', 'config', 'skills', 'demo', 'SKILL.md'))).toBe(true);
	});
	test('新装保持原默认值，支持仅选择 App/CLI 共用的第三目标；管理 agy 变化不能被当作 C/X no-op', async () => {
		expect(SKILLS_INSTALL_TARGET_ORDER).toEqual(['cc', 'cx', 'agy']);
		let view = createInitialSkillsViewState();
		expect(view.installDraft).toEqual({cc: true, cx: true, agy: false});
		view = {...view, mode: 'select-install-target', targetIndex: 0};
		view = reduceSkillsViewState(view, {type: 'install-target-toggle'});
		view = reduceSkillsViewState({...view, targetIndex: 1}, {type: 'install-target-toggle'});
		view = reduceSkillsViewState({...view, targetIndex: 2}, {type: 'install-target-toggle'});
		expect(view.installDraft).toEqual({cc: false, cx: false, agy: true});
		expect(targetRootsOfDraft(view.installDraft)).toEqual(['agy']);
	});
	test('仅选 Antigravity：标准 add 的原生 selector，不隐式安装到 Codex/Pi 或 Claude', async () => {
		const calls: string[][] = [];
		const exec: SkillsExecFn = async (_command, args) => {
			calls.push([...args]);
			return {code: 0, stdout: '', stderr: ''};
		};
		const outcome = await installSearchResultsToTargets(
			[{name: 'owner/repo@demo', description: 'Demo', source: 'owner/repo', url: 'https://skills.sh/owner/repo/demo'}],
			['agy'],
			undefined,
			exec,
			{installed: [], storage: {homeDir: home.path}}
		);
		expect(outcome.batches[0]?.result.success).toBe(true);
		expect(calls).toEqual([
			['--yes', 'skills@latest', 'add', 'owner/repo', '--yes', '--agent', 'antigravity-cli', '-g', '--copy', '--skill', 'demo']
		]);
	});
	test('CLI App/CLI 别名合并为一个共享目标，来源与 Codex/Pi 关系保持，不扫描磁盘', async () => {
		const calls: readonly string[][] = [];
		const items = await detectInstalledSkillItems(async (_command, args) => {
			(calls as string[][]).push([...args]);
			return {
				code: 0,
				stderr: '',
				stdout: JSON.stringify([
					{
						name: 'demo',
						path: join(home.path, '.gemini', 'config', 'skills', 'demo'),
						scope: 'global',
						agents: ['Antigravity', 'Antigravity CLI'],
						source: 'owner/repo'
					},
					{
						name: 'demo',
						path: join(home.path, '.agents', 'skills', 'demo'),
						scope: 'global',
						agents: ['Pi'],
						source: 'owner/repo'
					}
				])
			};
		});
		expect(calls).toEqual([['--yes', 'skills', 'list', '-g', '--json']]);
		expect(items).toHaveLength(1);
		expect(items[0]!.projections.map(p => p.root)).toEqual(['agy', 'agents']);
		expect(managedAgentTargetsOfItem(items[0]!)).toEqual({cc: false, cx: true, agy: true});
		expect(itemAvailableOn(items[0]!, 'agy')).toBe(true);
		expect(items[0]!.provenance).toMatchObject({kind: 'known', identity: 'github:owner/repo'});
	});
});
