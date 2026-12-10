import {createHash} from 'node:crypto';
import {
	agySettingsPath,
	projectAgySettings,
	readAgySettingsDocument,
	restoreAgySettingsProjection,
	type AgyDocument,
	type AgySettingsDomain
} from './agy-settings.js';
import {importAgySettingsSection, snapshotAgySettingsSection} from './config-transfer-agy.js';
import {agyProvidersDir} from './agy-provider.js';
import {AGY_STANDALONE_RULES, agyRulePath} from './agy-rules.js';
import {agyMcpConfigPath} from './agy-mcp.js';
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';

import {
	codexProvidersContainCredentials,
	type CodexProvidersSection,
	importCodexProvidersSection,
	snapshotCodexProvidersSection
} from './codex.js';
import {
	importExtensionsSection,
	parseExtensionsSection,
	snapshotExtensionsSection,
	type ExtensionsSection
} from './config-transfer-extensions.js';
import {importExtensionsWithPackages, type ExtensionsImportResult, type PiPackageImportOutcome} from './config-transfer-pi-packages.js';
import type {ExtensionCommandDeps} from './extensions.js';
import {piPackageSource} from './pi-package-source.js';
import {importCcqSettingsSection, snapshotCcqSettingsSection} from './config-transfer-ccq-settings.js';
import {
	backfillMcpLibraryForExport,
	importMcpActivationSection,
	importMcpLibrarySection,
	type McpLibrarySection,
	previewMcpContractIds,
	snapshotMcpActivationSection,
	snapshotMcpLibrarySection
} from './config-transfer-mcp.js';
import {
	importRulesSection,
	importSettingsSection,
	type RulesSection,
	type SettingsSection,
	snapshotRulesSection,
	snapshotSettingsSection
} from './config-transfer-sections.js';
import {
	LEGACY_SKILLS_SECTION_MESSAGE,
	planSkillsImport,
	type SkillsImportPlan,
	type SkillsRoot,
	type SkillsSnapshotOptions,
	snapshotSkillsSection
} from './config-transfer-skills.js';
import {
	type BundlePayload,
	type BundleSection,
	isRetiredTransferCategory,
	type SectionMergeReport,
	type TransferImportMode,
	TRANSFER_EXECUTION_ORDER,
	type TransferCategoryIdentity,
	transferCategoryDefinition,
	transferFail,
	transferOk,
	type TransferResult,
	type TransferTool
} from './config-transfer.js';
import {
	claudeDir,
	ccqSystemSettingsPath,
	claudeJsonPath,
	codexAgentsPath,
	codexConfigPath,
	codexProfilePath,
	piAgentsPath,
	piAuthJsonPath,
	piExtensionsDir,
	piMcpAdapterOverridesPath,
	piMcpConfigPath,
	piModelsJsonPath,
	piSettingsPath,
	providersDir,
	resolveHome,
	rulesDir,
	settingsPath,
	vaultPath
} from './paths.js';
import {importPiProvidersSection, type PiProvidersSection, snapshotPiProvidersSection} from './pi-provider.js';
import {resolveSkillLockPath} from './skills-lock-metadata.js';
import {agySkillsRoot} from './skills-storage.js';
import {
	type ClaudeProvidersSection,
	importClaudeProvidersSection,
	PROVIDER_CREDENTIAL_ENV_KEYS,
	snapshotClaudeProvidersSection
} from './provider.js';
import {type ImportSkillsOptions, importSkillsSection} from '../services/config-transfer-skills-service.js';

// 配置导入导出编排（Phase 3）：导出快照计划、零写盘导入预览与分类级事务执行。
//
// 本模块不拥有任何领域语义：每个分类都转发给 Phase 2 的 owner seam
// （Provider/Config/MCP/Skills/Extensions），只负责选择展开、dry-run 事实收集、
// 分类 target 快照/恢复与 postflight 复核。
//
// 计划与结果对象只携带 identity、计数与脱敏消息；凭据值、绝对 HOME 路径与原始 JSON/TOML
// 永不进入返回值。apply 需要原始 section 数据，因此由调用方在 apply 时再次传入 payload，
// 计划本身不持有 data（保证 `JSON.stringify(plan)` 无敏感值）。

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ── 导出快照计划 ─────────────────────────────────────────────────────────────

export type ConfigTransferSelection = {
	readonly categories: readonly TransferCategoryIdentity[];
	readonly includeCredentials: boolean;
};

export type ConfigTransferExportCategorySummary = {
	readonly tool: TransferTool;
	readonly category: string;
	readonly itemCount: number;
	readonly containsCredentials: boolean;
	/** 被剥离凭据条目的 identity（`id (key, ...)`），只含键名不含值。 */
	readonly excludedCredentials: readonly string[];
	/** 被过滤的本机绑定条目 identity，只含键名不含路径值。 */
	readonly excluded: readonly string[];
	readonly warnings: readonly string[];
};

export type ConfigTransferExportPlan = {
	readonly sections: readonly BundleSection[];
	readonly containsCredentials: boolean;
	readonly summaries: readonly ConfigTransferExportCategorySummary[];
	readonly warnings: readonly string[];
};

export type ConfigTransferExportOptions = {
	/** Skills 快照的 home/staging 注入；root 由分类决定，不允许覆盖。 */
	readonly skills?: Omit<SkillsSnapshotOptions, 'root'>;
	/** 仅真实导出：先把 runtime-only MCP id 补入契约（只补缺）；清单读取保持零写盘。 */
	readonly backfillMcp?: boolean;
};

function identityKey(tool: string, category: string): string {
	return `${tool}:${category}`;
}

function describeCredentialExclusion(exclusion: {readonly id: string; readonly keys: readonly string[]}): string {
	return `${exclusion.id} (${exclusion.keys.join(', ')})`;
}

/** 校验并去重用户选择；未知 tool/category 一律拒绝。 */
function normalizeSelection(categories: readonly TransferCategoryIdentity[]): TransferResult<readonly TransferCategoryIdentity[]> {
	if (categories.length === 0) {
		return transferFail('validation', '未选择任何导出分类');
	}

	const seen = new Set<string>();
	const result: TransferCategoryIdentity[] = [];
	for (const identity of categories) {
		if (!transferCategoryDefinition(identity.tool, identity.category)) {
			return transferFail('validation', '包含未支持的导出分类');
		}

		const key = identityKey(identity.tool, identity.category);
		if (seen.has(key)) {
			continue;
		}

		seen.add(key);
		result.push({tool: identity.tool, category: identity.category});
	}

	// 稳定输出顺序：与导入执行顺序一致，便于 diff 与测试。
	return transferOk(TRANSFER_EXECUTION_ORDER.filter(identity => seen.has(identityKey(identity.tool, identity.category))));
}

