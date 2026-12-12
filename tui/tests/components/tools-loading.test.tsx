import {expect, test} from 'bun:test';
import {agyMcpConfigPath} from '../../src/core/agy-mcp.js';
import {createFileIfMissing} from '../../src/core/fs-utils.js';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {createInitialToolsViewState} from '../../src/state/tools-view-state.js';
import {ToolsInjectTargetModal} from '../../src/views/tools/ToolsModals.js';
import {COMPONENT_DEFINITIONS, projectSharedToolComponents, type ManagedComponent} from '../../src/core/tools-manage.js';
import {ToolsView} from '../../src/views/tools/ToolsView.js';
import {createToolsViewServices} from '../../src/views/tools/tools-view-services.js';
import {createTempHome} from '../helpers/temp-home.js';

test('检测期间显示卡片和已知版本，未完成本地检测时不能误触安装', async () => {
	const home = createTempHome('ccq-tools-loading-');
	let installs = 0;
	let refreshes = 0;
	const result: ManagedComponent[] = COMPONENT_DEFINITIONS.map(def => ({
		...def,
		checking: def.id === 'CodexCli' ? 'updates' : 'local',
		installed: def.id === 'CodexCli',
		currentVersion: def.id === 'CodexCli' ? '1.2.3' : '',
		latestVersion: '',
		hasUpdate: null
	}));
	const setup = await testRender(
		<ToolsView
			agentContext="cc"
			services={{
				...createToolsViewServices(),
				installComponent: async id => {
					installs++;
					return {id, success: false};
				}
			}}
			cache={{
				state: {status: 'loading', result},
				refresh(options) {
					if (options?.forceRefresh) refreshes++;
				},
				refreshAndWait: async () => undefined
			}}
		/>,
		{width: 120, height: 36}
	);
	try {
		for (let i = 0; i < 4; i++) await act(async () => await setup.renderOnce());
		const frame = setup.captureCharFrame();
		expect(frame).toContain('Claude Code');
		expect(frame).toContain('1.2.3');
		expect(frame).not.toContain('无法检测更新');
		expect(frame).not.toContain('未安装');
		await act(async () => setup.mockInput.pressEnter());
		expect(installs).toBe(0);
		await act(async () => setup.mockInput.typeText('r'));
		expect(refreshes).toBe(1);
	} finally {
		act(() => setup.renderer.destroy());
		home.restore();
		home.cleanup();
	}
});

test('CodeGraph 开关区分未检测的 Pi 和已经初始化的 Antigravity CLI', async () => {
	const home = createTempHome('ccq-codegraph-modal-');
	createFileIfMissing(agyMcpConfigPath(), '');
	const components = projectSharedToolComponents([]).filter(item => item.id === 'CodeGraph');
	const view = {...createInitialToolsViewState(), components};
	const setup = await testRender(<ToolsInjectTargetModal view={view} />, {width: 88, height: 24});
	try {
		for (let i = 0; i < 4; i++) await act(async () => await setup.renderOnce());
		const frame = setup.captureCharFrame();
		expect(frame).toContain('Pi');
		expect(frame).toContain('Antigravity CLI');
		expect(frame).not.toContain('暂未接入');
		expect(frame).toContain('Pi 原生 MCP 能力尚未检测');
		expect(frame.match(/○ 卸载/g)).toHaveLength(3);
		expect(frame).not.toContain('不支持');
	} finally {
		act(() => setup.renderer.destroy());
		home.restore();
		home.cleanup();
	}
});
