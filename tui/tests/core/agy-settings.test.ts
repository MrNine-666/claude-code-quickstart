import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {createTempHome} from '../helpers/temp-home.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-设置-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});

function seed(value: unknown): string {
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, JSON.stringify(value));
	return path;
}

test('供应商公开操作保存原生模式与模型；恢复默认移除旧值并保留通用设置、gcp 与未知字段', async () => {
	const {loadAgyProvider, saveAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const path = seed({showTips: false, gcp: {private: 'LOCAL-LOGIN'}, future: {keep: 1}});
	const provider = {
		modelProvider: 'gemini' as const,
		model: 'Local label',
		customModelsConfig: {
			customModels: {
				local: {
					modelName: 'gemini-api://https://example.com/v1/models/model-id',
					label: 'Local label',
					maxTokens: 4096,
					modelFeatures: {supportsThinking: false}
				}
			}
		}
	};
	expect(saveAgyProvider(JSON.stringify(provider)).ok).toBe(true);
	const loaded = loadAgyProvider();
	expect(loaded.ok).toBe(true);
	if (loaded.ok) expect(loaded.data).toEqual(provider);
	expect(saveAgyProvider('{}').ok).toBe(true);
	expect(loadAgyProvider()).toMatchObject({ok: true, data: {}});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({showTips: false, gcp: {private: 'LOCAL-LOGIN'}, future: {keep: 1}});
});

test('配置服务只编辑通用字段；损坏文件拒写且错误不泄露原文', async () => {
	const {readCurrentConfigText, saveConfigText} = await import('../../src/services/config-service.js');
	const path = seed({modelProvider: 'gemini', model: 'Label', gcp: {token: 'LOCAL-LOGIN'}, future: 'UNKNOWN', showTips: true});
	expect(JSON.parse(readCurrentConfigText('agy'))).toEqual({showTips: true});
	expect(saveConfigText('{"showTips":false,"permissions":{"deny":["command(rm *)"]}}', 'agy').ok).toBe(true);
	expect(JSON.parse(readCurrentConfigText('agy'))).toEqual({showTips: false, permissions: {deny: ['command(rm *)']}});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
		modelProvider: 'gemini',
		model: 'Label',
		gcp: {token: 'LOCAL-LOGIN'},
		future: 'UNKNOWN'
	});
	expect(saveConfigText('{"gcp":{}}', 'agy').ok).toBe(false);
	const broken = '{"gcp":{"token":"BROKEN-SECRET"},';
	writeFileSync(path, broken);
	const result = saveConfigText('{}', 'agy');
	expect(result.ok).toBe(false);
	expect(JSON.stringify(result)).not.toContain('BROKEN-SECRET');
	expect(readCurrentConfigText('agy')).not.toContain('BROKEN-SECRET');
	expect(readFileSync(path, 'utf8')).toBe(broken);
});

test('未接入模块明确拒绝 agy，不触碰既有三侧配置', async () => {
	const prompts = await import('../../src/services/prompts-service.js');
	const mcp = await import('../../src/core/mcp.js');
	const {skillsAgentOf} = await import('../../src/core/skills.js');
	const {injectComponent} = await import('../../src/core/tools-manage.js');
	const {createProviderViewAdapter} = await import('../../src/views/provider/provider-view-adapter.js');
	expect(prompts.saveRules('MUST NOT WRITE', 'agy').ok).toBe(false);
	expect(() => prompts.getRulesPath('agy')).toThrow('Antigravity');
	// 共享 MCP 已接入（行为见 agy-mcp.test.ts）：无共享定义的启用失败且不写文件。
	expect(mcp.enableServer('test', 'agy').Success).toBe(false);
	expect(existsSync(join(home.path, '.gemini/config/mcp_config.json'))).toBe(false);
	// 共享 Skills 已接入（行为见 agy-skills.test.ts）：映射到上游原生 selector。
	expect(skillsAgentOf('agy')).toBe('antigravity-cli');
	expect((await injectComponent('CodeGraph', 'agy')).success).toBe(false);
	expect(
		createProviderViewAdapter('agy')
			.loadDisplay()
			.profiles.map(profile => profile.key)
	).toEqual([]);
	const {parseCli} = await import('../../src/cli/argv.js');
	expect(parseCli(['ls', '--tool', 'agy']).kind).toBe('unknown');
	expect(parseCli(['use', 'test', '--tool', 'agy']).kind).toBe('unknown');
	expect(parseCli(['ls'])).toEqual({kind: 'ls', tool: 'claude'});
});

