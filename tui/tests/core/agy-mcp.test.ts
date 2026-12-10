import {existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {agyMcpConfigPath} from '../../src/core/agy-mcp.js';
import {computeSharedStatus, computeStatus, disableServer, getServerDetail, persistMcpServer, removeServer} from '../../src/core/mcp.js';
import {loadVault, newEmptyVault, saveVault} from '../../src/core/mcp-vault.js';
import {claudeJsonPath, codexConfigPath, vaultPath} from '../../src/core/paths.js';
import {resetPiMcpNativeFact} from '../../src/core/pi-mcp-adapter.js';
import {addSharedMcpServer, applyMcpToggleTargets, removeSharedMcpServer, saveEditedMcpServer} from '../../src/services/mcp-service.js';
import {toggleDraftOf} from '../../src/views/mcp/mcp-view-actions.js';
import {createTempHome} from '../helpers/temp-home.js';

// Pi 未检测（unsupported）：本文件只验证 Antigravity 侧与 Claude/Codex 的共享语义。
const ID = 'bookclub';
const NEXT = {url: 'https://new.example/mcp', headers: {'api-key': 'NEW-TEST-KEY'}};
const OFF = {cc: false, cx: false, pi: false} as const;
let home: ReturnType<typeof createTempHome>;

function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, JSON.stringify(value));
}
function seedAgy(servers: Record<string, unknown>): void {
	writeJson(agyMcpConfigPath(), {sentinel: 'keep', mcpServers: servers});
}
function agyDoc(): {sentinel?: string; mcpServers: Record<string, Record<string, unknown>>} {
	return JSON.parse(readFileSync(agyMcpConfigPath(), 'utf8'));
}
function seedOthers(): void {
	writeJson(claudeJsonPath(), {sentinel: 'keep', mcpServers: {untouched: {command: 'keep'}}});
	mkdirSync(dirname(codexConfigPath()), {recursive: true});
	writeFileSync(codexConfigPath(), '# keep\nmodel = "keep"\n[mcp_servers.untouched]\ncommand = "keep"\n');
}
function bytes(paths: readonly string[]): readonly (string | null)[] {
	return paths.map(path => (existsSync(path) ? readFileSync(path, 'utf8') : null));
}
function agyRow(id: string) {
	return computeSharedStatus().find(row => row.Id === id)?.injectByAgent.agy;
}

beforeEach(() => {
	home = createTempHome('ccq-agy-mcp-');
	resetPiMcpNativeFact();
});

afterEach(() => {
	resetPiMcpNativeFact();
	home.restore();
	home.cleanup();
});

