import {existsSync, readFileSync} from 'node:fs';
import type {AgentContext} from '../state/manage-state.js';
import {execCommand} from './exec.js';
import {readJsonFile, readJsonFileStrict, writeJsonAtomic} from './fs-utils.js';
import {claudeJsonPath, codexConfigPath, settingsPath} from './paths.js';
import {atomicWrite as writeTomlAtomic, deletePath, getPath, parse as parseToml, setPath, type TomlDocument} from './toml-edit.js';
import {loadMcpContract, resolveEffectiveDefinition, type McpServerDefinition} from './mcp-contract.js';
import {toCodexMcpConfig} from './mcp-codex-schema.js';
import {
	currentPiMcpNativeFact,
	detectPiMcpNative,
	piMcpDisplayReason,
	piMcpUnsupportedReason,
	piMcpUnsupportedStatus,
	readPiMcpAdapterOverride,
	readPiMcpConfig,
	removePiMcpOverride,
	removePiMcpOverrideRecord,
	buildPiMcpServerEntry,
	validatePiMcpServer,
	writePiMcpOverride,
	type PiMcpNativeFact
} from './pi-mcp-adapter.js';
import {definitionHash, loadVault, saveVault, withVaultLock, type McpVault, type McpVaultServerEntry} from './mcp-vault.js';

export type McpServerStatus = 'Custom' | 'Active' | 'Disabled' | 'Missing' | 'Unknown' | 'Unsupported';

export type McpStatusRow = {
	readonly Id: string;
	readonly Name: string;
	readonly Status: McpServerStatus;
	readonly McpType: string;
	readonly Category: string;
	readonly HasCredentials: boolean;
	readonly UnsupportedReason?: string;
};

export type McpActionResult = {Success: boolean; ServerId: string; Status: string};

// ── 双侧聚合投影（shared-resource-injection-ui Section 8） ─────────────────────

/** 单侧开关态：active=开启（运行时激活）；disabled=物理禁用块或该 Agent 侧关闭。 */
export type McpAgentInjectState = {
	readonly active: boolean;
	readonly disabled: boolean;
	readonly supported: boolean;
	readonly reason?: string;
};

/**
 * 共享聚合行：一 Server ID 一行，各 Agent 开关态独立不塌缩。
 * hasDefinition = vault 是否有共享定义体（config），供跨侧开启时复用；vault 定义 ≠ 激活态。
 */
export type McpSharedRow = {
	readonly Id: string;
	readonly Name: string;
	readonly McpType: string;
	readonly HasCredentials: boolean;
	readonly hasDefinition: boolean;
	readonly injectByAgent: Readonly<Record<AgentContext, McpAgentInjectState>>;
};

const STATUS_PRIORITY: Record<McpServerStatus, number> = {
	Custom: 0,
	Active: 1,
	Disabled: 2,
	Missing: 3,
	Unknown: 4,
	Unsupported: 5
};

export type ClaudeJson = {
	mcpServers?: Record<string, Record<string, unknown>>;
	[key: string]: unknown;
};

function readClaudeJson(): ClaudeJson {
	return readJsonFile<ClaudeJson>(claudeJsonPath(), {});
}

function readSettings(): Record<string, unknown> {
	return readJsonFile<Record<string, unknown>>(settingsPath(), {});
}

function readCodexConfigToml(): TomlDocument {
	const path = codexConfigPath();
	if (!existsSync(path)) {
		return {};
	}

	return parseToml(readFileSync(path, 'utf8'));
}

function readCodexMcpServers(): Record<string, Record<string, unknown>> {
	const servers = getPath(readCodexConfigToml(), ['mcp_servers']);
	return servers && typeof servers === 'object' && !Array.isArray(servers) ? (servers as Record<string, Record<string, unknown>>) : {};
}

function writeCodexMcpServer(serverId: string, config: Record<string, unknown>): void {
	// Codex 只识别其 schema 支持的字段（去 type、剔除 Claude 专有字段）；HTTP 靠 url 判定，stdio 靠 command。
	writeTomlAtomic(codexConfigPath(), setPath(readCodexConfigToml(), ['mcp_servers', serverId], toCodexMcpConfig(config)));
}

function deleteCodexMcpServer(serverId: string): void {
	writeTomlAtomic(codexConfigPath(), deletePath(readCodexConfigToml(), ['mcp_servers', serverId]));
}

function toClaudeMcpConfig(config: Record<string, unknown>): Record<string, unknown> {
	const {http_headers, enabled: _enabled, disabled: _disabled, ...next} = config;
	void _enabled;
	void _disabled;
	if (http_headers !== undefined) next.headers = http_headers;
	if (next.url !== undefined && next.type === undefined) next.type = 'http';
	return next;
}

function isCodexServerDisabled(config: Record<string, unknown> | undefined): boolean {
	return config?.enabled === false;
}

function credentialsFromConfig(config: Record<string, unknown>): Record<string, string> {
	const result: Record<string, string> = {};
	for (const key of ['env', 'headers', 'http_headers']) {
		const values = config[key];
		if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
		for (const [name, value] of Object.entries(values)) {
			if (value !== undefined && value !== null) result[name] = String(value);
		}
	}
	return result;
}

function definitionHashFor(serverId: string, contractServers: Record<string, McpServerDefinition>): string {
	const definition = contractServers[serverId];
	return definition ? definitionHash(definition) : '';
}

function backupRuntimeMcpToVault(
	meta: McpVault,
	serverId: string,
	config: Record<string, unknown>,
	contractServers: Record<string, McpServerDefinition>,
	permissions: string[] = []
): boolean {
	// Runtime discovery fills missing definitions, never undoes an explicit shared edit.
	if (meta.servers[serverId]?.config) return false;
	const {enabled: _enabled, disabled: _disabled, ...pureConfig} = config;
	void _enabled;
	void _disabled;
	backupMcpToVault(
		meta,
		serverId,
		pureConfig,
		credentialsFromConfig(pureConfig),
		permissions,
		definitionHashFor(serverId, contractServers)
	);
	return true;
}