/** Claude profile env 与 provider-owned settings 投影中是否存在非空凭据键。 */
function claudeCredentialsPresent(section: ClaudeProvidersSection): boolean {
	const contains = (env: Readonly<Record<string, string>> | undefined): boolean =>
		PROVIDER_CREDENTIAL_ENV_KEYS.some(key => typeof env?.[key] === 'string' && env[key] !== '');
	return section.profiles.some(entry => contains(entry.profile.env)) || contains(section.settingsEnv);
}

/** Pi API-key auth 条目与非空 headers 都属于文件型凭据。 */
function piCredentialsPresent(section: PiProvidersSection): boolean {
	if (
		Object.values(section.auth).some(
			entry =>
				(typeof entry.key === 'string' && entry.key.length > 0) ||
				(isRecord(entry.env) && Object.values(entry.env).some(value => typeof value === 'string' && value.length > 0))
		)
	) {
		return true;
	}

	const hasCredential = (value: unknown): boolean =>
		isRecord(value) &&
		((typeof value.apiKey === 'string' && value.apiKey.length > 0) ||
			(isRecord(value.headers) && Object.keys(value.headers).length > 0));
	return Object.values(section.models).some(
		definition =>
			hasCredential(definition) ||
			(Array.isArray(definition.models) && definition.models.some(hasCredential)) ||
			(isRecord(definition.modelOverrides) && Object.values(definition.modelOverrides).some(hasCredential))
	);
}

type CategorySnapshot = {
	readonly section: BundleSection;
	readonly summary: ConfigTransferExportCategorySummary;
};

function snapshotResult(
	tool: TransferTool,
	category: string,
	data: unknown,
	summary: Omit<ConfigTransferExportCategorySummary, 'tool' | 'category' | 'warnings'>,
	warnings: readonly string[]
): TransferResult<CategorySnapshot> {
	return transferOk({section: {tool, category, data}, summary: {tool, category, ...summary, warnings}}, warnings);
}

/** 单分类快照：只调用 Phase 2 owner seam，不复制任何领域解析/合并逻辑。 */
async function snapshotCategory(
	tool: TransferTool,
	category: string,
	includeCredentials: boolean,
	options: ConfigTransferExportOptions
): Promise<TransferResult<CategorySnapshot>> {
	if (tool === 'agy' && category !== 'rules' && category !== 'mcp' && category !== 'skills') {
		if (category !== 'providers' && category !== 'settings') return transferFail('validation', 'Antigravity 分类尚未接入');
		const result = snapshotAgySettingsSection(category, includeCredentials);
		if (!result.ok) return result;
		return snapshotResult(
			tool,
			category,
			result.data,
			{
				itemCount: (result.data.text ? 1 : 0) + (result.data.profiles?.length ?? 0),
				containsCredentials: result.data.containsCredentials,
				excludedCredentials: [],
				excluded: []
			},
			result.warnings
		);
	}
	const skillsRoot = category === 'skills' ? SKILLS_ROOT_OF[tool] : undefined;
	if (skillsRoot) {
		// 公共模块 Skills = `~/.agents/skills`（Codex / Pi 共用）；Claude Code = `~/.claude/skills`；Antigravity = `~/.gemini/config/skills`。
		const result = await snapshotSkillsSection({...options.skills, root: skillsRoot});
		if (!result.ok) return result;
		return snapshotResult(
			tool,
			category,
			result.data,
			{itemCount: result.data.skills.length, containsCredentials: false, excludedCredentials: [], excluded: []},
			result.warnings
		);
	}

	if (tool === 'ccq' && category === 'mcp-library') {
		const result = snapshotMcpLibrarySection({includeCredentials});
		if (!result.ok) {
			return result;
		}

		const data: McpLibrarySection = result.data;
		return snapshotResult(
			tool,
			category,
			data,
			{
				itemCount: data.servers.length,
				containsCredentials: data.containsCredentials,
				excludedCredentials: data.excludedCredentials.map(describeCredentialExclusion),
				excluded: []
			},
			result.warnings
		);
	}

	if (tool === 'ccq' && category === 'system-settings') {
		const result = snapshotCcqSettingsSection();
		if (!result.ok) return result;
		return snapshotResult(
			tool,
			category,
			result.data,
			{itemCount: 1, containsCredentials: false, excludedCredentials: [], excluded: []},
			result.warnings
		);
	}

	if (category === 'providers') {
		if (tool === 'cc') {
			const result = snapshotClaudeProvidersSection({includeCredentials});
			if (!result.ok) {
				return result;
			}

			const data: ClaudeProvidersSection = result.data;
			return snapshotResult(
				tool,
				category,
				data,
				{
					itemCount: data.profiles.length + (Object.keys(data.settingsEnv).length > 0 ? 1 : 0),
					containsCredentials: includeCredentials && claudeCredentialsPresent(data),
					// snapshot 在未选凭据时已剥离值，这里不再持有原始 env，只报告 generic 事实。
					excludedCredentials: [],
					excluded: []
				},
				result.warnings
			);
		}

		if (tool === 'cx') {
			const result = snapshotCodexProvidersSection({includeCredentials});
			if (!result.ok) {
				return result;
			}

			const data: CodexProvidersSection = result.data;
			return snapshotResult(
				tool,
				category,
				data,
				{
					itemCount: data.profiles.length + (Object.keys(data.configProjection).length > 0 ? 1 : 0),
					containsCredentials: includeCredentials && codexProvidersContainCredentials(data),
					excludedCredentials: [],
					excluded: []
				},
				result.warnings
			);
		}

		const result = snapshotPiProvidersSection({includeCredentials});
		if (!result.ok) {
			return result;
		}

		const data: PiProvidersSection = result.data;
		return snapshotResult(
			tool,
			category,
			data,
			{
				itemCount: Object.keys(data.models).length + Object.keys(data.auth).length,
				containsCredentials: includeCredentials && piCredentialsPresent(data),
				excludedCredentials: [],
				excluded: includeCredentials ? [] : ['oauth']
			},
			result.warnings
		);
	}

	if (category === 'settings') {
		const result = snapshotSettingsSection(tool as 'cc' | 'cx' | 'pi', {includeCredentials});
		if (!result.ok) {
			return result;
		}

		const data: SettingsSection = result.data;
		return snapshotResult(
			tool,
			category,
			data,
			{
				itemCount: data.text.trim() === '' ? 0 : 1,
				containsCredentials: data.containsCredentials,
				excludedCredentials: includeCredentials ? [] : data.credentialKeys,
				excluded: []
			},
			result.warnings
		);
	}

	if (category === 'rules') {
		const result = snapshotRulesSection(tool as 'cc' | 'cx' | 'pi' | 'agy');
		if (!result.ok) {
			return result;
		}

		const data: RulesSection = result.data;
		return snapshotResult(
			tool,
			category,
			data,
			{itemCount: data.entries.length, containsCredentials: false, excludedCredentials: [], excluded: []},
			result.warnings
		);
	}

	if (category === 'mcp') {
		const result = snapshotMcpActivationSection(tool as 'cc' | 'cx' | 'pi' | 'agy');
		if (!result.ok) {
			return result;
		}

		return snapshotResult(
			tool,
			category,
			result.data,
			{itemCount: result.data.servers.length, containsCredentials: false, excludedCredentials: [], excluded: []},
			result.warnings
		);
	}

	if (category === 'extensions') {
		const result = snapshotExtensionsSection();
		if (!result.ok) {
			return result;
		}

		const data: ExtensionsSection = result.data;
		return snapshotResult(
			tool,
			category,
			data,
			{
				itemCount: data.entries.length + (data.explicitEntries?.length ?? 0) + (data.packages?.length ?? 0),
				containsCredentials: false,
				excludedCredentials: [],
				excluded: []
			},
			result.warnings
		);
	}

	return transferFail('validation', '不支持导出该配置分类');
}