describe('Antigravity 共享 MCP 发现与启停', () => {
	test('原生 serverUrl/disabled 条目进入共享列表并补录为共享方言；列表刷新不写 Antigravity 文件', () => {
		seedAgy({
			remote: {
				serverUrl: 'https://a.example/mcp',
				headers: {Authorization: 'Bearer FILE-TOKEN'},
				timeoutSeconds: 600,
				disabled: true
			},
			local: {command: 'node', args: ['server.js']}
		});
		const before = readFileSync(agyMcpConfigPath(), 'utf8');
		const rows = computeSharedStatus();
		expect(rows.find(row => row.Id === 'remote')?.injectByAgent.agy).toEqual({active: false, disabled: true, supported: true});
		expect(rows.find(row => row.Id === 'local')?.injectByAgent.agy).toEqual({active: true, disabled: false, supported: true});
		expect(rows.find(row => row.Id === 'local')?.injectByAgent.cc.active).toBe(false);
		const vault = loadVault();
		expect(vault.servers.remote?.config).toEqual({
			url: 'https://a.example/mcp',
			headers: {Authorization: 'Bearer FILE-TOKEN'},
			timeoutSeconds: 600
		});
		expect(vault.servers.remote?.credentials).toEqual({values: {Authorization: 'Bearer FILE-TOKEN'}});
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe(before);
	});

	test('单侧启停只改 disabled，保留高级字段、其他 ID、根字段与其他 Agent 文件', () => {
		const entry = {command: 'node', args: ['x'], tools: {search: {eager: true, background: 'off'}}, enabledTools: ['search']};
		seedAgy({[ID]: entry, other: {command: 'keep'}});
		seedOthers();
		computeSharedStatus();
		const others = bytes([claudeJsonPath(), codexConfigPath()]);
		expect(applyMcpToggleTargets(ID, {...OFF, agy: false})).toEqual({ok: true, status: 'Applied'});
		expect(agyDoc()).toEqual({sentinel: 'keep', mcpServers: {[ID]: {...entry, disabled: true}, other: {command: 'keep'}}});
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true})).toEqual({ok: true, status: 'Applied'});
		expect(agyDoc()).toEqual({sentinel: 'keep', mcpServers: {[ID]: entry, other: {command: 'keep'}}});
		expect(bytes([claudeJsonPath(), codexConfigPath()])).toEqual(others);
	});

	test('启用缺失投影：按共享定义写入原生方言，type 去除、http_headers 转为 headers', () => {
		seedAgy({});
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {type: 'http', url: NEXT.url, http_headers: NEXT.headers}};
		saveVault(vault);
		expect(agyRow(ID)).toEqual({active: false, disabled: true, supported: true});
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true})).toEqual({ok: true, status: 'Applied'});
		expect(agyDoc().mcpServers[ID]).toEqual(NEXT);
	});

	test('同 Pi 的检测前提：mcp_config.json 不存在即未检测到 Antigravity，任何操作都不创建该文件', async () => {
		const {loadSharedMcpStatusAsync} = await import('../../src/services/mcp-service.js');
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {command: 'x'}};
		saveVault(vault);
		expect(agyRow(ID)?.supported).toBe(false);
		expect(agyRow(ID)?.reason).toContain('未检测到 Antigravity');
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true}).ok).toBe(false);
		await loadSharedMcpStatusAsync(async () => ({code: 1, stdout: '', stderr: ''}));
		expect(saveEditedMcpServer(ID, JSON.stringify({command: 'x', timeout: 30})).ok).toBe(true);
		expect(addSharedMcpServer('fresh', JSON.stringify({command: 'y'})).ok).toBe(true);
		expect(removeSharedMcpServer('fresh', true).ok).toBe(true);
		expect(existsSync(agyMcpConfigPath())).toBe(false);
	});

	test('原生条目类型非法或 URL 别名冲突：显示 unsupported，启停拒绝且零写盘，不补录共享库', () => {
		seedAgy({
			[ID]: {command: 'x', args: [1]},
			conflict: {serverUrl: 'https://a.example/mcp', url: 'https://b.example/mcp'}
		});
		const before = readFileSync(agyMcpConfigPath(), 'utf8');
		expect(agyRow(ID)?.supported).toBe(false);
		expect(agyRow(ID)?.reason).toContain('args');
		expect(agyRow('conflict')?.supported).toBe(false);
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true}).ok).toBe(false);
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe(before);
		expect(loadVault().servers[ID]).toBeUndefined();
	});

	test('损坏的 mcp_config.json：列表 unsupported，编辑与启停在任何写入前拒绝，错误不含原文', () => {
		seedOthers();
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {command: 'old'}};
		saveVault(vault);
		mkdirSync(dirname(agyMcpConfigPath()), {recursive: true});
		writeFileSync(agyMcpConfigPath(), '{"BROKEN-TEST-SECRET": ');
		// 列表刷新会合法补录 Claude runtime-only 条目到 vault，先刷新再取快照。
		expect(agyRow(ID)?.supported).toBe(false);
		const paths = [agyMcpConfigPath(), claudeJsonPath(), codexConfigPath(), vaultPath()];
		const before = bytes(paths);
		const saved = saveEditedMcpServer(ID, JSON.stringify(NEXT));
		const toggled = applyMcpToggleTargets(ID, {...OFF, agy: true});
		const removed = removeSharedMcpServer(ID, true);
		for (const result of [saved, toggled, removed]) {
			expect(result.ok).toBe(false);
			expect(JSON.stringify(result)).not.toContain('BROKEN-TEST-SECRET');
		}
		expect(bytes(paths)).toEqual(before);
	});

	test('原生创建的空 mcp_config.json 等同空文档：可管理，启用时写入有效 JSON', () => {
		mkdirSync(dirname(agyMcpConfigPath()), {recursive: true});
		writeFileSync(agyMcpConfigPath(), '');
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {command: 'x'}};
		saveVault(vault);
		expect(agyRow(ID)).toEqual({active: false, disabled: true, supported: true});
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true}).ok).toBe(true);
		expect(JSON.parse(readFileSync(agyMcpConfigPath(), 'utf8'))).toEqual({mcpServers: {[ID]: {command: 'x'}}});
	});

	test('配置目录是链接或 junction 时拒绝读取与写入，不触碰外部目标', () => {
		const external = join(home.path, 'external');
		seedAgy({[ID]: {command: 'x'}});
		renameSync(dirname(agyMcpConfigPath()), external);
		symlinkSync(external, dirname(agyMcpConfigPath()), process.platform === 'win32' ? 'junction' : 'dir');
		const before = readFileSync(join(external, 'mcp_config.json'), 'utf8');
		expect(agyRow(ID)?.supported ?? false).toBe(false);
		expect(applyMcpToggleTargets(ID, {...OFF, agy: false}).ok).toBe(false);
		expect(readFileSync(join(external, 'mcp_config.json'), 'utf8')).toBe(before);
	});
});

