import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createTempHome} from '../helpers/temp-home.js';
import * as service from '../../src/services/agy-provider-service.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-providers-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});

test('无授权证据或供应商配置时为空列表，不固定显示官方账号或 Gemini 占位项', async () => {
	const {loadAgyProviderDisplay} = service;
	expect(loadAgyProviderDisplay()).toMatchObject({profiles: [], activeKey: '', hasProviders: false});
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, '{"gcp":{"local":"NOT-AUTH-EVIDENCE"}}');
	expect(loadAgyProviderDisplay()).toMatchObject({profiles: [], activeKey: '', hasProviders: false});
});

test('多份供应商可新增编辑删除；未激活只保存 profile，清单掩码且不会误认登录', async () => {
	const first = {env: {GEMINI_API_KEY: 'FIRST-PRIVATE-KEY', GOOGLE_GEMINI_BASE_URL: 'https://first.example/v1'}, model: 'First'};
	const second = {env: {GEMINI_API_KEY: 'SECOND-PRIVATE-KEY'}, model: 'Second'};
	expect(service.saveAgyProviderProfile('first', JSON.stringify(first), 'add').ok).toBe(true);
	expect(service.saveAgyProviderProfile('second', JSON.stringify(second), 'add').ok).toBe(true);
	expect(service.saveAgyProviderProfile('first', JSON.stringify(second), 'add')).toMatchObject({ok: false, errorKind: 'conflict'});
	const display = service.loadAgyProviderDisplay();
	expect(display.profiles.map(p => p.key)).toEqual(['first', 'second']);
	expect(display.activeKey).toBe('');
	expect(display.profiles.every(p => p.canEdit && p.canDelete && !p.isActive && p.authStatus === 'unknown')).toBe(true);
	expect(JSON.stringify(display)).not.toContain('FIRST-PRIVATE-KEY');
	expect(JSON.stringify(display)).not.toContain('SECOND-PRIVATE-KEY');
	expect(existsSync(join(home.path, '.gemini/antigravity-cli/settings.json'))).toBe(false);
	expect(service.saveAgyProviderProfile('first', JSON.stringify({...first, model: 'Changed'}), 'edit').ok).toBe(true);
	expect(service.loadAgyProviderProfile('first')).toMatchObject({ok: true, data: {...first, model: 'Changed'}});
	expect(service.removeAgyProvider('second').ok).toBe(true);
	expect(service.loadAgyProviderDisplay().profiles.map(p => p.key)).toEqual(['first']);
});

test('激活写入持久 shell 环境和原生模型；跨 profile 清旧端点，保护活跃删除与失败恢复', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/bash'});
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, '{"showTips":false,"gcp":{"token":"LOCAL-ONLY"},"future":7}');
	writeFileSync(join(home.path, '.bashrc'), '# keep user settings\nexport UNRELATED=keep\n');
	const a = {env: {GEMINI_API_KEY: "KEY-'$(touch SHOULD-NOT-EXIST)'", GOOGLE_GEMINI_BASE_URL: 'https://a.test'}, model: 'A'};
	const b = {env: {GEMINI_API_KEY: 'KEY-B'}, model: 'B'};
	expect(service.saveAgyProviderProfile('a', JSON.stringify(a), 'add').ok).toBe(true);
	expect(service.saveAgyProviderProfile('b', JSON.stringify(b), 'add').ok).toBe(true);
	expect(service.switchAgyProvider('a', environment).ok).toBe(true);
	expect(environment.read()).toEqual({...a.env});
	expect(readFileSync(join(home.path, '.bashrc'), 'utf8')).toContain('export UNRELATED=keep');
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('a');
	expect(service.removeAgyProvider('a', environment).ok).toBe(false);
	expect(service.switchAgyProvider('b', environment).ok).toBe(true);
	expect(environment.read()).toEqual({...b.env});
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('b');
	expect(service.loadAgyProvider()).toMatchObject({ok: true, data: {modelProvider: 'gemini', model: 'B'}});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({showTips: false, gcp: {token: 'LOCAL-ONLY'}, future: 7});
	const before = readFileSync(path, 'utf8');
	const failed = service.switchAgyProvider('a', {
		read: () => environment.read(),
		write: () => {
			throw new Error('SECRET-DETAIL');
		}
	});
	expect(failed.ok).toBe(false);
	expect(JSON.stringify(failed)).not.toContain('SECRET-DETAIL');
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(before));
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('b');
	expect(service.switchAgyProvider('@official', environment)).toMatchObject({ok: true, warning: expect.any(String)});
	expect(environment.read()).toEqual({});
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('');
	expect(service.loadAgyProvider()).toEqual({ok: true, data: {}});
});