/**
 * 把 UI 选择展开为有序 snapshot sections。含凭据的事实由各 owner seam 决定；
 * 未选择凭据时 owner 已剥离值，这里只汇总 union fact 与 identity 摘要。
 */
export async function planConfigTransferExport(
	selection: ConfigTransferSelection,
	options: ConfigTransferExportOptions = {}
): Promise<TransferResult<ConfigTransferExportPlan>> {
	const normalized = normalizeSelection(selection.categories);
	if (!normalized.ok) {
		return normalized;
	}

	const identities = normalized.data;
	const sections: BundleSection[] = [];
	const summaries: ConfigTransferExportCategorySummary[] = [];
	// 导出唯一写盘：runtime-only MCP id 先补入契约（只补缺），契约与开关分类才有同一 id 集合。
	const warnings: string[] =
		options.backfillMcp && identities.some(identity => identity.category === 'mcp' || identity.category === 'mcp-library')
			? [...backfillMcpLibraryForExport()]
			: [];
	let containsCredentials = false;

	for (const identity of identities) {
		const result = await snapshotCategory(identity.tool, identity.category, selection.includeCredentials, options);
		if (!result.ok) {
			return result;
		}

		sections.push(result.data.section);
		summaries.push(result.data.summary);
		containsCredentials ||= result.data.summary.containsCredentials;
		warnings.push(...result.data.summary.warnings);
	}

	return transferOk({sections, containsCredentials, summaries, warnings});
}

// ── 导入预览（零写盘） ───────────────────────────────────────────────────────

export type TransferCategoryStatus = 'add' | 'replace' | 'unchanged' | 'blocked';
export type TransferCategoryAction = TransferImportMode | 'skip';

export type ConfigTransferCategoryCounts = {
	readonly removed?: number;
	readonly added: number;
	readonly replaced: number;
	readonly unchanged: number;
	readonly blocked: number;
};

export type ConfigTransferCategoryIdentities = {
	readonly removed?: readonly string[];
	readonly added: readonly string[];
	readonly replaced: readonly string[];
	readonly unchanged: readonly string[];
	readonly skipped: readonly string[];
};

export type ConfigTransferStrategyPreview = {
	readonly status: TransferCategoryStatus;
	readonly counts: ConfigTransferCategoryCounts;
	readonly identities: ConfigTransferCategoryIdentities;
	readonly warnings: readonly string[];
	readonly reason: string | null;
	/** 内容与目标事实绑定；不持有路径或明文配置。 */
	readonly targetFact?: string;
};

export type ConfigTransferImportPlanItem = {
	readonly replace?: ConfigTransferStrategyPreview;
	/** 存在时该分类只能覆盖或跳过（MCP 按 id 整体覆盖）。 */
	readonly mergeUnavailable?: string;
	readonly tool: TransferTool;
	readonly category: string;
	readonly status: TransferCategoryStatus;
	readonly defaultAction: TransferCategoryAction;
	readonly counts: ConfigTransferCategoryCounts;
	readonly identities: ConfigTransferCategoryIdentities;
	readonly warnings: readonly string[];
	readonly reason: string | null;
	/** Skills merge：预览时两侧根与官方 lock 的事实摘要，确认后任何写入前复核。 */
	readonly targetFact?: string;
};

export type ConfigTransferImportPlan = {
	readonly containsCredentials: boolean;
	readonly items: readonly ConfigTransferImportPlanItem[];
	readonly warnings: readonly string[];
};

export type ConfigTransferImportOptions = {
	readonly skills?: ImportSkillsOptions;
	readonly piPackages?: ExtensionCommandDeps;
	/** 仅预览：MCP 契约 id = 本机 vault ∪ 包内共享库；apply/postflight 以真实 vault 为准。 */
	readonly mcpContractIds?: ReadonlySet<string>;
};

type CategoryPreview = {
	readonly counts: ConfigTransferCategoryCounts;
	readonly report: SectionMergeReport;
	readonly reason: string | null;
};

function countsFromReport(report: SectionMergeReport, blocked: number): ConfigTransferCategoryCounts {
	return {
		...(report.removed ? {removed: report.removed.length} : {}),
		added: report.added.length,
		replaced: report.replaced.length,
		unchanged: report.unchanged.length,
		blocked
	};
}

function statusOf(counts: ConfigTransferCategoryCounts): TransferCategoryStatus {
	if (counts.blocked > 0) {
		return 'blocked';
	}

	if (counts.replaced > 0 || (counts.removed ?? 0) > 0) {
		return 'replace';
	}

	return counts.added > 0 ? 'add' : 'unchanged';
}

