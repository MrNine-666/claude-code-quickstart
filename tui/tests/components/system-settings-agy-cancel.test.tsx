import {expect, test} from 'bun:test';
import {testRender} from '@opentui/react/test-utils';
import {act, useState} from 'react';
import {type BusyOverlayState, Spinner} from '../../src/components/spinner.js';
import {transferFail, transferOk} from '../../src/core/config-transfer.js';
import type {ConfigTransferImportPlanItem} from '../../src/core/config-transfer-plan.js';
import type {ConfigTransferService} from '../../src/services/config-transfer-service.js';
import {SystemSettingsView} from '../../src/views/system-settings/SystemSettingsView.js';

const item = (category: string): ConfigTransferImportPlanItem => ({
	tool: 'agy',
	category,
	status: 'add',
	defaultAction: category === 'mcp' ? 'replace' : 'merge',
	counts: {added: 1, replaced: 0, unchanged: 0, blocked: 0},
	identities: {added: [], replaced: [], unchanged: [], skipped: []},
	warnings: [],
	reason: null
});

test('真实忙碌遮罩：执行 Antigravity 分类导入时 Esc 把取消信号传到 service，不显示完成结果', async () => {
	let received: AbortSignal | undefined;
	const service = {
		pickExportPath: async () => ({kind: 'cancelled'}),
		pickImportPath: async () => ({kind: 'selected', path: 'C:/backup/agy.ccq-backup'}),
		inventory: async () => transferOk([]),
		prepareExport: async () => transferOk({categories: [], containsCredentials: false, warnings: []}),
		writeExport: async () => transferOk({}),
		loadImport: async () =>
			transferOk({containsCredentials: false, items: ['providers', 'settings', 'rules', 'mcp', 'skills'].map(item), warnings: []}),
		// 与真实 apply 一致：在分类边界检查 signal，收到取消后不再写入。
		applyImport: (_decisions: unknown, _progress: unknown, options?: {signal?: AbortSignal}) =>
			new Promise(resolve => {
				received = options?.signal;
				options?.signal?.addEventListener('abort', () => resolve(transferFail('cancelled', '操作已取消')), {once: true});
			})
	} as unknown as ConfigTransferService;

	function Host() {
		const [busy, setBusy] = useState<BusyOverlayState | null>(null);
		return (
			<>
				<SystemSettingsView
					active={busy === null}
					service={service}
					settingsStore={{
						load: () => ({status: 'missing', value: {autoUpdate: false, backupEncryption: false, backupPassword: ''}}) as never,
						save: () => ({ok: true}) as never
					}}
					autoUpdate={false}
					autoUpdateError={null}
					onBusyStateChange={setBusy}
					onExitToNav={() => {}}
				/>
				{busy ? (
					<Spinner variant="overlay" label={busy.title} message={busy.message} terminalWidth={90} onCancel={busy.onCancel} />
				) : null}
			</>
		);
	}

	const setup = await testRender(<Host />, {width: 90, height: 40});
	const settle = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await act(async () => await setup.renderOnce());
	};
	try {
		await settle();
		await act(async () => setup.mockInput.pressKey('i', {ctrl: true}));
		await settle();
		const preview = setup.captureCharFrame();
		expect(preview).toContain('Antigravity CLI');
		expect(preview).toContain('4/5 合并 · 1 覆盖');
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		// MCP 为覆盖动作：先经过覆盖确认，未确认前不执行。
		expect(setup.captureCharFrame()).toContain('确认覆盖导入');
		expect(received).toBeUndefined();
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		expect(received).toBeDefined();
		expect(received?.aborted).toBe(false);
		expect(setup.captureCharFrame()).toContain('执行导入');

		await act(async () => {
			setup.mockInput.pressEscape();
			await new Promise(done => setTimeout(done, 25));
		});
		await settle();
		expect(received?.aborted).toBe(true);
		const after = setup.captureCharFrame();
		expect(after).not.toContain('导入完成');
		expect(after).not.toContain('执行导入中');
	} finally {
		act(() => setup.renderer.destroy());
	}
});