test('Windows 激活通过 stdin 写用户环境；部分写失败恢复旧值，诊断不暴露机密', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const actual: Record<string, string> = {GEMINI_API_KEY: 'ORIGINAL', AGY_ADC_AUTH: 'true', UNRELATED: 'KEEP'};
	let failOnce = false;
	const scripts: string[] = [];
	const environment = createAgyEnvironmentStore({
		platform: 'win32',
		run: (script, input) => {
			scripts.push(script);
			if (!input)
				return JSON.stringify(
					Object.fromEntries(
						['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH']
							.filter(key => actual[key] !== undefined)
							.map(key => [key, actual[key]])
					)
				);
			const values = JSON.parse(input);
			for (const key of ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH']) {
				if (values[key] === undefined) delete actual[key];
				else actual[key] = values[key];
				if (failOnce) {
					failOnce = false;
					throw new Error('WINDOWS-SECRET-ERROR');
				}
			}
			return '';
		}
	});
	const first = {env: {GEMINI_API_KEY: 'WINDOWS-KEY-PRIVATE', GOOGLE_GEMINI_BASE_URL: 'https://a.test'}, model: 'A'};
	expect(service.saveAgyProviderProfile('a', JSON.stringify(first), 'add').ok).toBe(true);
	expect(service.saveAgyProviderProfile('b', JSON.stringify({env: {GEMINI_API_KEY: 'OTHER-PRIVATE'}}), 'add').ok).toBe(true);
	expect(service.switchAgyProvider('a', environment).ok).toBe(true);
	expect(actual).toEqual({...first.env, UNRELATED: 'KEEP'});
	failOnce = true;
	const result = service.switchAgyProvider('b', environment);
	expect(result.ok).toBe(false);
	expect(actual).toEqual({...first.env, UNRELATED: 'KEEP'});
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('a');
	expect(JSON.stringify(result)).not.toContain('WINDOWS-SECRET-ERROR');
	expect(scripts.join('')).not.toContain('WINDOWS-KEY-PRIVATE');
	expect(scripts.join('')).toContain("'User'");
	expect(scripts.join('')).toContain('ReadToEnd');
	actual.GEMINI_API_KEY = 'EXTERNAL-CHANGE';
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('');
	expect(service.switchAgyProvider('@official', environment).ok).toBe(false);
	expect(actual.GEMINI_API_KEY).toBe('EXTERNAL-CHANGE');
});

test('损坏磁盘 profile 拒绝编辑/激活/删除且保持字节；有效项仍可显示，诊断脱敏', async () => {
	expect(service.saveAgyProviderProfile('valid', '{"env":{"GEMINI_API_KEY":"VALID-KEY"}}', 'add').ok).toBe(true);
	const path = join(home.path, '.ccq/agy/providers/broken.json');
	for (const broken of ['{"env":{"GEMINI_API_KEY":"BROKEN-SECRET"},', '{\u00a0"env":{"GEMINI_API_KEY":"BROKEN-SECRET"}}']) {
		writeFileSync(path, broken);
		expect(service.loadAgyProviderProfile('broken').ok).toBe(false);
		expect(service.switchAgyProvider('broken').ok).toBe(false);
		expect(service.removeAgyProvider('broken').ok).toBe(false);
		expect(service.saveAgyProviderProfile('broken', '{"env":{"GEMINI_API_KEY":"NEW"}}', 'edit').ok).toBe(false);
		expect(readFileSync(path, 'utf8')).toBe(broken);
		const display = service.loadAgyProviderDisplay();
		expect(display.profiles.map(p => p.key)).toEqual(['valid']);
		expect(JSON.stringify(display)).not.toContain('BROKEN-SECRET');
	}
});

test('持久环境和原生配置必须完整唯一匹配才标记 active，不使用最近选择记录', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/zsh'});
	const profile = '{"env":{"GEMINI_API_KEY":"SHARED-KEY"},"model":"Label"}';
	expect(service.saveAgyProviderProfile('a', profile, 'add').ok).toBe(true);
	expect(service.switchAgyProvider('a', environment).ok).toBe(true);
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('a');
	expect(service.saveAgyProviderProfile('duplicate', profile, 'add').ok).toBe(true);
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('');
	expect(service.removeAgyProvider('duplicate', environment).ok).toBe(true);
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('a');
	expect(service.saveAgyModelSettings('{"model":"Externally changed"}').ok).toBe(true);
	expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('');
	expect(readFileSync(join(home.path, '.zshrc'), 'utf8')).toContain('ccq agy environment');
	expect(readFileSync(join(home.path, '.zprofile'), 'utf8')).toContain('ccq agy environment');
});