async function previewCategory(
	tool: TransferTool,
	category: string,
	data: unknown,
	containsCredentials: boolean,
	options: ConfigTransferImportOptions,
	mode: TransferImportMode = 'merge'
): Promise<TransferResult<CategoryPreview>> {
	if (category === 'skills' && mode === 'merge') {
		// Skills 预览用 planSkillsImport 保留逐 Skill 的 blocked identity/计数。
		const plan = await planSkillsImport(data, options.skills);
		if (!plan.ok) {
			return plan;
		}

		return transferOk(skillsPreview(plan.data));
	}

	const result = await runCategoryImport(tool, category, data, containsCredentials, options, true, mode);
	if (!result.ok) {
		return result;
	}

	return transferOk({counts: countsFromReport(result.data, 0), report: result.data, reason: null});
}

/**
 * Skills 分类 owner 选项：官方 lock 路径只解析一次，供 preview/snapshot/apply/postflight 复用；
 * root = 该分类唯一允许写入的根；peers = 同批将执行的其他 Skills 分类（被跳过/阻断时不传，跳过的分类不产生 lock 写入）。
 */
function withSkillsContext<T extends ConfigTransferImportOptions>(options: T, tool: TransferTool, peers: readonly unknown[]): T {
	const lockPath = options.skills?.lockPath ?? resolveSkillLockPath({homeDir: options.skills?.homeDir});
	return {...options, skills: {...options.skills, lockPath, peers, root: SKILLS_ROOT_OF[tool]}};
}

/** Skills 分类 -> 物理根；cx/pi 旧分类已退役。 */
const SKILLS_ROOT_OF: Partial<Record<TransferTool, SkillsRoot>> = {ccq: 'agents', cc: 'claude', agy: 'agy'};

/** 同批其他 Skills 分类的原始数据；sectionOf 返回 undefined 的分类（不在包内或不执行）不参与。 */
function skillsPeers(tool: TransferTool, sectionOf: (key: string) => BundleSection | undefined): readonly unknown[] {
	return (Object.keys(SKILLS_ROOT_OF) as TransferTool[]).flatMap(other => {
		const section = other === tool ? undefined : sectionOf(identityKey(other, 'skills'));
		return section ? [section.data] : [];
	});
}

function skillsPreview(plan: SkillsImportPlan): CategoryPreview {
	const added: string[] = [];
	const replaced: string[] = [];
	const unchanged: string[] = [];
	const skipped: string[] = [];
	let reason: string | null = null;
	for (const item of plan.items) {
		if (item.state === 'add') {
			added.push(item.id);
		} else if (item.state === 'replace') {
			replaced.push(item.id);
		} else if (item.state === 'unchanged') {
			unchanged.push(item.id);
		} else {
			skipped.push(item.id);
			reason ??= item.reason ?? '本机同名 Skill 损坏或无法验证';
		}
	}

	const report: SectionMergeReport = {added, replaced, unchanged, skipped, warnings: plan.warnings};
	return {counts: countsFromReport(report, skipped.length), report, reason};
}

function isMcpCategory(tool: TransferTool, category: string): boolean {
	return category === 'mcp' || (tool === 'ccq' && category === 'mcp-library');
}

function mergeUnavailable(tool: TransferTool, category: string): string | null {
	return isMcpCategory(tool, category) ? 'MCP 按 server id 整体覆盖或跳过，不支持合并' : null;
}

function replacementUnavailable(tool: TransferTool, category: string): string | null {
	if (category === 'rules' || (tool === 'ccq' && category === 'system-settings') || isMcpCategory(tool, category)) return null;
	if (category === 'skills') return 'Skills 覆盖尚不能证明完整目标范围与共享实体安全；合并仍可用';
	return '该分类尚无可验证的受管删除投影，覆盖未启用；合并仍可用';
}

function categoryTargetFact(tool: TransferTool, category: string, data: unknown, skillsLockPath?: string): string {
	return createHash('sha256')
		.update(JSON.stringify([data, categoryTargetPaths(tool, category, data, skillsLockPath).map(digestPath)]))
		.digest('hex');
}

async function previewReplacement(
	tool: TransferTool,
	category: string,
	data: unknown,
	containsCredentials: boolean,
	options: ConfigTransferImportOptions
): Promise<ConfigTransferStrategyPreview> {
	const blocked = (reason: string): ConfigTransferStrategyPreview => ({
		status: 'blocked',
		counts: {added: 0, replaced: 0, removed: 0, unchanged: 0, blocked: 1},
		identities: {added: [], replaced: [], removed: [], unchanged: [], skipped: []},
		warnings: [],
		reason
	});
	const unavailable = replacementUnavailable(tool, category);
	if (unavailable) return blocked(unavailable);
	const targetFact = categoryTargetFact(tool, category, data);
	const preview = await previewCategory(tool, category, data, containsCredentials, options, 'replace');
	if (!preview.ok) return blocked(preview.error);
	if (targetFact !== categoryTargetFact(tool, category, data)) return blocked('目标在预览期间发生变化，请重新预览');
	return {
		status: statusOf(preview.data.counts),
		counts: {...preview.data.counts, removed: preview.data.counts.removed ?? 0},
		identities: {...preview.data.report, removed: preview.data.report.removed ?? []},
		warnings: preview.data.report.warnings,
		reason: preview.data.reason,
		targetFact
	};
}