function syncRuntimeMcpToVault(agentContext: AgentContext): void {
	withVaultLock(() => {
		const runtimeServers =
			agentContext === 'cx'
				? readCodexMcpServers()
				: agentContext === 'pi'
					? readPiRuntimeServers()
					: (readClaudeJson().mcpServers ?? {});
		const contractServers = loadMcpContract().servers;
		const meta = loadVault();
		let vaultChanged = false;

		for (const [serverId, config] of Object.entries(runtimeServers)) {
			if (!config || typeof config !== 'object' || Array.isArray(config)) {
				continue;
			}

			vaultChanged = backupRuntimeMcpToVault(meta, serverId, config, contractServers) || vaultChanged;
		}

		if (agentContext === 'cx') {
			for (const [serverId, entry] of Object.entries(meta.servers ?? {})) {
				if (Object.prototype.hasOwnProperty.call(runtimeServers, serverId) || !entry?.config) {
					continue;
				}

				writeCodexMcpServer(serverId, {...entry.config, enabled: false});
			}
		}

		if (vaultChanged) {
			saveVault(meta);
		}
	});
}

function normalizeCredentials(entry: McpVaultServerEntry | undefined): Record<string, string> {
	if (!entry?.credentials) {
		return {};
	}

	// vault 中两种存法：{values:{...}}（新）或直接 {...}（旧 / syncCredentials 场景）
	const values = (entry.credentials as {values?: Record<string, string>}).values;
	if (values) {
		return {...values};
	}

	if (typeof entry.credentials === 'object') {
		return {...(entry.credentials as Record<string, string>)};
	}

	return {};
}

/** 导入导出 seam：只读归一化 vault entry 的凭据值（两种历史存法 → 扁平 record）。 */
export function normalizeVaultCredentials(entry: McpVaultServerEntry | undefined): Record<string, string> {
	return normalizeCredentials(entry);
}

function readPiRuntimeServers(): Record<string, Record<string, unknown>> {
	const result = readPiMcpConfig();
	return result.ok ? {...result.document.mcpServers} : {};
}

function isPiServerDisabled(config: Record<string, unknown> | undefined): boolean {
	return config?.enabled === false;
}

function mcpTypeFromConfig(config: Record<string, unknown> | undefined): string {
	if (!config) return '';
	if (typeof config.type === 'string' && config.type.trim()) return config.type;
	if (typeof config.url === 'string' || typeof config.httpUrl === 'string') return 'http';
	if (typeof config.command === 'string') return 'stdio';
	return '';
}

function hasRuntimeCredentials(config: Record<string, unknown> | undefined): boolean {
	if (!config) return false;
	const oauth = config.oauth;
	if (oauth && typeof oauth === 'object' && 'clientSecret' in oauth && typeof oauth.clientSecret === 'string') return true;
	return ['env', 'headers', 'http_headers'].some(key => {
		const values = config[key];
		return Boolean(values && typeof values === 'object' && !Array.isArray(values) && Object.keys(values).length > 0);
	});
}

/** 计算所有 MCP Server 状态（Custom/Active/Disabled/Missing/Unknown，按优先级排序）。 */
export function computeStatus(agentContext: AgentContext = 'cc'): McpStatusRow[] {
	if (agentContext === 'agy') throw new Error('Antigravity 共享 MCP 尚未接入');
	if (agentContext === 'pi') {
		return computePiStatus();
	}

	syncRuntimeMcpToVault(agentContext);
	const runtimeServers = agentContext === 'cx' ? readCodexMcpServers() : (readClaudeJson().mcpServers ?? {});
	const vault = loadVault();
	const metaServers = vault.servers ?? {};
	const contract = loadMcpContract();
	const contractServers = contract.servers;

	const allIds = new Set<string>([...Object.keys(runtimeServers), ...Object.keys(metaServers)]);

	const results: McpStatusRow[] = [];
	for (const id of allIds) {
		const runtimeConfig = runtimeServers[id];
		const inRuntimeConfig = Object.prototype.hasOwnProperty.call(runtimeServers, id);
		const metaEntry = metaServers[id];
		const isDisabled = agentContext === 'cx' && isCodexServerDisabled(runtimeConfig);

		let status: McpServerStatus;
		if (isDisabled) {
			status = 'Disabled';
		} else if (inRuntimeConfig) {
			status = 'Active';
		} else if (agentContext === 'cc' && metaEntry?.config) {
			status = 'Disabled';
		} else {
			status = 'Unknown';
		}

		let name = id;
		let mcpType = '';
		let category = '';
		let hasCredentials = false;

		const def = contractServers[id];
		if (def) {
			name = def.Name || id;
			mcpType = def.McpType || '';
			category = def.Category || '';
			hasCredentials = Boolean(def.CredentialType && def.CredentialType !== 'none');
		} else if (metaEntry) {
			hasCredentials = Boolean(metaEntry.credentials);
		}

		results.push({Id: id, Name: name, Status: status, McpType: mcpType, Category: category, HasCredentials: hasCredentials});
	}

	results.sort((a, b) => {
		const aPriority = STATUS_PRIORITY[a.Status] ?? 99;
		const bPriority = STATUS_PRIORITY[b.Status] ?? 99;
		if (aPriority !== bPriority) {
			return aPriority - bPriority;
		}

		return a.Name.localeCompare(b.Name);
	});

	return results;
}

function computePiStatus(): McpStatusRow[] {
	return computeSharedStatus().map(row => {
		const pi = row.injectByAgent.pi;
		const status: McpServerStatus = !pi.supported ? 'Unsupported' : pi.active ? 'Active' : 'Disabled';
		return {
			Id: row.Id,
			Name: row.Name,
			Status: status,
			McpType: row.McpType,
			Category: '',
			HasCredentials: row.HasCredentials,
			...(pi.reason ? {UnsupportedReason: pi.reason} : {})
		};
	});
}

/**
 * 双侧聚合投影（Section 8）：一 Server ID 一行，cc/cx 开关态各自实时从 runtime 文件派生，互不塌缩。
 *
 * 与 computeStatus 的关键区别：**纯读投影，绝不物化 vault → runtime**（computeStatus 会把 vault-only
 * 的 Codex 条目补写进 config.toml，违反「add 只写 vault、投影不改写 runtime」约束）。
 * 这里仅把三侧现有 runtime 配置**备份**进 vault 作共享定义体（供跨侧开启复用），不反向物化；
 * 激活/禁用标记不进入 vault 定义。
 *
 * 列表全集 = vault 定义 ∪ Claude runtime ∪ Codex runtime ∪ Pi native runtime，按 Id 去重。
 * 激活态只从 runtime 派生（对齐 HC-3 / mcp-multitool）：vault 有定义 ≠ 开启。
 */
