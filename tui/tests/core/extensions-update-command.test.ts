import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {execCommand, ProgressEvent} from '../../src/core/exec.js';
import {piPackageUpdateArgs, updatePiPackage} from '../../src/core/extensions.js';
import {createExtensionsService} from '../../src/services/extensions-service.js';

let home: string;
let previousHome: string | undefined;
beforeEach(() => {
	previousHome = process.env.CCQ_HOME;
	home = mkdtempSync(join(tmpdir(), 'ccq-extension-update-'));
	process.env.CCQ_HOME = home;
});
afterEach(() => {
	if (previousHome === undefined) delete process.env.CCQ_HOME;
	else process.env.CCQ_HOME = previousHome;
	rmSync(home, {recursive: true, force: true});
});

function fixture(options: {version?: string; source?: string; code?: number; latest?: string; missing?: boolean} = {}) {
	const calls: string[] = [];
	const manifest = join(home, '.pi/agent/npm/node_modules/pi-claude-bridge/package.json');
	const source = options.source ?? 'npm:pi-claude-bridge@latest';
	const exec: typeof execCommand = async (command, args, execOptions) => {
		calls.push(`${command} ${args.join(' ')}`);
		expect(execOptions?.env?.PI_CODING_AGENT_DIR).toBe(join(home, '.pi/agent'));
		if (command === 'npm') {
			return {
				code: 0,
				stdout: JSON.stringify({name: 'pi-claude-bridge', version: options.latest ?? '0.13.1', pi: {extensions: ['index.ts']}}),
				stderr: ''
			};
		}
		if (args[0] === 'list') return {code: 0, stdout: JSON.stringify([source]), stderr: ''};
		if (!options.missing) {
			mkdirSync(dirname(manifest), {recursive: true});
			writeFileSync(manifest, JSON.stringify({name: 'pi-claude-bridge', version: options.version ?? '0.13.1'}));
		}
		return {code: options.code ?? 0, stdout: '', stderr: options.code ? 'fixture failed' : ''};
	};
	return {calls, exec};
}

describe('extension update commands', () => {
	test.each([
		['npm:pi-claude-bridge@0.11.0', 'npm:pi-claude-bridge@latest'],
		['npm:@test/extension@0.11.0', 'npm:@test/extension@latest'],
		['npm:extension@^0.11.0', 'npm:extension@latest'],
		['npm:extension@beta', 'npm:extension@latest']
	])('%s explicitly replaces its old constraint', (source, target) => {
		expect(piPackageUpdateArgs(source!)).toEqual(['install', target!, '--no-approve']);
	});
	test.each(['npm:extension', 'npm:@test/extension@latest', 'git:github.com/test/extension@main', './local-extension'])(
		'%s retains the native update source',
		source => expect(piPackageUpdateArgs(source)).toEqual(['update', '--extension', source])
	);
	test('service updates a rolled-back extension to latest, then reconciles its new source and version', async () => {
		const {calls, exec} = fixture();
		await createExtensionsService({exec, piInstalled: async () => true}).update('npm:pi-claude-bridge@0.11.0');
		expect(calls).toEqual([
			'npm view pi-claude-bridge@latest --json',
			'pi install npm:pi-claude-bridge@latest --no-approve',
			'pi list --no-approve'
		]);
	});
	test.each([
		{version: '0.11.0'},
		{version: 'invalid'},
		{missing: true},
		{source: 'npm:pi-claude-bridge@0.11.0'},
		{source: 'npm:some-other-extension'}
	])('exit zero cannot hide a failed update: %j', async options => {
		const {exec} = fixture(options);
		await expect(updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, piInstalled: async () => true})).rejects.toThrow();
	});
	test('an invalid latest version fails before any mutation', async () => {
		const {exec, calls} = fixture({latest: 'invalid'});
		await expect(updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, piInstalled: async () => true})).rejects.toThrow('最新版本');
		expect(calls).toEqual(['npm view pi-claude-bridge@latest --json']);
	});
	test('native unpinned update and progress retain their original argv', async () => {
		const {exec, calls} = fixture();
		const progress: ProgressEvent[] = [];
		await updatePiPackage('npm:pi-claude-bridge', {exec, piInstalled: async () => true}, event => progress.push(event));
		expect(calls).toEqual(['pi update --extension npm:pi-claude-bridge', 'pi list --no-approve']);
		expect(progress[0]?.instruction).toBe('pi update --extension npm:pi-claude-bridge');
	});
	test('replacement progress shows the same install command as the shared command builder', async () => {
		const {exec} = fixture();
		const progress: ProgressEvent[] = [];
		await updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, piInstalled: async () => true}, event => progress.push(event));
		expect(progress[0]?.instruction).toBe(`pi ${piPackageUpdateArgs('npm:pi-claude-bridge@0.11.0').join(' ')}`);
	});
	test('failed install never reaches successful postflight', async () => {
		const {exec, calls} = fixture({code: 1});
		await expect(updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, piInstalled: async () => true})).rejects.toThrow(
			'fixture failed'
		);
		expect(calls.some(call => call.startsWith('pi list'))).toBe(false);
	});
	test('missing Pi CLI never invokes an install', async () => {
		const {exec, calls} = fixture();
		await expect(updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, piInstalled: async () => false})).rejects.toThrow('需要先安装');
		expect(calls.some(call => call.startsWith('pi '))).toBe(false);
	});
	test('cancellation is forwarded through metadata and postflight and cannot become success', async () => {
		const controller = new AbortController();
		const {exec} = fixture();
		const abortingExec: typeof execCommand = async (command, args, options) => {
			expect(options?.signal).toBe(controller.signal);
			const result = await exec(command, args, options);
			if (args[0] === 'list') controller.abort();
			return result;
		};
		await expect(
			updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec: abortingExec, piInstalled: async () => true, signal: controller.signal})
		).rejects.toThrow('取消');
	});
	test('an already cancelled update never runs a command', async () => {
		const {exec, calls} = fixture();
		await expect(updatePiPackage('npm:pi-claude-bridge@0.11.0', {exec, signal: AbortSignal.abort()})).rejects.toThrow('取消');
		expect(calls).toEqual([]);
	});
});
