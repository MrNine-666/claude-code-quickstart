import {expect, test} from 'bun:test';
import {resolve} from 'node:path';
import {testRender} from '@opentui/react/test-utils';
import {act} from 'react';
import {type TransferCategoryIdentity, transferOk} from '../../src/core/config-transfer.js';
import {resolveManualBundlePath} from '../../src/core/native-file-dialog.js';
import type {ConfigTransferService} from '../../src/services/config-transfer-service.js';
import {systemSettingsVisibleRows} from '../../src/state/system-settings-state.js';
import {SystemSettingsView} from '../../src/views/system-settings/SystemSettingsView.js';

const HOME = resolve('/home/demo');

test('真实导出控件：Antigravity 分组含 Skills，取消勾选后导出请求不含 agy:skills', async () => {
	const exported: (readonly TransferCategoryIdentity[])[] = [];
	const service = {
		pickExportPath: async () => ({kind: 'unavailable', reason: '当前平台不支持系统文件对话框'}),
		pickImportPath: async () => ({kind: 'cancelled'}),
		resolveManualPath: (kind: 'import' | 'export', raw: string) =>
			resolveManualBundlePath(kind, raw, {home: HOME, stat: path => (path === HOME ? 'directory' : 'missing')}),
		inventory: async () => transferOk([]),
		prepareExport: async () => transferOk({categories: [], containsCredentials: false, warnings: []}),
		writeExport: async (request: {targetPath: string; categories: readonly TransferCategoryIdentity[]}) => {
			exported.push(request.categories);
			return transferOk({bundlePath: request.targetPath});
		},
		loadImport: async () => transferOk({containsCredentials: false, items: [], warnings: []}),
		applyImport: async () => transferOk({})
	} as unknown as ConfigTransferService;
	const setup = await testRender(
		<SystemSettingsView
			active
			service={service}
			settingsStore={{
				load: () => ({status: 'missing', value: {autoUpdate: false, backupEncryption: false, backupPassword: ''}}) as never,
				save: () => ({ok: true}) as never
			}}
			autoUpdate={false}
			autoUpdateError={null}
			onExitToNav={() => {}}
		/>,
		{width: 90, height: 60}
	);
	const settle = async (): Promise<void> => {
		for (let i = 0; i < 5; i++) await act(async () => await setup.renderOnce());
	};
	const down = async (times: number): Promise<void> => {
		for (let i = 0; i < times; i++) {
			await act(async () => setup.mockInput.pressArrow('down'));
			await settle();
		}
	};
	try {
		await settle();
		const target = systemSettingsVisibleRows(new Set()).findIndex(row => row.key === 'agy:skills');
		expect(target).toBeGreaterThan(0);
		await act(async () => setup.mockInput.pressKey('o', {ctrl: true}));
		await settle();
		await down(target);
		const lines = setup.captureCharFrame().split('\n');
		const group = lines.findIndex(line => line.includes('Antigravity CLI'));
		expect(lines[group]).toContain('5/5 已选');
		expect(lines[group + 5]).toContain('[✓]     Skills');
		await act(async () => setup.mockInput.pressKey(' '));
		await settle();
		expect(setup.captureCharFrame()).toContain('4/5 已选');
		expect(setup.captureCharFrame()).toContain('[ ]     Skills');
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		expect(exported).toHaveLength(1);
		expect(exported[0]).not.toContainEqual({tool: 'agy', category: 'skills'});
		expect(exported[0]).toContainEqual({tool: 'agy', category: 'mcp'});
		expect(exported[0]).toContainEqual({tool: 'ccq', category: 'skills'});
	} finally {
		act(() => setup.renderer.destroy());
	}
});
