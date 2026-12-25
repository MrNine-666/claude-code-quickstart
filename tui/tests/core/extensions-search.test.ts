import {afterEach, beforeEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {KeyEvent} from '@opentui/core';
import {
	PI_PACKAGE_TYPE_FILTERS,
	piResourceLabel,
	type ExtensionCatalogRequest,
	type PiPackageTypeFilter
} from '../../src/core/extensions.js';
import {createExtensionsService} from '../../src/services/extensions-service.js';
import {
	createInitialExtensionsViewState,
	isExtensionInstalled,
	reduceExtensionsViewState,
	type ExtensionsViewState
} from '../../src/state/extensions-view-state.js';
import {handleExtensionsKey} from '../../src/views/extensions/extensions-view-input.js';

type Fixture = {
	readonly name: string;
	readonly description?: string;
	readonly keywords?: readonly string[];
	readonly maintainers?: readonly string[];
	readonly downloads?: number;
	readonly pi?: unknown;
	/** manifest 请求返回 HTTP 500。 */
	readonly broken?: boolean;
};

function registry(fixtures: readonly Fixture[]) {
	const urls: string[] = [];
	const broken = new Set(fixtures.filter(item => item.broken).map(item => item.name));
	const request: ExtensionCatalogRequest = async url => {
		urls.push(url);
		const parsed = new URL(url);
		if (parsed.pathname === '/-/v1/search') {
			const objects = fixtures.map(item => ({
				downloads: {monthly: item.downloads ?? 0},
				package: {
					name: item.name,
					version: '1.0.0',
					description: item.description ?? '',
					keywords: item.keywords ?? ['pi-package'],
					publisher: {username: 'GitHub Actions'},
					maintainers: (item.maintainers ?? []).map(username => ({username}))
				}
			}));
			// 与真实 Registry 一致：total 与关键词无关。
			return {ok: true, status: 200, json: async () => ({objects, total: 15906})};
		}
		const name = decodeURIComponent(parsed.pathname.split('/')[1]!);
		if (broken.has(name)) return {ok: false, status: 500, json: async () => ({})};
		const pi = fixtures.find(item => item.name === name)?.pi;
		return {ok: true, status: 200, json: async () => ({name, version: '1.0.0', ...(pi ? {pi} : {})})};
	};
	return {request, urls, manifestUrls: () => urls.filter(url => !url.includes('/-/v1/search'))};
}

const SKILL = {skills: ['./skills']};
const EXTENSION = {extensions: ['./index.ts']};
const names = (page: {readonly items: readonly {readonly name: string}[]}) => page.items.map(item => item.name);

describe('Pi package 搜索', () => {
	test('只含 skill 的 package 也会列出，作者取维护者而非发布机器人', async () => {
		const {request, urls} = registry([
			{
				name: 'modern-web-guidance',
				description: 'Latest web best practices.',
				maintainers: ['paulirish'],
				downloads: 1915655,
				pi: SKILL
			}
		]);
		const page = await createExtensionsService({request}).search('modern-web-guidance');
		expect(page).toMatchObject({total: 1, hasPrevious: false, hasNext: false});
		expect(page.items[0]).toMatchObject({
			name: 'modern-web-guidance',
			author: 'paulirish',
			resourceTypes: ['skill'],
			monthlyDownloads: 1915655
		});
		const search = new URL(urls[0]!).searchParams;
		expect(search.get('text')).toBe('modern-web-guidance keywords:pi-package');
		expect(search.get('size')).toBe('250');
	});

	test('所有词都须命中名称、描述、keywords 或作者；不分顺序、不容错，按下载量排序', async () => {
		const {request} = registry([
			{name: 'low', description: 'Reliable web access', downloads: 1},
			{name: 'pi-web-access', downloads: 900},
			{name: 'by-keyword', keywords: ['pi-package', 'web-access'], downloads: 50},
			{name: 'only-web', downloads: 5000},
			{name: 'not-pi-web-access', keywords: ['web'], downloads: 9999},
			{name: 'authored', maintainers: ['paulirish']}
		]);
		const service = createExtensionsService({request});
		expect(names(await service.search('web-access'))).toEqual(['pi-web-access', 'by-keyword', 'low']);
		expect(names(await service.search('ACCESS web'))).toEqual(['pi-web-access', 'by-keyword', 'low']);
		expect(names(await service.search('paulirish'))).toEqual(['authored']);
		expect(await service.search('web-acess')).toMatchObject({items: [], total: 0, hasNext: false});
	});

	test('总数与翻页按匹配结果计算；不筛选时只读当前页 manifest', async () => {
		const {request, manifestUrls} = registry(
			Array.from({length: 45}, (_, i) => ({name: `demo-${i}`, downloads: 100 - i, pi: EXTENSION}))
		);
		const service = createExtensionsService({request});
		const first = await service.search('demo');
		expect(first).toMatchObject({total: 45, hasPrevious: false, hasNext: true});
		expect(names(first)).toEqual(Array.from({length: 20}, (_, i) => `demo-${i}`));
		expect(manifestUrls()).toHaveLength(20);
		const last = await service.search('demo', 2);
		expect(last).toMatchObject({page: 2, total: 45, hasPrevious: true, hasNext: false});
		expect(last.items).toHaveLength(5);
		await service.search('demo');
		expect(manifestUrls()).toHaveLength(25);
	});

	test('类型筛选跨页生效，未声明资源归为其他，scoped 名称正确编码', async () => {
		const {request, manifestUrls} = registry([
			...Array.from({length: 25}, (_, i) => ({name: `demo-ext-${i}`, downloads: 100, pi: EXTENSION})),
			{name: '@scope/demo-both', downloads: 5, pi: {...EXTENSION, ...SKILL}},
			{name: 'demo-skill', downloads: 4, pi: SKILL},
			{name: 'demo-plain', downloads: 3}
		]);
		const service = createExtensionsService({request});
		expect(await service.search('demo', 0, 'skill')).toMatchObject({total: 2, hasNext: false, unresolved: 0});
		expect(names(await service.search('demo', 0, 'skill'))).toEqual(['@scope/demo-both', 'demo-skill']);
		expect(manifestUrls()).toContain('https://registry.npmjs.org/%40scope%2Fdemo-both/1.0.0');
		expect(await service.search('demo', 0, 'extension')).toMatchObject({total: 26, hasNext: true});
		const other = await service.search('demo', 0, 'other');
		expect(names(other)).toEqual(['demo-plain']);
		expect(piResourceLabel(other.items[0]!.resourceTypes)).toBe('其他');
	});

	test('manifest 读取失败仍列出但标为类型未知，筛选时计入未归类且不缓存失败', async () => {
		const log = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const {request, manifestUrls} = registry([{name: 'demo-broken', downloads: 2, broken: true}, {name: 'demo-plain'}]);
			const service = createExtensionsService({request});
			const all = await service.search('demo');
			expect(all.items[0]).toMatchObject({name: 'demo-broken', version: '1.0.0', resourceTypesUnknown: true});
			const other = await service.search('demo', 0, 'other');
			expect(names(other)).toEqual(['demo-plain']);
			expect(other.unresolved).toBe(1);
			expect(manifestUrls().filter(url => url.includes('demo-broken'))).toHaveLength(2);
		} finally {
			log.mockRestore();
		}
	});

	test('搜索接口失败时抛错，不伪造候选', async () => {
		const fail = (response: {ok: boolean; status: number; json: () => Promise<unknown>}) =>
			createExtensionsService({request: async () => response}).search('demo');
		await expect(fail({ok: false, status: 503, json: async () => ({})})).rejects.toThrow('HTTP 503');
		await expect(fail({ok: true, status: 200, json: async () => ({})})).rejects.toThrow('无效 JSON');
	});
});

