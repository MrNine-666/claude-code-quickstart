import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync} from 'node:fs';
import type {BundlePayload, BundleSection} from '../../src/core/config-transfer.js';
import {dirname, join} from 'node:path';
import {createTempHome} from '../helpers/temp-home.js';
import * as agyProviders from '../../src/services/agy-provider-service.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-transfer-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});
const categories = [
	{tool: 'agy', category: 'providers'},
	{tool: 'agy', category: 'settings'}
] as const;
function seed(value: unknown): string {
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, JSON.stringify(value));
	return path;
}

test('系统设置服务两分类往返：预览零写、排除登录态与未知字段、skip 保留本机内容', async () => {
	const {createConfigTransferService} = await import('../../src/services/config-transfer-service.js');
	const {loadAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const {readCurrentConfigText} = await import('../../src/services/config-service.js');
	const path = seed({
		modelProvider: 'gemini',
		model: 'Label',
		showTips: false,
		gcp: {secret: 'NEVER-EXPORT'},
		unknownAuth: 'UNKNOWN-SECRET',
		trustedWorkspaces: ['/local/trust']
	});
	const service = createConfigTransferService();
	const prepared = await service.prepareExport({categories});
	expect(prepared.ok).toBe(true);
	if (!prepared.ok) return;
	const backup = join(home.path, 'roundtrip.ccq-backup');
	expect((await service.writeExport({targetPath: backup, categories, password: '', encrypt: false})).ok).toBe(true);
	const bundle = readFileSync(backup, 'utf8');
	expect(bundle).not.toContain('NEVER-EXPORT');
	expect(bundle).not.toContain('UNKNOWN-SECRET');
	expect(bundle).not.toContain('/local/trust');
	seed({modelProvider: '', model: 'Local', showTips: true, notifications: true, gcp: {private: 'KEEP'}, future: 9});
	const before = readFileSync(path, 'utf8');
	const preview = await service.loadImport({bundlePath: backup, password: ''});
	expect(preview.ok).toBe(true);
	expect(readFileSync(path, 'utf8')).toBe(before);
	const applied = await service.applyImport([
		{tool: 'agy', category: 'providers', action: 'merge'},
		{tool: 'agy', category: 'settings', action: 'skip'}
	]);
	expect(applied.ok).toBe(true);
	if (applied.ok) expect(applied.data.completed).toEqual([categories[0]]);
	expect(loadAgyProvider()).toMatchObject({ok: true, data: {modelProvider: 'gemini', model: 'Label'}});
	expect(JSON.parse(readCurrentConfigText('agy'))).toMatchObject({showTips: true, notifications: true});
	expect((await service.loadImport({bundlePath: backup, password: ''})).ok).toBe(true);
	const complete = await service.applyImport(categories.map(identity => ({...identity, action: 'merge' as const})));
	expect(complete.ok).toBe(true);
	if (complete.ok) expect(complete.data.status).toBe('complete');
	expect(JSON.parse(readCurrentConfigText('agy'))).toMatchObject({showTips: false, notifications: true});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({gcp: {private: 'KEEP'}, future: 9});
});

function payload(sections: readonly BundleSection[], containsCredentials = true): BundlePayload {
	return {createdAt: '2026-12-08T00:00:00Z', createdBy: {name: 'ccq', version: 'test', platform: 'test'}, containsCredentials, sections};
}

test('默认模式/模型可迁移；包外模型定义与通用字段保留，未知分类不凭空出现', async () => {
	const {planConfigTransferExport, planConfigTransferImport, applyConfigTransferImport} = await import(
		'../../src/core/config-transfer-plan.js'
	);
	const path = seed({showTips: false});
	const exported = await planConfigTransferExport({categories, includeCredentials: false});
	expect(exported.ok).toBe(true);
	if (!exported.ok) return;
	seed({modelProvider: 'gemini', model: 'Old', notifications: true, gcp: {token: 'LOCAL'}});
	const bundle = payload(exported.data.sections, false);
	const planned = await planConfigTransferImport(bundle);
	expect(planned.ok).toBe(true);
	if (!planned.ok) return;
	const result = await applyConfigTransferImport(bundle, planned.data);
	expect(result.ok).toBe(true);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({showTips: false, notifications: true, gcp: {token: 'LOCAL'}});
	const old = await planConfigTransferImport(payload([{tool: 'ccq', category: 'system-settings', data: {autoUpdate: false}}]));
	expect(old.ok).toBe(true);
	if (old.ok) expect(old.data.items.some(item => item.tool === 'agy')).toBe(false);
});

test('预览阻断损坏、链接和混入 gcp/未知字段的分类；确认后文件变化拒绝全部写入', async () => {
	const {planConfigTransferImport, applyConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const path = seed({showTips: true, gcp: {local: 'LOCAL-SECRET'}});
	const incoming = payload([{tool: 'agy', category: 'settings', data: {text: '{"showTips":false}'}}]);
	const before = readFileSync(path, 'utf8');
	const preview = await planConfigTransferImport(incoming);
	expect(preview.ok).toBe(true);
	if (!preview.ok) return;
	expect(readFileSync(path, 'utf8')).toBe(before);
	seed({showTips: true, future: 1});
	const stale = await applyConfigTransferImport(incoming, preview.data);
	expect(stale.ok).toBe(false);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({showTips: true, future: 1});
	for (const text of ['{"gcp":{"secret":"INCOMING-SECRET"}}', '{"unknownAuth":"INCOMING-SECRET"}']) {
		const blocked = await planConfigTransferImport(payload([{tool: 'agy', category: 'settings', data: {text}}]));
		expect(blocked.ok).toBe(true);
		if (blocked.ok) expect(blocked.data.items[0]?.status).toBe('blocked');
		expect(JSON.stringify(blocked)).not.toContain('INCOMING-SECRET');
	}
	writeFileSync(path, '{"token":"BROKEN-SECRET",');
	const bad = await planConfigTransferImport(incoming);
	expect(bad.ok).toBe(true);
	if (bad.ok) expect(bad.data.items[0]?.status).toBe('blocked');
	expect(JSON.stringify(bad)).not.toContain('BROKEN-SECRET');
	const external = join(home.path, 'external');
	renameSync(dirname(path), external);
	symlinkSync(external, dirname(path), process.platform === 'win32' ? 'junction' : 'dir');
	const linked = await planConfigTransferImport(incoming);
	expect(linked.ok).toBe(true);
	if (linked.ok) expect(linked.data.items[0]?.status).toBe('blocked');
	expect(readFileSync(join(external, 'settings.json'), 'utf8')).toBe('{"token":"BROKEN-SECRET",');
});

test('文件凭据受 opt-out 控制，整个 gcp 与未知嵌套认证从不导出', async () => {
	const {planConfigTransferExport} = await import('../../src/core/config-transfer-plan.js');
	seed({
		sandboxProxy: {http: {address: 'proxy.test:3128', certFile: 'ca.pem', username: 'proxy-user', password: 'PROXY-SECRET'}},
		gcp: {nested: {password: 'LOGIN-SECRET'}},
		future: {token: 'UNKNOWN-SECRET'}
	});
	const included = await planConfigTransferExport({categories: [categories[1]], includeCredentials: true});
	expect(included.ok).toBe(true);
	if (!included.ok) return;
	expect(included.data.containsCredentials).toBe(true);
	expect(JSON.stringify(included.data.sections)).toContain('PROXY-SECRET');
	expect(JSON.stringify(included.data.sections)).not.toContain('LOGIN-SECRET');
	expect(JSON.stringify(included.data.sections)).not.toContain('UNKNOWN-SECRET');
	const excluded = await planConfigTransferExport({categories: [categories[1]], includeCredentials: false});
	expect(excluded.ok).toBe(true);
	if (!excluded.ok) return;
	expect(excluded.data.containsCredentials).toBe(false);
	expect(JSON.stringify(excluded)).not.toContain('PROXY-SECRET');
});

test('后续分类失败不抹掉同文档的供应商/设置成功结果；导入事务不复制 gcp 到 temp', async () => {
	const {planConfigTransferImport, applyConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const path = seed({showTips: true, gcp: {local: 'NEVER-SNAPSHOT'}, future: 4});
	// Real IO failure: the requested transaction parent is a regular file, not a directory.
	const unavailable = join(home.path, 'not-a-directory');
	writeFileSync(unavailable, 'sentinel');
	const incoming = payload([
		{tool: 'agy', category: 'providers', data: {text: '{"modelProvider":"gemini"}'}},
		{tool: 'agy', category: 'settings', data: {text: '{"showTips":false}'}}
	]);
	const plan = await planConfigTransferImport(incoming);
	expect(plan.ok).toBe(true);
	if (!plan.ok) return;
	const {loadAgyProvider} = await import('../../src/services/agy-provider-service.js');
	const outcome = await applyConfigTransferImport(incoming, plan.data, [], {
		get tempDir() {
			const provider = loadAgyProvider();
			return provider.ok && provider.data.modelProvider === 'gemini' ? unavailable : join(home.path, 'transactions');
		}
	});
	expect(outcome.ok).toBe(true);
	if (!outcome.ok) return;
	expect(outcome.data.status).toBe('partial');
	expect(outcome.data.completed).toEqual([categories[0]]);
	expect(outcome.data.failed).toMatchObject([{tool: 'agy', category: 'settings', restored: true}]);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
		modelProvider: 'gemini',
		showTips: true,
		gcp: {local: 'NEVER-SNAPSHOT'},
		future: 4
	});
});

test('自定义模型 identity 为原型属性名时仍按原生 map 往返，不丢失条目', async () => {
	const {planConfigTransferImport, applyConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const {loadAgyProvider} = await import('../../src/services/agy-provider-service.js');
	seed({customModelsConfig: {customModels: {local: {modelName: 'gemini-api://local.test/models/existing'}}}});
	const text = '{"customModelsConfig":{"customModels":{"__proto__":{"modelName":"gemini-api://other.test/models/new"}}}}';
	const incoming = payload([{tool: 'agy', category: 'providers', data: {text}}]);
	const plan = await planConfigTransferImport(incoming);
	expect(plan.ok).toBe(true);
	if (!plan.ok) return;
	const applied = await applyConfigTransferImport(incoming, plan.data);
	expect(applied.ok).toBe(true);
	if (applied.ok) expect(applied.data.status).toBe('complete');
	const loaded = loadAgyProvider();
	expect(loaded.ok).toBe(true);
	if (loaded.ok) expect(Object.hasOwn((loaded.data.customModelsConfig as {customModels: object}).customModels, '__proto__')).toBe(true);
});

test('同文档分类恢复仅恢复自己的投影，保留先前成功分类与当前本机字段', async () => {
	const {restoreAgySettingsProjection} = await import('../../src/core/agy-settings.js');
	const path = seed({modelProvider: 'gemini', model: 'SAVED-PROVIDER', showTips: false, gcp: {token: 'LOCAL'}, future: 8});
	expect(restoreAgySettingsProjection('settings', {showTips: true}, true)).toBe(true);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
		modelProvider: 'gemini',
		model: 'SAVED-PROVIDER',
		showTips: true,
		gcp: {token: 'LOCAL'},
		future: 8
	});
	expect(restoreAgySettingsProjection('providers', {model: '', modelProvider: ''}, true)).toBe(true);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
		model: '',
		modelProvider: '',
		showTips: true,
		gcp: {token: 'LOCAL'},
		future: 8
	});
});

