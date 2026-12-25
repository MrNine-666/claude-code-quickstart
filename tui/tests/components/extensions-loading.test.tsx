import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {act, isValidElement, useMemo} from 'react';
import {useTerminalDimensions} from '@opentui/react';
import {testRender} from '@opentui/react/test-utils';
import type {KeyEvent} from '@opentui/core';
import type {StatusDotProps, CardProps} from '../../src/components/index.js';
import type {execCommand} from '../../src/core/exec.js';
import {installedPiPackagePlaceholder, piExtensionUpdateStatus, type PiExtensionPackage} from '../../src/core/extensions.js';
import {createExtensionsService, type ExtensionsService} from '../../src/services/extensions-service.js';
import {createInitialExtensionsViewState, type PendingExtensionAction} from '../../src/state/extensions-view-state.js';
import {ExtensionCard, ExtensionsView} from '../../src/views/extensions/ExtensionsView.js';
import {handleExtensionsKey} from '../../src/views/extensions/extensions-view-input.js';

let home: string;
let previousHome: string | undefined;
beforeEach(() => {
	previousHome = process.env.CCQ_HOME;
	home = mkdtempSync(join(tmpdir(), 'ccq-extension-loading-'));
	process.env.CCQ_HOME = home;
});
afterEach(() => {
	if (previousHome === undefined) delete process.env.CCQ_HOME;
	else process.env.CCQ_HOME = previousHome;
	rmSync(home, {recursive: true, force: true});
});

function manifest(dir: string, name: string, version: string) {
	mkdirSync(dir, {recursive: true});
	writeFileSync(join(dir, 'package.json'), JSON.stringify({name, version, pi: {extensions: ['./index.ts']}}));
}

test('先发布本地清单，下载量与最新版本并行补齐', async () => {
	manifest(join(home, '.pi/agent/npm/node_modules/@test/extension'), '@test/extension', '1.2.3');
	manifest(join(home, '.pi/agent/git/github.com/test/local'), 'local', '2.0.0');
	const view = Promise.withResolvers<void>();
	const events: string[] = [];
	const partials: (readonly PiExtensionPackage[])[] = [];
	const exec: typeof execCommand = async command => {
		if (command === 'pi') return {code: 0, stdout: JSON.stringify(['npm:@test/extension', 'git:github.com/test/local']), stderr: ''};
		events.push('view-start');
		await view.promise;
		return {code: 0, stdout: JSON.stringify({name: '@test/extension', version: '9.0.0', pi: {extensions: ['./index.ts']}}), stderr: ''};
	};
	const result = createExtensionsService({
		exec,
		request: async () => {
			events.push('downloads');
			return {ok: true, status: 200, json: async () => ({downloads: 7})};
		}
	}).loadInstalled(items => partials.push(items));
	await Bun.sleep(0);
	expect(events).toEqual(['view-start', 'downloads']);
	const [npm, git] = partials.at(-1)!;
	expect(npm).toMatchObject({name: '@test/extension', installedVersion: '1.2.3', version: '', checking: true});
	expect(git).toMatchObject({installedVersion: '2.0.0'});
	expect(git?.checking).toBeUndefined();
	expect(piExtensionUpdateStatus(npm!)).toBe('checking');
	view.resolve();
	const final = await result;
	expect(final[0]).toMatchObject({version: '9.0.0', monthlyDownloads: 7});
	expect(final[0]?.checking).toBeUndefined();
});

function press(key: string, installed: readonly PiExtensionPackage[], searchResults?: readonly PiExtensionPackage[]) {
	const actions: PendingExtensionAction[] = [];
	const confirmations: PendingExtensionAction[] = [];
	let checking = 0;
	const state = {...createInitialExtensionsViewState(), loading: false, installed, ...(searchResults ? {query: 'x', searchResults} : {})};
	handleExtensionsKey(
		{name: key, preventDefault: () => {}} as unknown as KeyEvent,
		state,
		{
			dispatch: () => {},
			onSearch: () => {},
			onOpenExternal: () => {},
			onOpenConfirm: action => confirmations.push(action),
			onRunConfirm: action => actions.push(action),
			onChecking: () => checking++,
			onExitToNav: () => {}
		},
		installed,
		2
	);
	return {actions, confirmations, checking};
}

