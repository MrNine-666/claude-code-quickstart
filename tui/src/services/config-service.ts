import {
	applyFillMissingToText,
	assembleRecommendationAnnotated,
	mergeProviderEnvOnSave,
	readInstalledSettingsText,
	settingsFilePath,
	stripProviderEnvFromText
} from '../core/config-recommend.js';
import {
	applyCodexFillMissingToText,
	assembleCodexRecommendationAnnotated,
	readCodexConfigText,
	saveCodexConfigToml
} from '../core/codex-config.js';
import {
	applyPiConfigFillMissing,
	piConfigFileExists,
	piConfigRecommendation,
	readPiConfigText,
	savePiConfigText
} from '../core/pi-config.js';
import {openExternalFile, type OpenExternalFileResult} from '../core/open-file.js';
import {existsSync} from 'node:fs';
import {
	agySettingsPath,
	isAgySafePath,
	projectAgySettings,
	readAgySettingsDocument,
	writeAgySettingsProjection
} from '../core/agy-settings.js';
import {atomicWrite, createFileIfMissing} from '../core/fs-utils.js';
import {parseEditableJson} from '../core/editable-json.js';
import {codexConfigPath, piSettingsPath} from '../core/paths.js';
import type {AgentContext} from '../state/manage-state.js';

// Config service：配置文件视图唯一入口，按 agentContext 切换目标文件。
// Claude target：~/.claude/settings.json（剥离供应商 env，保存合并保留）。
// Codex target：~/.codex/config.toml（TOML 结构化校验，推荐 fill-missing 不管理 provider/MCP/hooks/Skills/AGENTS.md）。

export type ConfigTarget = AgentContext;

/** 读取当前配置，返回供 view/edit 展示的文本。 */
export function readCurrentConfigText(target: ConfigTarget = 'cc'): string {
	if (target === 'agy') {
		const read = readAgySettingsDocument();
		return read.ok
			? read.data.status === 'missing'
				? ''
				: JSON.stringify(projectAgySettings(read.data.document, 'settings'), null, 2)
			: read.error;
	}
	if (target === 'cx') {
		return readCodexConfigText() ?? '';
	}
	if (target === 'pi') {
		return readPiConfigText();
	}

	const raw = readInstalledSettingsText();
	if (!raw) {
		return '';
	}
	const result = stripProviderEnvFromText(raw);
	return result.ok ? result.text : raw; // 解析失败退回原文（保留可读性，让用户看到原始内容）
}

/** 兼容旧调用：读取当前 settings.json，剥离供应商 env 字段后返回。 */
export function readCurrentSettingsTextStripped(): string {
	return readCurrentConfigText('cc');
}

/** 组装带注释的推荐配置文本。 */
export function loadRecommendationAnnotated(target: ConfigTarget = 'cc'): string | null {
	if (target === 'agy') return null;
	return target === 'cx'
		? assembleCodexRecommendationAnnotated()
		: target === 'pi'
			? piConfigRecommendation()
			: assembleRecommendationAnnotated();
}

/** 对编辑缓冲执行 fill-missing 合并。 */
export function fillMissingIntoText(
	jsonText: string,
	target: ConfigTarget = 'cc'
): {readonly ok: true; readonly text: string; readonly changed: number} | {readonly ok: false; readonly error: string} {
	if (target === 'agy') return {ok: false, error: '暂无推荐配置'};
	return target === 'cx'
		? applyCodexFillMissingToText(jsonText)
		: target === 'pi'
			? applyPiConfigFillMissing(jsonText)
			: applyFillMissingToText(jsonText);
}

/** 获取配置目标路径（供视图展示）。 */
export function getConfigPath(target: ConfigTarget = 'cc'): string {
	if (target === 'agy') return agySettingsPath();
	return target === 'cx' ? codexConfigPath() : target === 'pi' ? piSettingsPath() : settingsFilePath();
}

/** 通过系统默认关联应用打开配置文件。 */
export function openConfigFile(target: ConfigTarget = 'cc'): Promise<OpenExternalFileResult> {
	return openExternalFile(getConfigPath(target));
}

export type CreateFileResult = {readonly ok: true; readonly created: boolean} | {readonly ok: false; readonly error: string};

/** 新增：文件缺失时创建最小合法内容（JSON 为 `{}`，TOML 为空），已存在不覆盖；之后由外部应用编辑。 */
export function createConfigFile(target: ConfigTarget = 'cc'): CreateFileResult {
	try {
		if (target === 'agy') {
			if (!isAgySafePath()) return {ok: false, error: 'Antigravity CLI settings.json 路径是链接或非普通文件'};
			if (existsSync(agySettingsPath())) return {ok: true, created: false};
			// 经 owner 写入：受限权限与原子替换。
			const written = writeAgySettingsProjection('settings', '{}');
			return written.ok ? {ok: true, created: true} : written;
		}
		return {ok: true, created: createFileIfMissing(getConfigPath(target), target === 'cx' ? '' : '{}\n')};
	} catch {
		return {ok: false, error: '配置文件创建失败，请检查目录权限'};
	}
}

/** 判断配置目标文件是否存在；用于区分“文件不存在”和“过滤后暂无本页管辖项”。 */
export function configFileExists(target: ConfigTarget = 'cc'): boolean {
	return target === 'pi' ? piConfigFileExists() : existsSync(getConfigPath(target));
}

/** 兼容旧调用：获取 settings.json 文件路径。 */
export function getSettingsPath(): string {
	return getConfigPath('cc');
}

/** 保存配置文本。 */
export function saveConfigText(content: string, target: ConfigTarget = 'cc'): {ok: boolean; error?: string; warning?: string} {
	if (target === 'agy') return writeAgySettingsProjection('settings', content);
	if (target === 'cx') {
		return saveCodexConfigToml(content);
	}
	if (target === 'pi') {
		return savePiConfigText(content);
	}

	try {
		parseEditableJson(content); // 校验 edited 合法 JSON
	} catch (error) {
		return {ok: false, error: `JSON 格式错误: ${error instanceof Error ? error.message : String(error)}`};
	}

	const merged = mergeProviderEnvOnSave(content, readInstalledSettingsText());
	if (!merged.ok) {
		return {ok: false, error: merged.error};
	}

	try {
		atomicWrite(settingsFilePath(), merged.text);
		return {ok: true};
	} catch (error) {
		return {ok: false, error: error instanceof Error ? error.message : String(error)};
	}
}

/** 兼容旧调用：保存 settings.json。 */
export function saveSettingsMerged(jsonContent: string): {ok: boolean; error?: string} {
	return saveConfigText(jsonContent, 'cc');
}
