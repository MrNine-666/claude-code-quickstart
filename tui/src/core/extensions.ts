import {
	execCommand,
	formatCommandInstruction,
	removeAnsiSequences,
	throwIfAborted,
	type ExecResult,
	type ProgressCallback
} from './exec.js';
import {detectTool, TOOL_DEFINITIONS} from './tools-install.js';
import {inspectPiPackageInstallation, parsePiPackageSource, readInstalledPiPackageManifest} from './pi-package-source.js';
import {piAgentDir} from './paths.js';
import {parseSemver, semverCompare} from './semver.js';

export const PI_MCP_ADAPTER_ID = 'pi-mcp-adapter';
export const PI_MCP_ADAPTER_SPEC = 'npm:pi-mcp-adapter';
export const PI_PACKAGE_KEYWORD = 'pi-package';
export const PI_EXTENSION_SEARCH_PAGE_SIZE = 20;
/** npm Registry 单次搜索的上限；匹配、排序与分页都在这批候选内完成。 */
const PI_PACKAGE_SEARCH_CANDIDATE_LIMIT = 250;
const PI_PACKAGE_MANIFEST_CONCURRENCY = 20;
const NPM_REGISTRY_URL = 'https://registry.npmjs.org';
export const PI_PACKAGE_CATALOG_SEARCH_URL = `${NPM_REGISTRY_URL}/-/v1/search`;
export const PI_PACKAGE_CATALOG_DETAILS_URL = 'https://pi.dev/packages';
export const PI_PACKAGE_DOWNLOADS_URL = 'https://api.npmjs.org/downloads/point/last-month';

export type PiPackageResourceKind = 'extension' | 'skill' | 'prompt' | 'theme';
/** other：manifest 未声明任何 pi 资源（可能使用约定目录）。 */
export type PiPackageTypeFilter = 'all' | PiPackageResourceKind | 'other';
export const PI_PACKAGE_TYPE_FILTERS: readonly PiPackageTypeFilter[] = ['all', 'extension', 'skill', 'prompt', 'theme', 'other'];

export type PiExtensionPackage = {
	readonly name: string;
	/** Exact source used by Pi package commands (for example `npm:foo` or a git URL). */
	readonly source: string;
	readonly version: string;
	/** Local manifest version; empty when unavailable, never inferred from npm latest. */
	readonly installedVersion?: string;
	/** 已读取本机清单，Registry 最新版本仍在查询。 */
	readonly checking?: boolean;
	readonly description: string;
	/** manifest 未声明 pi 资源时为空。 */
	readonly resourceTypes: readonly PiPackageResourceKind[];
	/** 搜索命中但 manifest 读取失败，不能当作“未声明资源”。 */
	readonly resourceTypesUnknown?: boolean;
	readonly author: string;
	readonly monthlyDownloads?: number;
	readonly publishedAt?: string;
	readonly repository: string;
	readonly bugsUrl?: string;
	readonly npmUrl: string;
	readonly catalogListed: boolean;
	readonly piMaintained: boolean;
	readonly installed: boolean;
	readonly installCommand: string;
};

export function piExtensionUpdateStatus(
	item: Pick<PiExtensionPackage, 'installedVersion' | 'version' | 'checking'>
): 'available' | 'current' | 'unknown' | 'checking' {
	if (item.checking) return 'checking';
	if (!parseSemver(item.installedVersion) || !parseSemver(item.version)) return 'unknown';
	return semverCompare(item.version, item.installedVersion!) > 0 ? 'available' : 'current';
}

export type PiExtensionManifest = {
	readonly name: string;
	readonly version?: string;
	readonly description?: string;
	readonly author?: unknown;
	readonly repository?: unknown;
	readonly pi?: unknown;
	readonly keywords?: unknown;
	readonly [key: string]: unknown;
};

export type PiExtensionResult =
	| {readonly ok: true; readonly package: PiExtensionPackage; readonly output?: string}
	| {
			readonly ok: false;
			readonly error: string;
			readonly output?: string;
			readonly kind?: 'validation' | 'install' | 'postflight' | 'cancelled';
	  };