test('缺失文件只读不创建，首次保存可重读，坏类型与带凭据模型 URI 拒绝且不泄露', async () => {
	const {loadAgyProvider, saveAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const {saveConfigText} = await import('../../src/services/config-service.js');
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	expect(loadAgyProvider()).toEqual({ok: true, data: {}});
	expect(existsSync(path)).toBe(false);
	expect(saveConfigText('{"historySize":0,"showTips":false}', 'agy').ok).toBe(true);
	expect(loadAgyProvider().ok).toBe(true);
	const before = readFileSync(path, 'utf8');
	for (const text of [
		'{"modelProvider":"other"}',
		'{"customModelsConfig":{"customModels":{"x":{"modelName":"gemini-api://user:URI-SECRET@host/models/id"}}}}',
		'{"customModelsConfig":{"customModels":{"x":{"modelName":"gemini-api://https://user:URI-SECRET@host/models/id"}}}}',
		'{"model":7}'
	]) {
		const saved = saveAgyProvider(text);
		expect(saved.ok).toBe(false);
		expect(JSON.stringify(saved)).not.toContain('URI-SECRET');
	}
	expect(saveConfigText('{"historySize":-2}', 'agy').ok).toBe(false);
	expect(saveConfigText('{"permissions":{"allow":["not-a-native-rule"]}}', 'agy').ok).toBe(false);
	expect(readFileSync(path, 'utf8')).toBe(before);
	for (const invalid of ['[]', '{"modelProvider":"BAD-SECRET"}', '{"showTips":"BAD-SECRET"}']) {
		writeFileSync(path, invalid);
		const result = loadAgyProvider();
		expect(result.ok).toBe(false);
		expect(JSON.stringify(result)).not.toContain('BAD-SECRET');
		expect(saveConfigText('{}', 'agy').ok).toBe(false);
		expect(readFileSync(path, 'utf8')).toBe(invalid);
	}
});

test('设置路径含链接或 junction 时拒绝读写，不跟随到外部配置', async () => {
	const {loadAgyProvider, saveAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const external = join(home.path, 'outside');
	mkdirSync(external);
	writeFileSync(join(external, 'settings.json'), '{"model":"EXTERNAL-SECRET"}');
	mkdirSync(join(home.path, '.gemini'));
	symlinkSync(external, join(home.path, '.gemini/antigravity-cli'), process.platform === 'win32' ? 'junction' : 'dir');
	expect(loadAgyProvider().ok).toBe(false);
	expect(saveAgyProvider('{}').ok).toBe(false);
	expect(readFileSync(join(external, 'settings.json'), 'utf8')).toBe('{"model":"EXTERNAL-SECRET"}');
});

test('原生模型投影编辑不改变供应商模式；默认恢复保留通用和本机字段', async () => {
	const {saveAgyModelSettings, loadAgyProvider, saveAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const path = seed({modelProvider: 'gemini', model: 'Old', showTips: false, gcp: {token: 'LOCAL-LOGIN'}, future: 1});
	expect(saveAgyModelSettings('{"model":"New"}').ok).toBe(true);
	expect(loadAgyProvider()).toMatchObject({ok: true, data: {modelProvider: 'gemini', model: 'New'}});
	expect(saveAgyModelSettings('{"modelProvider":""}').ok).toBe(false);
	expect(saveAgyModelSettings('{}').ok).toBe(true);
	expect(loadAgyProvider()).toMatchObject({ok: true, data: {modelProvider: 'gemini'}});
	expect(saveAgyProvider('{}').ok).toBe(true);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({showTips: false, gcp: {token: 'LOCAL-LOGIN'}, future: 1});
});

test('当前进程环境不能制造供应商配置或官方授权', async () => {
	const keys = ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH'];
	const before = keys.map(key => process.env[key]);
	try {
		process.env.GEMINI_API_KEY = 'FAKE-ENV-SECRET';
		process.env.GOOGLE_GEMINI_BASE_URL = 'https://FAKE-SECRET.example';
		process.env.AGY_ADC_AUTH = 'true';
		const {loadAgyProviderDisplay} = await import('../../src/services/agy-provider-service.js');
		const display = loadAgyProviderDisplay();
		expect(display).toMatchObject({profiles: [], activeKey: '', hasProviders: false});
		expect(JSON.stringify(display)).not.toContain('FAKE-ENV-SECRET');
		expect(JSON.stringify(display)).not.toContain('FAKE-SECRET.example');
		process.env.GEMINI_API_KEY = ' ';
		expect(loadAgyProviderDisplay().profiles).toEqual([]);
	} finally {
		keys.forEach((key, index) => {
			if (before[index] === undefined) delete process.env[key];
			else process.env[key] = before[index];
		});
	}
});
