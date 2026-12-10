import type {AgentContext} from '../state/manage-state.js';
import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import type {SkillsInstallTarget} from '../state/skills-view-state.js';
import {
	getInstalledSkills,
	inspectInstalledSkillStorage,
	listRepoSkills,
	projectSharedSkills,
	searchSkillIdentity,
	searchSkills,
	skillNameFromSearchResult,
	skillSourcesEquivalent,
	type InstalledSkill,
	type RepoSkill,
	type RepoSkillsOutcome,
	type SearchSkillResult,
	type SkillSharedRow,
	type SkillsSearchOutcome
} from '../core/skills.js';
import {
	agySkillPath,
	agyUsesCanonical,
	cleanupLegacyPiSkillLinks,
	cleanupSkillSnapshot,
	createSkillSnapshot,
	inspectSkillStorage,
	readSkillManifest,
	removeSkillTarget,
	type SkillSnapshot,
	type SkillStorageOptions
} from '../core/skills-storage.js';
import {
	officialRemovalIsolated,
	verifySkillDeletionTarget,
	buildSkillsDeletionOwnershipIndex,
	classifySkillsStorageRoot,
	skillDeletionCandidatePaths,
	supportedSkillsRoots,
	type InstalledSkillItem,
	type SkillsOwnershipIndex,
	type SkillsStorageRoot
} from '../core/skills-installed.js';
import {resolveHome} from '../core/paths.js';
import {
	installMultipleSkills,
	installSkill,
	createSkillsChildEnv,
	runSkillsRemove,
	uninstallSkills,
	updateSkills,
	type InstallSkillInput,
	type SkillsActionResult,
	type SkillsExecFn
} from '../core/skills-actions.js';
import type {SkillsScope} from '../core/skills.js';
import type {ProgressCallback} from '../core/exec.js';

// Skills service：TUI 视图唯一入口。搜索数据源固定为 skills find，不回退 catalogue（design D11）。
// 纯 service 函数，不依赖 view 层类型（createSkillsViewServices 装配在 views/skills/skills-view-services.ts）。

export function searchSkillCatalogue(query: string): Promise<SkillsSearchOutcome> {
	return searchSkills(query);
}

export function installSearchResult(
	result: SearchSkillResult,
	onProgress?: ProgressCallback,
	agentContext: AgentContext | readonly AgentContext[] = 'cc',
	exec?: SkillsExecFn,
	storageOptions: SkillStorageOptions = {}
): Promise<SkillsActionResult> {
	const source = result.source || result.name;
	const callAgents = installAgentsForTargets(Array.isArray(agentContext) ? agentContext : [agentContext as AgentContext]);
	const input: InstallSkillInput = {
		source,
		displayName: result.name,
		skillName: skillNameFromSearchResult(result, source),
		copy: callAgents.length === 1,
		env: createSkillsChildEnv(storageOptions.homeDir, callAgents.includes('cx'))
	};
	return installSkill(input, onProgress, callAgents, exec);
}

export {skillNameFromSearchResult};

export type SkillsInstallPlanBatch = {
	readonly source: string;
	readonly skillNames: readonly string[];
};

export type SkillsInstallBatch = SkillsInstallPlanBatch & {
	readonly result: SkillsActionResult;
};

export type SkillsReplacementExecution = {
	readonly key: string;
	readonly skillName: string;
	readonly oldSource: string;
	readonly newSource: string;
	readonly success: boolean;
	readonly error?: string;
	readonly recoveryPath?: string;
	/** 最终共享 detection 确认前保留；仅由 cleanupConfirmedReplacementSnapshots 消费。 */
	readonly cleanupSnapshot?: SkillSnapshot;
};

export type SkillsBatchExecution = {
	readonly batches: readonly SkillsInstallBatch[];
	readonly replacements: readonly SkillsReplacementExecution[];
};

export type SkillsInstallExecutionOptions = {
	readonly installed?: readonly InstalledSkillItem[];
	readonly storage?: SkillStorageOptions;
};

