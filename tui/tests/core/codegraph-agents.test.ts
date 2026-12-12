import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {agyMcpConfigPath} from '../../src/core/agy-mcp.js';
import type {execCommand} from '../../src/core/exec.js';
import {piAgentsPath, piMcpConfigPath} from '../../src/core/paths.js';
import {resetPiMcpNativeFact} from '../../src/core/pi-mcp-adapter.js';
import {installedCodeGraphContexts} from '../../src/core/tools-integrations.js';
import {ejectComponent, injectComponent, projectSharedToolComponents, uninstallComponent} from '../../src/core/tools-manage.js';
import {applyUpdates, checkCliToolUpdates} from '../../src/core/update.js';
import {createInitialToolsViewState, pendingInjectChanges, reduceToolsViewState} from '../../src/state/tools-view-state.js';
import {uninstallSuccessPatch} from '../../src/views/tools/tools-view-actions.js';
import {createTempHome} from '../helpers/temp-home.js';

let home: ReturnType<typeof createTempHome>;
const calls: string[] = [];
const entry = {command: 'codegraph', args: ['serve', '--mcp']};
const other = {command: 'other'};
const save = (file: string, data: unknown) => {
	mkdirSync(dirname(file), {recursive: true});
	writeFileSync(file, JSON.stringify(data));
};
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
beforeEach(() => {
	home = createTempHome('ccq-codegraph-');
	calls.length = 0;
});
afterEach(() => {
	resetPiMcpNativeFact();
	home.restore();
	home.cleanup();
});

const exec: typeof execCommand = async (command, args, options) => {
	calls.push([command, ...args].join(' '));
	if (command === 'codegraph' && args[0] === 'install') {
		if (args[1] === '--target=pi') {
			const doc = read(piMcpConfigPath());
			doc.mcpServers.codegraph = {...entry, exposure: 'direct', ...doc.mcpServers.codegraph};
			save(piMcpConfigPath(), doc);
			writeFileSync(piAgentsPath(), 'my rules\n\n<!-- CODEGRAPH_START -->\nmanaged\n<!-- CODEGRAPH_END -->\n');
		} else if (args[1] === '--target=antigravity') {
			const dest = join(options?.env?.HOME ?? home.path, '.gemini', 'config', 'mcp_config.json');
			save(dest, {mcpServers: {codegraph: entry}});
		} else throw new Error('wrong target');
	}
	return {code: 0, stdout: '1.6.7', stderr: ''};
};
const deps = {exec, createSnapshotFn: () => 'snapshot'};

test('四侧开关独立：接入、更新仅重放启用目标，单侧移除保留 CLI、其他 server 和用户指令', async () => {
	save(piMcpConfigPath(), {keep: true, mcpServers: {other, codegraph: {...entry, enabled: false}}});
	const custom = {command: '/opt/bin/codegraph', args: ['serve', '--mcp', '--verbose'], timeoutSeconds: 10};
	save(agyMcpConfigPath(), {keep: true, mcpServers: {other, codegraph: {...custom, disabled: true}}});
	expect(installedCodeGraphContexts()).toEqual([]);
	for (const target of ['pi', 'agy'] as const) {
		expect((await injectComponent('CodeGraph', target, undefined, deps)).success).toBe(true);
	}
	expect(installedCodeGraphContexts()).toEqual(['pi', 'agy']);
	const graph = projectSharedToolComponents([]).find(item => item.id === 'CodeGraph')!;
	expect(graph.injectByAgent?.pi.integrated).toBe(true);
	expect(graph.injectByAgent?.agy.integrated).toBe(true);
	expect(read(agyMcpConfigPath()).mcpServers.codegraph).toEqual(custom);
	const result = await applyUpdates(
		[{...graph, type: 'npm', package: graph.npmPackage, installed: true, currentVersion: '1.5.0', latestVersion: '1.6.7'}],
		undefined,
		deps
	);
	expect(result.updatedItems[0]).toStartWith('updated::CodeGraph');
	expect(read(agyMcpConfigPath()).mcpServers.codegraph).toEqual(custom);
	expect(calls.filter(c => c.startsWith('codegraph install'))).toEqual(
		['pi', 'antigravity', 'pi', 'antigravity'].map(id => `codegraph install --target=${id} --location=global --yes`)
	);
	expect((await ejectComponent('CodeGraph', 'pi', undefined, deps)).success).toBe(true);
	expect(installedCodeGraphContexts()).toEqual(['agy']);
	expect(read(piMcpConfigPath())).toEqual({keep: true, mcpServers: {other}});
	expect(readFileSync(piAgentsPath(), 'utf8').trim()).toBe('my rules');
	expect((await ejectComponent('CodeGraph', 'agy', undefined, deps)).success).toBe(true);
	expect(read(agyMcpConfigPath())).toEqual({keep: true, mcpServers: {other}});
	expect(calls.some(c => c.includes('uninstall'))).toBe(false);
});

test('整体卸载清除 Pi 和 agy 后只移除一次共享 CLI；CCG 仍不支持这两侧', async () => {
	for (const file of [piMcpConfigPath(), agyMcpConfigPath()]) save(file, {mcpServers: {other, codegraph: entry}});
	for (const target of ['pi', 'agy'] as const) {
		expect((await injectComponent('CcgWorkflow', target, undefined, deps)).success).toBe(false);
		expect((await ejectComponent('CcgWorkflow', target, undefined, deps)).success).toBe(false);
	}
	expect((await uninstallComponent('CodeGraph', undefined, {...deps, fullUninstall: true, agentContext: 'agy'})).success).toBe(true);
	for (const file of [piMcpConfigPath(), agyMcpConfigPath()]) expect(read(file).mcpServers).toEqual({other});
	expect(calls).toEqual(['npm uninstall -g @colbymchenry/codegraph']);
});

