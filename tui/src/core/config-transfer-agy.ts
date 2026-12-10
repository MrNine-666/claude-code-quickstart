import {
	agyOwnedKeys,
	isAgyObject,
	isAgySafePath,
	parseAgySettingsText,
	projectAgySettings,
	readAgySettingsDocument,
	writeAgySettingsProjection,
	type AgyDocument,
	type AgySettingsDomain
} from './agy-settings.js';
import {existsSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {
	agyProviderPath,
	parseAgyProviderProfile,
	readAgyProviderProfile,
	scanAgyProviders,
	writeAgyProviderProfile,
	type AgyProviderProfile
} from './agy-provider.js';
import {withProfileLock} from './fs-utils.js';
import {parseEditableJson} from './editable-json.js';
import {mergeTransferDocuments} from './config-transfer-sections.js';
import {transferFail, transferOk, type SectionMergeReport, type TransferResult} from './config-transfer.js';

export type AgySettingsSection = {
	readonly text: string;
	readonly profiles?: readonly {readonly key: string; readonly text: string}[];
	readonly containsCredentials: boolean;
};
function credentials(document: AgyDocument, include: boolean): {document: AgyDocument; containsCredentials: boolean} {
	const next = structuredClone(document);
	const http = isAgyObject(next.sandboxProxy) && isAgyObject(next.sandboxProxy.http) ? next.sandboxProxy.http : null;
	const present = Boolean(http && (http.password || http.username));
	if (http && !include) {
		delete http.password;
		delete http.username;
	}
	return {document: next, containsCredentials: include && present};
}
export function snapshotAgySettingsSection(domain: AgySettingsDomain, includeCredentials: boolean): TransferResult<AgySettingsSection> {
	const read = readAgySettingsDocument();
	if (!read.ok) return transferFail('validation', read.error);
	const owned = projectAgySettings(read.data.document, domain);
	if (domain === 'providers' && read.data.status === 'valid') {
		owned.modelProvider ??= '';
		owned.model ??= '';
	}
	const parsed = parseAgySettingsText(JSON.stringify(owned), domain);
	if (!parsed.ok) return transferFail('validation', parsed.error);
	const filtered = credentials(owned, includeCredentials);
	const scan = domain === 'providers' ? scanAgyProviders() : {profiles: [], failures: []};
	if (scan.failures.length) return transferFail('validation', '供应商配置无法读取，请先修复');
	let containsCredentials = filtered.containsCredentials;
	const profiles = scan.profiles.map(({key, profile}) => {
		const copy = structuredClone(profile);
		if (includeCredentials && copy.env.GEMINI_API_KEY) containsCredentials = true;
		if (!includeCredentials) delete (copy.env as Record<string, string>).GEMINI_API_KEY;
		return {key, text: JSON.stringify(copy, null, 2)};
	});
	return transferOk({
		text: read.data.status === 'missing' ? '' : JSON.stringify(filtered.document, null, 2),
		...(domain === 'providers' ? {profiles} : {}),
		containsCredentials
	});
}
export function importAgySettingsSection(
	domain: AgySettingsDomain,
	data: unknown,
	options: {readonly dryRun?: boolean; readonly containsCredentials?: boolean} = {}
): TransferResult<SectionMergeReport> {
	if (
		!isAgyObject(data) ||
		typeof data.text !== 'string' ||
		(data.profiles !== undefined && (domain !== 'providers' || !Array.isArray(data.profiles)))
	)
		return transferFail('validation', 'Antigravity CLI 分类格式无效');
	const current = readAgySettingsDocument();
	if (!current.ok) return transferFail('conflict', current.error);
	const report = {
		added: [] as string[],
		replaced: [] as string[],
		unchanged: [] as string[],
		skipped: [] as string[],
		warnings: [] as string[]
	};
	const parsed = parseAgySettingsText(data.text.trim() ? data.text : '{}', domain);
	if (!parsed.ok) return transferFail('validation', parsed.error);
	const incoming = credentials(parsed.data, options.containsCredentials === true).document;
	const local = projectAgySettings(current.data.document, domain);
	const merged = mergeTransferDocuments(local, incoming) as AgyDocument;
	const raw = data.text.trim() ? (parseEditableJson(data.text).value as AgyDocument) : {};
	if (domain === 'providers') {
		if (raw.modelProvider === '') delete merged.modelProvider;
		if (raw.model === '') delete merged.model;
	}
	const validated = parseAgySettingsText(JSON.stringify(merged), domain);
	if (!validated.ok) return transferFail('validation', validated.error);
	for (const key of agyOwnedKeys(domain)) {
		if (isDeepStrictEqual(local[key], validated.data[key])) {
			if (Object.hasOwn(incoming, key) || Object.hasOwn(raw, key)) report.unchanged.push(key);
		} else if (!Object.hasOwn(local, key)) report.added.push(key);
		else report.replaced.push(key);
	}
	const profiles: {key: string; profile: AgyProviderProfile}[] = [];
	const seen = new Set<string>();
	for (const entry of (data.profiles ?? []) as unknown[]) {
		if (!isAgyObject(entry) || typeof entry.key !== 'string' || typeof entry.text !== 'string')
			return transferFail('validation', '供应商分类格式无效');
		const identity = process.platform === 'win32' || process.platform === 'darwin' ? entry.key.toLowerCase() : entry.key;
		if (seen.has(identity)) return transferFail('validation', '供应商包含重复文件名或大小写别名');
		seen.add(identity);
		let path: string;
		try {
			path = agyProviderPath(entry.key);
		} catch {
			return transferFail('validation', '供应商文件名无效');
		}
		if (!isAgySafePath(path)) return transferFail('validation', '供应商路径无效');
		const incomingProfile = parseAgyProviderProfile(entry.text);
		if (!incomingProfile.ok) return transferFail('validation', incomingProfile.error);
		const next = structuredClone(incomingProfile.data);
		if (options.containsCredentials !== true) delete (next.env as Record<string, string>).GEMINI_API_KEY;
		const existing = existsSync(path) ? readAgyProviderProfile(entry.key) : null;
		if (existing && !existing.ok) return transferFail('validation', existing.error);
		const combined = mergeTransferDocuments(existing?.ok ? existing.data : {}, next) as AgyProviderProfile;
		if ((parseEditableJson(entry.text).value as AgyDocument).model === '') delete (combined as AgyDocument).model;
		const checked = parseAgyProviderProfile(JSON.stringify(combined));
		if (!checked.ok) return transferFail('validation', checked.error);
		if (existing?.ok && isDeepStrictEqual(existing.data, checked.data)) report.unchanged.push(`profile:${entry.key}`);
		else {
			(existing ? report.replaced : report.added).push(`profile:${entry.key}`);
			profiles.push({key: entry.key, profile: checked.data});
		}
	}
	if (!options.dryRun && (report.added.length || report.replaced.length)) {
		try {
			const result = withProfileLock(() => {
				if (!isDeepStrictEqual(local, validated.data)) {
					const saved = writeAgySettingsProjection(domain, validated.data);
					if (!saved.ok) return saved;
				}
				for (const {key, profile} of profiles) writeAgyProviderProfile(key, profile);
				return {ok: true as const};
			});
			if (!result.ok) return transferFail('io', result.error);
		} catch {
			return transferFail('io', '供应商分类写入失败');
		}
	}
	return transferOk(report);
}