export function computeSharedStatus(): readonly McpSharedRow[] {
	const claudeServers = readClaudeJson().mcpServers ?? {};
	const codexServers = readCodexMcpServers();
	const piServers = readPiRuntimeServers();
	const piFact = currentPiMcpNativeFact();
	const contractServers = loadMcpContract().servers;

	// Runtime-only 定义补入 vault；刷新不能覆盖用户保存的共享定义。
	backupRuntimeToVault(claudeServers, codexServers, piServers, contractServers);

	const vault = loadVault();
	const metaServers = vault.servers ?? {};

	const allIds = new Set<string>([
		...Object.keys(claudeServers),
		...Object.keys(codexServers),
		...Object.keys(piServers),
		...Object.keys(metaServers)
	]);

	const rows: McpSharedRow[] = [];
	for (const id of allIds) {
		const claudeConfig = claudeServers[id];
		const codexConfig = codexServers[id];
		const inClaude = Object.prototype.hasOwnProperty.call(claudeServers, id);
		const inCodex = Object.prototype.hasOwnProperty.call(codexServers, id);
		const metaEntry = metaServers[id];
		const piConfig = piServers[id];

		// cc：存在于 .claude.json 即开启；否则关闭（vault 有备份也不算开启）。
		const cc: McpAgentInjectState = {active: inClaude, disabled: !inClaude, supported: true};
		// cx：存在且 enabled!==false 为开启；enabled===false 为物理禁用块（保留，归禁用）。
		const cxDisabledBlock = inCodex && isCodexServerDisabled(codexConfig);
		const cx: McpAgentInjectState = {active: inCodex && !cxDisabledBlock, disabled: !inCodex || cxDisabledBlock, supported: true};

		const def = contractServers[id];
		const name = def?.Name || id;
		const mcpType = def?.McpType || mcpTypeFromConfig(claudeConfig) || mcpTypeFromConfig(codexConfig) || mcpTypeFromConfig(piConfig);
		const hasCredentials = def
			? Boolean(def.CredentialType && def.CredentialType !== 'none')
			: Boolean(metaEntry?.credentials) || hasRuntimeCredentials(piConfig);
		const hasDefinition = Boolean(metaEntry?.config);
		const piDefinition = def ? resolveEffectiveDefinition(def, 'pi') : null;
		const piReason = piMcpUnsupportedReason(
			piFact,
			piDefinition,
			piConfig ?? metaEntry?.config ?? null,
			id,
			piConfig ? 'pi-native' : 'shared'
		);
		const pi: McpAgentInjectState = piReason
			? {active: false, disabled: false, supported: false, reason: piMcpDisplayReason(piReason)}
			: {
					active: Boolean(piConfig) && !isPiServerDisabled(piConfig),
					disabled: !piConfig || isPiServerDisabled(piConfig),
					supported: true
				};

		rows.push({
			Id: id,
			Name: name,
			McpType: mcpType,
			HasCredentials: hasCredentials,
			hasDefinition,
			injectByAgent: {
				cc: {...cc, supported: true},
				cx,
				pi,
				agy: {active: false, disabled: false, supported: false, reason: 'Antigravity 共享 MCP 尚未接入'}
			}
		});
	}

	rows.sort((a, b) => a.Name.localeCompare(b.Name));
	return rows;
}

/**
 * 把 Claude/Codex/Pi runtime-only 配置补入 vault；已有共享定义不被刷新覆盖。
 * - 存前剥离 `enabled`/`disabled`：vault 存纯定义体，开关态由 runtime 派生（与 persistSharedDefinition 对齐；
 *   否则 Codex 的 `enabled:false` 或 Pi 的 `enabled:false` 会随跨侧恢复原样泄漏）。
 * - 同 ID 多侧都存在时 **Claude 优先，其次 Codex，最后 Pi**：cc 方言更规范（保留 type/headers，可经 toCodexMcpConfig 降级到
 *   Codex；反向无法从 Codex 形状恢复 type/headers），故用 cc 定义体作共享源。
 */
function backupRuntimeToVault(
	claudeServers: Record<string, Record<string, unknown>>,
	codexServers: Record<string, Record<string, unknown>>,
	piServers: Record<string, Record<string, unknown>>,
	contractServers: Record<string, McpServerDefinition>
): void {
	withVaultLock(() => {
		const meta = loadVault();
		let changed = false;

		// Claude 优先，其次 Codex，最后 Pi：先展开 Pi，再 Codex，最后 Claude（后展开胜出）。
		for (const [id, config] of Object.entries({...piServers, ...codexServers, ...claudeServers})) {
			if (!config || typeof config !== 'object' || Array.isArray(config)) {
				continue;
			}

			changed = backupRuntimeMcpToVault(meta, id, config, contractServers) || changed;
		}

		if (changed) {
			saveVault(meta);
		}
	});
}

// ── 详情 ─────────────────────────────────────────────────────────────────

/** 导出前把三侧 runtime-only id 补入 vault：只补缺、不覆盖，也不写任何 runtime。 */
export function backfillRuntimeMcpToVault(): void {
	backupRuntimeToVault(readClaudeJson().mcpServers ?? {}, readCodexMcpServers(), readPiRuntimeServers(), loadMcpContract().servers);
}

export type McpServerDetail = {
	readonly id: string;
	readonly status: McpServerStatus;
	readonly definition: McpServerDefinition | null;
	readonly config: Record<string, unknown> | null;
	readonly vaultEntry: McpVaultServerEntry | null;
	readonly permissions: readonly string[];
	readonly isEnvFile: boolean;
};