type PreparedReplacement = {
	readonly identity: NonNullable<ReturnType<typeof searchSkillIdentity>>;
	readonly item: InstalledSkillItem;
	readonly snapshot: SkillSnapshot;
	readonly ownership: SkillsOwnershipIndex;
};

/**
 * 把扁平跨来源选择转换为内部 source 批次。保持首次出现顺序，同 source 去重；
 * 不同 source 的同名 Skill 会争用全局安装身份，必须在任何 spawn 前拒绝。
 */
export function planSkillInstallBatches(results: readonly SearchSkillResult[]): readonly SkillsInstallPlanBatch[] {
	const batches = new Map<string, {readonly skillNames: string[]; readonly seen: Set<string>}>();
	const sourceBySkillName = new Map<string, string>();

	for (const result of results) {
		const identity = searchSkillIdentity(result);
		if (!identity) {
			throw new Error(`无法识别 Skill 来源：${result.name}`);
		}

		const existingSource = sourceBySkillName.get(identity.skillName);
		if (existingSource && existingSource !== identity.source) {
			throw new Error(`同名 Skill ${identity.skillName} 来自多个来源，无法同时安装`);
		}

		sourceBySkillName.set(identity.skillName, identity.source);
		const batch = batches.get(identity.source) ?? {skillNames: [], seen: new Set<string>()};
		if (!batch.seen.has(identity.skillName)) {
			batch.skillNames.push(identity.skillName);
			batch.seen.add(identity.skillName);
		}

		batches.set(identity.source, batch);
	}

	return [...batches.entries()].map(([source, batch]) => ({source, skillNames: batch.skillNames}));
}

function installAgentsForTargets(targets: readonly AgentContext[]): readonly AgentContext[] {
	if (targets.length === 0) {
		throw new Error('未选择安装目标');
	}

	const agents: AgentContext[] = [];
	if (targets.includes('cc')) agents.push('cc');
	if (targets.includes('cc') || targets.includes('cx')) agents.push('cx');
	if (targets.includes('agy')) agents.push('agy');
	return agents;
}

type InstallTargetPlan = {
	readonly targets: readonly SkillsInstallTarget[];
	readonly agents: readonly AgentContext[];
};

/** 把 UI target 拆成共享 canonical 与各 Agent 投影的写入域。 */
function installTargetPlans(targets: readonly SkillsInstallTarget[]): readonly InstallTargetPlan[] {
	const plans: InstallTargetPlan[] = [];
	const sharedTargets: SkillsInstallTarget[] = [];
	if (targets.includes('cc')) sharedTargets.push('cc');
	if (targets.includes('cc') || targets.includes('cx')) sharedTargets.push('cx');
	if (sharedTargets.length > 0) {
		plans.push({targets: sharedTargets, agents: installAgentsForTargets(sharedTargets)});
	}
	// 保留现有 C/X canonical 计划；Antigravity 单目标按 CLI 的单目标 copy 语义安装。
	if (targets.includes('agy')) plans.push({targets: ['agy'], agents: ['agy']});
	if (plans.length === 0) throw new Error('未选择安装目标');
	return plans;
}

/**
 * 执行一次用户可见的跨来源批量安装。内部按 source 顺序调用现有一源多 Skill 原语，
 * 每个 source 的失败只记录结果，不阻断后续批次。
 */
