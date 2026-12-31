import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {ExecOptions, ExecResult} from '../../src/core/exec.js';
import {installComponent} from '../../src/core/tools-manage.js';
import {applyUpdates, checkCliToolUpdates, type UpdateComponent} from '../../src/core/update.js';
import {createTempHome} from '../helpers/temp-home.js';

// Antigravity CLI 更新：最新版本取自官方安装脚本使用的 manifest（`<base>/manifests/<platform>.json`），
// 更新执行 `agy update`，结果以重新读取的 `agy --version` 为准。
let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-update-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});

type Call = {command: string; args: readonly string[]};

function fakeExec(versions: string[], updateCode = 0) {
	const calls: Call[] = [];
	const exec = async (command: string, args: readonly string[], _options?: ExecOptions): Promise<ExecResult> => {
		calls.push({command, args});
		if (command !== 'agy') return {code: 1, stdout: '', stderr: 'not found'};
		if (args[0] === '--version') return {code: 0, stdout: `${versions.shift() ?? ''}\n`, stderr: ''};
		if (args[0] === 'update') return {code: updateCode, stdout: '', stderr: updateCode ? 'boom' : ''};
		return {code: 1, stdout: '', stderr: ''};
	};
	return {exec, calls};
}

function manifestFetch(body: unknown, ok = true) {
	const urls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		urls.push(String(url));
		if (!ok) throw new Error('network down');
		return new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
	}) as unknown as typeof fetch;
	return {fetchImpl, urls};
}

async function agyStatus(exec: ReturnType<typeof fakeExec>['exec'], fetchImpl: typeof fetch): Promise<UpdateComponent> {
	const components = await checkCliToolUpdates({}, false, {exec, latestByPackage: {}, fetch: fetchImpl});
	const agy = components.find(component => component.id === 'AntigravityCli');
	if (!agy) throw new Error('missing AntigravityCli');
	return agy;
}

test('检测：manifest 版本高于本机时 hasUpdate=true，相同时 false；请求当前平台 manifest', async () => {
	const {fetchImpl, urls} = manifestFetch({version: '1.5.29', url: 'https://x/agy.zip', sha512: 'abc'});
	const older = await agyStatus(fakeExec(['1.5.28']).exec, fetchImpl);
	expect(older).toMatchObject({installed: true, currentVersion: '1.5.28', latestVersion: '1.5.29', hasUpdate: true});
	expect(urls[0]).toMatch(/\/manifests\/(windows|darwin|linux)_(amd64|arm64)(_musl)?\.json$/);

	const same = await agyStatus(fakeExec(['1.5.29']).exec, fetchImpl);
	expect(same).toMatchObject({latestVersion: '1.5.29', hasUpdate: false});
});

test('检测：网络失败或 manifest 无效时退回“无法获取”，不报错；未安装时不请求网络', async () => {
	for (const fetched of [manifestFetch({}, false), manifestFetch({version: 'not-a-version'})]) {
		const status = await agyStatus(fakeExec(['1.5.28']).exec, fetched.fetchImpl);
		expect(status).toMatchObject({installed: true, currentVersion: '1.5.28', latestVersion: '', hasUpdate: null});
		// 与其他工具一致：不加专属提示，卡片由 hasUpdate=null 统一显示“无法检测更新”。
		expect(status.statusHint).toBeUndefined();
	}

	const {fetchImpl, urls} = manifestFetch({version: '1.5.29'});
	const missing = await checkCliToolUpdates({}, false, {
		exec: async () => ({code: 1, stdout: '', stderr: ''}),
		latestByPackage: {},
		fetch: fetchImpl
	});
	expect(missing.find(component => component.id === 'AntigravityCli')).toMatchObject({installed: false, hasUpdate: null});
	expect(urls).toEqual([]);
});

const agyComponent: UpdateComponent = {
	id: 'AntigravityCli',
	name: 'Antigravity CLI',
	type: 'cli',
	installed: true,
	currentVersion: '1.5.28',
	latestVersion: '1.5.29',
	hasUpdate: true
};
const noSnapshot = () => 'snapshot';

test.if(process.platform === 'win32')('Windows 安装后 PATH 尚未生效，安装、刷新和更新均能找到官方目录中的 agy', async () => {
	const previous = process.env.LOCALAPPDATA;
	const bin = join(home.path, 'Local AppData', 'agy', 'bin');
	const path = process.env.PATH;
	try {
		process.env.LOCALAPPDATA = join(home.path, 'Local AppData');
		const agy = fakeExec(['1.5.28', '1.5.28', '1.5.29']);
		const exec = async (command: string, args: readonly string[], options?: ExecOptions) => {
			if (command === 'powershell') {
				mkdirSync(bin, {recursive: true});
				writeFileSync(join(bin, 'agy.exe'), '');
				return {code: 0, stdout: '', stderr: ''};
			}
			if (command === 'agy' && options?.env?.PATH?.split(';').includes(bin)) return agy.exec(command, args);
			return {code: 1, stdout: '', stderr: 'not found'};
		};
		expect(await installComponent('AntigravityCli', undefined, {exec})).toMatchObject({success: true, version: '1.5.28'});
		const status = await agyStatus(exec, manifestFetch({version: '1.5.29'}).fetchImpl);
		expect(status).toMatchObject({installed: true, currentVersion: '1.5.28', hasUpdate: true});
		const result = await applyUpdates([status], undefined, {exec, createSnapshotFn: noSnapshot});
		expect(result.updatedItems).toEqual(['updated::AntigravityCli::1.5.28->1.5.29']);
		expect(process.env.PATH).toBe(path);
	} finally {
		if (previous === undefined) delete process.env.LOCALAPPDATA;
		else process.env.LOCALAPPDATA = previous;
	}
});

test.if(process.platform === 'win32')('Windows 安装脚本退出 0 但 agy 不可用或没有版本时不报告安装成功', async () => {
	for (const code of [1, 0]) {
		const exec = async (command: string) => ({code: command === 'powershell' ? 0 : code, stdout: '', stderr: ''});
		const result = await installComponent('AntigravityCli', undefined, {exec});
		expect(result.success).toBe(false);
	}
});

test('更新：执行 agy update 并以重读版本确认结果', async () => {
	const {exec, calls} = fakeExec(['1.5.29']);
	const result = await applyUpdates([agyComponent], undefined, {exec, createSnapshotFn: noSnapshot});
	expect(calls.map(call => [call.command, ...call.args].join(' '))).toEqual(['agy update', 'agy --version']);
	expect(result.updatedItems).toEqual(['updated::AntigravityCli::1.5.28->1.5.29']);
});

test('更新：命令失败或退出 0 但版本未到最新时报告失败', async () => {
	const failed = await applyUpdates([agyComponent], undefined, {exec: fakeExec([], 1).exec, createSnapshotFn: noSnapshot});
	expect(failed.updatedItems[0]).toStartWith('failed::AntigravityCli::');

	const stale = await applyUpdates([agyComponent], undefined, {exec: fakeExec(['1.5.28']).exec, createSnapshotFn: noSnapshot});
	expect(stale.updatedItems).toEqual(['failed::AntigravityCli::Antigravity CLI 更新后版本仍为 1.5.28']);
});