/** 收集单个 MCP Server 的详情（契约定义 + 当前 config + vault + permission）。 */
export function getServerDetail(serverId: string, agentContext: AgentContext = 'cc'): McpServerDetail {
	if (agentContext === 'agy') throw new Error('Antigravity 共享 MCP 尚未接入');
	const contract = loadMcpContract();
	const definition = contract.servers[serverId] ?? null;
	const runtimeServers = agentContext === 'cx' ? readCodexMcpServers() : agentContext === 'cc' ? (readClaudeJson().mcpServers ?? {}) : {};
	const vault = loadVault();
	const vaultEntry = vault.servers?.[serverId] ?? null;
	const piRuntimeServers = readPiRuntimeServers();
	// config 优先取当前 Agent 运行时配置；若已禁用/删除且 vault 有备份，则用于编辑回显。
	const config =
		agentContext === 'pi'
			? (piRuntimeServers[serverId] ?? vaultEntry?.config ?? null)
			: (runtimeServers[serverId] ?? vaultEntry?.config ?? piRuntimeServers[serverId] ?? null);

	const settings = readSettings();
	const allow = agentContext === 'cc' ? ((settings.permissions as {allow?: string[]} | undefined)?.allow ?? []) : [];
	const mcpPerm = `mcp__${serverId}`;
	const permissions = allow.filter(p => p === mcpPerm);

	const statusRow = computeStatus(agentContext).find(row => row.Id === serverId);

	return {
		id: serverId,
		status: statusRow?.Status ?? 'Unknown',
		definition,
		config,
		vaultEntry,
		permissions,
		isEnvFile: definition?.CredentialType === 'env-file'
	};
}

// ── 凭据同步 ─────────────────────────────────────────────────────────────

export type SyncCredentialsResult = {Success: boolean; SyncedCount: number; Details: string[]};

/** 凭据同步：.claude.json ↔ vault 双向补缺（内置 MCP 才回填 .claude.json）。 */
export function syncCredentials(): SyncCredentialsResult {
	const result: SyncCredentialsResult = {Success: true, SyncedCount: 0, Details: []};

	try {
		if (!existsSync(claudeJsonPath())) {
			return result;
		}

		const cj = readClaudeJson();
		if (!cj.mcpServers) {
			return result;
		}

		const contract = loadMcpContract();
		const contractServers = contract.servers;

		withVaultLock(() => {
			const meta = loadVault();
			let vaultChanged = false;
			let cjChanged = false;

			for (const id of Object.keys(cj.mcpServers!)) {
				const config = cj.mcpServers![id];
				if (!config || typeof config !== 'object') {
					continue;
				}

				// 凭据桶随 config 类型：http 类凭据在 headers，stdio 在 env。
				// 统一按类型选桶，避免对 http 类（如 context7）凭空造出与 headers 重复的 env。
				const isHttp = config.type === 'http' || typeof config.url === 'string';
				const bucketKey = isHttp ? 'headers' : 'env';
				const bucket = config[bucketKey] as Record<string, string> | undefined;
				const cjHasCred = Boolean(bucket && Object.keys(bucket).length > 0);
				const vaultEntry = meta.servers[id];
				const vaultValues = (vaultEntry?.credentials as {values?: Record<string, string>} | undefined)?.values;
				const vaultHasValues = Boolean(vaultValues && Object.keys(vaultValues).length > 0);

				// 场景 A: .claude.json 有凭据, vault 无 → 备份到 vault
				if (cjHasCred && !vaultHasValues) {
					if (!meta.servers[id]) {
						meta.servers[id] = {};
					}

					meta.servers[id]!.credentials = {values: bucket};
					meta.servers[id]!.updatedAt = new Date().toISOString();
					vaultChanged = true;
					result.SyncedCount++;
					result.Details.push(`vault-backup::${id}`);
				}

				// 场景 B: vault 有 credentials, .claude.json 对应桶缺失 → 恢复到对应桶（仅限内置 MCP）
				if (!cjHasCred && vaultHasValues && Object.prototype.hasOwnProperty.call(contractServers, id)) {
					config[bucketKey] = vaultValues;
					cjChanged = true;
					result.SyncedCount++;
					result.Details.push(`claude-restore::${id}`);
				}
			}

			if (vaultChanged) {
				saveVault(meta);
			}

			if (cjChanged) {
				writeJsonAtomic(claudeJsonPath(), cj);
			}
		});
	} catch {
		result.Success = false;
	}

	return result;
}

// ── 变更层（disable / enable / remove） ─────────────────────────────────────

function backupMcpToVault(
	meta: McpVault,
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	permissions: string[],
	definitionHashValue: string
): void {
	meta.servers[serverId] = {
		credentials: Object.keys(credentials).length > 0 ? {values: credentials} : undefined,
		config,
		permissions,
		definitionHash: definitionHashValue,
		updatedAt: new Date().toISOString()
	};
}

function readSettingsForWrite(): {settings: Record<string, unknown>; allow: string[]} {
	const settings = readSettings();
	if (!settings.permissions) {
		settings.permissions = {};
	}

	const perms = settings.permissions as {allow?: string[]};
	if (!perms.allow) {
		perms.allow = [];
	}

	return {settings, allow: perms.allow};
}

/** 禁用 MCP Server（Claude：备份到 vault → 移除 .claude.json + permission；Codex：写 enabled=false）。 */
export function disableServer(serverId: string, agentContext: AgentContext = 'cc'): McpActionResult {
	if (agentContext === 'agy') return {Success: false, ServerId: serverId, Status: 'Unsupported: Antigravity 共享 MCP 尚未接入'};
	if (agentContext === 'pi') {
		syncRuntimeMcpToVault(agentContext);
		return writePiServerOverride(serverId, false);
	}

	syncRuntimeMcpToVault(agentContext);
	return agentContext === 'cx' ? disableCodexServer(serverId) : disableClaudeServer(serverId);
}

function disableCodexServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		const servers = readCodexMcpServers();
		const existingConfig = servers[serverId];
		if (!existingConfig) {
			return {Success: false, ServerId: serverId, Status: 'NotFound'};
		}

		const disabledConfig = {...existingConfig, enabled: false};
		const meta = loadVault();
		backupRuntimeMcpToVault(meta, serverId, disabledConfig, loadMcpContract().servers);
		saveVault(meta);

		writeCodexMcpServer(serverId, disabledConfig);
		return {Success: true, ServerId: serverId, Status: 'Disabled'};
	});
}

function disableClaudeServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		const claudeJson = readClaudeJson();
		if (!claudeJson.mcpServers) {
			claudeJson.mcpServers = {};
		}

		if (!claudeJson.mcpServers[serverId]) {
			return {Success: false, ServerId: serverId, Status: 'NotFound'};
		}

		const existingConfig = claudeJson.mcpServers[serverId]!;
		const meta = loadVault();
		const credentials = (existingConfig.env as Record<string, string>) ?? {};

		const contract = loadMcpContract();
		const defHash = contract.servers[serverId] ? definitionHash(contract.servers[serverId]!) : '';

		// 从 settings.json permissions 移除匹配项
		const settings = readSettings();
		const removedPermissions: string[] = [];
		const perms = settings.permissions as {allow?: string[]} | undefined;
		if (perms?.allow) {
			const mcpPerm = `mcp__${serverId}`;
			if (perms.allow.includes(mcpPerm)) {
				removedPermissions.push(mcpPerm);
			}

			perms.allow = perms.allow.filter(p => p !== mcpPerm);
			writeJsonAtomic(settingsPath(), settings);
		}

		// 先写 vault 再删 .claude.json，确保数据不丢失。vault 只作备份，不记录 active/disabled 状态。
		if (!meta.servers[serverId]?.config) {
			backupMcpToVault(meta, serverId, existingConfig, credentials, removedPermissions, defHash);
		} else {
			meta.servers[serverId]!.permissions = removedPermissions;
		}
		saveVault(meta);

		delete claudeJson.mcpServers[serverId];
		writeJsonAtomic(claudeJsonPath(), claudeJson);

		return {Success: true, ServerId: serverId, Status: 'Disabled'};
	});
}

/** 启用 MCP Server（Claude：从 vault 恢复 config + permission；Codex：写/恢复 [mcp_servers.<id>]）。 */
export function enableServer(serverId: string, agentContext: AgentContext = 'cc'): McpActionResult {
	if (agentContext === 'agy') return {Success: false, ServerId: serverId, Status: 'Unsupported: Antigravity 共享 MCP 尚未接入'};
	if (agentContext === 'pi') {
		syncRuntimeMcpToVault(agentContext);
		return writePiServerOverride(serverId, true);
	}

	syncRuntimeMcpToVault(agentContext);
	return agentContext === 'cx' ? enableCodexServer(serverId) : enableClaudeServer(serverId);
}

function enableCodexServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		const existingConfig = readCodexMcpServers()[serverId];
		const meta = loadVault();
		const contractServers = loadMcpContract().servers;
		const serverConfig =
			existingConfig && !isCodexServerDisabled(existingConfig) ? existingConfig : (meta.servers[serverId]?.config ?? existingConfig);
		if (!serverConfig) {
			return {Success: false, ServerId: serverId, Status: 'Error'};
		}

		const {enabled: _enabled, ...nextConfig} = serverConfig;
		void _enabled;
		backupRuntimeMcpToVault(meta, serverId, nextConfig, contractServers);
		saveVault(meta);
		writeCodexMcpServer(serverId, nextConfig);
		return {Success: true, ServerId: serverId, Status: 'Active'};
	});
}

function enableClaudeServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		const meta = loadVault();
		const vaultEntry = meta.servers[serverId];
		if (readClaudeJson().mcpServers?.[serverId]) {
			return {Success: true, ServerId: serverId, Status: 'Active'};
		}

		if (!vaultEntry?.config) {
			return {Success: false, ServerId: serverId, Status: 'Error'};
		}

		const credentials = normalizeCredentials(vaultEntry);
		const serverConfig = toClaudeMcpConfig(vaultEntry.config);
		if (serverConfig && Object.keys(credentials).length > 0) {
			// 凭据按 config 类型回填对应桶：http 类进 headers（凭据本在 header），stdio 进 env。
			// 无条件回填 env 会让 http 类 MCP（如 context7，凭据在 headers）凭空多出与 headers 重复的 env。
			const isHttp = serverConfig.type === 'http' || typeof serverConfig.url === 'string';
			const bucket = isHttp ? 'headers' : 'env';
			if (!serverConfig[bucket]) {
				serverConfig[bucket] = {};
			}

			Object.assign(serverConfig[bucket] as Record<string, string>, credentials);
		}

		if (!serverConfig) {
			return {Success: false, ServerId: serverId, Status: 'Error'};
		}

		const claudeJson = readClaudeJson();
		if (!claudeJson.mcpServers) {
			claudeJson.mcpServers = {};
		}

		claudeJson.mcpServers[serverId] = serverConfig;
		writeJsonAtomic(claudeJsonPath(), claudeJson);

		// 恢复 permissions
		const {settings, allow} = readSettingsForWrite();
		const vaultPerms = vaultEntry.permissions ?? [];
		let permChanged = false;
		if (vaultPerms.length > 0) {
			for (const perm of vaultPerms) {
				if (!allow.includes(perm)) {
					allow.push(perm);
					permChanged = true;
				}
			}
		} else {
			const mcpPerm = `mcp__${serverId}`;
			if (!allow.includes(mcpPerm)) {
				allow.push(mcpPerm);
				permChanged = true;
			}
		}

		if (permChanged) {
			writeJsonAtomic(settingsPath(), settings);
		}

		// 更新 vault 备份元数据；清理历史 disabled 字段，vault 不再作为状态源。
		delete meta.servers[serverId]!.disabled;
		const contract = loadMcpContract();
		if (contract.servers[serverId]) {
			meta.servers[serverId]!.definitionHash = definitionHash(contract.servers[serverId]!);
		}

		meta.servers[serverId]!.updatedAt = new Date().toISOString();
		saveVault(meta);

		return {Success: true, ServerId: serverId, Status: 'Active'};
	});
}

/** 删除 MCP Server（confirmed=false 返回 NeedConfirmation，由调用方确认）。 */
export function removeServer(serverId: string, confirmed = false, agentContext: AgentContext = 'cc'): McpActionResult {
	if (agentContext === 'agy') return {Success: false, ServerId: serverId, Status: 'Unsupported: Antigravity 共享 MCP 尚未接入'};
	if (!confirmed) {
		return {Success: false, ServerId: serverId, Status: 'NeedConfirmation'};
	}

	if (agentContext === 'pi') {
		syncRuntimeMcpToVault(agentContext);
		return removePiServerOverride(serverId);
	}

	syncRuntimeMcpToVault(agentContext);
	return agentContext === 'cx' ? removeCodexServer(serverId) : removeClaudeServer(serverId);
}

