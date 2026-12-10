import {lstatSync, readFileSync, unlinkSync} from 'node:fs';
import {dirname, join, parse} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {resolveHome} from './paths.js';
import {loadContract} from './contracts.js';
import {parseEditableJson} from './editable-json.js';
import {atomicWrite, SECRET_FILE_MODE} from './fs-utils.js';

export type AgyDocument = Record<string, unknown>;
export type AgyProviderSettings = AgyDocument & {
	readonly modelProvider?: '' | 'gemini';
	readonly model?: string;
	readonly customModelsConfig?: {readonly customModels?: Readonly<Record<string, {readonly modelName: string; readonly label?: string}>>};
};
export type AgySettingsDomain = 'providers' | 'mode' | 'models' | 'settings';
export type AgyResult<T> = {readonly ok: true; readonly data: T} | {readonly ok: false; readonly error: string};
export const AGY_PROVIDER_KEYS = ['modelProvider', 'model', 'customModelsConfig'] as const;
const LOCAL_ONLY_KEYS = ['gcp', 'trustedWorkspaces', 'hooks', 'enableTelemetry'];
const INVALID = 'Antigravity CLI settings.json 损坏或无法读取，请先修复';

export function agySettingsPath(): string {
	return join(resolveHome(), '.gemini', 'antigravity-cli', 'settings.json');
}
export function isAgyObject(value: unknown): value is AgyDocument {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

type Schema = {
	readonly $ref?: string;
	readonly type?: string;
	readonly anyOf?: readonly Schema[];
	readonly enum?: readonly unknown[];
	readonly minimum?: number;
	readonly pattern?: string;
	readonly required?: readonly string[];
	readonly properties?: Record<string, Schema>;
	readonly additionalProperties?: boolean | Schema;
	readonly items?: Schema;
	readonly dependentRequired?: Record<string, readonly string[]>;
	readonly $defs?: Record<string, Schema>;
};
function schema(): Schema {
	return loadContract<Schema>('agy-settings-schema.json');
}

// Only the vocabulary used by the pinned native settings schema; no remote refs or execution.
function valid(value: unknown, rule: Schema, root: Schema): boolean {
	if (rule.$ref) {
		const name = rule.$ref.startsWith('#/$defs/') ? rule.$ref.slice(8) : '';
		return Boolean(root.$defs?.[name] && valid(value, root.$defs[name]!, root));
	}
	if (rule.anyOf && !rule.anyOf.some(option => valid(value, option, root))) return false;
	if (rule.enum && !rule.enum.includes(value)) return false;
	switch (rule.type) {
		case 'string':
			return typeof value === 'string' && (!rule.pattern || new RegExp(rule.pattern).test(value));
		case 'boolean':
			return typeof value === 'boolean';
		case 'integer':
			return typeof value === 'number' && Number.isSafeInteger(value) && (rule.minimum === undefined || value >= rule.minimum);
		case 'array':
			return Array.isArray(value) && (!rule.items || value.every(item => valid(item, rule.items!, root)));
		case 'object': {
			if (!isAgyObject(value) || rule.required?.some(key => !Object.hasOwn(value, key))) return false;
			return Object.entries(value).every(([key, item]) => {
				const child = Object.hasOwn(rule.properties ?? {}, key) ? rule.properties![key] : rule.additionalProperties;
				return (
					child !== false &&
					(typeof child !== 'object' || valid(item, child, root)) &&
					(!rule.dependentRequired?.[key] || rule.dependentRequired[key]!.every(dependency => Object.hasOwn(value, dependency)))
				);
			});
		}
		default:
			return true;
	}
}

/** Reject links/junctions along the entire path before reading or snapshotting native state. */
export function isAgySafePath(path = agySettingsPath(), kind: 'file' | 'directory' = 'file'): boolean {
	let current = path;
	while (true) {
		try {
			const stat = lstatSync(current);
			if (stat.isSymbolicLink() || (current === path && kind === 'file' ? !stat.isFile() : !stat.isDirectory())) return false;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
		}
		if (current === parse(current).root) break;
		current = dirname(current);
	}
	return true;
}

export function readAgySettingsDocument(): AgyResult<{readonly status: 'missing' | 'valid'; readonly document: AgyDocument}> {
	if (!isAgySafePath()) return {ok: false, error: INVALID};
	try {
		const document: unknown = JSON.parse(readFileSync(agySettingsPath(), 'utf8'));
		if (!isAgyObject(document)) return {ok: false, error: INVALID};
		const native = schema();
		// gcp belongs to native sign-in; even an unknown gcp shape is not ours to inspect/repair.
		for (const [key, rule] of Object.entries(native.properties ?? {})) {
			if (key !== 'gcp' && Object.hasOwn(document, key) && !valid(document[key], rule, native)) return {ok: false, error: INVALID};
		}
		return {ok: true, data: {status: 'valid', document}};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {ok: true, data: {status: 'missing', document: {}}};
		return {ok: false, error: INVALID};
	}
}

export function agyOwnedKeys(domain: AgySettingsDomain): readonly string[] {
	return domain === 'providers'
		? AGY_PROVIDER_KEYS
		: domain === 'mode'
			? AGY_PROVIDER_KEYS.slice(0, 1)
			: domain === 'models'
				? AGY_PROVIDER_KEYS.slice(1)
				: Object.keys(schema().properties ?? {}).filter(
						key => !(AGY_PROVIDER_KEYS as readonly string[]).includes(key) && !LOCAL_ONLY_KEYS.includes(key)
					);
}
export function projectAgySettings(document: AgyDocument, domain: AgySettingsDomain): AgyDocument {
	return Object.fromEntries(
		agyOwnedKeys(domain)
			.filter(key => Object.hasOwn(document, key))
			.map(key => [key, document[key]])
	);
}

function safeModelUri(value: string): boolean {
	try {
		if (!value.startsWith('gemini-api://')) return false;
		// Inspect the endpoint inside the native model URI, not just its outer custom scheme.
		const endpoint = value.slice('gemini-api://'.length);
		const url = new URL(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
		return (
			(url.protocol === 'https:' || url.protocol === 'http:') &&
			Boolean(url.hostname) &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			/\/models\/[^/]+$/.test(url.pathname)
		);
	} catch {
		return false;
	}
}
export function parseAgySettingsText(text: string, domain: 'providers' | 'models'): AgyResult<AgyProviderSettings>;
export function parseAgySettingsText(text: string, domain: AgySettingsDomain): AgyResult<AgyDocument>;
export function parseAgySettingsText(text: string, domain: AgySettingsDomain): AgyResult<AgyDocument> {
	let document: unknown;
	try {
		document = parseEditableJson(text).value;
	} catch {
		return {ok: false, error: 'JSON 格式错误'};
	}
	if (!isAgyObject(document)) return {ok: false, error: '设置必须是 JSON 对象'};
	const keys = agyOwnedKeys(domain);
	if (Object.keys(document).some(key => !keys.includes(key))) return {ok: false, error: '包含非本页管理的字段'};
	const native = schema();
	if (Object.entries(document).some(([key, value]) => !valid(value, native.properties![key]!, native)))
		return {ok: false, error: '配置字段类型或取值无效'};
	// The schema check above guarantees the custom model shape.
	const models = (document as AgyProviderSettings).customModelsConfig?.customModels ?? {};
	if (Object.values(models).some(model => !safeModelUri(model.modelName) || Object.hasOwn(model, 'modelId')))
		return {ok: false, error: '自定义模型 modelName 无效或包含已废弃的 modelId'};
	const result = {...document};
	// Native account/default model are represented by absence, not merge-preserved old values.
	if (result.modelProvider === '') delete result.modelProvider;
	if (result.model === '') delete result.model;
	return {ok: true, data: result};
}

export function restoreAgySettingsProjection(domain: AgySettingsDomain, projection: AgyDocument, existed: boolean): boolean {
	const parsed = parseAgySettingsText(JSON.stringify(projection), domain);
	if (!parsed.ok || !commitProjection(domain, projection).ok) return false;
	const read = readAgySettingsDocument();
	if (!read.ok || !isDeepStrictEqual(projectAgySettings(read.data.document, domain), projection)) return false;
	if (!existed && Object.keys(read.data.document).length === 0) {
		try {
			if (!isAgySafePath()) return false;
			unlinkSync(agySettingsPath());
		} catch {
			return false;
		}
	}
	return true;
}

export function writeAgySettingsProjection(domain: AgySettingsDomain, projection: AgyDocument | string): AgyResult<AgyDocument> {
	const parsed = parseAgySettingsText(typeof projection === 'string' ? projection : JSON.stringify(projection), domain);
	if (!parsed.ok) return parsed;
	return commitProjection(domain, parsed.data);
}

function commitProjection(domain: AgySettingsDomain, projection: AgyDocument): AgyResult<AgyDocument> {
	const current = readAgySettingsDocument();
	if (!current.ok) return current;
	const next = {...current.data.document};
	for (const key of agyOwnedKeys(domain)) delete next[key];
	Object.assign(next, projection);
	try {
		if (!isAgySafePath()) return {ok: false, error: INVALID};
		atomicWrite(agySettingsPath(), JSON.stringify(next, null, 2), {mode: SECRET_FILE_MODE});
		return {ok: true, data: projection};
	} catch {
		return {ok: false, error: 'Antigravity CLI 设置写入失败，请检查目录权限'};
	}
}