/** 只读取本机事实的不可变预览：零写盘，只返回 identity/计数与脱敏原因。 */
export async function planConfigTransferImport(
	payload: BundlePayload,
	options: ConfigTransferImportOptions = {}
): Promise<TransferResult<ConfigTransferImportPlan>> {
	const byIdentity = new Map(payload.sections.map(section => [identityKey(section.tool, section.category), section]));
	const items: ConfigTransferImportPlanItem[] = [];
	const warnings: string[] = payload.sections.length === 0 ? ['导出包不含任何配置分类'] : [];
	// 预览假设包内契约分类会被导入；用户跳过它时 apply 以真实 vault 为准并跳过缺失 id。
	const previewOptions = {...options, mcpContractIds: previewMcpContractIds(byIdentity.get('ccq:mcp-library')?.data)};

	for (const identity of TRANSFER_EXECUTION_ORDER) {
		const section = byIdentity.get(identityKey(identity.tool, identity.category));
		if (!section) {
			continue;
		}

		const noMerge = mergeUnavailable(identity.tool, identity.category);
		const mergeFlag = noMerge ? {mergeUnavailable: noMerge} : {};
		const skills = identity.category === 'skills';
		const agy = identity.tool === 'agy';
		const categoryOptions = skills
			? withSkillsContext(
					previewOptions,
					identity.tool,
					skillsPeers(identity.tool, key => byIdentity.get(key))
				)
			: previewOptions;
		const targetFact =
			skills || agy
				? {targetFact: categoryTargetFact(identity.tool, identity.category, section.data, categoryOptions.skills?.lockPath)}
				: {};
		const preview = await previewCategory(
			identity.tool,
			identity.category,
			section.data,
			payload.containsCredentials,
			categoryOptions,
			noMerge ? 'replace' : 'merge'
		);
		const replace = await previewReplacement(
			identity.tool,
			identity.category,
			section.data,
			payload.containsCredentials,
			categoryOptions
		);
		if (!preview.ok) {
			items.push({
				replace,
				...mergeFlag,
				tool: identity.tool,
				category: identity.category,
				status: 'blocked',
				defaultAction: 'skip',
				counts: {added: 0, replaced: 0, unchanged: 0, blocked: 1},
				identities: {added: [], replaced: [], unchanged: [], skipped: []},
				warnings: [],
				reason: preview.error
			});
			continue;
		}

		const status = statusOf(preview.data.counts);
		items.push({
			replace,
			...mergeFlag,
			...targetFact,
			tool: identity.tool,
			category: identity.category,
			status,
			defaultAction: status === 'blocked' ? 'skip' : noMerge ? 'replace' : 'merge',
			counts: preview.data.counts,
			identities: {
				added: preview.data.report.added,
				replaced: preview.data.report.replaced,
				unchanged: preview.data.report.unchanged,
				skipped: preview.data.report.skipped
			},
			warnings: preview.data.report.warnings,
			reason: preview.data.reason
		});
		warnings.push(...preview.data.report.warnings);
	}

	// 旧包的退役分类只展示为阻断（只能跳过）并给出原因，不影响其它分类预览与导入。
	for (const section of payload.sections) {
		if (!isRetiredTransferCategory(section.tool, section.category)) continue;
		items.push({
			tool: section.tool,
			category: section.category,
			status: 'blocked',
			defaultAction: 'skip',
			counts: {added: 0, replaced: 0, unchanged: 0, blocked: 1},
			identities: {added: [], replaced: [], unchanged: [], skipped: []},
			warnings: [],
			reason: LEGACY_SKILLS_SECTION_MESSAGE
		});
	}

	return transferOk({containsCredentials: payload.containsCredentials, items, warnings});
}

// ── 分类导入执行（Phase 2 owner seam 转发） ──────────────────────────────────

async function runCategoryImport(
	tool: TransferTool,
	category: string,
	data: unknown,
	containsCredentials: boolean,
	options: ConfigTransferImportOptions,
	dryRun: boolean,
	mode: TransferImportMode = 'merge'
): Promise<ExtensionsImportResult> {
	const unavailable = mode === 'replace' ? replacementUnavailable(tool, category) : mergeUnavailable(tool, category);
	if (unavailable) return transferFail('conflict', unavailable);
	const piExec = options.piPackages?.exec;
	switch (identityKey(tool, category)) {
		case 'ccq:mcp-library':
			return importMcpLibrarySection(data, {containsCredentials, dryRun, exec: piExec});
		case 'ccq:system-settings':
			return importCcqSettingsSection(data, {dryRun});
		case 'cc:providers':
			return importClaudeProvidersSection(data, {containsCredentials, dryRun});
		case 'cx:providers':
			return importCodexProvidersSection(data, {containsCredentials, dryRun});
		case 'pi:providers':
			return importPiProvidersSection(data, {containsCredentials, dryRun});
		case 'agy:providers':
		case 'agy:settings':
			return importAgySettingsSection(category as 'providers' | 'settings', data, {containsCredentials, dryRun});
		case 'cc:settings':
			return importSettingsSection('cc', data, {dryRun, containsCredentials});
		case 'cx:settings':
			return importSettingsSection('cx', data, {dryRun});
		case 'pi:settings':
			return importSettingsSection('pi', data, {dryRun, containsCredentials});
		case 'cc:rules':
			return importRulesSection('cc', data, {dryRun, mode});
		case 'cx:rules':
			return importRulesSection('cx', data, {dryRun, mode});
		case 'pi:rules':
			return importRulesSection('pi', data, {dryRun, mode});
		case 'agy:rules':
			return importRulesSection('agy', data, {dryRun, mode});
		case 'cc:mcp':
		case 'cx:mcp':
		case 'pi:mcp':
		case 'agy:mcp':
			return importMcpActivationSection(tool as 'cc' | 'cx' | 'pi' | 'agy', data, {
				dryRun,
				contractIds: options.mcpContractIds,
				exec: piExec
			});
		case 'pi:extensions':
			return dryRun
				? importExtensionsSection(data, {dryRun, packageInstalled: options.piPackages?.packageInstalled})
				: importExtensionsWithPackages(data, options.piPackages);
		case 'ccq:skills':
		case 'cc:skills':
		case 'agy:skills':
			return importSkillsSection(data, {...options.skills, dryRun});
		default:
			return transferFail('validation', '不支持导入该配置分类');
	}
}

// ── 分类事务：目标快照、恢复与 postflight ────────────────────────────────────

/**
 * 分类可能写入的本机目标。刻意比 owner 的实际写入范围略宽：
 * 目录级 target（providers/skills/extensions）保证同一分类内的新增文件也能回滚。
 */