function piServerInputs(serverId: string): {
	definition: McpServerDefinition | null;
	config: Record<string, unknown> | null;
	credentials: Readonly<Record<string, string>>;
} {
	const base = loadMcpContract().servers[serverId];
	const definition = base ? resolveEffectiveDefinition(base, 'pi') : null;
	const entry = loadVault().servers[serverId];
	const native = readPiRuntimeServers()[serverId];
	// Native endpoint/credentials win over another Agent's same-id vault backup.
	const config = native ?? entry?.config ?? null;
	return {definition, config, credentials: native ? {} : normalizeCredentials(entry)};
}

function writePiServerOverride(serverId: string, enabled: boolean): McpActionResult {
	const {definition, config, credentials} = piServerInputs(serverId);
	return writePiMcpOverride(serverId, enabled, definition, config, credentials);
}

/** 导入预检：Pi 开关写入会被拒绝的脱敏原因（与 writePiMcpOverride 同序）；可写返回 undefined。 */
export function piToggleBlocker(serverId: string): string | undefined {
	const {definition, config, credentials} = piServerInputs(serverId);
	const reason = piMcpUnsupportedReason(currentPiMcpNativeFact(), definition, config, serverId);
	if (reason) return piMcpUnsupportedStatus(reason, serverId, definition, config);
	const existing = readPiRuntimeServers()[serverId];
	const existingError = existing ? validatePiMcpServer(serverId, existing) : undefined;
	if (existingError) return `Pi MCP 现有条目无效：${existingError}`;
	return validatePiMcpServer(serverId, buildPiMcpServerEntry(definition, config, credentials));
}

function removePiServerOverride(serverId: string): McpActionResult {
	const {definition, config, credentials} = piServerInputs(serverId);
	return removePiMcpOverride(serverId, definition, config, credentials);
}

export async function detectPiMcpStatus(exec: typeof execCommand = execCommand): Promise<PiMcpNativeFact> {
	return detectPiMcpNative(exec);
}

function ensurePiNativeMcpEntries(): void {
	const native = readPiRuntimeServers();
	for (const [serverId, entry] of Object.entries(loadVault().servers ?? {})) {
		if (Object.hasOwn(native, serverId)) continue;
		const definition = loadMcpContract().servers[serverId];
		writePiMcpOverride(
			serverId,
			false,
			definition ? resolveEffectiveDefinition(definition, 'pi') : null,
			entry.config ?? null,
			normalizeCredentials(entry)
		);
	}
}

export async function computeSharedStatusAsync(exec: typeof execCommand = execCommand): Promise<readonly McpSharedRow[]> {
	await detectPiMcpNative(exec);
	ensurePiNativeMcpEntries();
	return computeSharedStatus();
}

export async function enableServerAsync(
	serverId: string,
	agentContext: AgentContext = 'cc',
	exec: typeof execCommand = execCommand
): Promise<McpActionResult> {
	if (agentContext !== 'pi') return enableServer(serverId, agentContext);
	await detectPiMcpNative(exec);
	return enableServer(serverId, agentContext);
}

export async function disableServerAsync(
	serverId: string,
	agentContext: AgentContext = 'cc',
	exec: typeof execCommand = execCommand
): Promise<McpActionResult> {
	if (agentContext !== 'pi') return disableServer(serverId, agentContext);
	await detectPiMcpNative(exec);
	return disableServer(serverId, agentContext);
}

export async function removeServerAsync(
	serverId: string,
	confirmed = false,
	agentContext: AgentContext = 'cc',
	exec: typeof execCommand = execCommand
): Promise<McpActionResult> {
	if (agentContext !== 'pi') return removeServer(serverId, confirmed, agentContext);
	if (!confirmed) return removeServer(serverId, false, agentContext);
	await detectPiMcpNative(exec);
	return removeServer(serverId, true, agentContext);
}

function removeCodexServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		deleteCodexMcpServer(serverId);

		const meta = loadVault();
		if (meta.servers[serverId]) {
			delete meta.servers[serverId];
		}

		saveVault(meta);
		return {Success: true, ServerId: serverId, Status: 'Removed'};
	});
}

function removeClaudeServer(serverId: string): McpActionResult {
	return withVaultLock(() => {
		const claudeJson = readClaudeJson();
		if (claudeJson.mcpServers?.[serverId]) {
			delete claudeJson.mcpServers[serverId];
		}

		const settings = readSettings();
		const perms = settings.permissions as {allow?: string[]} | undefined;
		if (perms?.allow) {
			const mcpPerm = `mcp__${serverId}`;
			perms.allow = perms.allow.filter(p => p !== mcpPerm);
			writeJsonAtomic(settingsPath(), settings);
		}

		writeJsonAtomic(claudeJsonPath(), claudeJson);

		const meta = loadVault();
		if (meta.servers[serverId]) {
			delete meta.servers[serverId];
		}

		saveVault(meta);

		return {Success: true, ServerId: serverId, Status: 'Removed'};
	});
}

// ── 落盘层（新增 / 编辑保存） ───────────────────────────────────────────────

/**
 * 持久化一个 MCP Server 的最终配置（对齐 Windows Install-McpServer 的 5b–5d 写入）：
 * 1. Claude Code 写 `.claude.json.mcpServers[serverId]`，Codex 写 `config.toml` `[mcp_servers.<id>]`；
 * 2. Claude Code 补 `settings.json.permissions.allow` 的 `mcp__<id>`，Codex 不写 Claude permissions；
 * 3. vault 只备份 credentials/config/definitionHash，不记录 active/disabled 状态。
 * 锁内串行执行，确保 vault 与运行时配置一致。
 */
