/**
 * 内嵌契约 - 编译时静态导入
 *
 * Bun build --compile 会将 text loader 的文件内容以内联字符串形式打进可执行文件。
 * 不使用 file loader：file loader 返回的是文件路径，不能作为契约内容解析。
 */

// JSON 契约
import providersJson from '../../contracts/providers.json' with {type: 'text'};
import agySettingsSchemaJson from '../../contracts/agy-settings-schema.json' with {type: 'text'};
import mcpServersJson from '../../contracts/mcp-servers.json' with {type: 'text'};
import claudeConfigJson from '../../contracts/claude-config.json' with {type: 'text'};
import piConfigJson from '../../contracts/pi-config.json' with {type: 'text'};
import piProvidersJson from '../../contracts/pi-providers.json' with {type: 'text'};
import piHeaderPresetsJson from '../../contracts/pi-header-presets.json' with {type: 'text'};

function fileAsset(value: unknown): string {
	return value as string;
}

/**
 * 内嵌契约映射表
 */
export const EMBEDDED_CONTRACTS = new Map<string, string>([
	['providers.json', fileAsset(providersJson)],
	['agy-settings-schema.json', fileAsset(agySettingsSchemaJson)],
	['mcp-servers.json', fileAsset(mcpServersJson)],
	['claude-config.json', fileAsset(claudeConfigJson)],
	['pi-config.json', fileAsset(piConfigJson)],
	['pi-providers.json', fileAsset(piProvidersJson)],
	['pi-header-presets.json', fileAsset(piHeaderPresetsJson)]
]);

/**
 * 检查是否有可用的内嵌契约
 */
export function hasEmbeddedContracts(): boolean {
	return EMBEDDED_CONTRACTS.size > 0;
}

/**
 * 获取内嵌契约内容
 */
export function getEmbeddedContract(fileName: string): string | undefined {
	return EMBEDDED_CONTRACTS.get(fileName);
}
