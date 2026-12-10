import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {isAgyObject, isAgySafePath} from './agy-settings.js';
import {atomicWrite, SECRET_FILE_MODE} from './fs-utils.js';
import {resolveHome} from './paths.js';

// Antigravity App/CLI 共用的全局 MCP：~/.gemini/config/mcp_config.json -> mcpServers。
// 原生方言与共享 vault 方言互转、strict 读取与单文件原子写只在这里；activation 是原生 disabled:true。
// 不读写 workspace/plugin 配置，也不触碰 OAuth token、ADC 或缓存。

type Entry = Record<string, unknown>;
export type AgyMcpDocument = {readonly mcpServers: Readonly<Record<string, Entry>>; readonly [key: string]: unknown};
export type AgyMcpResult<T> = {readonly ok: true; readonly data: T} | {readonly ok: false; readonly error: string};

const UNREADABLE = 'Antigravity mcp_config.json 无法读取或结构无效';
export const AGY_MCP_NOT_DETECTED = '未检测到 Antigravity（~/.gemini/config/mcp_config.json 不存在）';
/**
 * 与 Pi 对齐的黑名单：未知字段放行并原样保留；只拒绝官方明确不支持的传输别名，以及其他方言中
 * 与 Antigravity 同概念但语义不等价、透传会静默降级的字段（Pi 超时/暴露/认证、旧 adapter bearer）。
 */
const UNSUPPORTED_KEYS = [
	'httpUrl',
	'sseUrl',
	'timeout',
	'exposure',
	'toolExposure',
	'auth',
	'bearerToken',
	'bearerTokenEnv',
	'bearerTokenStore'
];
/** 连接与基础字段；其余字段 Antigravity 不支持时在写入时删除。 */
const AGY_CORE_KEYS = new Set(['command', 'serverUrl', 'url', 'args', 'env', 'headers', 'cwd', 'disabled']);
const TRANSPORT_TYPES: Readonly<Record<string, 'stdio' | 'http'>> = {stdio: 'stdio', http: 'http', 'streamable-http': 'http'};

export function agyMcpConfigPath(): string {
	return join(resolveHome(), '.gemini', 'config', 'mcp_config.json');
}

function isStringRecord(value: unknown): value is Record<string, string> {
	return isAgyObject(value) && Object.values(value).every(item => typeof item === 'string');
}
function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function isHttpUrl(value: unknown): boolean {
	return typeof value === 'string' && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}

/**
 * 同 Pi 的能力检测前提：App/CLI 会创建全局 mcp_config.json（可为 0 字节），路径不存在即未检测到，
 * 此时 CCQ 不创建该文件、不因 Antigravity 拒绝其他侧保存。
 */
export function agyMcpDetected(): boolean {
	try {
		lstatSync(agyMcpConfigPath());
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== 'ENOENT';
	}
}

/**
 * Strict 读取：缺失或空白文件（原生会创建空文件）=空文档；损坏、结构无效或路径含链接/junction 拒绝，
 * 诊断不含原文。
 */
export function readAgyMcpConfig(): AgyMcpResult<AgyMcpDocument> {
	if (!isAgySafePath(agyMcpConfigPath())) return {ok: false, error: UNREADABLE};
	let value: unknown;
	try {
		const text = readFileSync(agyMcpConfigPath(), 'utf8');
		if (text.trim() === '') return {ok: true, data: {mcpServers: {}}};
		value = JSON.parse(text);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {ok: true, data: {mcpServers: {}}};
		return {ok: false, error: UNREADABLE};
	}
	if (!isAgyObject(value) || (value.mcpServers !== undefined && !isAgyObject(value.mcpServers))) return {ok: false, error: UNREADABLE};
	const mcpServers = (value.mcpServers ?? {}) as Record<string, unknown>;
	if (Object.values(mcpServers).some(entry => !isAgyObject(entry))) return {ok: false, error: UNREADABLE};
	return {ok: true, data: {...value, mcpServers: mcpServers as Record<string, Entry>}};
}

/** 原生 entry 校验；只返回字段名，不含值。 */
export function validateAgyMcpServer(entry: Entry): string | undefined {
	const unsupported = UNSUPPORTED_KEYS.filter(key => Object.hasOwn(entry, key));
	if (unsupported.length) return `含 Antigravity 无法表达的字段：${unsupported.join(', ')}`;
	const hasUrl = entry.serverUrl !== undefined || entry.url !== undefined;
	if (entry.serverUrl !== undefined && entry.url !== undefined && entry.serverUrl !== entry.url) return 'serverUrl 与 url 不一致';
	if (hasUrl === (entry.command !== undefined)) return '必须且只能指定 command 或 serverUrl/url 之一';
	if (hasUrl && !isHttpUrl(entry.serverUrl ?? entry.url)) return 'serverUrl/url 必须是 HTTP(S) URL';
	if (!hasUrl && (typeof entry.command !== 'string' || !entry.command.trim())) return 'command 必须是非空字符串';
	for (const key of ['args', 'enabledTools', 'disabledTools']) {
		if (entry[key] !== undefined && !isStringArray(entry[key])) return `${key} 必须是字符串数组`;
	}
	for (const key of ['env', 'headers']) {
		if (entry[key] !== undefined && !isStringRecord(entry[key])) return `${key} 必须是字符串映射`;
	}
	if (entry.cwd !== undefined && typeof entry.cwd !== 'string') return 'cwd 必须是字符串';
	if (entry.disabled !== undefined && typeof entry.disabled !== 'boolean') return 'disabled 必须是布尔值';
	if (entry.timeoutSeconds !== undefined && !Number.isSafeInteger(entry.timeoutSeconds)) return 'timeoutSeconds 必须是整数';
	if (entry.tools !== undefined) {
		const valid =
			isAgyObject(entry.tools) &&
			Object.values(entry.tools).every(
				tool =>
					isAgyObject(tool) &&
					Object.keys(tool).every(key => key === 'eager' || key === 'background') &&
					(tool.eager === undefined || typeof tool.eager === 'boolean') &&
					(tool.background === undefined || tool.background === 'off' || tool.background === 'always')
			);
		if (!valid) return 'tools 仅支持 eager:boolean 与 background:"off"|"always"';
	}
	if (entry.authProviderType !== undefined && (entry.authProviderType !== 'google_credentials' || !hasUrl))
		return 'authProviderType 仅支持 HTTP 的 google_credentials';
	if (entry.oauth !== undefined) {
		const oauth = entry.oauth;
		if (
			!hasUrl ||
			!isAgyObject(oauth) ||
			Object.keys(oauth).some(key => key !== 'clientId' && key !== 'clientSecret') ||
			Object.values(oauth).some(value => typeof value !== 'string')
		)
			return 'oauth 仅支持 HTTP 的静态 clientId/clientSecret';
	}
	return undefined;
}