export type PiExtensionSearchPage = {
	readonly items: readonly PiExtensionPackage[];
	readonly page: number;
	readonly pageSize: number;
	readonly total: number;
	readonly hasPrevious: boolean;
	readonly hasNext: boolean;
	/** 按类型筛选时，因 manifest 读取失败而无法归类、未列出的 package 数。 */
	readonly unresolved?: number;
};

type ExtensionCatalogResponse = {
	readonly ok: boolean;
	readonly status: number;
	readonly json: () => Promise<unknown>;
};

export type ExtensionCatalogRequest = (
	url: string,
	init?: {readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal}
) => Promise<ExtensionCatalogResponse>;

export type ExtensionCommandDeps = {
	readonly exec?: typeof execCommand;
	readonly piInstalled?: () => Promise<boolean>;
	/** 官方 npm Registry 搜索与 Downloads API 的可注入请求边界。 */
	readonly request?: ExtensionCatalogRequest;
	readonly signal?: AbortSignal;
	/** Read-only storage/ref fact seam; never treat settings declarations as installed. */
	readonly packageInstalled?: (source: string) => boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
	if (typeof value === 'string') return value;
	if (isObject(value)) return text(value.name) || text(value.username) || text(value.email) || text(value.url);
	return '';
}

function hasResource(value: unknown): boolean {
	return Array.isArray(value) ? value.length > 0 : isObject(value) || typeof value === 'string';
}

export function resourceTypesFromPiManifest(manifest: PiExtensionManifest): readonly PiPackageResourceKind[] {
	const pi = isObject(manifest.pi) ? manifest.pi : {};
	const result: PiPackageResourceKind[] = [];
	if (hasResource(pi.extensions)) result.push('extension');
	if (hasResource(pi.skills)) result.push('skill');
	if (hasResource(pi.prompts)) result.push('prompt');
	if (hasResource(pi.themes)) result.push('theme');
	return result;
}

export function isPiTeamMaintained(manifest: Pick<PiExtensionManifest, 'author' | 'repository'>): boolean {
	const source = `${text(manifest.author)} ${text(manifest.repository)}`.toLowerCase();
	return source.includes('earendil') || source.includes('pi-mono') || source.includes('badlogic');
}

export function piResourceLabel(types: readonly PiPackageResourceKind[]): string {
	const labels: Record<PiPackageResourceKind, string> = {extension: 'extension', skill: 'skill', prompt: 'prompt', theme: 'theme'};
	return types.map(type => labels[type]).join('、') || '其他';
}

export function piPackageTypeFilterLabel(filter: PiPackageTypeFilter): string {
	return filter === 'all' ? '全部' : piResourceLabel(filter === 'other' ? [] : [filter]);
}

function repositoryUrl(value: unknown): string {
	if (typeof value === 'string') return value;
	if (isObject(value)) return text(value.url) || text(value.directory);
	return '';
}

function issueUrl(value: unknown): string {
	if (typeof value === 'string') return value;
	if (isObject(value)) return text(value.url);
	return '';
}

function latestPublishedAt(manifest: PiExtensionManifest): string {
	const version = text(manifest.version);
	if (!version || !isObject(manifest.time)) return '';
	const publishedAt = manifest.time[version];
	return typeof publishedAt === 'string' ? publishedAt : '';
}

export function packageFromManifest(
	manifest: PiExtensionManifest,
	options: {
		readonly catalogListed?: boolean;
		readonly installed?: boolean;
		readonly source?: string;
		readonly monthlyDownloads?: number;
		readonly publishedAt?: string;
		readonly bugsUrl?: string;
	} = {}
): PiExtensionPackage | null {
	const name = text(manifest.name);
	if (!name) return null;
	const resourceTypes = resourceTypesFromPiManifest(manifest);
	const version = text(manifest.version);
	const bugsUrl = options.bugsUrl ?? issueUrl(manifest.bugs);
	const publishedAt = options.publishedAt ?? latestPublishedAt(manifest);
	return {
		name,
		source: options.source ?? `npm:${name}`,
		version,
		description: text(manifest.description),
		resourceTypes,
		author: text(manifest.author) || '未知作者',
		...(options.monthlyDownloads === undefined ? {} : {monthlyDownloads: options.monthlyDownloads}),
		...(publishedAt ? {publishedAt} : {}),
		repository: repositoryUrl(manifest.repository),
		...(bugsUrl ? {bugsUrl} : {}),
		npmUrl: `https://www.npmjs.com/package/${name}`,
		catalogListed: options.catalogListed ?? false,
		piMaintained: isPiTeamMaintained(manifest),
		installed: options.installed ?? false,
		installCommand: `pi install npm:${name}`
	};
}

