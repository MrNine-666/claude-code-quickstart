import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {agyMcpConfigPath} from '../../src/core/agy-mcp.js';
import type {BundlePayload, BundleSection} from '../../src/core/config-transfer.js';
import {applyConfigTransferImport, planConfigTransferExport, planConfigTransferImport} from '../../src/core/config-transfer-plan.js';
import {loadVault, newEmptyVault, saveVault, type McpVaultServerEntry} from '../../src/core/mcp-vault.js';
import {claudeJsonPath, codexConfigPath, vaultPath} from '../../src/core/paths.js';
import {resetPiMcpNativeFact} from '../../src/core/pi-mcp-adapter.js';
import {createTempHome} from '../helpers/temp-home.js';

// Pi 不可用：只观察共享库与 Antigravity/Claude/Codex 侧。
const noPi = async () => ({code: 1, stdout: '', stderr: 'not found'});
const OPTIONS = {piPackages: {exec: noPi}};
const EXA_URL = 'https://mcp.exa.ai/mcp';
let home: ReturnType<typeof createTempHome>;

function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, JSON.stringify(value));
}
function seedAgy(servers: Record<string, unknown>): void {
	writeJson(agyMcpConfigPath(), {sentinel: 'keep', mcpServers: servers});
}
function agyServers(): Record<string, Record<string, unknown>> {
	return JSON.parse(readFileSync(agyMcpConfigPath(), 'utf8')).mcpServers;
}
function seedVault(servers: Record<string, McpVaultServerEntry>): void {
	const vault = newEmptyVault();
	Object.assign(vault.servers, servers);
	saveVault(vault);
}
function payload(sections: readonly BundleSection[], containsCredentials = false): BundlePayload {
	return {createdAt: '2026-12-10T00:00:00Z', createdBy: {name: 'ccq', version: 'test', platform: 'test'}, containsCredentials, sections};
}
function library(servers: readonly {id: string; config: Record<string, unknown>}[]): BundleSection {
	return {tool: 'ccq', category: 'mcp-library', data: {schemaVersion: 1, containsCredentials: false, servers}};
}
function activation(servers: readonly {id: string; enabled: boolean}[]): BundleSection {
	return {tool: 'agy', category: 'mcp', data: {format: 'activation', servers}};
}
const snapshot = () =>
	[vaultPath(), claudeJsonPath(), codexConfigPath(), agyMcpConfigPath()].map(path =>
		existsSync(path) ? readFileSync(path, 'utf8') : null
	);

beforeEach(() => {
	home = createTempHome('ccq-agy-mcp-transfer-');
	resetPiMcpNativeFact();
});

afterEach(() => {
	resetPiMcpNativeFact();
	home.restore();
	home.cleanup();
});

test('导出：Antigravity-only 条目补录进共享库（serverUrl 归一），agy:mcp 只含 {id, enabled}', async () => {
	seedAgy({remote: {serverUrl: EXA_URL, disabled: true}, local: {command: 'node'}});
	const plan = await planConfigTransferExport(
		{
			categories: [
				{tool: 'ccq', category: 'mcp-library'},
				{tool: 'agy', category: 'mcp'}
			],
			includeCredentials: true
		},
		{backfillMcp: true}
	);
	if (!plan.ok) throw new Error(plan.error);
	const [libraryData, agyData] = plan.data.sections.map(section => section.data as Record<string, any>);
	expect(libraryData?.servers).toMatchObject([
		{id: 'local', config: {command: 'node'}},
		{id: 'remote', config: {url: EXA_URL}}
	]);
	expect(agyData).toEqual({
		format: 'activation',
		servers: [
			{id: 'local', enabled: true},
			{id: 'remote', enabled: false}
		]
	});
});

