import {mock} from 'bun:test';
import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {createDefaultOpenTuiKeymap} from '@opentui/keymap/opentui';
import {KeymapProvider} from '@opentui/keymap/react';
import {useRenderer} from '@opentui/react';
import {testRender} from '@opentui/react/test-utils';
import {act, useMemo} from 'react';
import {createTempHome} from './temp-home.js';

// 真实 App 在 Antigravity 上下文下逐个进入其余模块：只替换外部进程与网络，不 mock service/view/core。
const home = createTempHome('ccq-agy-modules-');
const agySkill = join(home.path, '.gemini', 'config', 'skills', 'demo-skill');
mkdirSync(agySkill, {recursive: true});
writeFileSync(join(agySkill, 'SKILL.md'), '---\nname: demo-skill\ndescription: demo\n---\n');
mkdirSync(join(home.path, '.gemini', 'config'), {recursive: true});
writeFileSync(
	join(home.path, '.gemini', 'config', 'mcp_config.json'),
	JSON.stringify({mcpServers: Object.fromEntries(['agy-native', 'agy-b', 'agy-c', 'agy-d'].map(name => [name, {command: 'node'}]))})
);
const skillsList = JSON.stringify([{name: 'demo-skill', path: agySkill, scope: 'global', agents: ['Antigravity', 'Antigravity CLI']}]);

mock.module('node:child_process', () => ({
	...childProcess,
	spawn: (command: string, args: readonly string[] = []) => {
		const line = [command, ...args].join(' ');
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			stdin: new PassThrough(),
			kill: () => true,
			unref: () => {}
		});
		const listing = /\bskills\b/.test(line) && /\blist\b/.test(line);
		queueMicrotask(() => {
			if (listing) child.stdout.write(skillsList);
			child.stdout.end();
			child.stderr.end();
			child.emit('close', listing ? 0 : 1);
		});
		return child;
	}
}));
globalThis.fetch = Object.assign(async () => new Response('', {status: 503}), {preconnect: () => {}});
const {default: App} = await import('../../src/app.js');
const {resetToasts} = await import('../../src/components/index.js');

function Host() {
	const renderer = useRenderer();
	const keymap = useMemo(() => createDefaultOpenTuiKeymap(renderer as never), [renderer]);
	return (
		<KeymapProvider keymap={keymap}>
			<App initialThemeMode="dark" onExit={() => {}} />
		</KeymapProvider>
	);
}
const setup = await testRender(<Host />, {width: 130, height: 42});
const settle = async (rounds = 6) => {
	for (let i = 0; i < rounds; i++)
		await act(async () => {
			await setup.renderOnce();
			await new Promise(done => setTimeout(done, 5));
		});
};
const pressEscape = async () => {
	await act(async () => {
		setup.mockInput.pressEscape();
		await new Promise(done => setTimeout(done, 25));
	});
	await settle();
};
const arrow = async (direction: 'up' | 'down' | 'right' | 'left', times = 1) => {
	for (let i = 0; i < times; i++) {
		await act(async () => setup.mockInput.pressArrow(direction));
		await settle();
	}
};
const enter = async () => {
	await act(async () => setup.mockInput.pressEnter());
	await settle(12);
};
const frame = () => setup.captureCharFrame();
const capture = (name: string) => {
	if (process.argv.includes('--capture')) console.log(`=== ${name} ===\n${frame()}`);
};

try {
	await settle();
	await pressEscape(); // Tools -> nav
	await arrow('down'); // Provider
	await enter();
	await arrow('up'); // Header
	await arrow('right', 3); // -> Antigravity CLI
	assert(frame().includes('Antigravity CLI'));
	await arrow('down'); // Header -> view
	await pressEscape(); // view -> nav (Provider)

	await arrow('down', 3); // MCP
	await enter();
	capture('MCP');
	assert(frame().includes('agy-native'), 'MCP 列表含 Antigravity 原生条目');
	assert(frame().includes('Antigravity'), 'MCP 卡片含 Antigravity 侧');
	await pressEscape();

	await arrow('down'); // Skills
	await enter();
	capture('Skills');
	assert(frame().includes('demo-skill'), 'Skills 清单来自 CLI list');
	assert(frame().includes('维护 Claude Code、Codex、Pi、Antigravity Skills'), 'Skills 副标题含 Antigravity');
	assert(frame().includes('○ Claude Code  ○ Codex / Pi  ● Antigravity'), 'App/CLI 同目录只显示一个目标');
	await pressEscape();

	await arrow('down'); // Extensions
	await enter();
	capture('Extensions');
	// 与 Claude Code / Codex 一致：扩展只属于 Pi，进入即切到 Pi 扩展页，Header 只显示 Pi。
	assert(!frame().includes('暂不支持扩展管理'), 'agy 不再显示专属不可用页');
	assert(frame().includes('仅管理 Pi 扩展'), '显示 Pi 扩展页');
	assert(!frame().includes('Antigravity CLI'), 'Header 只显示 Pi');
	await pressEscape();

	await arrow('down'); // System settings
	await enter();
	await act(async () => setup.mockInput.pressKey('o', {ctrl: true}));
	await settle(12);
	capture('System settings export');
	assert(frame().includes('导出配置'));
	await pressEscape();
	await pressEscape();

	await arrow('up', 7); // Tools
	await enter();
	capture('Tools');
	assert(frame().includes('Antigravity CLI'), 'Tools 含 Antigravity CLI 卡片');

	// 拉伸窗口后不按任何键：工具与 MCP 网格都必须按新宽度重排（内容区 = 终端宽度 - 28）。
	const cardsPerRow = () =>
		Math.max(
			...frame()
				.split('\n')
				.map(line => (line.match(/╭─{40,}╮/g) ?? []).filter(border => border.length < 100).length)
		);
	const resizeTo = async (width: number) => {
		await act(async () => {
			resetToasts(); // Toast 会盖住卡片边框，影响列数统计
			setup.resize(width, 42);
		});
		await settle();
	};
	for (const [width, columns] of [
		[80, 1],
		[130, 2],
		[170, 3]
	] as const) {
		await resizeTo(width);
		capture(`Tools ${width}`);
		assert.equal(cardsPerRow(), columns, `Tools 在 ${width} 列终端显示 ${columns} 列`);
	}
	await pressEscape();
	await arrow('down', 4); // MCP
	await enter();
	for (const [width, columns] of [
		[80, 1],
		[118, 2],
		[170, 3]
	] as const) {
		await resizeTo(width);
		capture(`MCP ${width}`);
		assert.equal(cardsPerRow(), columns, `MCP 在 ${width} 列终端显示 ${columns} 列`);
		assert(frame().includes('● Antigravity') || frame().includes('○ Antigravity'), `MCP 四侧状态在 ${width} 列终端完整显示`);
	}
	console.log('Antigravity real App module walk probe passed');
} finally {
	act(() => setup.renderer.destroy());
	home.restore();
	home.cleanup();
}
process.exit(0);
