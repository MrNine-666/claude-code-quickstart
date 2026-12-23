import {expect, test} from 'bun:test';
import {act, type ReactNode} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {resetToasts} from '../../src/components/toast-store.js';
import {createTempHome} from '../helpers/temp-home.js';

// 所有表单共用 UnsavedChangesModal：一句提示 + 底部 Enter 保存并返回 / D 放弃修改 / Esc 继续编辑。
async function mount(node: ReactNode) {
	const setup = await testRender(node, {width: 110, height: 40});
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
	const type = async (value: string) => {
		await act(async () => setup.mockInput.typeText(value));
		await settle();
	};
	const frame = () => setup.captureCharFrame();
	const waitFor = async (predicate: () => boolean) => {
		for (let i = 0; i < 100 && !predicate(); i++)
			await act(async () => {
				await new Promise(done => setTimeout(done, 20));
				await setup.renderOnce();
			});
	};
	await settle();
	return {setup, settle, key, pressEscape, type, frame, waitFor};
}

function expectPrompt(frame: string) {
	expect(frame).toContain('有未保存的修改');
	expect(frame).toContain('保存并返回');
	expect(frame).toContain('放弃修改');
	expect(frame).toContain('继续编辑');
	// 选项不再以上下选择列表呈现。
	expect(frame).not.toContain('取消，继续编辑');
}

test('Claude Code 供应商表单：无修改直接返回；有修改时 Esc 继续、D 放弃且不写盘', async () => {
	const home = createTempHome('ccq-unsaved-provider-');
	const {ProviderView} = await import('../../src/views/provider/ProviderView.js');
	const ui = await mount(<ProviderView agentContext="cc" active onExitToNav={() => {}} />);
	try {
		resetToasts();
		await ui.key('a');
		expect(ui.frame()).toContain('添加');
		await ui.pressEscape();
		expect(ui.frame()).not.toContain('有未保存的修改');
		expect(ui.frame()).not.toContain('添加供应商');
		await ui.key('a');
		await act(async () => ui.setup.mockInput.pressArrow('down')); // 文件名
		await ui.settle();
		await ui.type('draft');
		await ui.pressEscape();
		expectPrompt(ui.frame());
		await ui.pressEscape();
		expect(ui.frame()).not.toContain('有未保存的修改');
		expect(ui.frame()).toContain('draft');
		await ui.pressEscape();
		await ui.key('d');
		expect(ui.frame()).not.toContain('有未保存的修改');
		expect(ui.frame()).not.toContain('draft');
		expect(existsSync(join(home.path, '.claude/providers'))).toBe(false);
	} finally {
		act(() => ui.setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
});

test('MCP 表单：修改后 Esc 弹出提示，Enter 保存并返回列表', async () => {
	const home = createTempHome('ccq-unsaved-mcp-');
	const {default: McpView} = await import('../../src/views/mcp/McpView.js');
	const ui = await mount(<McpView active contentWidth={110} onExitToNav={() => {}} />);
	try {
		resetToasts();
		await ui.waitFor(() => !ui.frame().includes('正在读取'));
		await ui.key('a');
		expect(ui.frame()).toContain('新增 MCP Server');
		await ui.pressEscape();
		expect(ui.frame()).not.toContain('有未保存的修改');
		expect(ui.frame()).not.toContain('新增 MCP Server');
		await ui.key('a');
		await act(async () => ui.setup.mockInput.pressArrow('down'));
		await ui.settle();
		await ui.type('demo-unsaved');
		await act(async () => ui.setup.mockInput.pressArrow('down'));
		await ui.settle();
		await act(async () => {
			ui.setup.mockInput.pressKey('a', {ctrl: true});
			ui.setup.mockInput.pressKey('DELETE');
		});
		// 编辑区初始为 `{}`：全选删除后残留闭括号，补齐为合法配置。
		await ui.type('{"command":"node"');
		expect(ui.frame()).toContain('{"command":"node"}');
		expect(ui.frame()).not.toContain('JSON 格式错误');
		await ui.pressEscape();
		expectPrompt(ui.frame());
		await act(async () => ui.setup.mockInput.pressEnter());
		await ui.settle();
		expect(ui.frame()).not.toContain('有未保存的修改');
		expect(ui.frame()).not.toContain('新增 MCP Server');
		expect(readFileSync(join(home.path, '.ccq/mcp-meta.json'), 'utf8')).toContain('demo-unsaved');
	} finally {
		act(() => ui.setup.renderer.destroy());
		resetToasts();
		home.restore();
		home.cleanup();
	}
});

test('系统设置：修改后返回使用同一提示，Enter 保存后返回，D 放弃后返回', async () => {
	const {SystemSettingsView} = await import('../../src/views/system-settings/SystemSettingsView.js');
	for (const choice of ['enter', 'd'] as const) {
		const saved: unknown[] = [];
		let exits = 0;
		const ui = await mount(
			<SystemSettingsView
				active
				service={{} as never}
				settingsStore={{
					load: () => ({status: 'missing', value: {autoUpdate: false, backupEncryption: false, backupPassword: ''}}) as never,
					save: value => {
						saved.push(value);
						return {ok: true} as never;
					}
				}}
				autoUpdate={false}
				autoUpdateError={null}
				onExitToNav={() => exits++}
			/>
		);
		try {
			resetToasts();
			await ui.type(' ');
			await ui.pressEscape();
			expectPrompt(ui.frame());
			await ui.pressEscape();
			expect(exits).toBe(0);
			await ui.pressEscape();
			if (choice === 'enter') await act(async () => ui.setup.mockInput.pressEnter());
			else await act(async () => ui.setup.mockInput.pressKey('d'));
			await ui.settle();
			expect(exits).toBe(1);
			expect(saved).toEqual(choice === 'enter' ? [{autoUpdate: true, backupEncryption: false, backupPassword: ''}] : []);
		} finally {
			act(() => ui.setup.renderer.destroy());
			resetToasts();
		}
	}
});