test('检查中的扩展不参与更新，但可以卸载；搜索结果沿用已安装项的检查状态', () => {
	const local = {...installedPiPackagePlaceholder('npm:ext'), installedVersion: '1.0.0', checking: true};
	expect(press('enter', [local])).toEqual({actions: [], confirmations: [], checking: 1});
	expect(press('a', [local, {...local, name: 'other', source: 'npm:other', checking: undefined, version: '2.0.0'}])).toEqual({
		actions: [],
		confirmations: [],
		checking: 1
	});
	expect(press('d', [local]).confirmations).toHaveLength(1);
	const remote = {...local, installed: false, checking: undefined, version: '2.0.0'};
	expect(press('enter', [local], [remote])).toEqual({actions: [], confirmations: [], checking: 1});
	const checked = {...local, checking: undefined, version: '2.0.0'};
	expect(press('enter', [checked], [remote]).actions).toEqual([{kind: 'update', name: 'ext', source: 'npm:ext'}]);
});

test('卡片显示检查中，而不是无法检测更新', () => {
	const item = {...installedPiPackagePlaceholder('npm:ext'), installedVersion: '1.0.0', checking: true};
	const card = ExtensionCard({item, installed: true, focused: false, width: 48});
	if (!isValidElement<CardProps>(card) || !isValidElement<StatusDotProps>(card.props.titleRight)) throw new Error('Missing badge');
	expect(card.props.titleRight.props).toEqual({kind: 'unknown', label: '1.0.0 · 检查更新中'});
});

function ResizableExtensions({count}: {readonly count: number}) {
	const {width} = useTerminalDimensions();
	const service = useMemo(
		() =>
			({
				loadInstalled: async () =>
					Array.from({length: count}, (_, i) => ({
						...installedPiPackagePlaceholder(`npm:ext-${i}`),
						installedVersion: '1.0.0',
						version: '1.0.0'
					})),
				search: async () => ({items: [], page: 0, pageSize: 20, total: 0, hasPrevious: false, hasNext: false}),
				inspect: async () => null,
				install: async () => ({ok: false, error: 'unused'}),
				update: async () => {},
				remove: async () => {},
				installMcpAdapter: async () => ({ok: false, error: 'unused'})
			}) satisfies ExtensionsService,
		[count]
	);
	return (
		<ExtensionsView
			active
			agentContext="pi"
			contentWidth={width}
			service={service}
			onBusyStateChange={() => {}}
			onExitToNav={() => {}}
		/>
	);
}

test('拉伸窗口后列数随宽度变化，不受滚动条影响，选中卡片保持可见', async () => {
	for (const count of [3, 20]) {
		const setup = await testRender(<ResizableExtensions count={count} />, {width: 95, height: 24});
		const settle = async () => {
			for (let i = 0; i < 6; i++) await act(async () => await setup.renderOnce());
		};
		const firstRow = () =>
			setup
				.captureCharFrame()
				.split('\n')
				.find(line => line.includes('ext-0 '));
		try {
			await settle();
			for (const [width, columns] of [
				[95, 2],
				[90, 2],
				[89, 1],
				[52, 1],
				[134, 2],
				[135, 3],
				[180, 4]
			] as const) {
				await act(async () => setup.resize(width, 24));
				await settle();
				expect([count, width, firstRow()?.match(/ext-\d+ .*?1\.0\.0 /g)?.length]).toEqual([count, width, Math.min(columns, count)]);
			}
			if (count === 3) continue;

			// 四列时向下两行选中第 9 张；收窄为单列后它被推到很下方，仍须可见。
			for (let i = 0; i < 2; i++) {
				await act(async () => setup.mockInput.pressArrow('down'));
				await settle();
			}
			await act(async () => setup.resize(60, 24));
			await settle();
			expect(setup.captureCharFrame()).toContain('ext-8 ');
		} finally {
			act(() => setup.renderer.destroy());
		}
	}
});