test('同名服务冲突时不改写配置，整体卸载预检不能先删除其他目标', async () => {
	save(piMcpConfigPath(), {mcpServers: {codegraph: entry}});
	save(agyMcpConfigPath(), {mcpServers: {codegraph: other}});
	expect((await injectComponent('CodeGraph', 'agy', undefined, deps)).success).toBe(false);
	expect((await uninstallComponent('CodeGraph', undefined, {...deps, fullUninstall: true})).success).toBe(false);
	expect(read(piMcpConfigPath()).mcpServers.codegraph).toEqual(entry);
	expect(read(agyMcpConfigPath()).mcpServers.codegraph).toEqual(other);
	expect(calls).toEqual([]);
});

test('弹窗只提交手动切换的目标，检测回填不会误关其他 Agent', () => {
	save(piMcpConfigPath(), {mcpServers: {codegraph: entry}});
	save(agyMcpConfigPath(), {mcpServers: {}});
	const load = () => projectSharedToolComponents([]).filter(item => item.id === 'CodeGraph');
	let state = reduceToolsViewState(createInitialToolsViewState(), {type: 'components-loaded', components: load()});
	state = reduceToolsViewState(state, {type: 'open-inject-target'});
	state = reduceToolsViewState(state, {type: 'inject-target-nav', delta: 2});
	state = reduceToolsViewState(state, {type: 'inject-target-toggle'});
	save(agyMcpConfigPath(), {mcpServers: {codegraph: entry}});
	const refreshed = load();
	state = reduceToolsViewState(state, {type: 'components-loaded', components: refreshed});
	expect(pendingInjectChanges(refreshed[0]!, state.injectDraft!)).toEqual([{ctx: 'pi', desired: false}]);
	state = reduceToolsViewState(state, {type: 'inject-target-toggle'});
	expect(state.injectDraft).toEqual({});
});

test('配置损坏不等于关闭，更新在执行 npm 前失败且不泄漏原文', async () => {
	for (const [agent, path] of [
		['pi', piMcpConfigPath()],
		['agy', agyMcpConfigPath()]
	] as const) {
		save(path, {mcpServers: {}});
		writeFileSync(path, 'invalid-sensitive-config');
		const graph = projectSharedToolComponents([]).find(item => item.id === 'CodeGraph')!;
		const hint = graph.injectByAgent?.[agent].statusHint;
		expect(hint).toContain('配置');
		expect(hint).not.toContain('sensitive');
		const result = await applyUpdates([{...graph, type: 'npm', package: graph.npmPackage, installed: true}], undefined, deps);
		expect(result.updatedItems[0]).toStartWith('failed::CodeGraph');
		expect(result.updatedItems[0]).not.toContain('sensitive');
		expect(readFileSync(path, 'utf8')).toBe('invalid-sensitive-config');
		save(path, {mcpServers: {}});
	}
	expect(calls).toEqual([]);
});

test('Pi 缺失、版本过低、预发布或诊断文本不允许开启；卸载补丁保留不可用原因', async () => {
	const pi = projectSharedToolComponents([]).find(item => item.id === 'PiCli')!;
	for (const output of ['', '0.99.0', '2.0.0-rc.1', 'failed 2.0.0', '1.0.0']) {
		let probes = 0;
		const results = await checkCliToolUpdates({}, false, {
			latestByPackage: {},
			exec: async command => {
				if (command === 'pi') probes++;
				return {code: command === 'pi' && output ? 0 : 1, stdout: output, stderr: ''};
			}
		});
		expect(probes).toBe(1);
		const status = results.find(item => item.id === 'PiCli')!;
		const graph = projectSharedToolComponents([{...pi, ...status, id: 'PiCli'}]).find(item => item.id === 'CodeGraph')!;
		expect(Boolean(graph.injectByAgent?.pi.statusHint)).toBe(output !== '1.0.0');
		expect(pendingInjectChanges(graph, {pi: true})).toEqual(output === '1.0.0' ? [{ctx: 'pi', desired: true}] : []);
		const patch = uninstallSuccessPatch(graph, true);
		expect(patch.injectByAgent?.agy.statusHint).toBe('请先启动 Antigravity');
		expect(patch.injectByAgent?.pi.statusHint).toBe(graph.injectByAgent?.pi.statusHint);
	}
});

test('缺失的 Antigravity 共享文件、损坏的配置、命令假成功均不能标记为已接入', async () => {
	expect((await injectComponent('CodeGraph', 'agy', undefined, deps)).success).toBe(false);
	for (const [target, file] of [
		['pi', piMcpConfigPath()],
		['agy', agyMcpConfigPath()]
	] as const) {
		save(file, {mcpServers: []});
		expect((await injectComponent('CodeGraph', target, undefined, deps)).success).toBe(false);
		expect(read(file)).toEqual({mcpServers: []});
		save(file, {mcpServers: {}});
		const noop = async () => ({code: 0, stdout: '1.6.7', stderr: ''});
		expect((await injectComponent('CodeGraph', target, undefined, {exec: noop})).success).toBe(false);
	}
	expect(installedCodeGraphContexts()).toEqual([]);
});
