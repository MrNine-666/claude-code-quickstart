import {describe, expect, test} from 'bun:test';
import type {KeyEvent} from '@opentui/core';
import {installedPiPackagePlaceholder, piExtensionUpdateStatus, type PiExtensionPackage} from '../../src/core/extensions.js';
import {
	createInitialExtensionsViewState,
	withInstalledUpdateInfo,
	type PendingExtensionAction
} from '../../src/state/extensions-view-state.js';
import {handleExtensionsKey, type ExtensionsViewInputHandlers} from '../../src/views/extensions/extensions-view-input.js';

function item(name: string, current: string, latest: string): PiExtensionPackage {
	return {...installedPiPackagePlaceholder(`npm:${name}@latest`), installedVersion: current, version: latest};
}
function press(key: string, installed: readonly PiExtensionPackage[], searchResults?: readonly PiExtensionPackage[]) {
	const actions: PendingExtensionAction[] = [];
	const confirmations: PendingExtensionAction[] = [];
	let skipped = 0;
	const handlers: ExtensionsViewInputHandlers = {
		dispatch: () => {},
		onSearch: () => {},
		onOpenExternal: () => {},
		onOpenConfirm: action => confirmations.push(action),
		onRunConfirm: action => actions.push(action),
		onAlreadyCurrent: () => {
			skipped += 1;
		},
		onExitToNav: () => {}
	};
	const state = {
		...createInitialExtensionsViewState(),
		loading: false,
		installed,
		...(searchResults ? {query: 'test', searchResults} : {})
	};
	handleExtensionsKey({name: key, preventDefault: () => {}} as unknown as KeyEvent, state, handlers, installed, 2);
	return {actions, confirmations, skipped};
}

describe('extension update eligibility', () => {
	test.each([
		['1.0.0', '1.1.0', 'available'],
		['1.0.0', '1.0.0', 'current'],
		['2.0.0', '1.0.0', 'current'],
		['1.0.0-beta.1', '1.0.0', 'available'],
		['1.0.0+local', '1.0.0+remote', 'current'],
		['', '1.0.0', 'unknown'],
		['1.0.0', '', 'unknown'],
		['bad', '1.0.0', 'unknown'],
		['1.0.0', 'bad', 'unknown']
	] as const)('%s → %s is %s', (current, latest, status) => {
		expect(piExtensionUpdateStatus(item('extension', current!, latest!))).toBe(status);
	});
	test('all-update includes only newer or unknown versions, preserving exact sources', () => {
		const newer = item('newer', '1.0.0', '2.0.0');
		const unknown = item('unknown', '', '2.0.0');
		const offline = item('offline', '1.0.0', '');
		const result = press('a', [newer, item('current', '1.0.0', '1.0.0'), item('ahead', '3.0.0', '2.0.0'), unknown, offline]);
		expect(result.confirmations).toEqual([]);
		expect(result.actions).toEqual([
			{kind: 'update-all', targets: [newer, unknown, offline].map(({name, source}) => ({name, source}))}
		]);
	});
	test('all-current single/all update never opens a mutation', () => {
		const current = item('current', '1.0.0', '1.0.0');
		for (const key of ['a', 'enter']) expect(press(key, [current])).toEqual({actions: [], confirmations: [], skipped: 1});
	});
	test('single update runs without confirmation', () => {
		const target = item('extension', '1.0.0', '2.0.0');
		expect(press('enter', [target])).toEqual({
			actions: [{kind: 'update', name: target.name, source: target.source}],
			confirmations: [],
			skipped: 0
		});
	});
	test('single and batch updates send a rollback pin to the shared core update policy', () => {
		const target = {...item('pi-claude-bridge', '0.11.0', '0.13.1'), source: 'npm:pi-claude-bridge@0.11.0'};
		expect(press('enter', [target]).actions).toEqual([{kind: 'update', name: target.name, source: target.source}]);
		expect(press('a', [target]).actions).toEqual([{kind: 'update-all', targets: [{name: target.name, source: target.source}]}]);
	});
	test('install runs without confirmation', () => {
		const target = {...item('extension', '', '2.0.0'), installed: false};
		expect(press('enter', [], [target])).toEqual({
			actions: [{kind: 'install', name: target.name, source: target.source}],
			confirmations: [],
			skipped: 0
		});
	});
	test('remove still requires confirmation', () => {
		const target = item('extension', '1.0.0', '2.0.0');
		expect(press('d', [target])).toEqual({
			actions: [],
			confirmations: [{kind: 'remove', name: target.name, source: target.source}],
			skipped: 0
		});
	});
	test('single unknown version remains eligible', () => {
		const unknown = item('unknown', '', '2.0.0');
		expect(press('enter', [unknown]).actions).toEqual([{kind: 'update', name: unknown.name, source: unknown.source}]);
	});
	test('search uses installed version and exact installed source, not catalog source', () => {
		const local = {...item('extension', '1.0.0', '2.0.0'), source: 'npm:extension@^1.0.0'};
		const remote = {...local, installed: false, installedVersion: undefined, source: 'npm:extension'};
		expect(press('enter', [local], [remote]).actions).toEqual([{kind: 'update', name: local.name, source: local.source}]);
	});
	test('镜像源滞后时，搜索到的更高官方版本不提示更新', () => {
		const local = item('extension', '1.0.4', '1.0.4');
		const remote = {...local, installed: false, installedVersion: undefined, source: 'npm:extension', version: '1.0.5'};
		expect(piExtensionUpdateStatus(withInstalledUpdateInfo(remote, [local]))).toBe('current');
		expect(press('enter', [local], [remote])).toEqual({actions: [], confirmations: [], skipped: 1});
	});
});
