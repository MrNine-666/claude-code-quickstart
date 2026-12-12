import {expect, test} from 'bun:test';
import {checkCliToolUpdates, type UpdateComponent} from '../../src/core/update.js';
import {createToolsDetectionRunner} from '../../src/services/view-detection.js';
import {createTempHome} from '../helpers/temp-home.js';

test('本地探测不等待慢命令或远程版本，最终按注册顺序合并且不重复调用', async () => {
	const home = createTempHome('ccq-tools-');
	const calls: string[] = [];
	const local: UpdateComponent[] = [];
	const slow = Promise.withResolvers<void>();
	const remote = Promise.withResolvers<Record<string, {latest: string}>>();
	try {
		const result = checkCliToolUpdates(remote.promise, false, {
			exec: async command => {
				calls.push(command);
				if (command === 'claude') await slow.promise;
				return {code: command === 'npm' || command === 'agy' ? 1 : 0, stdout: '1.0.0', stderr: ''};
			},
			latestByPackage: {'@colbymchenry/codegraph': '1.1.0'},
			onLocal: component => local.push(component)
		});
		await Bun.sleep(0);
		const early = local.map(item => item.id);
		slow.resolve();
		remote.resolve({'@colbymchenry/codegraph': {latest: '2.0.0'}});
		const final = await result;
		expect(early).toContain('CodeGraph');
		expect(early).not.toContain('ClaudeCode');
		expect(final[0]?.id).toBe('ClaudeCode');
		expect(final.find(item => item.id === 'CodeGraph')).toMatchObject({
			currentVersion: '1.0.0',
			latestVersion: '2.0.0',
			hasUpdate: true
		});
		expect(calls.filter(command => command === 'codegraph')).toHaveLength(1);
	} finally {
		home.restore();
		home.cleanup();
	}
});

test('刷新后忽略上一轮迟到的局部结果和完成事件', async () => {
	const events: string[] = [];
	const runner = createToolsDetectionRunner(state => events.push(state.status));
	const slow = Promise.withResolvers<void>();
	const first = runner.run(async publish => {
		publish([]);
		await slow.promise;
		publish([]);
		return [];
	});
	expect(runner.getState()).toMatchObject({status: 'loading', result: []});
	runner.reset();
	await runner.run(async () => []);
	slow.resolve();
	await first;
	expect(events).toEqual(['loading', 'loading', 'idle', 'loading', 'success']);
});