export function fixedPiMcpAdapterPackage(installed = false): PiExtensionPackage {
	return {
		name: PI_MCP_ADAPTER_ID,
		source: PI_MCP_ADAPTER_SPEC,
		version: '',
		description: '为 Pi 提供共享 MCP 定义适配与 Pi-owned overrides',
		resourceTypes: ['extension'],
		author: 'Pi package catalog / community',
		repository: 'https://pi.dev/packages/pi-mcp-adapter',
		npmUrl: 'https://www.npmjs.com/package/pi-mcp-adapter',
		catalogListed: true,
		piMaintained: false,
		installed,
		installCommand: `pi install ${PI_MCP_ADAPTER_SPEC}`
	};
}

export function installedPiPackagePlaceholder(source: string): PiExtensionPackage {
	const name = displayPackageName(source);
	return {
		name,
		source,
		version: '',
		description: '已安装的 Pi package；未读取到可公开查询的 manifest',
		resourceTypes: ['extension'],
		author: '未知作者',
		repository: '',
		npmUrl: name.startsWith('@') || /^[a-z0-9][a-z0-9._-]*$/i.test(name) ? `https://www.npmjs.com/package/${name}` : '',
		catalogListed: false,
		piMaintained: false,
		installed: true,
		installCommand: `pi install ${source}`
	};
}

function displayPackageName(source: string): string {
	const normalized = source.replace(/^npm:/, '');
	if (normalized.startsWith('git:') || /^[a-z]+:\/\//i.test(normalized) || normalized.startsWith('.') || normalized.startsWith('/')) {
		return normalized;
	}
	return normalized.replace(/^(@[^/]+\/[^@]+|[^@]+)@[^@]+$/, '$1');
}

export function piPackageDetailsUrl(name: string): string {
	const normalized = displayPackageName(name);
	return `${PI_PACKAGE_CATALOG_DETAILS_URL}/${normalized
		.split('/')
		.map(part => encodeURIComponent(part))
		.join('/')}`;
}