export async function installSearchResultsToTargets(
	results: readonly SearchSkillResult[],
	targets: readonly SkillsInstallTarget[],
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn,
	options: SkillsInstallExecutionOptions = {}
): Promise<SkillsBatchExecution> {
	if (results.length === 0) {
		throw new Error('未选择要安装的 Skill');
	}

	const installedItems = options.installed ?? [];
	if (options.installed) {
		await validateInstallCandidates(results, installedItems, targets, options.storage);
	}

	const plan = planSkillInstallBatches(results);
	const plans = installTargetPlans(targets);
	const batches: SkillsInstallBatch[] = [];
	const replacements: SkillsReplacementExecution[] = [];

	for (const batch of plan) {
		const actions: SkillsActionResult[] = [];
		const replacementResults: SkillsReplacementExecution[] = [];
		for (const plan of plans) {
			let prepared: readonly PreparedReplacement[] = [];
			try {
				prepared = await prepareReplacements(batch, results, installedItems, plan.targets, options.storage, targets);
			} catch (error) {
				actions.push({success: false, error: error instanceof Error ? error.message : String(error)});
				continue;
			}

			const result = await installMultipleSkills(
				{
					source: batch.source,
					skillNames: batch.skillNames,
					displayName: `${batch.source}（${batch.skillNames.length} 个 Skill）`,
					copy: plan.agents.length === 1,
					env: createSkillsChildEnv(options.storage?.homeDir, plan.agents.includes('cx'))
				},
				onProgress,
				plan.agents,
				exec
			);
			actions.push(result);
			replacementResults.push(...(await finishReplacements(prepared, result, plan.targets, options)));
		}
		replacements.push(...replacementResults);
		const replacementFailure = replacementResults.find(item => !item.success);
		const actionFailure = actions.find(item => !item.success);
		batches.push({
			...batch,
			result: replacementFailure
				? {success: false, error: replacementFailure.error ?? '同名来源替换对账失败'}
				: (actionFailure ?? {success: true})
		});
	}

	return {batches, replacements};
}

/** 选定目标 Agent 映射到将被官方 add 物化的受管根（design §8.1）。 */
function installTargetRoots(targets: readonly SkillsInstallTarget[]): readonly SkillsStorageRoot[] {
	const roots: SkillsStorageRoot[] = [];
	if (targets.includes('cc') || targets.includes('cx')) roots.push('agents');
	if (targets.includes('cc')) roots.push('claude');
	if (targets.includes('agy')) roots.push('agy');
	return roots;
}

async function validateInstallCandidates(
	results: readonly SearchSkillResult[],
	installedItems: readonly InstalledSkillItem[],
	targets: readonly SkillsInstallTarget[],
	storageOptions: SkillStorageOptions = {}
): Promise<void> {
	for (const result of results) {
		const identity = searchSkillIdentity(result);
		if (!identity || installedItems.some(item => item.name === identity.skillName)) {
			continue;
		}

		const home = storageOptions.homeDir ?? resolveHome();
		const paths: string[] = [];
		if (targets.includes('cc') || targets.includes('cx')) paths.push(join(home, '.agents', 'skills', identity.skillName));
		if (targets.includes('cc')) paths.push(join(home, '.claude', 'skills', identity.skillName));
		if (targets.includes('agy')) paths.push(agySkillPath(identity.skillName, storageOptions));
		for (const path of paths) {
			try {
				await lstat(path);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
				throw error;
			}
			throw new Error(`${identity.skillName} 的安装目录已存在但未被检测识别，拒绝自动覆盖`);
		}
	}
}