export function persistMcpServer(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string,
	agentContext: AgentContext = 'cc'
): McpActionResult {
	if (agentContext === 'agy') return {Success: false, ServerId: serverId, Status: 'Unsupported: Antigravity 共享 MCP 尚未接入'};
	if (agentContext === 'pi') {
		const base = loadMcpContract().servers[serverId];
		const definition = base ? resolveEffectiveDefinition(base, 'pi') : null;
		const local = readPiMcpConfig();
		if (!local.ok) return {Success: false, ServerId: serverId, Status: `Unsupported: ${local.detail}`};
		const existing = local.document.mcpServers[serverId];
		const active = Boolean(existing) && !isPiServerDisabled(existing);
		const result = writePiMcpOverride(serverId, active, definition, config, credentials);
		if (result.Success) persistSharedDefinition(serverId, config, credentials, definitionHashValue);
		return result;
	}
	return agentContext === 'cx'
		? persistCodexMcpServer(serverId, config, credentials, definitionHashValue)
		: persistClaudeMcpServer(serverId, config, credentials, definitionHashValue);
}

/** 只写 Codex runtime：替换配置并保留本地 activation，缺失写 enabled:false。返回是否开启。 */
function writeCodexRuntime(serverId: string, config: Record<string, unknown>): boolean {
	const {enabled: _enabled, ...nextConfig} = config;
	void _enabled;
	const existing = readCodexMcpServers()[serverId];
	const active = Boolean(existing) && !isCodexServerDisabled(existing);
	writeCodexMcpServer(serverId, active ? nextConfig : {...nextConfig, enabled: false});
	return active;
}

/** 只写 Claude runtime：.claude.json 条目与 settings.json 的 mcp__<id> permission。 */
function writeClaudeRuntime(serverId: string, config: Record<string, unknown>): void {
	const claudeJson = readClaudeJson();
	if (!claudeJson.mcpServers) {
		claudeJson.mcpServers = {};
	}

	claudeJson.mcpServers[serverId] = toClaudeMcpConfig(config);
	writeJsonAtomic(claudeJsonPath(), claudeJson);

	const {settings, allow} = readSettingsForWrite();
	const mcpPerm = `mcp__${serverId}`;
	if (!allow.includes(mcpPerm)) {
		allow.push(mcpPerm);
		writeJsonAtomic(settingsPath(), settings);
	}
}

function persistCodexMcpServer(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string
): McpActionResult {
	return withVaultLock(() => {
		const {enabled: _enabled, ...nextConfig} = config;
		void _enabled;
		const active = writeCodexRuntime(serverId, nextConfig);

		const meta = loadVault();
		backupMcpToVault(meta, serverId, nextConfig, credentials, [], definitionHashValue);
		saveVault(meta);

		return {Success: true, ServerId: serverId, Status: active ? 'Active' : 'Disabled'};
	});
}

function persistClaudeMcpServer(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string
): McpActionResult {
	return withVaultLock(() => {
		writeClaudeRuntime(serverId, config);

		const meta = loadVault();
		backupMcpToVault(meta, serverId, config, credentials, [], definitionHashValue);
		saveVault(meta);

		return {Success: true, ServerId: serverId, Status: 'Active'};
	});
}

// ── 共享定义层（add 写 vault / edit 立即同步配置 / d 全量删除） ─────────────────

/**
 * 只写 vault 共享定义体，不物化到任何 runtime（Section 9.3 add 路径）。
 * config 归一化去掉 Codex 的 enabled 标记（vault 存纯定义体，开关态由 runtime 派生）。
 */
/** 新增必须在 vault 锁内检查四源 identity，不能复用编辑的覆盖语义。 */
export function createSharedDefinition(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string
): McpActionResult {
	return persistSharedDefinition(serverId, config, credentials, definitionHashValue, true);
}

export function persistSharedDefinition(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string,
	createOnly = false
): McpActionResult {
	return withVaultLock(() => {
		if (createOnly) {
			const pi = readPiMcpConfig();
			if (!pi.ok) return {Success: false, ServerId: serverId, Status: `Unsupported: ${pi.detail}`};
			if (
				Object.hasOwn(loadVault().servers, serverId) ||
				Object.hasOwn(readClaudeJson().mcpServers ?? {}, serverId) ||
				Object.hasOwn(readCodexMcpServers(), serverId) ||
				Object.hasOwn(pi.document.mcpServers, serverId)
			) {
				return {Success: false, ServerId: serverId, Status: 'Server ID 已存在，请使用编辑'};
			}
		}
		const {enabled: _enabled, disabled: _disabled, ...nextConfig} = config;
		void _enabled;
		void _disabled;
		const meta = loadVault();
		backupMcpToVault(meta, serverId, nextConfig, credentials, meta.servers[serverId]?.permissions ?? [], definitionHashValue);
		saveVault(meta);
		const piServers = readPiRuntimeServers();
		if (!Object.hasOwn(piServers, serverId) && currentPiMcpNativeFact().supported) {
			const piDefinition = loadMcpContract().servers[serverId];
			const piResult = writePiMcpOverride(
				serverId,
				false,
				piDefinition ? resolveEffectiveDefinition(piDefinition, 'pi') : null,
				nextConfig,
				credentials
			);
			if (!piResult.Success) return piResult;
		}
		return {Success: true, ServerId: serverId, Status: 'Saved'};
	});
}

/**
 * 编辑保存：完整替换共享定义与各 Agent 配置，保留各侧 activation。
 * 先校验所有目标可读，再写 vault，最后按 vault 定义投影到各 Agent。
 */
export function syncSharedDefinition(
	serverId: string,
	config: Record<string, unknown>,
	credentials: Record<string, string>,
	definitionHashValue: string
): McpActionResult {
	const unreadable = checkRuntimeTargetsReadable(serverId);
	if (unreadable) return unreadable;
	const piBlocker = piProjectionBlocker(serverId, config, true);
	if (piBlocker) return {Success: false, ServerId: serverId, Status: piBlocker};

	const sharedResult = persistSharedDefinition(serverId, config, credentials, definitionHashValue);
	if (!sharedResult.Success) return sharedResult;
	return projectSharedDefinitionToRuntimes(serverId);
}

/**
 * 共享定义投影到 Pi 前的拒绝原因：已有 Pi 条目（includeMissing 时还含能力可用的缺失条目）必须能表达新配置。
 * 本机不合规的旧条目会被替换，不是拒绝理由。
 */