describe('与 Pi/Codex 对齐的原生行为', () => {
	test('原生未知字段放行：可开关且原样保留，并补录进共享库', () => {
		seedAgy({[ID]: {command: 'x', futureFlag: true}});
		expect(agyRow(ID)).toEqual({active: true, disabled: false, supported: true});
		expect(applyMcpToggleTargets(ID, {...OFF, agy: false}).ok).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'x', futureFlag: true, disabled: true});
		expect(loadVault().servers[ID]?.config).toEqual({command: 'x', futureFlag: true});
	});

	test('禁用缺失条目写入 disabled:true 投影（同 Codex/Pi），不是 no-op', () => {
		seedAgy({});
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {command: 'x'}};
		saveVault(vault);
		expect(disableServer(ID, 'agy').Success).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'x', disabled: true});
	});

	test('单上下文接口支持 agy：状态、详情、直接保存保留开关、单侧删除即禁用', () => {
		seedAgy({[ID]: {command: 'old', disabled: true}});
		expect(computeStatus('agy').find(row => row.Id === ID)?.Status).toBe('Disabled');
		expect(getServerDetail(ID, 'agy').config).toEqual({command: 'old', disabled: true});
		expect(persistMcpServer(ID, {command: 'new'}, {}, '', 'agy')).toMatchObject({Success: true, Status: 'Disabled'});
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'new', disabled: true});
		expect(loadVault().servers[ID]?.config).toEqual({command: 'new'});
		expect(applyMcpToggleTargets(ID, {...OFF, agy: true}).ok).toBe(true);
		expect(computeStatus('agy').find(row => row.Id === ID)?.Status).toBe('Active');
		expect(removeServer(ID, true, 'agy').Success).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'new', disabled: true});
	});
});