async function prepareReplacements(
	batch: SkillsInstallPlanBatch,
	results: readonly SearchSkillResult[],
	installedItems: readonly InstalledSkillItem[],
	targets: readonly SkillsInstallTarget[],
	storageOptions: SkillStorageOptions = {},
	allTargets: readonly SkillsInstallTarget[] = targets
): Promise<readonly PreparedReplacement[]> {
	const home = storageOptions.homeDir ?? resolveHome();
	const ownership = buildSkillsDeletionOwnershipIndex(installedItems, home);
	const targetRoots = installTargetRoots(targets);
	const prepared: PreparedReplacement[] = [];
	try {
		for (const result of results) {
			const identity = searchSkillIdentity(result);
			if (!identity || identity.source !== batch.source || !batch.skillNames.includes(identity.skillName)) {
				continue;
			}

			if (
				targetRoots.includes('agents') &&
				!allTargets.includes('agy') &&
				(await agyUsesCanonical(identity.skillName, storageOptions))
			) {
				throw new Error(
					`${identity.skillName} 的 Antigravity 目标仍链接到 Codex / Pi 的本体，请同时选择 Antigravity 目标或先解除该链接`
				);
			}
			// list 可能只给一个 path；agents 能证明的同根投影仅用于安全预检，不补写 installed 事实。
			for (const root of targetRoots) {
				const path =
					root === 'agy'
						? agySkillPath(identity.skillName, storageOptions)
						: join(home, root === 'claude' ? '.claude' : '.agents', 'skills', identity.skillName);
				try {
					await lstat(path);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
					throw error;
				}
				const occupyingItems = installedItems.filter(
					item =>
						item.name === identity.skillName &&
						skillDeletionCandidatePaths(item, home).some(candidate => classifySkillsStorageRoot(candidate) === root)
				);
				if (occupyingItems.length === 0) throw new Error(`${identity.skillName} 的 ${root} 目录未被 CLI 识别，拒绝覆盖`);
				for (const installed of occupyingItems) {
					if (installed.provenance.kind !== 'known') throw new Error(`${identity.skillName} 已安装但来源未知，拒绝自动覆盖`);
					if (skillSourcesEquivalent(installed.provenance.installSource, identity.source))
						throw new Error(`${identity.skillName} 已安装且来源无法证明为不同，拒绝覆盖`);
					const verdict = await verifySkillDeletionTarget(
						path,
						identity.skillName,
						supportedSkillsRoots(home),
						ownership,
						installed.id
					);
					if (!verdict.ok) throw new Error(verdict.reason);
					prepared.push({
						identity,
						item: installed,
						snapshot: await createSkillSnapshot(verdict.target.symlinkTarget ?? path, identity.skillName, storageOptions),
						ownership
					});
				}
			}
		}

		return prepared;
	} catch (error) {
		await Promise.all(prepared.map(item => cleanupSkillSnapshot(item.snapshot)));
		throw error;
	}
}

async function finishReplacements(
	prepared: readonly PreparedReplacement[],
	action: SkillsActionResult,
	targets: readonly SkillsInstallTarget[],
	options: SkillsInstallExecutionOptions
): Promise<readonly SkillsReplacementExecution[]> {
	if (prepared.length === 0) {
		return [];
	}

	if (!action.success) {
		return prepared.map(item => replacementFailure(item, action.error ?? '新来源安装失败'));
	}

	const results: SkillsReplacementExecution[] = [];
	for (const item of prepared) {
		results.push(await verifyAndFinishReplacement(item, targets, options));
	}

	return results;
}

async function verifyAndFinishReplacement(
	prepared: PreparedReplacement,
	targets: readonly SkillsInstallTarget[],
	options: SkillsInstallExecutionOptions
): Promise<SkillsReplacementExecution> {
	const storageOptions = options.storage ?? {};
	const postflight = await inspectSkillStorage(prepared.identity.skillName, storageOptions);
	const selectedProjectionReady = targets.includes('agy')
		? await agyProjectionReady(prepared.identity.skillName, storageOptions)
		: targets.includes('cc')
			? postflight.kind === 'shared-symlink' || postflight.kind === 'shared-copy'
			: postflight.canonicalValid;
	if (!selectedProjectionReady) {
		return replacementFailure(prepared, postflight.error ?? '所选 Agent 投影未物化，来源替换对账失败');
	}

	// 清理未选目标根的旧投影：只定向删除当前 Item 的 Claude 投影，保留异源 Item（design §8.1）。
	// 来源 identity 的最终确认由 view 层完整 list 刷新负责，service 层不再读取 lock。
	if (targets.includes('cx') && !targets.includes('cc')) {
		const cleanupError = await removeUntargetedClaudeProjection(prepared, storageOptions);
		if (cleanupError) {
			return replacementFailure(prepared, cleanupError);
		}
	}

	return replacementSuccess(prepared);
}