export function piProjectionBlocker(serverId: string, config: Record<string, unknown>, includeMissing: boolean): string | undefined {
	const native = readPiMcpConfig();
	if (!native.ok) return `Unsupported: ${native.detail}`;
	const fact = currentPiMcpNativeFact();
	if (!Object.hasOwn(native.document.mcpServers, serverId) && !(includeMissing && fact.supported)) return undefined;
	const baseDefinition = loadMcpContract().servers[serverId];
	const piDefinition = baseDefinition ? resolveEffectiveDefinition(baseDefinition, 'pi') : null;
	const reason = piMcpUnsupportedReason(fact, piDefinition, config, serverId);
	return reason ? piMcpUnsupportedStatus(reason, serverId, piDefinition, config) : undefined;
}

/** 投影前校验各 Agent 目标文件可读；任一损坏即拒绝，调用方不得写任何目标。 */
export function checkRuntimeTargetsReadable(serverId: string): McpActionResult | null {
	const claude = readJsonFileStrict<ClaudeJson>(claudeJsonPath());
	if (
		claude.status === 'invalid' ||
		(claude.status === 'valid' &&
			(!claude.value ||
				typeof claude.value !== 'object' ||
				Array.isArray(claude.value) ||
				(claude.value.mcpServers !== undefined &&
					(!claude.value.mcpServers || typeof claude.value.mcpServers !== 'object' || Array.isArray(claude.value.mcpServers)))))
	) {
		return {Success: false, ServerId: serverId, Status: 'Claude MCP 文件无法读取或结构无效'};
	}
	const settings = readJsonFileStrict<unknown>(settingsPath());
	if (
		settings.status === 'invalid' ||
		(settings.status === 'valid' && (!settings.value || typeof settings.value !== 'object' || Array.isArray(settings.value)))
	) {
		return {Success: false, ServerId: serverId, Status: 'Claude settings.json 无法读取或结构无效'};
	}
	try {
		readCodexMcpServers();
	} catch {
		return {Success: false, ServerId: serverId, Status: 'Codex MCP 文件无法读取'};
	}
	const native = readPiMcpConfig();
	if (!native.ok) return {Success: false, ServerId: serverId, Status: `Unsupported: ${native.detail}`};
	const override = readPiMcpAdapterOverride();
	if (!override.ok) return {Success: false, ServerId: serverId, Status: `Unsupported: ${override.detail}`};
	return null;
}

/**
 * 按 vault 当前共享定义替换各 Agent 配置，保留各侧 activation：
 * - cc 已开启（.claude.json 存在）→ 覆盖写；未开启不碰。
 * - cx 始终替换该 ID 配置；禁用/不存在时写 enabled:false。
 * - pi 已有条目或原生能力可用时替换（含不合规旧条目）；禁用/不存在时写 enabled:false；
 *   缺失且 Pi 无法表达该定义时保持缺失（列表显示 unsupported）。
 * 只写 Agent runtime，绝不改写 vault（permissions/updatedAt 保持）。
 */
export function projectSharedDefinitionToRuntimes(serverId: string): McpActionResult {
	const entry = loadVault().servers[serverId];
	if (!entry?.config) return {Success: false, ServerId: serverId, Status: '共享定义不存在'};
	const {config} = entry;
	const credentials = normalizeCredentials(entry);

	if (readClaudeJson().mcpServers?.[serverId]) {
		writeClaudeRuntime(serverId, config);
	}

	writeCodexRuntime(serverId, config);

	const native = readPiMcpConfig();
	if (!native.ok) return {Success: false, ServerId: serverId, Status: `Unsupported: ${native.detail}`};
	const piConfig = native.document.mcpServers[serverId];
	const baseDefinition = loadMcpContract().servers[serverId];
	const piDefinition = baseDefinition ? resolveEffectiveDefinition(baseDefinition, 'pi') : null;
	const piFact = currentPiMcpNativeFact();
	if (piConfig || (piFact.supported && !piMcpUnsupportedReason(piFact, piDefinition, config, serverId))) {
		// Legacy `disabled: true` still means off, so replacing it keeps the user's activation.
		const piActive = Boolean(piConfig) && !isPiServerDisabled(piConfig) && piConfig?.disabled !== true;
		const piResult = writePiMcpOverride(serverId, piActive, piDefinition, config, credentials, {replaceInvalidExisting: true});
		if (!piResult.Success) return piResult;
	}

	return {Success: true, ServerId: serverId, Status: 'Saved'};
}

/**
 * 全量删除（Section 9.4 / d 键）：移除 CCQ 管理的各侧 runtime + 删 vault 定义 + 清 settings permission。
 * 对齐 spec「d SHALL perform a full destructive delete across both sides and the vault definition」。
 */
export function removeSharedServer(serverId: string, confirmed = false): McpActionResult {
	if (!confirmed) {
		return {Success: false, ServerId: serverId, Status: 'NeedConfirmation'};
	}

	return withVaultLock(() => {
		// 显式确认全量删除授权清理同名 Pi 原生条目，不受 CCQ ownership 限制。
		const piCleanup = removePiMcpOverrideRecord(serverId, true);
		if (!piCleanup.Success) return piCleanup;

		// Claude：移除 .claude.json + settings permission。
		const claudeJson = readClaudeJson();
		if (claudeJson.mcpServers?.[serverId]) {
			delete claudeJson.mcpServers[serverId];
			writeJsonAtomic(claudeJsonPath(), claudeJson);
		}

		const settings = readSettings();
		const perms = settings.permissions as {allow?: string[]} | undefined;
		if (perms?.allow) {
			const mcpPerm = `mcp__${serverId}`;
			if (perms.allow.includes(mcpPerm)) {
				perms.allow = perms.allow.filter(p => p !== mcpPerm);
				writeJsonAtomic(settingsPath(), settings);
			}
		}

		// Codex：删除 [mcp_servers.<id>] table（含 enabled=false 禁用块）。
		if (readCodexMcpServers()[serverId]) {
			deleteCodexMcpServer(serverId);
		}

		// vault：删共享定义。
		const meta = loadVault();
		if (meta.servers[serverId]) {
			delete meta.servers[serverId];
			saveVault(meta);
		}

		return {Success: true, ServerId: serverId, Status: 'Removed'};
	});
}