function categoryTargetPaths(tool: TransferTool, category: string, data: unknown, skillsLockPath?: string): readonly string[] {
	if (tool === 'agy') {
		if (category === 'rules') return [...AGY_STANDALONE_RULES.map(agyRulePath), agyRulePath('config/rules')];
		// 启停复用 MCP owner，启用缺失条目前会补录 vault。
		if (category === 'mcp') return [agyMcpConfigPath(), vaultPath()];
		// 只写 Antigravity 独立副本与按名称共享的官方 lock。
		if (category === 'skills') return [agySkillsRoot(), skillsLockPath ?? resolveSkillLockPath()];
		return category === 'providers' ? [agySettingsPath(), agyProvidersDir()] : category === 'settings' ? [agySettingsPath()] : [];
	}
	if (tool === 'ccq' && category === 'mcp-library') {
		// 契约覆盖会立即投影到各 Agent，投影目标同分类回滚。
		return [
			vaultPath(),
			claudeJsonPath(),
			settingsPath(),
			codexConfigPath(),
			piMcpConfigPath(),
			piMcpAdapterOverridesPath(),
			agyMcpConfigPath()
		];
	}
	if (tool === 'ccq' && category === 'system-settings') {
		return [ccqSystemSettingsPath()];
	}

	if (category === 'providers') {
		if (tool === 'cc') {
			return [providersDir(), settingsPath()];
		}

		if (tool === 'cx') {
			const keys = isRecord(data) && Array.isArray(data.profiles) ? data.profiles : [];
			const profilePaths = keys.flatMap(entry =>
				isRecord(entry) && typeof entry.key === 'string' ? [codexProfilePath(entry.key)] : []
			);
			return [...profilePaths, codexConfigPath()];
		}

		return [piModelsJsonPath(), piAuthJsonPath()];
	}

	if (category === 'settings') {
		return [tool === 'cc' ? settingsPath() : tool === 'cx' ? codexConfigPath() : piSettingsPath()];
	}

	if (category === 'rules') {
		if (tool === 'cc') {
			return [join(claudeDir(), 'CLAUDE.md'), rulesDir()];
		}

		return [tool === 'cx' ? codexAgentsPath() : piAgentsPath()];
	}

	if (category === 'mcp') {
		// 启停复用 MCP owner，会补录/改写 vault（permissions、updatedAt）。
		if (tool === 'cc') {
			return [claudeJsonPath(), settingsPath(), vaultPath()];
		}

		return tool === 'cx' ? [codexConfigPath(), vaultPath()] : [piMcpConfigPath(), piMcpAdapterOverridesPath(), vaultPath()];
	}

	if (category === 'skills') {
		// ponytail: 整个 skills 根目录进事务快照；技能树过大时改为按 Skill 名定向快照。
		// 两个分类都可能把 Skill 物化为 shared，统一快照 `.claude` 与 `.agents` 两侧；来源补丁与内容同事务回滚。
		return [join(claudeDir(), 'skills'), join(resolveHome(), '.agents', 'skills'), skillsLockPath ?? resolveSkillLockPath()];
	}

	if (category === 'extensions') {
		return [piExtensionsDir(), piSettingsPath()];
	}

	return [];
}