describe('已安装的非 extension package', () => {
	let home: string;
	let previousHome: string | undefined;
	beforeEach(() => {
		previousHome = process.env.CCQ_HOME;
		home = mkdtempSync(join(tmpdir(), 'ccq-extension-search-'));
		process.env.CCQ_HOME = home;
	});
	afterEach(() => {
		if (previousHome === undefined) delete process.env.CCQ_HOME;
		else process.env.CCQ_HOME = previousHome;
		rmSync(home, {recursive: true, force: true});
	});

	test('列入已安装清单，搜索结果据此识别为已安装', async () => {
		const dir = join(home, '.pi/agent/npm/node_modules/modern-web-guidance');
		const manifest = {name: 'modern-web-guidance', version: '1.0.4', pi: SKILL};
		mkdirSync(dir, {recursive: true});
		writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
		const installed = await createExtensionsService({
			exec: async command => ({
				code: 0,
				stdout: JSON.stringify(command === 'pi' ? ['npm:modern-web-guidance'] : {...manifest, version: '1.0.5'}),
				stderr: ''
			})
		}).loadInstalled();
		expect(installed).toHaveLength(1);
		expect(installed[0]).toMatchObject({resourceTypes: ['skill'], installedVersion: '1.0.4', version: '1.0.5'});
		const {request} = registry([{name: 'modern-web-guidance', pi: SKILL}]);
		const found = await createExtensionsService({request}).search('modern-web-guidance');
		expect(isExtensionInstalled(found.items[0]!, installed)).toBe(true);
	});
});

describe('类型切换', () => {
	function press(key: string, state: Partial<ExtensionsViewState>) {
		const searches: [number, PiPackageTypeFilter | undefined][] = [];
		handleExtensionsKey(
			{name: key, preventDefault: () => {}} as unknown as KeyEvent,
			{...createInitialExtensionsViewState(), loading: false, ...state},
			{
				dispatch: () => {},
				onSearch: (page, typeFilter) => searches.push([page, typeFilter]),
				onOpenExternal: () => {},
				onOpenConfirm: () => {},
				onRunConfirm: () => {},
				onExitToNav: () => {}
			},
			[],
			2
		);
		return searches;
	}

	test('F 循环切换并回到第一页；空搜索与搜索框输入时无效', () => {
		PI_PACKAGE_TYPE_FILTERS.forEach((typeFilter, i) => {
			const next = PI_PACKAGE_TYPE_FILTERS[(i + 1) % PI_PACKAGE_TYPE_FILTERS.length]!;
			expect(press('f', {query: 'web', page: 2, typeFilter})).toEqual([[0, next]]);
		});
		expect(press('f', {query: ''})).toEqual([]);
		expect(press('f', {query: 'web', focus: 'search'})).toEqual([]);
	});

	test('改关键词保留类型，清空搜索框复位', () => {
		const filtered = reduceExtensionsViewState(createInitialExtensionsViewState(), {
			type: 'search-start',
			page: 0,
			typeFilter: 'skill'
		});
		expect(reduceExtensionsViewState(filtered, {type: 'query-input', value: 'web'}).typeFilter).toBe('skill');
		expect(reduceExtensionsViewState(filtered, {type: 'query-input', value: ''}).typeFilter).toBe('all');
	});
});
