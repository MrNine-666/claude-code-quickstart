import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import * as childProcess from 'node:child_process';
import {mock} from 'bun:test';
import {act, useMemo} from 'react';
import {useRenderer} from '@opentui/react';
import {KeymapProvider} from '@opentui/keymap/react';
import {createDefaultOpenTuiKeymap} from '@opentui/keymap/opentui';
import {testRender} from '@opentui/react/test-utils';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createTempHome} from './temp-home.js';
import {resetToasts} from '../../src/components/toast-store.js';

const home = createTempHome('ccq-agy-app-');
const spawnCalls: string[] = [];
// Only external process/network boundaries are replaced. No service/view/core mocks.
mock.module('node:child_process', () => ({
	...childProcess,
	spawn: (command: string, args: readonly string[] = []) => {
		spawnCalls.push([command, ...args].join(' '));
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			stdin: new PassThrough(),
			kill: () => true,
			unref: () => {}
		});
		queueMicrotask(() => {
			child.stdout.end();
			child.stderr.end();
			child.emit('close', 1);
		});
		return child;
	}
}));
globalThis.fetch = Object.assign(async () => new Response('', {status: 503}), {preconnect: () => {}});
const {loadAgyProvider, loadAgyProviderProfile, saveAgyProvider, saveAgyProviderProfile} = await import(
	'../../src/services/agy-provider-service.js'
);
assert(saveAgyProvider('{"model":"Existing model"}').ok);
assert(saveAgyProviderProfile('acme', '{"env":{"GEMINI_API_KEY":"APP-PRIVATE-KEY"},"model":"Existing model"}', 'add').ok);
const {default: App} = await import('../../src/app.js');
let exits = 0;
function Host() {
	const renderer = useRenderer();
	const keymap = useMemo(() => createDefaultOpenTuiKeymap(renderer as never), [renderer]);
	return (
		<KeymapProvider keymap={keymap}>
			<App
				initialThemeMode="dark"
				onExit={() => {
					exits++;
				}}
			/>
		</KeymapProvider>
	);
}
const setup = await testRender(<Host />, {width: 130, height: 42});
const settle = async () => {
	for (let i = 0; i < 6; i++)
		await act(async () => {
			await setup.renderOnce();
			await new Promise(done => setTimeout(done, 3));
		});
};
const pressEscape = async () => {
	await act(async () => {
		setup.mockInput.pressEscape();
		await new Promise(done => setTimeout(done, 25));
	});
	await settle();
};
const arrow = async (direction: 'up' | 'down' | 'right' | 'left') => {
	await act(async () => setup.mockInput.pressArrow(direction));
	await settle();
};
try {
	await settle();
	await pressEscape(); // Tools -> navigation.
	await arrow('down'); // Provider preview.
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	await arrow('up'); // Header.
	await arrow('right');
	await arrow('right');
	await arrow('right');
	assert(setup.captureCharFrame().includes('Antigravity CLI'));
	await arrow('down');
	assert(setup.captureCharFrame().includes('acme'));
	assert(!setup.captureCharFrame().includes('状态未知'));
	assert(!setup.captureCharFrame().includes('APP-PRIVATE-KEY'));
	assert(!setup.captureCharFrame().includes('已授权登录'));
	if (process.argv.includes('--capture')) console.log('=== Provider 130x42 ===\n' + setup.captureCharFrame());
	await act(async () => setup.mockInput.pressKey('e'));
	await settle();
	assert(setup.captureCharFrame().includes('编辑供应商'));
	assert(!setup.captureCharFrame().includes('APP-PRIVATE-KEY'));
	if (process.argv.includes('--capture')) console.log('=== Provider form 130x42 ===\n' + setup.captureCharFrame());
	await arrow('down'); // API Key.
	await arrow('down'); // Model label.
	await act(async () => {
		setup.mockInput.pressKey('END');
		setup.mockInput.typeText('!');
	});
	await settle();
	await pressEscape();
	assert(setup.captureCharFrame().includes('未保存的编辑'));
	if (process.argv.includes('--capture')) console.log('=== Unsaved 130x42 ===\n' + setup.captureCharFrame());
	await act(async () => setup.mockInput.pressKey('q'));
	await settle();
	assert.equal(exits, 0, 'dirty confirmation cannot bypass protection through global q');
	await pressEscape(); // Keep editing.
	await pressEscape(); // Ask again.
	await act(async () => setup.mockInput.pressEnter());
	await settle(); // Save the inactive profile without changing native settings/environment.
	assert.deepEqual(loadAgyProvider(), {ok: true, data: {model: 'Existing model'}});
	const savedProfile = loadAgyProviderProfile('acme');
	assert(savedProfile.ok);
	assert.equal(savedProfile.data.model, 'Existing model!');
	assert(setup.captureCharFrame().includes('acme'));
	await act(async () => resetToasts());
	await settle();
	await arrow('up'); // First provider -> Header.
	await arrow('left'); // Header -> Pi.
	await arrow('right');
	await arrow('down'); // Back to agy.
	assert(setup.captureCharFrame().includes('acme'));
	await pressEscape();
	await arrow('down'); // Config.
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	if (process.argv.includes('--capture')) console.log('=== Config 130x42 ===\n' + setup.captureCharFrame());
	// 与其他三侧一致：只预览 + O 外部打开，没有编辑入口。
	assert(setup.captureCharFrame().includes('打开文件'));
	assert(!setup.captureCharFrame().includes('编辑通用设置'));
	await act(async () => setup.mockInput.pressKey('e'));
	await settle();
	assert(!setup.captureCharFrame().includes('当前配置'));
	await pressEscape();
	await arrow('down'); // Shared App/CLI rules.
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	assert(setup.captureCharFrame().includes('App/CLI 共用'));
	assert(setup.captureCharFrame().includes('config/GEMINI.md'));
	if (process.argv.includes('--capture')) console.log('=== Rules 130x42 ===\n' + setup.captureCharFrame());
	// 新增模块规则：a 输入文件名 → 创建带 trigger 模板的文件并调用外部应用打开。
	await act(async () => setup.mockInput.pressKey('a'));
	await settle();
	assert(setup.captureCharFrame().includes('新增模块规则'));
	await act(async () => setup.mockInput.typeText('frontend'));
	await settle();
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	const moduleRule = join(home.path, '.gemini/config/rules/frontend.md');
	assert.equal(readFileSync(moduleRule, 'utf8'), '---\ntrigger: always_on\n---\n\n');
	assert(
		spawnCalls.some(call => call.includes('frontend.md')),
		'new module rule opened externally'
	);
	assert(setup.captureCharFrame().includes('config/rules/frontend.md'));
	// 未创建的固定文件：预览空页按 a 新增。
	await arrow('up');
	await arrow('up');
	await arrow('up');
	await arrow('up');
	await arrow('down'); // GEMINI.md（列表第 2 项）
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	await act(async () => setup.mockInput.pressKey('a'));
	await settle();
	assert(existsSync(join(home.path, '.gemini/GEMINI.md')), 'missing standalone rule created');
	assert(spawnCalls.some(call => call.includes('GEMINI.md')));
	await pressEscape(); // preview -> list
	await pressEscape(); // list -> nav
	await arrow('up'); // Config.
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	await arrow('up'); // Header.
	for (let i = 0; i < 3; i++) await arrow('left'); // -> Claude Code.
	await arrow('down');
	// Claude Code 配置文件缺失：空页按 a 新增最小合法 JSON。
	await act(async () => setup.mockInput.pressKey('a'));
	await settle();
	assert.equal(readFileSync(join(home.path, '.claude/settings.json'), 'utf8'), '{}\n');
	await pressEscape();
	await arrow('down');
	await arrow('down');
	await arrow('down');
	await arrow('down'); // Extensions.
	await act(async () => setup.mockInput.pressEnter());
	await settle();
	assert(setup.captureCharFrame().includes('Pi'));
	console.log('Antigravity real App context/dirty/navigation probe passed');
} finally {
	act(() => setup.renderer.destroy());
	home.restore();
	home.cleanup();
}
process.exit(0);