function parseJson<T>(raw: string): T | null {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

type PiCatalogCandidate = {
	readonly name: string;
	readonly description: string;
	readonly version: string;
	readonly author: string;
	readonly repository: unknown;
	readonly searchText: string;
	readonly monthlyDownloads?: number;
	readonly publishedAt?: string;
	readonly bugsUrl?: string;
};

function searchItemToCandidate(item: Record<string, unknown>): PiCatalogCandidate | null {
	const packageItem = isObject(item.package) ? item.package : item;
	const keywords = Array.isArray(packageItem.keywords) ? packageItem.keywords.map(keyword => String(keyword)) : [];
	if (!keywords.includes(PI_PACKAGE_KEYWORD)) return null;
	const links = isObject(packageItem.links) ? packageItem.links : undefined;
	const name = text(packageItem.name);
	const description = text(packageItem.description);
	const maintainers = Array.isArray(packageItem.maintainers) ? packageItem.maintainers.map(text).filter(Boolean) : [];
	const author = text(packageItem.author);
	const publisher = text(packageItem.publisher);
	const downloads = isObject(item.downloads) ? item.downloads.monthly : undefined;
	const monthlyDownloads = typeof downloads === 'number' && Number.isFinite(downloads) ? Math.max(0, Math.floor(downloads)) : undefined;
	const publishedAt = text(packageItem.date);
	return name
		? {
				name,
				description,
				version: text(packageItem.version),
				// CI 发布时 publisher 是机器人账号，维护者更接近真实作者。
				author: author || maintainers[0] || publisher,
				repository: links?.repository ?? packageItem.repository,
				searchText: [name, description, ...keywords, author, ...maintainers, publisher].join(' ').toLowerCase(),
				...(monthlyDownloads === undefined ? {} : {monthlyDownloads}),
				...(publishedAt ? {publishedAt} : {}),
				...(text(links?.bugs) ? {bugsUrl: text(links?.bugs)} : {})
			}
		: null;
}

/** 与 pi.dev/packages 一致：标点等同空格，所有词都须命中，不分顺序、不容错。 */
function searchTerms(query: string): readonly string[] {
	return query
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

async function searchPiPackageCandidates(query: string, request: ExtensionCatalogRequest): Promise<readonly PiCatalogCandidate[]> {
	const url = new URL(PI_PACKAGE_CATALOG_SEARCH_URL);
	url.searchParams.set('text', [query.trim(), `keywords:${PI_PACKAGE_KEYWORD}`].filter(Boolean).join(' '));
	url.searchParams.set('size', String(PI_PACKAGE_SEARCH_CANDIDATE_LIMIT));
	const response = await request(url.toString(), {headers: {accept: 'application/json'}});
	if (!response.ok) throw new Error(`npm Pi package 搜索失败 (HTTP ${response.status})`);
	const payload = await response.json();
	if (!isObject(payload) || !Array.isArray(payload.objects)) throw new Error('npm Pi package 搜索返回了无效 JSON');
	const terms = searchTerms(query);
	return payload.objects
		.filter(isObject)
		.map(searchItemToCandidate)
		.filter((item): item is PiCatalogCandidate => item !== null && terms.every(term => item.searchText.includes(term)))
		.sort((a, b) => (b.monthlyDownloads ?? -1) - (a.monthlyDownloads ?? -1));
}

/** 以 name@version 为键；npm 已发布版本不可变，可在会话内安全复用。 */
export type PiPackageManifestCache = Map<string, PiExtensionManifest>;

async function fetchCandidateManifest(
	candidate: PiCatalogCandidate,
	request: ExtensionCatalogRequest,
	cache: PiPackageManifestCache
): Promise<PiExtensionManifest | null> {
	const key = `${candidate.name}@${candidate.version}`;
	const cached = cache.get(key);
	if (cached) return cached;
	try {
		const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(candidate.name)}/${encodeURIComponent(candidate.version || 'latest')}`;
		const response = await request(url, {headers: {accept: 'application/json'}});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const manifest = await response.json();
		if (!isObject(manifest) || typeof manifest.name !== 'string') throw new Error('无效 manifest');
		cache.set(key, manifest as PiExtensionManifest);
		return manifest as PiExtensionManifest;
	} catch (reason) {
		console.error(`[extensions] 读取 ${key} manifest 失败`, reason);
		return null;
	}
}

async function resolveCandidates(
	candidates: readonly PiCatalogCandidate[],
	request: ExtensionCatalogRequest,
	cache: PiPackageManifestCache
): Promise<readonly PiExtensionPackage[]> {
	const resolved: PiExtensionPackage[] = new Array(candidates.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < candidates.length) {
			const index = next++;
			const candidate = candidates[index]!;
			const manifest = await fetchCandidateManifest(candidate, request, cache);
			const {name, version, description, repository} = candidate;
			resolved[index] = {
				...packageFromManifest(
					{name, version, description, repository, ...manifest, author: text(manifest?.author) || candidate.author},
					{
						catalogListed: true,
						monthlyDownloads: candidate.monthlyDownloads,
						publishedAt: candidate.publishedAt,
						bugsUrl: candidate.bugsUrl
					}
				)!,
				...(manifest ? {} : {resourceTypesUnknown: true})
			};
		}
	};
	await Promise.all(Array.from({length: PI_PACKAGE_MANIFEST_CONCURRENCY}, worker));
	return resolved;
}

function matchesTypeFilter(item: PiExtensionPackage, filter: PiPackageTypeFilter): boolean {
	if (filter === 'all') return true;
	if (item.resourceTypesUnknown) return false;
	return filter === 'other' ? item.resourceTypes.length === 0 : item.resourceTypes.includes(filter);
}

export async function requestPiPackageCatalog(
	url: string,
	init?: {readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal}
): Promise<ExtensionCatalogResponse> {
	const timeoutController = init?.signal ? undefined : new AbortController();
	const timeout = timeoutController ? setTimeout(() => timeoutController.abort(), 30000) : undefined;
	try {
		return await fetch(url, {
			headers: init?.headers,
			signal: init?.signal ?? timeoutController?.signal
		});
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

function npmPackageName(value: string): boolean {
	return /^@[^/\s]+\/[^/\s]+$|^[a-z0-9][a-z0-9._-]*$/i.test(value);
}

async function monthlyDownloadsForNpmPackage(name: string, request: ExtensionCatalogRequest): Promise<number | undefined> {
	if (!npmPackageName(name)) return undefined;
	const url = `${PI_PACKAGE_DOWNLOADS_URL}/${encodeURIComponent(name)}`;
	try {
		const response = await request(url, {headers: {accept: 'application/json'}});
		if (!response.ok) {
			console.error(`[extensions] 读取 ${name} 月下载量失败 (HTTP ${response.status})`);
			return undefined;
		}
		const payload = await response.json();
		const downloads = isObject(payload) ? payload.downloads : undefined;
		return typeof downloads === 'number' && Number.isFinite(downloads) ? Math.max(0, Math.floor(downloads)) : undefined;
	} catch (reason) {
		console.error(`[extensions] 读取 ${name} 月下载量失败`, reason);
		return undefined;
	}
}

/** 读取已安装 npm package 的月下载量；manifest 不可读时也可独立使用。 */
export function fetchPiPackageMonthlyDownloads(name: string, request: ExtensionCatalogRequest): Promise<number | undefined> {
	return monthlyDownloadsForNpmPackage(displayPackageName(name), request);
}

export async function searchPiPackageCatalogPage(
	query = '',
	page = 0,
	typeFilter: PiPackageTypeFilter = 'all',
	deps: Pick<ExtensionCommandDeps, 'request'> & {readonly manifests?: PiPackageManifestCache} = {}
): Promise<PiExtensionSearchPage> {
	const request = deps.request ?? requestPiPackageCatalog;
	const cache = deps.manifests ?? new Map();
	const pageIndex = Math.max(0, Math.floor(page));
	const start = pageIndex * PI_EXTENSION_SEARCH_PAGE_SIZE;
	const end = start + PI_EXTENSION_SEARCH_PAGE_SIZE;
	const matches = await searchPiPackageCandidates(query, request);
	const pageOf = (items: readonly PiExtensionPackage[], total: number): PiExtensionSearchPage => ({
		items,
		page: pageIndex,
		pageSize: PI_EXTENSION_SEARCH_PAGE_SIZE,
		total,
		hasPrevious: pageIndex > 0,
		hasNext: end < total
	});
	// 类型只在 manifest 里：不筛选时只读当前页，筛选时必须先读完全部匹配项。
	if (typeFilter === 'all') return pageOf(await resolveCandidates(matches.slice(start, end), request, cache), matches.length);
	const resolved = await resolveCandidates(matches, request, cache);
	const filtered = resolved.filter(item => matchesTypeFilter(item, typeFilter));
	return {
		...pageOf(filtered.slice(start, end), filtered.length),
		unresolved: resolved.filter(item => item.resourceTypesUnknown).length
	};
}

export async function inspectPiPackage(
	name: string,
	exec: typeof execCommand = execCommand,
	request?: ExtensionCatalogRequest
): Promise<PiExtensionPackage | null> {
	const manifestName = displayPackageName(name);
	const result = await exec('npm', ['view', `${manifestName}@latest`, '--json'], {timeout: 30000});
	if (result.code !== 0) throw new Error(result.stderr || `无法读取 ${name} 的 npm manifest (exit ${result.code})`);
	const manifest = parseJson<PiExtensionManifest>(result.stdout || '');
	if (!manifest) return null;
	const packageInfo = packageFromManifest(manifest, {
		catalogListed: true,
		source: name.startsWith('npm:') ? name : `npm:${manifestName}`
	});
	if (!packageInfo || !request) return packageInfo;
	const monthlyDownloads = await fetchPiPackageMonthlyDownloads(manifestName, request);
	return monthlyDownloads === undefined ? packageInfo : {...packageInfo, monthlyDownloads};
}

function packageNameFromRecord(item: unknown): string {
	const raw =
		typeof item === 'string' ? item : isObject(item) ? text(item.name) || text(item.source) || text(item.package) || text(item.id) : '';
	return raw.replace(/^npm:/, '').replace(/@latest$/, '');
}

function packageNameFromListLine(line: string): string {
	const source = line.trim().replace(/ \(filtered\)$/, '');
	if (!source) return '';
	const indentation = line.match(/^\s*/)?.[0].length ?? 0;
	if (indentation > 2 && /^(?:[A-Za-z]:[\\/]|\/)/.test(source)) return '';
	return /^(?:npm:|git:|https?:\/\/|file:|\.{1,2}[\\/]|[A-Za-z]:[\\/]|\/)/.test(source) ? packageNameFromRecord(source) : '';
}

export async function listPiPackages(exec: typeof execCommand = execCommand): Promise<readonly string[]> {
	const result = await exec('pi', ['list', '--no-approve'], {timeout: 15000});
	if (result.code !== 0) throw new Error(result.stderr || `pi list 失败 (exit ${result.code})`);
	const parsed = parseJson<unknown>(result.stdout || '');
	if (Array.isArray(parsed)) return parsed.map(packageNameFromRecord).filter(Boolean);
	if (isObject(parsed) && Array.isArray(parsed.packages)) return parsed.packages.map(packageNameFromRecord).filter(Boolean);
	return removeAnsiSequences(result.stdout || '')
		.split(/\r?\n/)
		.map(packageNameFromListLine)
		.filter(Boolean);
}

export async function isPiCliInstalled(exec: typeof execCommand = execCommand): Promise<boolean> {
	try {
		return (await detectTool(TOOL_DEFINITIONS.find(definition => definition.id === 'PiCli')!, exec)).installed;
	} catch {
		return false;
	}
}

async function runPiCommand(
	args: readonly string[],
	component: string,
	deps: ExtensionCommandDeps,
	onProgress?: ProgressCallback
): Promise<ExecResult> {
	const exec = deps.exec ?? execCommand;
	if (deps.signal) throwIfAborted(deps.signal);
	const installed = deps.piInstalled
		? await deps.piInstalled()
		: await isPiCliInstalled((command, args, options) =>
				exec(command, args, {...options, signal: deps.signal, env: {...process.env, PI_CODING_AGENT_DIR: piAgentDir()}})
			);
	if (!installed) throw new Error('需要先安装 Pi Agent CLI，才能管理 Pi package 扩展');
	if (deps.signal) throwIfAborted(deps.signal);
	onProgress?.({
		level: 'info',
		message: `pi ${args.join(' ')}`,
		componentId: component,
		instruction: formatCommandInstruction('pi', args)
	});
	const result = await exec('pi', [...args], {
		timeout: 120000,
		signal: deps.signal,
		env: {...process.env, PI_CODING_AGENT_DIR: piAgentDir()}
	});
	if (deps.signal) throwIfAborted(deps.signal);
	if (result.code !== 0) throw new Error(result.stderr || result.stdout || `pi 命令失败 (exit ${result.code})`);
	return result;
}

function packageIsNamed(packages: readonly string[], name: string): boolean {
	const normalized = displayPackageName(name);
	return packages.some(item => displayPackageName(item) === normalized);
}

async function reconcilePiPackage(name: string, wanted: boolean, exec: typeof execCommand): Promise<readonly string[]> {
	const packages = await listPiPackages(exec);
	if (packageIsNamed(packages, name) !== wanted) {
		throw new Error(`Pi package 状态对账失败：${name} ${wanted ? '未出现在已安装列表' : '仍出现在已安装列表'}`);
	}
	return packages;
}

export async function installPiPackage(
	nameOrSpec: string,
	deps: ExtensionCommandDeps = {},
	onProgress?: ProgressCallback
): Promise<PiExtensionResult> {
	let stage: 'validation' | 'install' | 'postflight' = 'validation';
	try {
		const spec = /^(?:npm:|git:|https:\/\/|ssh:\/\/)/.test(nameOrSpec) ? nameOrSpec : `npm:${nameOrSpec}`;
		const source = parsePiPackageSource(spec);
		if (!source.ok) throw new Error(source.error);
		stage = 'install';
		const result = await runPiCommand(['install', spec, '--no-approve'], spec, deps, onProgress);
		stage = 'postflight';
		if (deps.signal) throwIfAborted(deps.signal);
		if (!(deps.packageInstalled ?? inspectPiPackageInstallation)(spec)) throw new Error('Pi package 安装状态复核失败');
		const exec = deps.exec ?? execCommand;
		await reconcilePiPackage(spec, true, (command, args, options) =>
			exec(command, args, {...options, signal: deps.signal, env: {...process.env, PI_CODING_AGENT_DIR: piAgentDir()}})
		);
		if (deps.signal) throwIfAborted(deps.signal);
		return {
			ok: true,
			package: packageFromManifest(
				{name: displayPackageName(nameOrSpec), pi: {extensions: ['unknown']}},
				{installed: true, source: spec}
			)!,
			output: result.stdout
		};
	} catch (error) {
		return {ok: false, kind: deps.signal?.aborted ? 'cancelled' : stage, error: error instanceof Error ? error.message : String(error)};
	}
}

export function piPackageUpdateArgs(source: string): readonly string[] {
	const parsed = parsePiPackageSource(source);
	// Pi update respects saved npm constraints; an explicit TUI update follows the displayed latest instead.
	if (parsed.ok && parsed.data.kind === 'npm' && parsed.data.version && parsed.data.version !== 'latest') {
		return ['install', `${parsed.data.identity}@latest`, '--no-approve'];
	}
	return ['update', '--extension', source];
}

export async function updatePiPackage(name: string, deps: ExtensionCommandDeps = {}, onProgress?: ProgressCallback): Promise<ExecResult> {
	const exec: typeof execCommand = (command, args, options) =>
		(deps.exec ?? execCommand)(command, args, {
			...options,
			signal: deps.signal,
			env: {...process.env, PI_CODING_AGENT_DIR: piAgentDir()}
		});
	if (deps.signal) throwIfAborted(deps.signal);
	const args = piPackageUpdateArgs(name);
	const replacingConstraint = args[0] === 'install';
	const target = replacingConstraint ? args[1]! : name;
	const latest = replacingConstraint ? await inspectPiPackage(target, exec) : null;
	if (replacingConstraint && !parseSemver(latest?.version)) throw new Error(`无法确定 ${name} 的最新版本`);
	const result = await runPiCommand(args, name, deps, onProgress);
	const packages = await reconcilePiPackage(target, true, exec);
	if (replacingConstraint) {
		const version = readInstalledPiPackageManifest(target)?.version;
		if (
			!packages.includes(displayPackageName(target)) ||
			typeof version !== 'string' ||
			!parseSemver(version) ||
			semverCompare(version, latest!.version) < 0
		) {
			throw new Error(`Pi package 更新状态复核失败：${name} 未解除版本约束或未安装最新版本 ${latest!.version}`);
		}
	}
	if (deps.signal) throwIfAborted(deps.signal);
	return result;
}

export async function removePiPackage(name: string, deps: ExtensionCommandDeps = {}, onProgress?: ProgressCallback): Promise<ExecResult> {
	const exec = deps.exec ?? execCommand;
	const result = await runPiCommand(['remove', name], name, deps, onProgress);
	await reconcilePiPackage(name, false, exec);
	return result;
}

export async function installPiMcpAdapter(deps: ExtensionCommandDeps = {}, onProgress?: ProgressCallback): Promise<PiExtensionResult> {
	return installPiPackage(PI_MCP_ADAPTER_SPEC, deps, onProgress);
}
