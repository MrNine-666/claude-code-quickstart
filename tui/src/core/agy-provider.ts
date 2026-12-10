import {existsSync, readdirSync, readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {ccqDir} from './paths.js';
import {atomicWrite, SECRET_FILE_MODE} from './fs-utils.js';
import {isAgyObject, isAgySafePath, parseAgySettingsText, type AgyProviderSettings, type AgyResult} from './agy-settings.js';
import {parseEditableJson} from './editable-json.js';
import {testProviderKey} from './text-utils.js';

export type AgyProviderProfile = Pick<AgyProviderSettings, 'model' | 'customModelsConfig'> & {
	readonly env: {readonly GEMINI_API_KEY?: string; readonly GOOGLE_GEMINI_BASE_URL?: string};
};
export function agyProvidersDir(): string {
	return join(ccqDir(), 'agy', 'providers');
}
export function agyProviderPath(key: string): string {
	if (!testProviderKey(key) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(key)) throw new Error('供应商文件名无效');
	return join(agyProvidersDir(), `${key}.json`);
}
export function parseAgyProviderProfile(text: string): AgyResult<AgyProviderProfile> {
	try {
		return validateProfile(parseEditableJson(text).value);
	} catch {
		return {ok: false, error: 'JSON 格式错误'};
	}
}
function validateProfile(value: unknown): AgyResult<AgyProviderProfile> {
	if (
		!isAgyObject(value) ||
		Object.keys(value).some(key => !['env', 'model', 'customModelsConfig'].includes(key)) ||
		!isAgyObject(value.env)
	)
		return {ok: false, error: '供应商配置格式无效'};
	if (
		Object.entries(value.env).some(
			([key, item]) => !['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL'].includes(key) || typeof item !== 'string' || item.includes('\0')
		)
	)
		return {ok: false, error: '供应商环境变量无效'};
	const baseUrl = value.env.GOOGLE_GEMINI_BASE_URL;
	if (baseUrl) {
		try {
			const url = new URL(baseUrl as string);
			if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash)
				throw new Error();
		} catch {
			return {ok: false, error: 'Base URL 无效或包含凭据'};
		}
	}
	const {env, ...model} = value;
	const parsed = parseAgySettingsText(JSON.stringify(model), 'models');
	return parsed.ok ? {ok: true, data: {...parsed.data, env: env as AgyProviderProfile['env']}} : parsed;
}
export function readAgyProviderProfile(key: string): AgyResult<AgyProviderProfile> {
	try {
		const path = agyProviderPath(key);
		if (!isAgySafePath(path)) return {ok: false, error: '供应商路径无效'};
		return validateProfile(JSON.parse(readFileSync(path, 'utf8')));
	} catch {
		return {ok: false, error: '供应商配置不存在或无法读取'};
	}
}
export function scanAgyProviders() {
	const profiles: {key: string; profile: AgyProviderProfile}[] = [];
	const failures: {key: string; reason: string}[] = [];
	try {
		if (!isAgySafePath(agyProvidersDir(), 'directory')) throw new Error();
		if (!existsSync(agyProvidersDir())) return {profiles, failures};
		for (const name of readdirSync(agyProvidersDir()).sort()) {
			if (!name.endsWith('.json')) continue;
			const key = name.slice(0, -5);
			const parsed = readAgyProviderProfile(key);
			if (parsed.ok) profiles.push({key, profile: parsed.data});
			else failures.push({key: testProviderKey(key) ? key : '供应商文件', reason: parsed.error});
		}
	} catch {
		failures.push({key: 'providers', reason: '供应商目录无法读取'});
	}
	return {profiles, failures};
}
export function writeAgyProviderProfile(key: string, profile: AgyProviderProfile): void {
	const path = agyProviderPath(key);
	if (!isAgySafePath(path)) throw new Error('供应商路径无效');
	atomicWrite(path, JSON.stringify(profile, null, 2), {mode: SECRET_FILE_MODE});
}
export function deleteAgyProviderProfile(key: string): void {
	const path = agyProviderPath(key);
	if (!isAgySafePath(path)) throw new Error('供应商路径无效');
	unlinkSync(path);
}