async function agyProjectionReady(name: string, options: SkillStorageOptions): Promise<boolean> {
	try {
		await readSkillManifest(agySkillPath(name, options), name);
		return true;
	} catch {
		return false;
	}
}

async function removeUntargetedClaudeProjection(
	prepared: PreparedReplacement,
	storageOptions: SkillStorageOptions
): Promise<string | undefined> {
	const claudeProjection = prepared.item.projections.find(projection => projection.root === 'claude');
	if (!claudeProjection) {
		return undefined;
	}

	const homeDir = storageOptions.homeDir ?? resolveHome();
	const roots = supportedSkillsRoots(homeDir, storageOptions.projectDir ?? process.cwd());
	const verdict = await verifySkillDeletionTarget(claudeProjection.path, prepared.identity.skillName, roots, prepared.ownership);
	if (!verdict.ok) {
		return `无法证明清理 Claude Code 旧投影安全：${verdict.reason}`;
	}

	try {
		await removeSkillTarget(verdict.target);
	} catch (error) {
		return `清理未选 Claude Code 旧投影失败：${error instanceof Error ? error.message : String(error)}`;
	}

	return undefined;
}

/** 共享 detection 已确认的来源替换才提交事务并清理旧内容快照。 */
export async function cleanupConfirmedReplacementSnapshots(
	replacements: readonly SkillsReplacementExecution[],
	confirmedKeys: readonly string[]
): Promise<void> {
	const confirmed = new Set(confirmedKeys);
	await Promise.all(
		replacements.flatMap(item =>
			item.success && item.cleanupSnapshot && confirmed.has(item.key) ? [cleanupSkillSnapshot(item.cleanupSnapshot)] : []
		)
	);
}

function replacementSuccess(prepared: PreparedReplacement): SkillsReplacementExecution {
	return {
		key: prepared.identity.key,
		skillName: prepared.identity.skillName,
		oldSource: prepared.item.provenance.kind === 'known' ? prepared.item.provenance.installSource : '',
		newSource: prepared.identity.source,
		success: true,
		recoveryPath: prepared.snapshot.skillPath,
		cleanupSnapshot: prepared.snapshot
	};
}

function replacementFailure(prepared: PreparedReplacement, error: string): SkillsReplacementExecution {
	return {
		key: prepared.identity.key,
		skillName: prepared.identity.skillName,
		oldSource: prepared.item.provenance.kind === 'known' ? prepared.item.provenance.installSource : '',
		newSource: prepared.identity.source,
		success: false,
		error,
		recoveryPath: prepared.snapshot.skillPath
	};
}

/** 需求③：列出某 repo 全部子 skill（skills add <repo> --list，--list 只列不装）。 */
export function listRepoSkillsForView(repo: string, agentContext: AgentContext = 'cc'): Promise<RepoSkillsOutcome> {
	return listRepoSkills(repo, agentContext);
}

/**
 * 需求③：批量安装某 repo 下多个选中子 skill（单次多 --skill）。
 * 含 cc 时按「谁用归谁」补齐 canonical Agent（`[cc, cx]`）触发 symlink；仅 cx 单 agent 直落本体。
 */
export function installMultipleSkillsForView(
	input: {source: string; skillNames: readonly string[]; displayName?: string},
	onProgress?: ProgressCallback,
	agentContext: AgentContext = 'cc',
	scope: SkillsScope = 'global'
): Promise<SkillsActionResult> {
	const callAgents = installAgentsForTargets([agentContext]);
	return installMultipleSkills(
		{
			...input,
			copy: callAgents.length === 1,
			scope,
			env: createSkillsChildEnv(undefined, callAgents.includes('cx'))
		},
		onProgress,
		callAgents
	);
}

export function updateAllSkills(onProgress?: ProgressCallback, exec?: SkillsExecFn): Promise<SkillsActionResult> {
	return updateSkills([], onProgress, exec);
}

