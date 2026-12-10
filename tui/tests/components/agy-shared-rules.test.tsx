import {expect, test} from 'bun:test';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {resetToasts} from '../../src/components/toast-store.js';
import {createTempHome} from '../helpers/temp-home.js';

test('真实规则控件：按文件选择编辑、未保存保护、新建模块规则与确认后单文件删除', async () => {
	const home = createTempHome('ccq-agy-rules-ui-');
	const seed = (relative: string, content: string) => {
		const path = join(home.path, '.gemini', ...relative.split('/'));
		mkdirSync(dirname(path), {recursive: true});
		writeFileSync(path, content);
		return path;
	};
	const root = seed('AGENTS.md', 'ROOT-RULE');
	const config = seed('config/AGENTS.md', 'CONFIG-RULE');
	seed('config/rules/legacy.md', '---\ntrigger: alwaysOn\n---\n');
	seed('config/rules/manual.md', '---\ntrigger: manual\n---\n');
	const {PromptsView} = await import('../../src/views/prompts/PromptsView.js');
	let exits = 0;
	const setup = await testRender(<PromptsView agentContext="agy" active onExitToNav={() => exits++} />, {width: 110, height: 40});
	const settle = async () => {
		for (let i = 0; i < 5; i++) await act(async () => await setup.renderOnce());
	};
	const key = async (name: string, modifiers?: {ctrl?: boolean}) => {
		await act(async () => setup.mockInput.pressKey(name, modifiers));
		await settle();
	};
	const pressEscape = async () => {
		await act(async () => {
			setup.mockInput.pressEscape();
			await new Promise(done => setTimeout(done, 25));
		});
		await settle();
	};
	const down = async (times = 1) => {
		for (let i = 0; i < times; i++) {
			await act(async () => setup.mockInput.pressArrow('down'));
			await settle();
		}
	};
	const enter = async () => {
		await act(async () => setup.mockInput.pressEnter());
		await settle();
	};
	const frame = () => setup.captureCharFrame();
	try {
		resetToasts();
		await settle();
		expect(frame()).toContain('App/CLI 共用');
		expect(frame()).toContain('config/AGENTS.md');
		expect(frame()).toContain('未创建');
		expect(frame()).toContain('原生将忽略');
		expect(frame()).toContain('CLI 不支持');
		await down(2);
		await enter();
		expect(frame()).toContain('CONFIG-RULE');
		await key('e');
		await act(async () => setup.mockInput.typeText('!'));
		await settle();
		await pressEscape();
		expect(frame()).toContain('未保存');
		await pressEscape(); // keep editing
		await pressEscape(); // ask again
		await enter(); // save
		expect(readFileSync(config, 'utf8')).toContain('!');
		expect(readFileSync(root, 'utf8')).toBe('ROOT-RULE');
		await pressEscape(); // document -> list
		expect(exits).toBe(0);
		await key('a');
		expect(frame()).toContain('新建模块规则');
		await act(async () => setup.mockInput.typeText('frontend'));
		await settle();
		await enter();
		await key('a');
		await key('s', {ctrl: true});
		const created = join(home.path, '.gemini/config/rules/frontend.md');
		expect(readFileSync(created, 'utf8')).toContain('trigger: always_on');
		await pressEscape(); // document -> list, cursor stays on the new rule
		await key('d');
		expect(frame()).toContain('App 与 CLI 共用');
		await pressEscape();
		expect(existsSync(created)).toBe(true);
		await key('d');
		await enter();
		expect(existsSync(created)).toBe(false);
		expect(readFileSync(config, 'utf8')).toContain('CONFIG-RULE');
		await pressEscape();
		expect(exits).toBe(1);
	} finally {
		act(() => setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
});