/** 递归事实摘要：文件内容哈希、符号链接 target、目录子树；缺失返回 `missing`。 */
function digestPath(path: string): string {
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(path);
	} catch {
		return 'missing';
	}

	try {
		if (stat.isSymbolicLink()) {
			return `l:${readlinkSync(path)}`;
		}

		if (stat.isFile()) {
			return `f:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
		}

		if (stat.isDirectory()) {
			const hash = createHash('sha256');
			for (const name of readdirSync(path).sort()) {
				hash.update(`${name}\u0000${digestPath(join(path, name))}\u0001`);
			}

			return `d:${hash.digest('hex')}`;
		}

		return `o:${stat.mode}`;
	} catch {
		return 'unreadable';
	}
}

type CategoryTransactionSnapshotEntry = {
	readonly targetPath: string;
	readonly slot: string;
	readonly existed: boolean;
	readonly fact: string;
};

type CategoryTransactionSnapshot = {
	/** Agy snapshots only this category's projection; never copy gcp/login state to temp. */
	readonly agy?: {readonly domain: AgySettingsDomain; readonly projection: AgyDocument; readonly existed: boolean};
	readonly rootDir: string;
	readonly entries: readonly CategoryTransactionSnapshotEntry[];
};

function cleanupTransactionDir(rootDir: string, warnings?: string[]): void {
	try {
		rmSync(rootDir, {recursive: true, force: true});
	} catch {
		// cleanup 失败只降级为 warning，不影响主结果。
		warnings?.push('导入事务临时目录清理失败');
	}
}

/**
 * 事务快照/回滚复制：Windows 上 cpSync 会把 junction 复制成需特权的目录符号链接，
 * 非管理员无法创建；绝对目标的目录链接（含断链）自行重建为 junction，readlink 结果不变。
 */
function copyPreservingLinks(from: string, to: string): void {
	cpSync(from, to, {
		recursive: true,
		verbatimSymlinks: true,
		filter: (source, destination) => {
			if (process.platform !== 'win32' || !lstatSync(source).isSymbolicLink()) return true;
			const target = readlinkSync(source);
			if (!isAbsolute(target)) return true;
			try {
				if (statSync(source).isFile()) return true;
			} catch {
				// 断链：junction 允许指向不存在的目录，照样重建。
			}
			symlinkSync(target, destination, 'junction');
			return false;
		}
	});
}

/** 变更前把分类的全部 target 复制到事务临时目录，并记录 missing 事实与原始摘要。 */
function createCategorySnapshot(
	targets: readonly string[],
	tempRoot?: string,
	agyDomain?: AgySettingsDomain
): TransferResult<CategoryTransactionSnapshot> {
	let rootDir: string;
	try {
		const parent = tempRoot ?? tmpdir();
		mkdirSync(parent, {recursive: true});
		rootDir = mkdtempSync(join(parent, 'ccq-transfer-tx-'));
	} catch {
		return transferFail('io', '导入事务临时目录创建失败');
	}

	let agy: CategoryTransactionSnapshot['agy'];
	if (agyDomain) {
		const read = readAgySettingsDocument();
		if (!read.ok) {
			cleanupTransactionDir(rootDir);
			return transferFail('conflict', read.error);
		}
		agy = {domain: agyDomain, projection: projectAgySettings(read.data.document, agyDomain), existed: read.data.status === 'valid'};
	}
	const entries: CategoryTransactionSnapshotEntry[] = [];
	for (const [index, targetPath] of targets.filter(path => !agyDomain || path !== agySettingsPath()).entries()) {
		const existed = existsSync(targetPath);
		const fact = digestPath(targetPath);
		const slot = `entry-${index}`;
		if (existed) {
			try {
				copyPreservingLinks(targetPath, join(rootDir, slot));
			} catch {
				cleanupTransactionDir(rootDir);
				return transferFail('io', '导入事务快照失败');
			}
		}

		entries.push({targetPath, slot, existed, fact});
	}

	return transferOk({rootDir, entries, ...(agy ? {agy} : {})});
}

/** 恢复分类全部 target，并用摘要复核恢复结果。 */
function restoreCategorySnapshot(snapshot: CategoryTransactionSnapshot): {readonly ok: boolean; readonly warnings: readonly string[]} {
	const warnings: string[] = [];
	const nativeRestored =
		!snapshot.agy || restoreAgySettingsProjection(snapshot.agy.domain, snapshot.agy.projection, snapshot.agy.existed);
	if (!nativeRestored) warnings.push('Antigravity CLI 分类回滚未确认；未覆盖其他分类或本机登录字段');
	for (const entry of snapshot.entries) {
		try {
			rmSync(entry.targetPath, {recursive: true, force: true});
			if (entry.existed) {
				mkdirSync(dirname(entry.targetPath), {recursive: true});
				copyPreservingLinks(join(snapshot.rootDir, entry.slot), entry.targetPath);
			}
		} catch {
			warnings.push('导入回滚写入失败');
		}
	}

	const restored = snapshot.entries.every(entry => digestPath(entry.targetPath) === entry.fact);
	if (!restored) {
		warnings.push('导入回滚校验失败');
	}

	return {ok: nativeRestored && restored, warnings};
}

// ── 导入执行（分类事务 + postflight） ────────────────────────────────────────

export type ConfigTransferCategoryDecision = {
	readonly tool: TransferTool;
	readonly category: string;
	readonly action: TransferCategoryAction;
};

export type ConfigTransferApplyOptions = {
	readonly skills?: ImportSkillsOptions;
	readonly piPackages?: ExtensionCommandDeps;
	/** 事务快照根目录；默认系统 temp。 */
	readonly tempDir?: string;
	/** 取消通道：每个分类 mutation 前重新检查，abort 后不再开始后续分类。 */
	readonly signal?: AbortSignal;
};

export type ConfigTransferApplyFailure = {
	readonly tool: TransferTool;
	readonly category: string;
	readonly error: string;
	readonly restored: boolean;
};

export type ConfigTransferApplyBlocked = TransferCategoryIdentity & {readonly reason: string};

export type ConfigTransferApplyOutcome = {
	readonly status: 'complete' | 'partial' | 'failed';
	readonly completed: readonly TransferCategoryIdentity[];
	readonly skipped: readonly TransferCategoryIdentity[];
	readonly notExecuted: readonly TransferCategoryIdentity[];
	readonly failed: readonly ConfigTransferApplyFailure[];
	/** 预览即阻断、未执行的分类（也在 skipped 中）。 */
	readonly blocked: readonly ConfigTransferApplyBlocked[];
	readonly warnings: readonly string[];
	readonly packages?: PiPackageImportOutcome;
	readonly cancelled?: boolean;
};

/**
 * 执行导入：按 `TRANSFER_EXECUTION_ORDER` 逐分类事务。
 * 分类失败即恢复该分类全部 target、验证恢复结果并停止后续分类；绝不继续越过错。
 */
export async function applyConfigTransferImport(
	payload: BundlePayload,
	plan: ConfigTransferImportPlan,
	decisions: readonly ConfigTransferCategoryDecision[] = [],
	options: ConfigTransferApplyOptions = {}
): Promise<TransferResult<ConfigTransferApplyOutcome>> {
	const sections = new Map(payload.sections.map(section => [identityKey(section.tool, section.category), section]));
	for (const item of plan.items) {
		if (!sections.has(identityKey(item.tool, item.category))) {
			return transferFail('validation', '导入计划与导出包内容不一致');
		}
	}

	const plans = new Map(plan.items.map(item => [identityKey(item.tool, item.category), item]));
	const decisionsByKey = new Map(decisions.map(decision => [identityKey(decision.tool, decision.category), decision.action]));
	if (
		decisionsByKey.size !== decisions.length ||
		decisions.some(
			decision =>
				!plans.has(identityKey(decision.tool, decision.category)) ||
				!['merge', 'replace', 'skip'].includes(decision.action) ||
				(decision.action === 'merge' && mergeUnavailable(decision.tool, decision.category))
		)
	) {
		return transferFail('validation', '导入分类策略无效');
	}
	// 覆盖必须在任何分类写入前验证确认时的事实，不能删除后来新增的未确认项。
	for (const item of plan.items) {
		if ((decisionsByKey.get(identityKey(item.tool, item.category)) ?? item.defaultAction) !== 'replace') continue;
		const section = sections.get(identityKey(item.tool, item.category))!;
		const fresh = await previewReplacement(item.tool, item.category, section.data, payload.containsCredentials, options);
		if (!item.replace?.targetFact || fresh.status === 'blocked' || fresh.targetFact !== item.replace.targetFact) {
			return transferFail('conflict', fresh.reason ?? '覆盖目标或包内容已变化，请重新预览并确认');
		}
	}
	// 取消/阻断的 Skills 分类不参与同名来源一致性：按最终决策重算 peer。
	const runs = (key: string): boolean => {
		const item = plans.get(key);
		return item !== undefined && item.status !== 'blocked' && (decisionsByKey.get(key) ?? item.defaultAction) !== 'skip';
	};
	const categoryOptionsOf = (identity: TransferCategoryIdentity): ConfigTransferApplyOptions => {
		if (identity.category !== 'skills') return options;
		return withSkillsContext(
			options,
			identity.tool,
			skillsPeers(identity.tool, key => (runs(key) ? sections.get(key) : undefined))
		);
	};
	// Skills merge 与预览时的根/lock 事实绑定；只在任何写入前复核，前序 Skills 分类的合法变化不误拒。
	for (const item of plan.items) {
		const key = identityKey(item.tool, item.category);
		if ((item.category !== 'skills' && item.tool !== 'agy') || !runs(key)) continue;
		const fresh = categoryTargetFact(item.tool, item.category, sections.get(key)!.data, categoryOptionsOf(item).skills?.lockPath);
		if (fresh !== item.targetFact) {
			return transferFail('conflict', '导入目标或来源记录已变化，请重新预览并确认');
		}
	}
	const completed: TransferCategoryIdentity[] = [];
	const skipped: TransferCategoryIdentity[] = [];
	const notExecuted: TransferCategoryIdentity[] = [];
	const failures: ConfigTransferApplyFailure[] = [];
	const blocked: ConfigTransferApplyBlocked[] = [];
	const warnings: string[] = [];
	let stopped = false;
	let packages: PiPackageImportOutcome | undefined;

	for (const identity of TRANSFER_EXECUTION_ORDER) {
		const key = identityKey(identity.tool, identity.category);
		const item = plans.get(key);
		if (!item) {
			continue;
		}

		const categoryOptions = categoryOptionsOf(identity);
		const importOptions = {
			...categoryOptions,
			skills: categoryOptions.skills && {...categoryOptions.skills, signal: options.signal},
			piPackages: {...options.piPackages, signal: options.signal}
		};

		// 取消落在分类边界：已完成的分类保留，未开始的分类记入 notExecuted，不再写入任何字节。
		if (options.signal?.aborted) {
			stopped = true;
		}

		if (stopped) {
			notExecuted.push(identity);
			if (identity.tool === 'pi' && identity.category === 'extensions') {
				const remaining = parseExtensionsSection(sections.get(key)?.data);
				if (remaining.ok && remaining.data.packages?.length)
					packages = {
						completed: [],
						unchanged: [],
						failed: [],
						notExecuted: remaining.data.packages.map(piPackageSource),
						externalSideEffects: false
					};
			}
			continue;
		}

		const section = sections.get(key);
		if (!section) {
			return transferFail('validation', '导入计划与导出包内容不一致');
		}

		const action = decisionsByKey.get(key) ?? item.defaultAction;
		if (item.status === 'blocked' || action === 'skip') {
			// 阻断不是用户选择的跳过：记录原因，并让整体结果不再报 complete；旧包退役分类是预期跳过。
			if (item.status === 'blocked' && item.reason !== LEGACY_SKILLS_SECTION_MESSAGE) {
				blocked.push({...identity, reason: item.reason ?? '本机目标损坏或无法验证'});
			}

			skipped.push(identity);
			continue;
		}

		// Agent MCP 开关不删除包外 id，其目标又会被更早的分类合法改写（契约投影、settings），只在任何写入前复查。
		const recheckFact = action === 'replace' && identity.category !== 'mcp';
		if (recheckFact && categoryTargetFact(identity.tool, identity.category, section.data) !== item.replace?.targetFact) {
			failures.push({...identity, error: '覆盖目标已变化，请重新预览并确认', restored: true});
			stopped = true;
			continue;
		}
		// Rules/Extensions/Skills write portable trees. Revalidate their realpath/symlink boundary
		// immediately before taking a rollback snapshot: a plan may be stale, and snapshotting
		// an escaped root could otherwise capture files outside the managed tree.
		if (
			identity.tool === 'agy' ||
			identity.category === 'rules' ||
			identity.category === 'extensions' ||
			identity.category === 'skills'
		) {
			const preflight = await runCategoryImport(
				identity.tool,
				identity.category,
				section.data,
				payload.containsCredentials,
				categoryOptions,
				true,
				action
			);
			if (!preflight.ok) {
				failures.push({tool: identity.tool, category: identity.category, error: preflight.error, restored: true});
				stopped = true;
				continue;
			}
		}

		const snapshot = createCategorySnapshot(
			categoryTargetPaths(identity.tool, identity.category, section.data, categoryOptions.skills?.lockPath),
			options.tempDir,
			identity.tool === 'agy' && (identity.category === 'providers' || identity.category === 'settings')
				? identity.category
				: undefined
		);
		if (!snapshot.ok) {
			failures.push({tool: identity.tool, category: identity.category, error: snapshot.error, restored: true});
			stopped = true;
			continue;
		}
		// Close the plan/snapshot race as far as path-based filesystem APIs allow. If the
		// boundary changed while the snapshot was being taken, no mutation has started, so
		// discard the snapshot rather than attempting a rollback through the escaped root.
		if (
			identity.tool === 'agy' ||
			identity.category === 'rules' ||
			identity.category === 'extensions' ||
			identity.category === 'skills'
		) {
			const postSnapshotPreflight = await runCategoryImport(
				identity.tool,
				identity.category,
				section.data,
				payload.containsCredentials,
				categoryOptions,
				true,
				action
			);
			if (!postSnapshotPreflight.ok) {
				cleanupTransactionDir(snapshot.data.rootDir, warnings);
				failures.push({tool: identity.tool, category: identity.category, error: postSnapshotPreflight.error, restored: true});
				stopped = true;
				continue;
			}
		}

		if (
			options.signal?.aborted ||
			(recheckFact && categoryTargetFact(identity.tool, identity.category, section.data) !== item.replace?.targetFact)
		) {
			cleanupTransactionDir(snapshot.data.rootDir, warnings);
			if (!options.signal?.aborted) failures.push({...identity, error: '覆盖目标已变化，请重新预览并确认', restored: true});
			notExecuted.push(identity);
			stopped = true;
			continue;
		}
		const applied = await runCategoryImport(
			identity.tool,
			identity.category,
			section.data,
			payload.containsCredentials,
			importOptions,
			false,
			action
		);
		if (applied.packages) {
			packages = applied.packages;
			if (packages.externalSideEffects) warnings.push('Pi package 外部安装/缓存/脚本副作用不属于文件回滚范围；不会删除已有包');
		}
		if (!applied.ok) {
			const restore = restoreCategorySnapshot(snapshot.data);
			cleanupTransactionDir(snapshot.data.rootDir, warnings);
			warnings.push(...restore.warnings);
			failures.push({tool: identity.tool, category: identity.category, error: applied.error, restored: restore.ok});
			stopped = true;
			continue;
		}

		// postflight 必须重新读取 owner fact：函数返回正常或子进程 exit 0 都不算成功。
		const postflight = await previewCategory(
			identity.tool,
			identity.category,
			section.data,
			payload.containsCredentials,
			categoryOptions,
			action
		);
		if (
			!postflight.ok ||
			postflight.data.counts.blocked > 0 ||
			postflight.data.counts.added > 0 ||
			postflight.data.counts.replaced > 0 ||
			(postflight.data.counts.removed ?? 0) > 0
		) {
			const restore = restoreCategorySnapshot(snapshot.data);
			cleanupTransactionDir(snapshot.data.rootDir, warnings);
			warnings.push(...restore.warnings);
			failures.push({
				tool: identity.tool,
				category: identity.category,
				error: postflight.ok ? '导入结果校验失败：目标状态未确认' : postflight.error,
				restored: restore.ok
			});
			stopped = true;
			continue;
		}

		warnings.push(...applied.warnings, ...postflight.data.report.warnings);
		cleanupTransactionDir(snapshot.data.rootDir, warnings);
		completed.push(identity);
	}

	const cancelled = options.signal?.aborted ?? false;
	const status =
		failures.length === 0 && blocked.length === 0 && !cancelled
			? 'complete'
			: completed.length > 0 || packages?.completed.length
				? 'partial'
				: 'failed';
	return transferOk({
		status,
		completed,
		skipped,
		notExecuted,
		failed: failures,
		blocked,
		warnings,
		...(packages ? {packages} : {}),
		...(cancelled ? {cancelled} : {})
	});
}