export function uninstallSelected(
	skillNames: readonly string[],
	onProgress?: ProgressCallback,
	agentContext: AgentContext = 'cc',
	exec?: SkillsExecFn
): Promise<SkillsActionResult> {
	return uninstallSkills(skillNames, onProgress, agentContext, exec);
}

// ── 共享本体 + 双侧注入（shared-resource-injection-ui Section 17） ────────────────

/** 单侧安装结果（installResultToTargets 逐侧聚合用）。 */
export type SkillsSideResult = {readonly agentContext: AgentContext; readonly result: SkillsActionResult};

/**
 * 多目标安装（Section 17.2）：一次调用同传全部选中侧的 `--agent` 以触发 symlink。
 *
 * 含 cc 时按「谁用归谁」补齐 canonical Agent——skills CLI 单一 skillsDir 会强制 copy，
 * 双 agent 令 uniqueDirs.size==2 且不传 --copy → 本体落 `~/.agents/skills`，各 Agent 目录建软链指向本体；
 * 仅 cx 时单 agent 直落本体（universal，无 copy 问题）。UI 中 cx 草稿恒 true，含 cc 必然也含 cx，语义自洽。
 *
 * 双 agent 单次调用是原子的，无法 per-side 上报：一次失败则该次所有目标标失败（per-side 失败隔离退化）。
 * 返回值仍按 target 逐条映射同一结果，保持 UI `failed` 聚合兼容。
 */
export async function installResultToTargets(
	result: SearchSkillResult,
	targets: readonly AgentContext[],
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn
): Promise<readonly SkillsSideResult[]> {
	if (targets.length === 0) {
		return [];
	}

	// 含 cc → 与 canonical Codex 一起触发 symlink；仅 cx → 单 agent 直落本体。
	const callAgents = installAgentsForTargets(targets);
	const callResult = await installSearchResult(result, onProgress, callAgents, exec);

	// 单次原子调用结果映射回每个选中 target，保持 per-side 聚合结构。
	return targets.map(agentContext => ({agentContext, result: callResult}));
}

/**
 * 切换 Claude Code 安装态（Section 17.3）：install → 一次传 `[cc, cx]` 双 agent（建本体 + symlink，
 * 本体 overwrite 不影响 cx 直读）；卸载 → `remove --agent claude-code` 单侧撤销（删 symlink，本体若 codex 仍用由 CLI 保留）。
 * 全走官方 CLI，不自删文件。
 */
export function toggleClaudeInstall(
	skill: SkillSharedRow,
	install: boolean,
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn
): Promise<SkillsActionResult> {
	if (install) {
		if (!skill.source) {
			return Promise.resolve({
				success: false,
				error: `无法恢复 ${skill.name} 的 Claude Code 安装：全局 skills lock 缺少来源，请重新搜索安装`
			});
		}

		const source = skill.ref && !skill.source.includes('#') ? `${skill.source}#${skill.ref}` : skill.source;
		return installSkill({source, displayName: skill.name, skillName: skill.skillName ?? skill.name}, onProgress, ['cc', 'cx'], exec);
	}

	return uninstallSkills([skill.name], onProgress, 'cc', exec);
}

/**
 * 更新单个 skill（列表页 U）：`skills update <name> -g -y`，由上游 lock 只重装该 skill 的所有注入侧。
 * 与全量更新同走 updateSkills（无 --agent），仅名单从空改为单条，语义自洽。
 */
export async function updateSingleSkill(name: string, onProgress?: ProgressCallback, exec?: SkillsExecFn): Promise<SkillsActionResult> {
	if (!name) {
		return {success: false, error: '未选择要更新的 Skill'};
	}

	return updateSkills([name], onProgress, exec);
}

export type SkillsBatchUpdateOutcome = SkillsActionResult & {
	readonly selectedCount: number;
	readonly updatedNames: readonly string[];
	readonly skippedInstanceIds: readonly string[];
};

