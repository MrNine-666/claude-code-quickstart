import {afterEach, beforeEach, expect, test} from 'bun:test';
import {join} from 'node:path';
import {createTempHome} from '../helpers/temp-home.js';
import {detectInstalledSkillItems, groupInstalledSkillItems, type InstalledSkillItem} from '../../src/core/skills-installed.js';
import type {SkillsExecFn} from '../../src/core/skills-actions.js';
import {createSkillsViewServices} from '../../src/views/skills/skills-view-services.js';
import {runConfirmedUninstallAction} from '../../src/views/skills/skills-view-actions.js';
import {createInitialSkillsViewState, reduceSkillsViewState, type SkillsViewAction} from '../../src/state/skills-view-state.js';
import type {DetectionCache} from '../../src/hooks/use-detection-cache.js';
let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-skills-view-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});
test.each([false, true])('卸载退出 0 但目标仍在（来源丢失=%s）：保留真实列表及未确认错误', async lostSource => {
	const record = {
		name: 'demo',
		path: join(home.path, '.gemini', 'config', 'skills', 'demo'),
		scope: 'global',
		agents: ['Antigravity CLI'],
		source: 'owner/repo'
	};
	const items = groupInstalledSkillItems([record]);
	const item = items[0]!;
	const refreshedRecord = {...record, source: lostSource ? undefined : record.source};
	const calls: string[][] = [];
	const exec: SkillsExecFn = async (_cmd, args) => {
		calls.push([...args]);
		return {code: 0, stderr: '', stdout: args.includes('list') ? JSON.stringify([refreshedRecord]) : 'warning: could not remove'};
	};
	let state = {
		...createInitialSkillsViewState(),
		installed: items,
		mode: 'confirm-uninstall' as const,
		pendingBatchInstanceIds: [item.id]
	};
	let updates: ReturnType<typeof createInitialSkillsViewState> = state;
	const dispatch = (action: SkillsViewAction) => {
		updates = reduceSkillsViewState(updates, action);
	};
	let refreshes = 0;
	const cache: DetectionCache<readonly InstalledSkillItem[]> = {
		state: {status: 'success', result: items},
		refresh: () => {
			throw new Error('不应不等待刷新');
		},
		refreshAndWait: async () => {
			refreshes++;
			return {status: 'success', result: await detectInstalledSkillItems(exec)};
		}
	};
	const controller = new AbortController();
	let finish!: () => void;
	const done = new Promise<void>(resolve => {
		finish = resolve;
	});
	runConfirmedUninstallAction(state, createSkillsViewServices(exec), dispatch, cache, {
		start: () => controller.signal,
		cancel: () => false,
		finish: () => finish()
	});
	await done;
	expect(refreshes).toBe(1);
	expect(calls.filter(args => args.includes('list'))).toHaveLength(1);
	expect(updates.installed).toEqual(groupInstalledSkillItems([refreshedRecord]));
	expect(updates.errorText).toContain('未确认');
});