test('页面在远程检查完成前显示已安装扩展和搜索框', async () => {
	const pending = Promise.withResolvers<readonly PiExtensionPackage[]>();
	const local = {...installedPiPackagePlaceholder('npm:fast-ext'), installedVersion: '1.0.0', checking: true};
	const service = {
		loadInstalled: publish => {
			publish?.([local]);
			return pending.promise;
		},
		search: async () => ({items: [], page: 0, pageSize: 20, total: 0, hasPrevious: false, hasNext: false}),
		inspect: async () => null,
		install: async () => ({ok: false, error: 'unused'}),
		update: async () => {},
		remove: async () => {},
		installMcpAdapter: async () => ({ok: false, error: 'unused'})
	} satisfies ExtensionsService;
	const setup = await testRender(
		<ExtensionsView
			active
			agentContext="pi"
			contentWidth={100}
			service={service}
			onBusyStateChange={() => {}}
			onExitToNav={() => {}}
		/>,
		{width: 110, height: 30}
	);
	try {
		for (let i = 0; i < 4; i++) await act(async () => await setup.renderOnce());
		const frame = setup.captureCharFrame();
		expect(frame).toContain('fast-ext');
		expect(frame).toContain('检查更新中');
		expect(frame).toContain('搜索');
		expect(frame).not.toContain('正在读取已安装');
		pending.resolve([{...local, checking: undefined, version: '1.0.0'}]);
		for (let i = 0; i < 4; i++) await act(async () => await setup.renderOnce());
		expect(setup.captureCharFrame()).not.toContain('检查更新中');
	} finally {
		act(() => setup.renderer.destroy());
	}
});

test('F 切换类型时按新类型重新搜索并显示筛选结果', async () => {
	const calls: unknown[][] = [];
	const skill = {...installedPiPackagePlaceholder('npm:demo-skill'), installed: false, resourceTypes: ['skill'] as const};
	const service = {
		loadInstalled: async () => [],
		search: async (...args) => {
			calls.push(args);
			const items = args[2] === 'extension' ? [] : [skill];
			return {items, page: 0, pageSize: 20, total: items.length, hasPrevious: false, hasNext: false};
		},
		inspect: async () => null,
		install: async () => ({ok: false, error: 'unused'}),
		update: async () => {},
		remove: async () => {},
		installMcpAdapter: async () => ({ok: false, error: 'unused'})
	} satisfies ExtensionsService;
	const setup = await testRender(
		<ExtensionsView
			active
			agentContext="pi"
			contentWidth={100}
			service={service}
			onBusyStateChange={() => {}}
			onExitToNav={() => {}}
		/>,
		{width: 110, height: 30}
	);
	const settle = async () => {
		for (let i = 0; i < 6; i++) await act(async () => await setup.renderOnce());
	};
	try {
		await settle();
		await act(async () => setup.mockInput.pressTab());
		await settle();
		await act(async () => await setup.mockInput.typeText('demo'));
		await act(async () => setup.mockInput.pressEnter());
		await settle();
		expect(setup.captureCharFrame()).toContain('demo-skill');
		expect(setup.captureCharFrame()).toContain('共 1 个匹配 · 类型 全部');
		await act(async () => setup.mockInput.pressKey('f'));
		await settle();
		expect(setup.captureCharFrame()).toContain('共 0 个匹配 · 类型 extension');
		expect(setup.captureCharFrame()).toContain('未找到匹配的 Pi package');
		await act(async () => setup.mockInput.pressKey('f'));
		await settle();
		expect(setup.captureCharFrame()).toContain('共 1 个匹配 · 类型 skill');
		expect(calls).toEqual([
			['demo', 0, 'all'],
			['demo', 0, 'extension'],
			['demo', 0, 'skill']
		]);
	} finally {
		act(() => setup.renderer.destroy());
	}
});