/**
 * 更新选中的逻辑实例。上游只有名称级 selector，因此来源感知 Item 先按能力过滤，
 * 再按首次出现顺序把名称去重，最后只执行一次 `skills update <names...>`。
 */
export async function updateSkillInstances(
	items: readonly InstalledSkillItem[],
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn
): Promise<SkillsBatchUpdateOutcome> {
	const updatable = items.filter(item => item.capabilities.update);
	const skippedInstanceIds = items.filter(item => !item.capabilities.update).map(item => item.id);
	const updatedNames = [...new Set(updatable.map(item => item.name))];
	if (updatedNames.length === 0) {
		return {
			success: false,
			error: '选中的 Skill 均为未知来源，无法远程更新',
			selectedCount: items.length,
			updatedNames,
			skippedInstanceIds
		};
	}

	const result = await updateSkills(updatedNames, onProgress, exec);
	return {...result, selectedCount: items.length, updatedNames, skippedInstanceIds};
}

/**
 * 全量卸载（Section 17.4）：单条 `skills remove <name> -g --yes`（**省略 `--agent`**）从所有 Agent 删 symlink + 本体，
 * 非挨个 agent。CLI 1.5.16 的 remove 不接受 `--agent '*'`（报 Invalid agents: * 并 exit 1），省略即默认全 agent + 无人再用则清本体。
 * 物理删除由 CLI 负责，ccq 绝不自删文件。
 */
export function uninstallSkillAllAgents(name: string, onProgress?: ProgressCallback, exec?: SkillsExecFn): Promise<SkillsActionResult> {
	return uninstallSkills([name], onProgress, '*', exec);
}

/**
 * 双侧共享列表（Section 17.5）：跑一次无 `--agent` 的 getInstalledSkills → projectSharedSkills。
 * 每次实时读，不缓存；供视图 refresh 复用。exec 缝仅供测试注入。
 */
export async function loadSharedSkillStatus(
	exec?: SkillsExecFn,
	storageOptions: SkillStorageOptions = {}
): Promise<readonly SkillSharedRow[]> {
	const installed = exec ? await getInstalledSkills(exec) : await getInstalledSkills();
	return projectSharedSkills(await inspectInstalledSkillStorage(installed, storageOptions));
}

export type SkillsUninstallOutcome = {
	readonly outcome: 'complete' | 'partial' | 'failed';
	readonly mutated: boolean;
	readonly error?: string;
};

export type SkillsBatchUninstallItemOutcome = {
	readonly item: InstalledSkillItem;
	readonly result: SkillsUninstallOutcome;
};

export type SkillsBatchUninstallOutcome = {
	readonly outcome: 'complete' | 'partial' | 'failed';
	readonly mutated: boolean;
	readonly items: readonly SkillsBatchUninstallItemOutcome[];
	readonly error?: string;
};

/**
 * 卸载单个逻辑实例（design §8.3 / Checkpoint C3）。接收 Item 快照与当前全量列表：
 * - 官方 `skills remove <name>` 能证明不命中同名异源时优先官方命令（维护 lock）；
 * - 否则按 Item 投影定向删除：每条路径经 `verifySkillDeletionTarget` 验证后 `removeSkillTarget`，
 *   所有权歧义整体拒绝，绝不猜测；
 * - 不做名称级乐观成功；返回 complete / partial / failed，最终可见状态由调用方完整复检决定。
 * - skills CLI 1.7 不认识 1.5.x 遗留的 `~/.pi/agent/skills/<name>` 链接，两个分支结束后都顺带清理，避免留下断链。
 */
export async function uninstallSkillInstance(
	item: InstalledSkillItem,
	allItems: readonly InstalledSkillItem[],
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn,
	storageOptions: SkillStorageOptions = {}
): Promise<SkillsUninstallOutcome> {
	const outcome = await removeSkillInstanceTargets(item, allItems, onProgress, exec, storageOptions);
	for (const message of await cleanupLegacyPiSkillLinks(storageOptions, [item.name])) {
		onProgress?.({level: 'warning', message});
	}

	return outcome;
}