const bash = process.platform === 'win32' ? join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : '/bin/bash';
test.skipIf(!existsSync(bash))('受管 shell 实际加载后保留特殊字符 Key，不执行其中命令', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/bash'});
	const apiKey = "KEY-'$(touch SHOULD-NOT-EXIST)'\nUnicode-测试";
	expect(service.saveAgyProviderProfile('literal', JSON.stringify({env: {GEMINI_API_KEY: apiKey}}), 'add').ok).toBe(true);
	expect(service.switchAgyProvider('literal', environment).ok).toBe(true);
	const script = join(home.path, '.ccq/agy/environment.sh').replaceAll('\\\\', '/');
	const child = spawnSync(bash, ['--noprofile', '--norc', '-c', '. "$1"; printf "%s" "$GEMINI_API_KEY"', 'ccq-test', script], {
		cwd: home.path,
		encoding: 'utf8'
	});
	expect(child.status).toBe(0);
	expect(child.stdout).toBe(apiKey);
	expect(existsSync(join(home.path, 'SHOULD-NOT-EXIST'))).toBe(false);
});

test.skipIf(process.platform !== 'win32')(
	'Windows 原生 PowerShell 协议实跑（只写隔离子进程，不触碰 User 注册表）',
	async () => {
		const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
		let actual: Record<string, string> = {};
		let readScript = '';
		const powershell = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
		const environment = createAgyEnvironmentStore({
			platform: 'win32',
			run: (script, input) => {
				const safe = script.replaceAll("'User'", "'Process'");
				if (!input) readScript = safe;
				const env = {...process.env};
				for (const key of ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH']) delete env[key];
				Object.assign(env, actual);
				const child = spawnSync(
					powershell,
					['-NoProfile', '-NonInteractive', '-Command', input ? safe + '; ' + readScript : safe],
					{input, env, encoding: 'utf8', timeout: 5000, windowsHide: true}
				);
				if (child.status !== 0) throw new Error('PowerShell protocol failed');
				if (input) actual = JSON.parse(child.stdout);
				return child.stdout;
			}
		});
		const apiKey = 'KEY-\'";$()-Unicode-测试';
		expect(service.saveAgyProviderProfile('ps', JSON.stringify({env: {GEMINI_API_KEY: apiKey}}), 'add').ok).toBe(true);
		expect(service.switchAgyProvider('ps', environment).ok).toBe(true);
		expect(actual.GEMINI_API_KEY).toBe(apiKey);
		expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('ps');
	},
	15000
);

test('环境写入与恢复均失败时，必须告知用户环境恢复未确认，不能只报告原生设置已恢复', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({
		platform: 'win32',
		run: (_script, input) => {
			if (input) throw new Error('FAIL-WRITE-AND-RESTORE');
			return '{}';
		}
	});
	expect(service.saveAgyProviderProfile('fail', '{"env":{"GEMINI_API_KEY":"PRIVATE"}}', 'add').ok).toBe(true);
	const result = service.switchAgyProvider('fail', environment);
	expect(result).toMatchObject({ok: false, error: expect.stringContaining('用户环境恢复未确认')});
	expect(JSON.stringify(result)).not.toContain('FAIL-WRITE-AND-RESTORE');
});

test('用户切换 shell 后激活更新已有受管脚本，不能遗留上一供应商的 Key', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const bashEnvironment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/bash'});
	const fishEnvironment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/fish'});
	expect(service.saveAgyProviderProfile('a', '{"env":{"GEMINI_API_KEY":"A"}}', 'add').ok).toBe(true);
	expect(service.saveAgyProviderProfile('b', '{"env":{"GEMINI_API_KEY":"B"}}', 'add').ok).toBe(true);
	expect(service.switchAgyProvider('a', bashEnvironment).ok).toBe(true);
	expect(service.switchAgyProvider('b', fishEnvironment).ok).toBe(true);
	expect(bashEnvironment.read()).toEqual({GEMINI_API_KEY: 'B'});
	expect(fishEnvironment.read()).toEqual({GEMINI_API_KEY: 'B'});
	expect(service.switchAgyProvider('a', bashEnvironment).ok).toBe(true);
	expect(fishEnvironment.read()).toEqual({GEMINI_API_KEY: 'A'});
});

test('持久环境损坏时不能将原活跃项当作非活跃项删除或静默编辑', async () => {
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/bash'});
	const profile = '{"env":{"GEMINI_API_KEY":"KEEP"}}';
	expect(service.saveAgyProviderProfile('active', profile, 'add').ok).toBe(true);
	expect(service.switchAgyProvider('active', environment).ok).toBe(true);
	const path = join(home.path, '.ccq/agy/providers/active.json');
	const before = readFileSync(path, 'utf8');
	writeFileSync(join(home.path, '.ccq/agy/environment.json'), '{"secret":"BROKEN-PRIVATE",');
	expect(service.removeAgyProvider('active', environment).ok).toBe(false);
	expect(service.saveAgyProviderProfile('active', '{"env":{"GEMINI_API_KEY":"NEW"}}', 'edit', {environment}).ok).toBe(false);
	expect(readFileSync(path, 'utf8')).toBe(before);
});