describe('打开页面时从共享库补写缺失投影', () => {
	const noPi = async () => ({code: 1, stdout: '', stderr: 'not found'});

	test('缺失且可表达的共享定义以 disabled:true 写入；已有条目与根字段不变；不可表达保持缺失；重复打开不重写', async () => {
		const {loadSharedMcpStatusAsync} = await import('../../src/services/mcp-service.js');
		seedAgy({mine: {command: 'native', tools: {t: {eager: true}}}});
		const vault = newEmptyVault();
		vault.servers.mine = {config: {command: 'shared'}};
		vault.servers.remote = {config: {type: 'http', url: NEXT.url, http_headers: NEXT.headers}};
		vault.servers.codexy = {config: {command: 'x', timeout: 30}};
		vault.servers.sse = {config: {type: 'sse', url: 'https://sse.example/mcp'}};
		saveVault(vault);
		const rows = await loadSharedMcpStatusAsync(noPi);
		expect(agyDoc()).toEqual({
			sentinel: 'keep',
			mcpServers: {
				mine: {command: 'native', tools: {t: {eager: true}}},
				remote: {...NEXT, disabled: true},
				codexy: {command: 'x', disabled: true}
			}
		});
		expect(rows.find(row => row.Id === 'remote')?.injectByAgent.agy).toEqual({active: false, disabled: true, supported: true});
		expect(rows.find(row => row.Id === 'sse')?.injectByAgent.agy.supported).toBe(false);
		const before = readFileSync(agyMcpConfigPath(), 'utf8');
		await loadSharedMcpStatusAsync(noPi);
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe(before);
	});

	test('空文件也补写；损坏文件不写且列表仍可用', async () => {
		const {loadSharedMcpStatusAsync} = await import('../../src/services/mcp-service.js');
		const vault = newEmptyVault();
		vault.servers[ID] = {config: {command: 'x'}};
		saveVault(vault);
		mkdirSync(dirname(agyMcpConfigPath()), {recursive: true});
		writeFileSync(agyMcpConfigPath(), '');
		await loadSharedMcpStatusAsync(noPi);
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'x', disabled: true});
		writeFileSync(agyMcpConfigPath(), '{"BROKEN":');
		const rows = await loadSharedMcpStatusAsync(noPi);
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe('{"BROKEN":');
		expect(rows.find(row => row.Id === ID)?.injectByAgent.agy.supported).toBe(false);
	});
});

describe('Antigravity 共享定义编辑、新增与全量删除', () => {
	test('已有条目整条替换并保留禁用；serverUrl/旧字段不残留；其他 ID 与根字段保留', () => {
		seedAgy({[ID]: {serverUrl: 'https://old.example/mcp', timeoutSeconds: 5, disabled: true}, keep: {command: 'keep'}});
		expect(saveEditedMcpServer(ID, JSON.stringify(NEXT))).toEqual({ok: true, status: 'Saved'});
		expect(agyDoc()).toEqual({sentinel: 'keep', mcpServers: {[ID]: {...NEXT, disabled: true}, keep: {command: 'keep'}}});
	});

	test('已开启条目替换后仍开启；缺失条目以 disabled:true 写入', () => {
		seedAgy({[ID]: {command: 'old'}});
		expect(saveEditedMcpServer(ID, JSON.stringify(NEXT)).ok).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual(NEXT);
		expect(saveEditedMcpServer('fresh', JSON.stringify({command: 'fresh-cmd', args: ['--x']})).ok).toBe(true);
		expect(agyDoc().mcpServers.fresh).toEqual({command: 'fresh-cmd', args: ['--x'], disabled: true});
	});

	test('写入时静默删除 Antigravity 不支持的字段（含认证），共享库保留完整定义', () => {
		seedAgy({[ID]: {command: 'old', disabled: true}});
		const incoming = {...NEXT, timeout: 15, exposure: 'direct', auth: {provider: 'p'}};
		expect(saveEditedMcpServer(ID, JSON.stringify(incoming)).ok).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual({...NEXT, disabled: true});
		expect(loadVault().servers[ID]?.config).toMatchObject({timeout: 15, exposure: 'direct'});
	});

	test('连接方式不支持（SSE）时该侧不写入、已有条目保持不变，其他侧照常保存', () => {
		seedAgy({[ID]: {command: 'old'}});
		const before = readFileSync(agyMcpConfigPath(), 'utf8');
		expect(saveEditedMcpServer(ID, JSON.stringify({...NEXT, type: 'sse'})).ok).toBe(true);
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe(before);
		expect(loadVault().servers[ID]?.config).toMatchObject({type: 'sse'});
		expect(saveEditedMcpServer('fresh', JSON.stringify({...NEXT, type: 'sse'})).ok).toBe(true);
		expect(agyDoc().mcpServers.fresh).toBeUndefined();
		expect(agyRow('fresh')?.supported).toBe(false);
	});

	test('定义本身错误（args/env 类型、矛盾别名）对任何一侧都无效，仍在写入前拒绝', () => {
		seedAgy({[ID]: {command: 'old'}});
		const before = readFileSync(agyMcpConfigPath(), 'utf8');
		for (const config of [
			{command: 'x', args: [1]},
			{command: 'x', env: {K: 1}},
			{...NEXT, http_headers: {'api-key': 'OTHER'}}
		]) {
			expect(saveEditedMcpServer(ID, JSON.stringify(config)).ok).toBe(false);
		}
		expect(readFileSync(agyMcpConfigPath(), 'utf8')).toBe(before);
	});

	test('新增：不支持的字段写入时删除，以禁用投影写入；共享库保留完整定义', () => {
		seedAgy({});
		expect(addSharedMcpServer('fresh', JSON.stringify({command: 'x', timeout: 30})).ok).toBe(true);
		expect(loadVault().servers.fresh?.config).toEqual({command: 'x', timeout: 30});
		expect(agyDoc().mcpServers.fresh).toEqual({command: 'x', disabled: true});
	});

	test('同 Pi：其他侧未知字段（如 Codex startup_timeout_sec）放行写入，不判为不可表达', () => {
		seedAgy({[ID]: {command: 'old'}});
		expect(saveEditedMcpServer(ID, JSON.stringify({command: 'x', startup_timeout_sec: 30})).ok).toBe(true);
		expect(agyDoc().mcpServers[ID]).toEqual({command: 'x', startup_timeout_sec: 30});
	});

	test('新增：Antigravity 同名条目视为已存在；新 ID 写入禁用投影', () => {
		seedAgy({dup: {command: 'x'}});
		const duplicate = addSharedMcpServer('dup', JSON.stringify({command: 'y'}));
		expect(duplicate.ok).toBe(false);
		expect(loadVault().servers.dup).toBeUndefined();
		expect(addSharedMcpServer('fresh', JSON.stringify({command: 'y'})).ok).toBe(true);
		expect(agyDoc().mcpServers).toEqual({dup: {command: 'x'}, fresh: {command: 'y', disabled: true}});
	});

	test('全量删除包含 Antigravity 同名条目，保留其他 ID 与根字段', () => {
		seedAgy({[ID]: {command: 'x'}, keep: {command: 'keep'}});
		writeJson(claudeJsonPath(), {mcpServers: {[ID]: {command: 'x'}}});
		computeSharedStatus();
		expect(removeSharedMcpServer(ID, true).ok).toBe(true);
		expect(agyDoc()).toEqual({sentinel: 'keep', mcpServers: {keep: {command: 'keep'}}});
		expect(loadVault().servers[ID]).toBeUndefined();
		expect(JSON.parse(readFileSync(claudeJsonPath(), 'utf8')).mcpServers[ID]).toBeUndefined();
	});
});