test('多供应商随 providers 分类迁移，凭据 opt-out 保留本机 Key，导入不激活或改用户环境', async () => {
	const {planConfigTransferExport, planConfigTransferImport, applyConfigTransferImport} = await import(
		'../../src/core/config-transfer-plan.js'
	);
	const profile = {env: {GEMINI_API_KEY: 'PROFILE-SECRET', GOOGLE_GEMINI_BASE_URL: 'https://profile.test'}, model: 'Profile model'};
	expect(agyProviders.saveAgyProviderProfile('acme', JSON.stringify(profile), 'add').ok).toBe(true);
	const path = seed({modelProvider: 'gemini', model: 'Profile model', gcp: {token: 'NATIVE-LOGIN-SECRET'}, future: 4});
	const included = await planConfigTransferExport({categories: [categories[0]], includeCredentials: true});
	expect(included.ok).toBe(true);
	if (!included.ok) return;
	expect(included.data.containsCredentials).toBe(true);
	expect(JSON.stringify(included.data.sections)).toContain('PROFILE-SECRET');
	expect(JSON.stringify(included.data.sections)).not.toContain('NATIVE-LOGIN-SECRET');
	const excluded = await planConfigTransferExport({categories: [categories[0]], includeCredentials: false});
	expect(excluded.ok).toBe(true);
	if (!excluded.ok) return;
	expect(JSON.stringify(excluded.data.sections)).not.toContain('PROFILE-SECRET');
	expect(
		agyProviders.saveAgyProviderProfile('acme', JSON.stringify({env: {GEMINI_API_KEY: 'LOCAL-KEY'}, model: 'Local'}), 'edit').ok
	).toBe(true);
	const incoming = payload(excluded.data.sections, false);
	const before = readFileSync(path, 'utf8');
	const planned = await planConfigTransferImport(incoming);
	expect(planned.ok).toBe(true);
	if (!planned.ok) return;
	expect(readFileSync(path, 'utf8')).toBe(before);
	expect(agyProviders.loadAgyProviderProfile('acme')).toMatchObject({ok: true, data: {model: 'Local'}});
	const applied = await applyConfigTransferImport(incoming, planned.data);
	expect(applied.ok).toBe(true);
	expect(agyProviders.loadAgyProviderProfile('acme')).toMatchObject({
		ok: true,
		data: {...profile, env: {...profile.env, GEMINI_API_KEY: 'LOCAL-KEY'}}
	});
	const {existsSync} = await import('node:fs');
	expect(existsSync(join(home.path, '.ccq/agy/environment.json'))).toBe(false);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({gcp: {token: 'NATIVE-LOGIN-SECRET'}, future: 4});
});