describe('共享库导入同步 Antigravity 定义', () => {
	test('旧包无 agy 分类：库导入仍按同一原则投影（已有替换并保留开关、缺失禁用写入、不支持字段删除、连接方式不支持保持缺失），预览零写且说明影响', async () => {
		seedAgy({exa: {serverUrl: 'https://old.example/mcp', disabled: true}, keep: {command: 'keep'}});
		const bundle = payload([
			library([
				{id: 'exa', config: {url: EXA_URL}},
				{id: 'fresh', config: {command: 'fresh-cmd'}},
				{id: 'codexy', config: {command: 'x', timeout: 30}},
				{id: 'sse', config: {type: 'sse', url: 'https://sse.example/mcp'}}
			])
		]);
		const before = snapshot();
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		expect(snapshot()).toEqual(before);
		expect(plan.data.items.map(item => `${item.tool}:${item.category}`)).toEqual(['ccq:mcp-library']);
		const warnings = plan.data.items[0]!.warnings.join('\n');
		expect(warnings).toContain('Antigravity');
		expect(warnings).toContain('sse');
		const outcome = await applyConfigTransferImport(bundle, plan.data, [], OPTIONS);
		expect(outcome.ok && outcome.data.status).toBe('complete');
		expect(agyServers()).toEqual({
			exa: {url: EXA_URL, disabled: true},
			keep: {command: 'keep'},
			fresh: {command: 'fresh-cmd', disabled: true},
			codexy: {command: 'x', disabled: true}
		});
		const again = await planConfigTransferImport(bundle, OPTIONS);
		expect(again.ok && again.data.items[0]?.status).toBe('unchanged');
	});

	test('跳过 agy:mcp 不阻止已选共享库同步定义；已开启条目保持开启', async () => {
		seedAgy({exa: {serverUrl: 'https://old.example/mcp'}});
		const bundle = payload([library([{id: 'exa', config: {url: EXA_URL}}]), activation([{id: 'exa', enabled: false}])]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		const outcome = await applyConfigTransferImport(bundle, plan.data, [{tool: 'agy', category: 'mcp', action: 'skip'}], OPTIONS);
		expect(outcome.ok && outcome.data.completed).toEqual([{tool: 'ccq', category: 'mcp-library'}]);
		expect(agyServers().exa).toEqual({url: EXA_URL});
	});

	test('已有 Antigravity 条目：包内定义的不支持字段写入时删除；连接方式不支持时该条目保持不变', async () => {
		seedAgy({exa: {command: 'old'}, sse: {command: 'keep-old'}});
		const bundle = payload([
			library([
				{id: 'exa', config: {url: EXA_URL, timeout: 5}},
				{id: 'sse', config: {type: 'sse', url: 'https://sse.example/mcp'}}
			])
		]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.data.items[0]?.status).not.toBe('blocked');
		const outcome = await applyConfigTransferImport(bundle, plan.data, [], OPTIONS);
		expect(outcome.ok && outcome.data.status).toBe('complete');
		expect(agyServers()).toEqual({exa: {url: EXA_URL}, sse: {command: 'keep-old'}});
	});

	test('未检测到 Antigravity 时库导入不创建 mcp_config.json，也不提示 Antigravity 同步', async () => {
		const bundle = payload([library([{id: 'exa', config: {url: EXA_URL}}])]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.data.items[0]!.warnings.join('\n')).not.toContain('Antigravity');
		const outcome = await applyConfigTransferImport(bundle, plan.data, [], OPTIONS);
		expect(outcome.ok && outcome.data.status).toBe('complete');
		expect(existsSync(agyMcpConfigPath())).toBe(false);
	});

	test('损坏的 mcp_config.json 使库分类阻断，原字节不变', async () => {
		mkdirSync(dirname(agyMcpConfigPath()), {recursive: true});
		writeFileSync(agyMcpConfigPath(), '{"BROKEN-TEST-SECRET":');
		const bundle = payload([library([{id: 'exa', config: {url: EXA_URL}}])]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.data.items[0]?.status).toBe('blocked');
		expect(JSON.stringify(plan.data)).not.toContain('BROKEN-TEST-SECRET');
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe('{"BROKEN-TEST-SECRET":');
	});
});

describe('agy:mcp 开关分类', () => {
	test('按包内状态启停（缺失+关闭写禁用投影，同 Codex/Pi）；契约缺失 id 跳过；不可表达在执行时跳过', async () => {
		seedVault({
			exa: {config: {url: EXA_URL}, permissions: []},
			ctx: {config: {command: 'ctx-cmd'}, permissions: []},
			off: {config: {command: 'off-cmd'}, permissions: []}
		});
		seedAgy({ctx: {command: 'ctx-cmd'}});
		const bundle = payload([
			library([{id: 'sse', config: {type: 'sse', url: 'https://sse.example/mcp'}}]),
			activation([
				{id: 'exa', enabled: true},
				{id: 'ctx', enabled: false},
				{id: 'ghost', enabled: true},
				{id: 'sse', enabled: true},
				{id: 'off', enabled: false}
			])
		]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		const item = plan.data.items.find(candidate => candidate.tool === 'agy')!;
		expect(item.defaultAction).toBe('replace');
		// 同 Pi：预览只检查能力；本机尚无的包内契约在执行时才按真实共享库判定。
		expect(item.identities).toMatchObject({added: ['exa', 'sse', 'off'], replaced: ['ctx'], skipped: ['ghost']});
		const outcome = await applyConfigTransferImport(bundle, plan.data, [], OPTIONS);
		expect(outcome.ok && outcome.data.status).toBe('complete');
		expect(outcome.ok && outcome.data.warnings.join('\n')).toContain('sse');
		expect(agyServers()).toEqual({
			ctx: {command: 'ctx-cmd', disabled: true},
			exa: {url: EXA_URL},
			off: {command: 'off-cmd', disabled: true}
		});
		expect(loadVault().servers.sse?.config).toEqual({type: 'sse', url: 'https://sse.example/mcp'});
	});

	test('后续 agy:mcp 失败时恢复本分类，保留已完成的共享库结果', async () => {
		seedAgy({});
		const bundle = payload([library([{id: 'exa', config: {url: EXA_URL}}]), activation([{id: 'exa', enabled: true}])]);
		const plan = await planConfigTransferImport(bundle, OPTIONS);
		if (!plan.ok) throw new Error(plan.error);
		// Real IO failure for the second category only: its transaction parent is a regular file.
		const unavailable = join(home.path, 'not-a-directory');
		writeFileSync(unavailable, 'sentinel');
		const outcome = await applyConfigTransferImport(bundle, plan.data, [], {
			...OPTIONS,
			get tempDir() {
				return agyServers().exa ? unavailable : join(home.path, 'transactions');
			}
		});
		if (!outcome.ok) throw new Error(outcome.error);
		expect(outcome.data.status).toBe('partial');
		expect(outcome.data.completed).toEqual([{tool: 'ccq', category: 'mcp-library'}]);
		expect(outcome.data.failed).toMatchObject([{tool: 'agy', category: 'mcp', restored: true}]);
		expect(agyServers().exa).toEqual({url: EXA_URL, disabled: true});
	});
});