async function removeSkillInstanceTargets(
	item: InstalledSkillItem,
	allItems: readonly InstalledSkillItem[],
	onProgress: ProgressCallback | undefined,
	exec: SkillsExecFn | undefined,
	storageOptions: SkillStorageOptions
): Promise<SkillsUninstallOutcome> {
	if (officialRemovalIsolated(item, allItems)) {
		const result = await uninstallSkills([item.name], onProgress, '*', exec);
		return result.success
			? {outcome: 'complete', mutated: true}
			: {outcome: 'failed', mutated: true, ...(result.error ? {error: result.error} : {})};
	}

	const homeDir = storageOptions.homeDir ?? resolveHome();
	const projectDir = storageOptions.projectDir ?? process.cwd();
	const roots = supportedSkillsRoots(homeDir, projectDir);
	const ownership = buildSkillsDeletionOwnershipIndex(allItems, homeDir);
	const candidates = skillDeletionCandidatePaths(item, homeDir);
	const targets: Array<Awaited<ReturnType<typeof verifySkillDeletionTarget>> & {readonly ok: true}> = [];
	const preflightFailures: string[] = [];
	for (const candidate of candidates) {
		const verdict = await verifySkillDeletionTarget(candidate, item.name, roots, ownership, item.id);
		if (verdict.ok) {
			targets.push(verdict);
		} else {
			preflightFailures.push(`${candidate}: ${verdict.reason}`);
		}
	}

	// 所有可证明投影必须先通过完整预检；不能先删一个目标，再在后续目标发现歧义。
	if (preflightFailures.length > 0) {
		return {outcome: 'failed', mutated: false, error: preflightFailures.join('; ')};
	}

	const failures: string[] = [];
	let mutated = false;
	for (const verdict of targets) {
		try {
			await removeSkillTarget(verdict.target);
			mutated = true;
		} catch (error) {
			failures.push(`${verdict.target.path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	if (failures.length === 0) {
		return {outcome: 'complete', mutated};
	}

	const error = failures.join('; ');
	return mutated ? {outcome: 'partial', mutated, error} : {outcome: 'failed', mutated, error};
}

/**
 * 顺序卸载确认快照中的多个逻辑实例。每项始终使用操作前的完整 allItems 做隔离证明；
 * 一个独立失败不阻断后续安全项，AbortError 则立即终止整批。
 */
export async function uninstallSkillInstances(
	items: readonly InstalledSkillItem[],
	allItems: readonly InstalledSkillItem[],
	onProgress?: ProgressCallback,
	exec?: SkillsExecFn,
	storageOptions: SkillStorageOptions = {}
): Promise<SkillsBatchUninstallOutcome> {
	const outcomes: SkillsBatchUninstallItemOutcome[] = [];
	for (const item of items) {
		try {
			const result = await uninstallSkillInstance(item, allItems, onProgress, exec, storageOptions);
			outcomes.push({item, result});
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') throw error;
			outcomes.push({
				item,
				result: {outcome: 'failed', mutated: false, error: error instanceof Error ? error.message : String(error)}
			});
		}
	}

	const mutated = outcomes.some(entry => entry.result.mutated);
	const completeCount = outcomes.filter(entry => entry.result.outcome === 'complete').length;
	const outcome = completeCount === outcomes.length ? 'complete' : mutated ? 'partial' : 'failed';
	const failures = outcomes
		.filter(entry => entry.result.outcome !== 'complete')
		.map(entry => `${entry.item.name}: ${entry.result.error ?? '卸载未完全完成'}`);
	return {
		outcome,
		mutated,
		items: outcomes,
		...(failures.length > 0 ? {error: failures.join('\n')} : {})
	};
}

export type {InstalledSkill, RepoSkill, RepoSkillsOutcome, SearchSkillResult, SkillSharedRow, SkillsSearchOutcome, SkillsActionResult};
