import {expect, test} from 'bun:test';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {getToastSnapshot, resetToasts} from '../../src/components/toast-store.js';
import {createTempHome} from '../helpers/temp-home.js';
import * as service from '../../src/services/agy-provider-service.js';

async function settle(setup: Awaited<ReturnType<typeof testRender>>) {
	for (let i = 0; i < 5; i++) await act(async () => await setup.renderOnce());
}
async function pressEscape(setup: Awaited<ReturnType<typeof testRender>>) {
	await act(async () => {
		setup.mockInput.pressEscape();
		await new Promise(done => setTimeout(done, 25));
	});
	await settle(setup);
}

test('真实供应商控件对齐空列表、新增、激活与编辑草稿保护，密钥不出现在模型 JSON 中', async () => {
	const home = createTempHome('ccq-agy-ui-');
	const {createAgyEnvironmentStore} = await import('../../src/core/agy-environment.js');
	const environment = createAgyEnvironmentStore({platform: 'linux', shell: '/bin/bash'});
	const {ProviderView} = await import('../../src/views/provider/ProviderView.js');
	const setup = await testRender(<ProviderView agentContext="agy" active agyEnvironment={environment} onExitToNav={() => {}} />, {
		width: 110,
		height: 40
	});
	const key = async (name: string) => {
		await act(async () => setup.mockInput.pressKey(name));
		await settle(setup);
	};
	const down = async () => {
		await act(async () => setup.mockInput.pressArrow('down'));
		await settle(setup);
	};
	const type = async (value: string) => {
		await act(async () => setup.mockInput.typeText(value));
		await settle(setup);
	};
	try {
		resetToasts();
		await settle(setup);
		expect(setup.captureCharFrame()).toContain('暂无供应商配置');
		expect(setup.captureCharFrame()).not.toContain('状态未知');
		expect(setup.captureCharFrame()).not.toContain('Gemini API Key');
		await key('a');
		expect(setup.captureCharFrame()).toContain('添加供应商');
		await type('acme');
		await down();
		await type('https://acme.example/v1');
		await down();
		await type('UI-KEY-NEVER-SHOW');
		await down();
		await type('Model A');
		expect(setup.captureCharFrame()).not.toContain('UI-KEY-NEVER-SHOW');
		await act(async () => setup.mockInput.pressKey('s', {ctrl: true}));
		await settle(setup);
		expect(service.loadAgyProviderProfile('acme')).toMatchObject({ok: true, data: {model: 'Model A'}});
		expect(setup.captureCharFrame()).toContain('acme');
		expect(setup.captureCharFrame()).not.toContain('UI-KEY-NEVER-SHOW');
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(service.loadAgyProviderDisplay(environment).activeKey).toBe('acme');
		await key('e');
		await down();
		await down(); // read-only name skipped; Base URL -> API Key -> model.
		await type('!');
		await pressEscape(setup);
		expect(setup.captureCharFrame()).toContain('未保存');
		await pressEscape(setup); // cancel leave
		await pressEscape(setup); // ask again
		await down(); // discard
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(service.loadAgyProviderProfile('acme')).toMatchObject({ok: true, data: {model: 'Model A'}});
		await key('e');
		await down();
		await down();
		await type('!');
		await pressEscape(setup);
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(service.loadAgyProvider()).toMatchObject({ok: true, data: {model: 'Model A!'}});
		expect(getToastSnapshot().at(-1)?.message).toContain('重新启动终端');
		await key('e');
		await down(); // Key-only edits must be dirty even though model JSON is unchanged.
		await type('!');
		await pressEscape(setup);
		expect(setup.captureCharFrame()).toContain('未保存');
		await down();
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(environment.read().GEMINI_API_KEY).toBe('UI-KEY-NEVER-SHOW');
		await key('d');
		expect(setup.captureCharFrame()).toContain('禁止删除活跃供应商');
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(service.loadAgyProviderProfile('acme').ok).toBe(true);
	} finally {
		act(() => setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
});

test('真实控件的无效草稿与损坏文件错误反馈脱敏，失败不写原生配置', async () => {
	const home = createTempHome('ccq-agy-errors-ui-');
	const {ProviderView} = await import('../../src/views/provider/ProviderView.js');
	const path = join(home.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, '{}');
	expect(service.saveAgyProviderProfile('test', '{"env":{"GEMINI_API_KEY":"UI-ONLY-KEY"}}', 'add').ok).toBe(true);
	const setup = await testRender(<ProviderView agentContext="agy" active onExitToNav={() => {}} />, {width: 110, height: 40});
	try {
		resetToasts();
		await settle(setup);
		await act(async () => setup.mockInput.pressKey('e'));
		await settle(setup);
		for (let i = 0; i < 3; i++) {
			await act(async () => setup.mockInput.pressArrow('down'));
			await settle(setup);
		}
		await act(async () => setup.mockInput.typeText('INVALID-FAKE-SECRET'));
		await settle(setup);
		await act(async () => setup.mockInput.pressKey('s', {ctrl: true}));
		await settle(setup);
		expect(readFileSync(path, 'utf8')).toBe('{}');
		expect(JSON.stringify(getToastSnapshot())).not.toContain('INVALID-FAKE-SECRET');
		expect(setup.captureCharFrame()).toContain('JSON 格式错误');
	} finally {
		act(() => setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
	const brokenHome = createTempHome('ccq-agy-broken-ui-');
	const brokenPath = join(brokenHome.path, '.gemini/antigravity-cli/settings.json');
	mkdirSync(dirname(brokenPath), {recursive: true});
	writeFileSync(brokenPath, '{"gcp":{"token":"BROKEN-SECRET"},');
	const {ConfigView} = await import('../../src/views/config/ConfigView.js');
	const brokenSetup = await testRender(<ConfigView agentContext="agy" active onExitToNav={() => {}} />, {width: 100, height: 30});
	try {
		await settle(brokenSetup);
		expect(brokenSetup.captureCharFrame()).toContain('损坏');
		expect(brokenSetup.captureCharFrame()).not.toContain('BROKEN-SECRET');
	} finally {
		act(() => brokenSetup.renderer.destroy());
		brokenHome.restore();
		brokenHome.cleanup();
	}
});

test('真实配置控件允许 agy 编辑，离开前支持保存与取消', async () => {
	const home = createTempHome('ccq-agy-config-ui-');
	const {ConfigView} = await import('../../src/views/config/ConfigView.js');
	const {readCurrentConfigText} = await import('../../src/services/config-service.js');
	const setup = await testRender(<ConfigView agentContext="agy" active onExitToNav={() => {}} />, {width: 100, height: 35});
	try {
		await settle(setup);
		await act(async () => setup.mockInput.pressKey('a'));
		await settle(setup);
		await act(async () => {
			setup.mockInput.pressKey('HOME');
			setup.mockInput.pressKey('DELETE');
			setup.mockInput.pressKey('DELETE');
		});
		await act(async () => setup.mockInput.typeText('{"showTips":false}'));
		await settle(setup);
		await pressEscape(setup);
		expect(setup.captureCharFrame()).toContain('未保存');
		await pressEscape(setup);
		expect(setup.captureCharFrame()).toContain('showTips');
		await pressEscape(setup);
		await act(async () => setup.mockInput.pressEnter());
		await settle(setup);
		expect(JSON.parse(readCurrentConfigText('agy'))).toEqual({showTips: false});
	} finally {
		act(() => setup.renderer.destroy());
		home.restore();
		home.cleanup();
	}
});