test('供应商多文件写入中途失败时，同时恢复 profile 与本分类原生投影，不触碰用户环境', async () => {
	const {planConfigTransferImport, applyConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const path = seed({model: 'Before', showTips: false, gcp: {token: 'NEVER-IN-TEMP'}});
	expect(agyProviders.saveAgyProviderProfile('acme', '{"env":{"GEMINI_API_KEY":"ORIGINAL-KEY"},"model":"Before"}', 'add').ok).toBe(true);
	const profilePath = join(home.path, '.ccq/agy/providers/acme.json');
	const before = readFileSync(profilePath, 'utf8');
	const environmentPath = join(home.path, '.ccq/agy/environment.json');
	writeFileSync(environmentPath, 'DO-NOT-TOUCH');
	const incoming = payload([
		{
			tool: 'agy',
			category: 'providers',
			data: {
				text: '{"modelProvider":"gemini","model":"After"}',
				profiles: [
					{key: 'acme', text: '{"env":{"GEMINI_API_KEY":"CHANGED"},"model":"After"}'},
					// The final name fits, but the atomic temporary filename exceeds the filesystem's component limit.
					{key: 'z'.repeat(240), text: '{"env":{"GEMINI_API_KEY":"NEW"}}'}
				]
			}
		}
	]);
	const planned = await planConfigTransferImport(incoming);
	expect(planned.ok).toBe(true);
	if (!planned.ok) return;
	expect(planned.data.items[0]?.status).not.toBe('blocked');
	const applied = await applyConfigTransferImport(incoming, planned.data, [], {tempDir: join(home.path, 'transactions')});
	expect(applied.ok).toBe(true);
	if (!applied.ok) return;
	expect(applied.data.failed).toMatchObject([{tool: 'agy', category: 'providers', restored: true}]);
	expect(readFileSync(profilePath, 'utf8')).toBe(before);
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({model: 'Before', showTips: false, gcp: {token: 'NEVER-IN-TEMP'}});
	expect(readFileSync(environmentPath, 'utf8')).toBe('DO-NOT-TOUCH');
});

test.skipIf(process.platform !== 'win32')('Windows 导入拒绝同一文件的大小写别名，避免供应商被静默覆盖', async () => {
	const {planConfigTransferImport} = await import('../../src/core/config-transfer-plan.js');
	const incoming = payload([
		{
			tool: 'agy',
			category: 'providers',
			data: {
				text: '',
				profiles: [
					{key: 'Alias', text: '{"env":{"GEMINI_API_KEY":"A"}}'},
					{key: 'alias', text: '{"env":{"GEMINI_API_KEY":"B"}}'}
				]
			}
		}
	]);
	const planned = await planConfigTransferImport(incoming);
	expect(planned.ok).toBe(true);
	if (planned.ok) expect(planned.data.items[0]?.status).toBe('blocked');
	expect(agyProviders.loadAgyProviderDisplay().profiles).toEqual([]);
});
