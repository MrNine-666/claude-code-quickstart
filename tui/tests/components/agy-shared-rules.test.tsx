import {expect, test} from 'bun:test';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {resetToasts} from '../../src/components/toast-store.js';
import {createTempHome} from '../helpers/temp-home.js';

test('真实规则控件：只预览，按文件选择查看；a 打开新增模块规则输入且可取消，e/d 不编辑不删除', async () => {
	const home = createTempHome('ccq-agy-rules-ui-');
	const seed = (relative: string, content: string) => {
		const path = join(home.path, '.gemini', ...relative.split('/'));
		mkdirSync(dirname(path), {recursive: true});
		writeFileSync(path, content);
		return path;
	};
	const config = seed('config/AGENTS.md', 'CONFIG-RULE');
	seed('AGENTS.md', 'ROOT-RULE');
	seed('config/rules/legacy.md', '---\ntrigger: alwaysOn\n---\n');
	seed('config/rules/manual.md', '---\ntrigger: manual\n---\n');
	const {PromptsView} = await import('../../src/views/prompts/PromptsView.js');
	let exits = 0;
	const setup = await testRender(<PromptsView agentContext="agy" active onExitToNav={() => exits++} />, {width: 110, height: 40});
	const settle = async () => {
		for (let i = 0; i < 5; i++) await act(async () => await setup.renderOnce());
	};
	const key = async (name: string) => {
		await act(async () => setup.mockInput.pressKey(name));
		await settle();
	};
	const pressEscape = async () => {
		await act(async () => {
			setup.mockInput.pressEscape();
			await new Promise(done => setTimeout(done, 25));
		});
		await settle();
	};
	const frame = () => setup.captureCharFrame();
	try {
		resetToasts();
		await settle();
		expect(frame()).not.toContain('App/CLI');
		expect(frame()).toContain('未创建');
		expect(frame()).toContain('原生将忽略');
		expect(frame()).toContain('CLI 不支持');
		await key('d');
		expect(frame()).not.toContain('删除');
		await key('a');
		expect(frame()).toContain('新增模块规则');
		await pressEscape();
		expect(frame()).not.toContain('新增模块规则');
		expect(exits).toBe(0);
		await act(async () => setup.mockInput.pressArrow('down'));
		await act(async () => setup.mockInput.pressArrow('down'));
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		expect(frame()).toContain('CONFIG-RULE');
		await key('e');
		await act(async () => setup.mockInput.typeText('!'));
		await settle();
		expect(frame()).not.toContain('CONFIG-RULE!');
		expect(readFileSync(config, 'utf8')).toBe('CONFIG-RULE');
		await pressEscape(); // document -> list
		expect(exits).toBe(0);
		expect(frame()).toContain('config/GEMINI.md');
		expect(readdirSync(join(home.path, '.gemini/config/rules')).sort()).toEqual(['legacy.md', 'manual.md']);
		expect(existsSync(join(home.path, '.gemini/GEMINI.md'))).toBe(false);
		await pressEscape();
		expect(exits).toBe(1);
	} finally {
		act(() => setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
});