test('补录的 Antigravity 专有认证/超时字段写入 Pi 时静默删除，Pi 可正常开启', async () => {
	const {detectPiMcpNative} = await import('../../src/core/pi-mcp-adapter.js');
	await detectPiMcpNative(async () => ({code: 0, stdout: '1.0.0', stderr: ''}));
	seedAgy({
		adc: {serverUrl: 'https://x.googleapis.com/mcp', authProviderType: 'google_credentials'},
		slow: {command: 'node', timeoutSeconds: 900}
	});
	const rows = computeSharedStatus();
	for (const id of ['adc', 'slow']) {
		const pi = rows.find(row => row.Id === id)?.injectByAgent.pi;
		expect(pi?.supported).toBe(true);
	}
	expect(applyMcpToggleTargets('adc', {cc: false, cx: false, pi: true, agy: true}).ok).toBe(true);
	const {piMcpConfigPath} = await import('../../src/core/paths.js');
	expect(JSON.parse(readFileSync(piMcpConfigPath(), 'utf8')).mcpServers.adc).toEqual({url: 'https://x.googleapis.com/mcp'});
});

test('开关弹窗草稿包含 Antigravity 当前状态', () => {
	seedAgy({[ID]: {command: 'x'}});
	const row = computeSharedStatus().find(item => item.Id === ID)!;
	expect(toggleDraftOf(row)).toEqual({cc: false, cx: false, pi: false, agy: true});
});
