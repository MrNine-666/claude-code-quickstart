import {existsSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {
	parseAgySettingsText,
	projectAgySettings,
	readAgySettingsDocument,
	restoreAgySettingsProjection,
	writeAgySettingsProjection,
	type AgyDocument,
	type AgyProviderSettings,
	type AgyResult
} from '../core/agy-settings.js';
import {
	agyProviderPath,
	deleteAgyProviderProfile,
	parseAgyProviderProfile,
	readAgyProviderProfile,
	scanAgyProviders,
	writeAgyProviderProfile,
	type AgyProviderProfile
} from '../core/agy-provider.js';
import {
	AgyEnvironmentWriteError,
	createAgyEnvironmentStore,
	type AgyEnvironmentStore,
	type AgyEnvironmentValues
} from '../core/agy-environment.js';
import {withProfileLock} from '../core/fs-utils.js';
import {maskApiKey} from '../core/text-utils.js';
import type {ProviderDisplayData} from '../core/provider.js';
import type {ProviderServiceResult} from './provider-service.js';

export const AGY_OFFICIAL_KEY = '@official';
const RESTART = '用户环境已保存，请重新启动终端后运行 agy。';

function nativeSettings(profile: AgyProviderProfile): AgyProviderSettings {
	const {env: _env, ...models} = profile;
	return {...models, modelProvider: 'gemini'};
}
function providerEnvironment(profile: AgyProviderProfile): AgyEnvironmentValues {
	return {
		GEMINI_API_KEY: profile.env.GEMINI_API_KEY,
		...(profile.env.GOOGLE_GEMINI_BASE_URL ? {GOOGLE_GEMINI_BASE_URL: profile.env.GOOGLE_GEMINI_BASE_URL} : {})
	};
}
export function loadAgyProviderDisplay(environment: AgyEnvironmentStore = createAgyEnvironmentStore()): ProviderDisplayData {
	const scan = scanAgyProviders();
	const loaded = loadAgyProvider();
	const failures = [...scan.failures];
	let persisted: AgyEnvironmentValues | null = null;
	if (!loaded.ok) failures.push({key: 'settings.json', reason: loaded.error});
	else if (scan.profiles.length) {
		try {
			persisted = environment.read();
		} catch {
			failures.push({key: 'environment', reason: '用户环境无法确认，请重新激活或修复受管配置'});
		}
	}
	const matches =
		loaded.ok && persisted
			? scan.profiles.filter(
					({profile}) =>
						Boolean(profile.env.GEMINI_API_KEY?.trim()) &&
						isDeepStrictEqual(loaded.data, nativeSettings(profile)) &&
						isDeepStrictEqual(persisted, providerEnvironment(profile))
				)
			: [];
	const activeKey = matches.length === 1 ? matches[0]!.key : '';
	// No documented noninteractive native account-status query: unknown accounts stay hidden.
	const profiles = scan.profiles.map(({key, profile}) => ({
		key,
		baseUrl: profile.env.GOOGLE_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com',
		authToken: '',
		profilePath: agyProviderPath(key),
		maskedApiKey: maskApiKey(profile.env.GEMINI_API_KEY),
		isActive: key === activeKey,
		canEdit: true,
		canDelete: true,
		canSwitch: true,
		authKind: 'api_key' as const,
		authStatus: profile.env.GEMINI_API_KEY?.trim() ? ('unknown' as const) : ('missing' as const)
	}));
	return {profiles, activeKey, hasProviders: profiles.length > 0, loadFailures: failures};
}
export const loadAgyProviderProfile = readAgyProviderProfile;

export function saveAgyProviderProfile(
	key: string,
	text: string,
	mode: 'add' | 'edit',
	options: {readonly activate?: boolean; readonly environment?: AgyEnvironmentStore} = {}
): ProviderServiceResult<{key: string}> {
	const parsed = parseAgyProviderProfile(text);
	if (!parsed.ok) return parsed;
	if (!parsed.data.env.GEMINI_API_KEY?.trim()) return {ok: false, error: '请填写 API Key'};
	const environment = options.environment ?? createAgyEnvironmentStore();
	try {
		return withProfileLock(() => {
			const path = agyProviderPath(key);
			if (mode === 'add' && existsSync(path)) return {ok: false, error: '供应商已存在，请修改文件名', errorKind: 'conflict'};
			const native = loadAgyProvider();
			if (!native.ok) return native;
			let wasActive = false;
			if (mode === 'edit') {
				const display = loadAgyProviderDisplay(environment);
				if (display.loadFailures?.some(failure => failure.key === 'environment'))
					return {ok: false, error: '无法确认活跃供应商，请先修复用户环境'};
				wasActive = display.activeKey === key;
				const current = readAgyProviderProfile(key);
				if (!current.ok) return current;
			}
			writeAgyProviderProfile(key, parsed.data);
			if (wasActive || options.activate) {
				const activated = switchUnlocked(key, environment);
				return {ok: true, data: {key}, warning: activated.ok ? activated.warning : `供应商已保存，但激活失败：${activated.error}`};
			}
			return {ok: true, data: {key}};
		});
	} catch {
		return {ok: false, error: '供应商保存失败，请检查文件名与目录权限'};
	}
}
export function removeAgyProvider(
	key: string,
	environment: AgyEnvironmentStore = createAgyEnvironmentStore()
): ProviderServiceResult<{deleted: true}> {
	try {
		return withProfileLock(() => {
			const current = readAgyProviderProfile(key);
			if (!current.ok) return current;
			const display = loadAgyProviderDisplay(environment);
			if (display.loadFailures?.some(failure => failure.key === 'environment' || failure.key === 'settings.json'))
				return {ok: false, error: '无法确认活跃供应商，请先修复配置或用户环境'};
			if (display.activeKey === key) return {ok: false, error: '无法删除当前活跃供应商，请先切换供应商'};
			deleteAgyProviderProfile(key);
			return {ok: true, data: {deleted: true}};
		});
	} catch {
		return {ok: false, error: '供应商删除失败'};
	}
}
function switchUnlocked(key: string, environment: AgyEnvironmentStore): ProviderServiceResult<{providerName: string}> {
	const read = readAgySettingsDocument();
	if (!read.ok) return read;
	let settings: AgyProviderSettings = {},
		values: AgyEnvironmentValues = {};
	if (key !== AGY_OFFICIAL_KEY) {
		const profile = readAgyProviderProfile(key);
		if (!profile.ok) return profile;
		if (!profile.data.env.GEMINI_API_KEY?.trim()) return {ok: false, error: '请先编辑供应商并填写 API Key'};
		settings = nativeSettings(profile.data);
		values = providerEnvironment(profile.data);
	}
	const saved = writeAgySettingsProjection('providers', settings);
	if (!saved.ok) return saved;
	try {
		environment.write(values);
	} catch (error) {
		const restored = restoreAgySettingsProjection(
			'providers',
			projectAgySettings(read.data.document, 'providers'),
			read.data.status === 'valid'
		);
		const environmentFailure = error instanceof AgyEnvironmentWriteError && !error.restored ? '用户环境恢复未确认' : '用户环境写入失败';
		return {ok: false, error: `${environmentFailure}；${restored ? '原生设置已恢复' : '原生设置恢复未确认'}，请检查受管配置`};
	}
	return {
		ok: true,
		data: {providerName: key === AGY_OFFICIAL_KEY ? '官方账号' : key},
		warning: key === AGY_OFFICIAL_KEY ? `已恢复原生账号配置，授权状态未确认；请在 agy 中登录。${RESTART}` : RESTART
	};
}
export function switchAgyProvider(
	key: string,
	environment: AgyEnvironmentStore = createAgyEnvironmentStore()
): ProviderServiceResult<{providerName: string}> {
	try {
		return withProfileLock(() => switchUnlocked(key, environment));
	} catch {
		return {ok: false, error: '供应商激活失败，请检查配置与目录权限'};
	}
}

export function saveAgyModelSettings(text: string): AgyResult<AgyDocument> {
	return writeAgySettingsProjection('models', text);
}
export function loadAgyProvider(): AgyResult<AgyProviderSettings> {
	const read = readAgySettingsDocument();
	return read.ok ? parseAgySettingsText(JSON.stringify(projectAgySettings(read.data.document, 'providers')), 'providers') : read;
}
export function saveAgyProvider(text: string): AgyResult<AgyDocument> {
	return writeAgySettingsProjection('providers', text);
}