export function isAgyMcpActive(entry: Entry | undefined): boolean {
	return Boolean(entry) && entry?.disabled !== true;
}

/** 原生 entry → 共享定义：serverUrl 归一为 url，activation 不进入定义。仅接受校验通过的 entry。 */
export function agyMcpToShared(entry: Entry): AgyMcpResult<Entry> {
	const error = validateAgyMcpServer(entry);
	if (error) return {ok: false, error};
	const {disabled: _disabled, serverUrl, ...config} = entry;
	void _disabled;
	return {ok: true, data: serverUrl !== undefined ? {...config, url: serverUrl} : config};
}

/**
 * 共享定义 → 原生 entry（不含 activation）。type 只能是与 transport 一致的 stdio/HTTP（否则该侧不写入）；
 * http_headers 别名须合法且不与 headers 冲突。vault 凭据只补入缺失键（args/url 内嵌类型除外）。
 */
export function sharedToAgyMcp(
	config: Entry,
	credentials: Readonly<Record<string, string>> = {},
	mergeCredentials = true
): AgyMcpResult<Entry> {
	const {type, http_headers: alias, enabled: _enabled, disabled: _disabled, ...next} = config;
	void _enabled;
	void _disabled;
	const transport = next.url !== undefined || next.serverUrl !== undefined ? 'http' : 'stdio';
	if (type !== undefined && (typeof type !== 'string' || TRANSPORT_TYPES[type] !== transport))
		return {ok: false, error: 'Antigravity 仅支持 stdio/Streamable HTTP（不支持 SSE 或矛盾的 type）'};
	if (alias !== undefined) {
		const headers = next.headers;
		if (
			!isStringRecord(alias) ||
			(headers !== undefined &&
				(!isStringRecord(headers) ||
					Object.keys(headers).length !== Object.keys(alias).length ||
					Object.entries(alias).some(([key, value]) => headers[key] !== value)))
		)
			return {ok: false, error: 'http_headers 必须是字符串映射，且不能与 headers 冲突'};
		next.headers = alias;
	}
	const bucket = transport === 'http' ? 'headers' : 'env';
	if (mergeCredentials && Object.keys(credentials).length && (next[bucket] === undefined || isAgyObject(next[bucket]))) {
		next[bucket] = {...credentials, ...(next[bucket] as Entry | undefined)};
	}
	// Antigravity 不支持的非连接字段（含认证与其他方言字段）写入时静默删除；连接方式不支持时返回原因。
	const core = Object.fromEntries(Object.entries(next).filter(([key]) => AGY_CORE_KEYS.has(key)));
	for (const key of Object.keys(next)) {
		if (!AGY_CORE_KEYS.has(key) && validateAgyMcpServer({...core, [key]: next[key]})) delete next[key];
	}
	const error = validateAgyMcpServer(next);
	return error ? {ok: false, error: `Antigravity ${error}`} : {ok: true, data: next};
}

/** 改写单个 server（undefined=删除）；重新 strict 读取后写回，保留根字段与其他 ID。 */
export function writeAgyMcpServer(serverId: string, entry: Entry | undefined): AgyMcpResult<void> {
	return writeAgyMcpServers({[serverId]: entry});
}

/** 一次写入多个 server 变更（undefined=删除）；无实际变化时不写盘。 */
export function writeAgyMcpServers(changes: Readonly<Record<string, Entry | undefined>>): AgyMcpResult<void> {
	const current = readAgyMcpConfig();
	if (!current.ok) return current;
	const mcpServers = {...current.data.mcpServers};
	let changed = false;
	for (const [serverId, entry] of Object.entries(changes)) {
		if (entry) mcpServers[serverId] = entry;
		else if (Object.hasOwn(mcpServers, serverId)) delete mcpServers[serverId];
		else continue;
		changed = true;
	}
	if (!changed) return {ok: true, data: undefined};
	try {
		if (!isAgySafePath(agyMcpConfigPath())) return {ok: false, error: UNREADABLE};
		atomicWrite(agyMcpConfigPath(), `${JSON.stringify({...current.data, mcpServers}, null, 2)}\n`, {mode: SECRET_FILE_MODE});
		return {ok: true, data: undefined};
	} catch {
		return {ok: false, error: 'Antigravity mcp_config.json 写入失败，请检查目录权限'};
	}
}
