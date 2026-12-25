import React, {useCallback, useEffect, useMemo, useReducer, useRef} from 'react';
import {TextAttributes, type ScrollBoxRenderable} from '@opentui/core';
import {useKeyboard} from '@opentui/react';
import {
	Card,
	ListEmptyState,
	ListLoadingState,
	Modal,
	SingleLineInput,
	StatusDot,
	ThemedScrollbox,
	ViewHeader,
	toast,
	type BusyOverlayState
} from '../../components/index.js';
import {
	piPackageDetailsUrl,
	piPackageUpdateArgs,
	piPackageTypeFilterLabel,
	piResourceLabel,
	piExtensionUpdateStatus,
	type PiExtensionPackage,
	type PiPackageTypeFilter
} from '../../core/extensions.js';
import {openExternalFile} from '../../core/open-file.js';
import {createExtensionsService, type ExtensionsService} from '../../services/extensions-service.js';
import {AGENT_CONTEXT_LABELS, type AgentContext} from '../../state/manage-state.js';
import {useScrollIntoView} from '../../hooks/use-scroll-into-view.js';
import {useTaskCancellation} from '../../hooks/use-task-cancellation.js';
import {
	createInitialExtensionsViewState,
	extensionsSubMode,
	isExtensionInstalled,
	reduceExtensionsViewState,
	visibleExtensions,
	withInstalledUpdateInfo,
	type ExtensionsViewAction,
	type ExtensionsViewState,
	type PendingExtensionAction
} from '../../state/extensions-view-state.js';
import {colors} from '../../theme/index.js';
import {GRID_GAP, gridLayout} from '../../utils/grid.js';
import {handleExtensionsKey} from './extensions-view-input.js';

export type ExtensionsViewProps = {
	readonly active: boolean;
	readonly agentContext: AgentContext;
	readonly contentWidth: number;
	/** 测试注入点；默认使用真实 Pi package 服务。 */
	readonly service?: ExtensionsService;
	readonly onSubModeChange?: (subMode: string) => void;
	readonly onBusyStateChange: (state: BusyOverlayState | null) => void;
	readonly onExitToNav: () => void;
};

export function ExtensionsView({
	active,
	agentContext,
	contentWidth,
	service: injectedService,
	onSubModeChange,
	onBusyStateChange,
	onExitToNav
}: ExtensionsViewProps) {
	const service = useMemo(() => injectedService ?? createExtensionsService(), [injectedService]);
	const isPi = agentContext === 'pi';
	const {columns, cardWidth} = gridLayout(contentWidth);
	const [view, dispatch] = useReducer(reduceExtensionsViewState, undefined, createInitialExtensionsViewState);
	// 搜索请求与安装列表加载必须各用一条序号：共用会让加载中的一次搜索把安装列表结果判成过期，
	// installed-loaded 永不派发，loading 卡在 true。
	const requestId = useRef(0);
	const installedRequestId = useRef(0);
	const taskCancellation = useTaskCancellation();

	const reloadInstalled = useCallback(
		async (query: string, page: number, typeFilter: PiPackageTypeFilter, onLocal?: () => void): Promise<void> => {
			const installedRequest = ++installedRequestId.current;
			let searchRequest = 0;
			const stale = (): boolean =>
				installedRequest !== installedRequestId.current || (searchRequest !== 0 && searchRequest !== requestId.current);
			try {
				const installed = await service.loadInstalled(items => {
					if (stale()) return;
					dispatch({type: 'installed-loaded', items});
					onLocal?.();
				});
				if (stale()) return;
				dispatch({type: 'installed-loaded', items: installed});
				if (!query) return;

				searchRequest = ++requestId.current;
				dispatch({type: 'search-start', page, typeFilter});
				const result = await service.search(query, page, typeFilter);
				if (stale()) return;
				dispatch({type: 'search-done', result});
			} catch (reason) {
				if (stale()) return;
				const detail = errorMessage(reason);
				console.error(`[extensions] ${query ? '搜索' : '读取已安装包'}失败`, detail);
				dispatch({type: query ? 'search-failed' : 'installed-failed', error: detail});
				toast.error(`${query ? '扩展搜索' : '扩展读取'}失败`);
			}
		},
		[service]
	);

	const search = useCallback(
		(page: number, typeFilter: PiPackageTypeFilter = view.typeFilter, submittedQuery?: string): void => {
			const query = (submittedQuery ?? view.query).trim();
			if (!query) {
				dispatch({type: 'focus-grid'});
				return;
			}
			const currentRequest = ++requestId.current;
			dispatch({type: 'search-start', page, typeFilter});
			void service.search(query, page, typeFilter).then(
				result => {
					if (currentRequest === requestId.current) dispatch({type: 'search-done', result});
				},
				reason => {
					if (currentRequest !== requestId.current) return;
					const detail = errorMessage(reason);
					console.error('[extensions] 搜索失败', detail);
					dispatch({type: 'search-failed', error: detail});
					toast.error('扩展搜索失败');
				}
			);
		},
		[service, view.query, view.typeFilter]
	);
	const focusSearch = useCallback((): void => {
		dispatch({type: 'focus-search'});
	}, []);

	useEffect(() => {
		if (!isPi) {
			taskCancellation.cancel();
			onBusyStateChange(null);
			requestId.current += 1;
			installedRequestId.current += 1;
			return;
		}
		void reloadInstalled('', 0, 'all');
	}, [isPi, onBusyStateChange, reloadInstalled, taskCancellation]);

	useEffect(() => () => onBusyStateChange(null), [onBusyStateChange]);

	useEffect(() => {
		if (active) onSubModeChange?.(isPi ? extensionsSubMode(view) : 'empty');
	}, [active, isPi, onSubModeChange, view]);

	useKeyboard(keyEvent => {
		if (!active) return;
		if (!isPi) {
			if (keyEvent.name.toLowerCase() === 'escape') {
				keyEvent.preventDefault?.();
				onExitToNav();
			}
			return;
		}
		handleExtensionsKey(
			keyEvent,
			view,
			{
				dispatch,
				onSearch: search,
				onOpenExternal: item => {
					const url = extensionDetailsUrl(item);
					void openExternalFile(url)
						.then(result => {
							if (result.ok) {
								toast.info('已打开扩展详情');
								return;
							}
							console.error(`[extensions] 打开详情失败 ${url}`, result.error);
							toast.error('打开扩展详情失败');
						})
						.catch(reason => {
							console.error(`[extensions] 打开详情失败 ${url}`, reason);
							toast.error('打开扩展详情失败');
						});
				},
				onOpenConfirm: action => dispatch({type: 'open-confirm', action}),
				onAlreadyCurrent: () => toast.info('扩展已是最新版本'),
				onChecking: () => toast.info('正在检查扩展更新，请稍候'),
				onRunConfirm: action => {
					const signal = taskCancellation.start();
					if (!signal) return;
					dispatch({type: 'mutation-start'});
					onBusyStateChange({
						title: extensionBusyTitle(action),
						message: action.kind === 'update-all' ? undefined : extensionCommand(action),
						onCancel: () => {
							if (!taskCancellation.cancel()) return;
							dispatch({type: 'cancel-confirm'});
							toast.info('已取消扩展操作');
						}
					});
					const reload = (onLocal: () => void) => reloadInstalled(view.query.trim(), view.page, view.typeFilter, onLocal);
					void runConfirmed(service, action, dispatch, reload, signal).finally(() => {
						taskCancellation.finish(signal);
						onBusyStateChange(null);
					});
				},
				onExitToNav
			},
			view.installed,
			columns
		);
	});

	if (!isPi) {
		return (
			<box flexDirection="column" flexGrow={1} minHeight={0}>
				<ViewHeader title="扩展管理" subtitle="扩展管理当前仅适用于 Pi" />
				<ListEmptyState message={`${AGENT_CONTEXT_LABELS[agentContext]} 当前没有可管理的扩展`} />
			</box>
		);
	}

	const items = visibleExtensions(view);
	return (
		<box flexDirection="column" flexGrow={1} minHeight={0}>
			<ViewHeader
				title="扩展管理"
				subtitle={
					view.installed.some(item => item.checking)
						? '正在检查已安装扩展的更新…'
						: '仅管理 Pi 扩展；搜索框 Enter 后查询 npm 上的 Pi package'
				}
			/>
			{/* 加载中不渲染搜索框：否则用户可在安装列表未就绪时提交搜索，抢走安装列表的请求。 */}
			{view.loading ? (
				<ListLoadingState message="正在读取已安装的 Pi 扩展..." />
			) : (
				<>
					<SingleLineInput
						label="搜索"
						value={view.query}
						focused={active && view.focus === 'search' && view.mode !== 'confirm'}
						placeholder="输入关键词，按 Enter 搜索 Pi package（扩展、Skill、Prompt、主题）"
						onChange={value => dispatch({type: 'query-input', value})}
						onFocus={focusSearch}
						onSubmit={value => {
							dispatch({type: 'query-input', value});
							search(0, undefined, value);
						}}
					/>
					{view.searching ? <ListLoadingState message="正在查询 Pi package..." /> : null}
					{!view.searching && view.query.trim() && (items.length > 0 || view.typeFilter !== 'all') ? (
						<text flexShrink={0} fg={colors.muted}>
							{searchSummary(view)}
						</text>
					) : null}
					{!view.searching && items.length > 0 ? (
						<ExtensionGrid
							items={items}
							installed={view.installed}
							cursor={view.cursor}
							active={active && view.focus === 'grid' && view.mode !== 'confirm'}
							cardWidth={cardWidth}
						/>
					) : null}
					{!view.searching && items.length === 0 ? (
						<ListEmptyState message={view.query.trim() ? '未找到匹配的 Pi package' : '暂无已安装的 Pi 扩展'} />
					) : null}
				</>
			)}
			{view.mode === 'confirm' && view.pendingAction && !view.mutating ? <ExtensionConfirmModal view={view} /> : null}
		</box>
	);
}

function ExtensionGrid({
	items,
	installed,
	cursor,
	active,
	cardWidth
}: {
	readonly items: readonly PiExtensionPackage[];
	readonly installed: readonly PiExtensionPackage[];
	readonly cursor: number;
	readonly active: boolean;
	readonly cardWidth: number;
}) {
	const scrollRef = useRef<ScrollBoxRenderable | null>(null);
	const selectedId = items[cursor] ? extensionCardId(items[cursor]!, cursor) : undefined;
	useScrollIntoView(scrollRef, selectedId);

	return (
		<box flexDirection="column" flexGrow={1} minHeight={0}>
			<ThemedScrollbox ref={scrollRef} style={{flexGrow: 1, minHeight: 0}} viewportCulling scrollY scrollX={false}>
				<box flexDirection="row" flexWrap="wrap" columnGap={GRID_GAP}>
					{items.map((item, index) => (
						<box key={`${item.source}:${item.name}`} id={extensionCardId(item, index)} width={cardWidth} flexShrink={0}>
							<ExtensionCard
								item={withInstalledUpdateInfo(item, installed)}
								installed={isExtensionInstalled(item, installed)}
								focused={active && index === cursor}
								width={cardWidth}
							/>
						</box>
					))}
				</box>
			</ThemedScrollbox>
		</box>
	);
}

export function ExtensionCard({
	item,
	installed,
	installedVersion = item.installedVersion,
	focused,
	width
}: {
	readonly item: PiExtensionPackage;
	readonly installed: boolean;
	readonly installedVersion?: string;
	readonly focused: boolean;
	readonly width: number;
}) {
	const updateStatus = piExtensionUpdateStatus({...item, installedVersion});
	return (
		<Card
			title={item.name}
			titleRight={
				<StatusDot
					kind={
						!installed
							? 'notInstalled'
							: updateStatus === 'available'
								? 'updatable'
								: updateStatus === 'checking'
									? 'unknown'
									: 'latest'
					}
					label={
						!installed
							? '未安装'
							: updateStatus === 'available'
								? `${installedVersion || '-'} → ${item.version || '-'}`
								: updateStatus === 'current'
									? installedVersion || '最新'
									: updateStatus === 'checking'
										? `${installedVersion || '已安装'} · 检查更新中`
										: `${installedVersion || '已安装'} · 无法检测更新`
					}
				/>
			}
			focused={focused}
			width={width}
			multiLine
		>
			<box flexDirection="column" height={5} maxHeight={5} overflow="hidden">
				<box height={3} maxHeight={3} overflow="hidden" flexShrink={0}>
					<text fg={colors.text} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg} wrapMode="word">
						{item.description || '无描述'}
					</text>
				</box>
				<text fg={colors.muted} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg} wrapMode="none" truncate>
					<span fg={colors.primary}>{item.author || '未知作者'}</span>
					<span fg={colors.muted}>{' · '}</span>
					<span fg={colors.success}>
						{item.checking && item.monthlyDownloads === undefined
							? '…/月'
							: `${formatMonthlyDownloads(item.monthlyDownloads)}/月`}
					</span>
					<span fg={colors.muted}>{' · '}</span>
					<span fg={colors.muted} attributes={TextAttributes.DIM}>
						{item.checking && !item.publishedAt ? '…' : formatPublishedAge(item.publishedAt)}
					</span>
				</text>
				<text fg={colors.muted} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg} wrapMode="none" truncate>
					<span fg={colors.warning}>{item.resourceTypesUnknown ? '类型未知' : piResourceLabel(item.resourceTypes)}</span>
				</text>
			</box>
		</Card>
	);
}

function ExtensionConfirmModal({view}: {readonly view: ExtensionsViewState}) {
	// 仅卸载走确认弹窗；安装/更新直接执行。
	const action = view.pendingAction!;
	if (action.kind === 'update-all') return null;
	return (
		<Modal active title={`${extensionActionLabel(action)} Pi 扩展`} hint="Enter 确认  Esc 取消" tone="danger" width={68}>
			<text
				fg={colors.text}
				selectionBg={colors.selectionBg}
				selectionFg={colors.selectionFg}
			>{`即将执行 ${extensionCommand(action)}`}</text>
		</Modal>
	);
}

async function runConfirmed(
	service: ExtensionsService,
	action: PendingExtensionAction,
	dispatch: React.Dispatch<ExtensionsViewAction>,
	reload: (onLocal: () => void) => Promise<void>,
	signal: AbortSignal
): Promise<void> {
	try {
		if (action.kind === 'install') {
			const result = await service.install(action.source, signal);
			if (signal.aborted) return;
			if (!result.ok) throw new Error(result.error);
		} else if (action.kind === 'update') {
			await service.update(action.source, signal);
		} else if (action.kind === 'update-all') {
			for (const target of action.targets) {
				if (signal.aborted) return;
				await service.update(target.source, signal);
			}
		} else {
			await service.remove(action.source, signal);
		}
		if (signal.aborted) return;
		dispatch({type: 'mutation-done'});
		toast.success(extensionSuccessMessage(action));
		// 本机清单刷新后即可结束遮罩，最新版本与下载量在后台补齐。
		await new Promise<void>(resolve => void reload(resolve).finally(resolve));
	} catch (reason) {
		if (signal.aborted) return;
		const message = errorMessage(reason);
		console.error(`[extensions] ${extensionDiagnosticSubject(action)} 失败`, message);
		dispatch({type: 'mutation-failed', error: message});
		toast.error(`${extensionToastSubject(action)} ${extensionActionLabel(action)}失败`);
	}
}

function searchSummary(view: ExtensionsViewState): string {
	return [
		`第 ${view.page + 1} 页`,
		`共 ${view.total} 个匹配`,
		`类型 ${piPackageTypeFilterLabel(view.typeFilter)}`,
		...(view.unresolved > 0 ? [`${view.unresolved} 个类型读取失败未列出`] : [])
	].join(' · ');
}

function extensionActionLabel(action: PendingExtensionAction): string {
	return action.kind === 'remove' ? '卸载' : action.kind === 'update' ? '更新' : action.kind === 'update-all' ? '全部更新' : '安装';
}

function extensionBusyTitle(action: PendingExtensionAction): string {
	return action.kind === 'update-all'
		? `正在更新 ${action.targets.length} 个 Pi 扩展`
		: `${action.name} 正在${extensionActionLabel(action)}`;
}

function extensionCommand(action: Exclude<PendingExtensionAction, {kind: 'update-all'}>): string {
	const source = action.source.startsWith('npm:') ? action.source : `npm:${action.source}`;
	return action.kind === 'install'
		? `pi install ${source}`
		: action.kind === 'update'
			? `pi ${piPackageUpdateArgs(action.source).join(' ')}`
			: `pi remove ${source}`;
}

function extensionSuccessMessage(action: PendingExtensionAction): string {
	return action.kind === 'update-all' ? `已更新 ${action.targets.length} 个 Pi 扩展` : `${action.name} 已${extensionActionLabel(action)}`;
}

function extensionToastSubject(action: PendingExtensionAction): string {
	return action.kind === 'update-all' ? `${action.targets.length} 个 Pi 扩展` : action.name;
}

function extensionDiagnosticSubject(action: PendingExtensionAction): string {
	return action.kind === 'update-all'
		? `update-all ${action.targets.map(target => target.source).join(', ')}`
		: `${action.kind} ${action.source}`;
}

function extensionCardId(item: PiExtensionPackage, index: number): string {
	return `extensions-grid-item-${index}-${item.name}`;
}

function extensionDetailsUrl(item: PiExtensionPackage): string {
	if (item.catalogListed) return piPackageDetailsUrl(item.name);
	return /^https?:\/\//i.test(item.repository) ? item.repository : item.npmUrl;
}

function formatMonthlyDownloads(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) return '未知';
	if (value >= 1_000_000) return `${formatCompactNumber(value / 1_000_000)}M`;
	if (value >= 1_000) return `${formatCompactNumber(value / 1_000)}K`;
	return String(Math.max(0, Math.floor(value)));
}

function formatCompactNumber(value: number): string {
	return value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, '');
}

function formatPublishedAge(value: string | undefined): string {
	const timestamp = parsePublishedAt(value);
	if (timestamp === undefined) return '发布时间未知';
	const days = Math.max(0, Math.floor((Date.now() - timestamp) / 86_400_000));
	if (days === 0) return '今天发布';
	if (days < 30) return `${days}天前发布`;
	if (days < 365) return `${Math.floor(days / 30)}个月前发布`;
	return `${Math.floor(days / 365)}年前发布`;
}

function parsePublishedAt(value: string | undefined): number | undefined {
	if (!value) return undefined;
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? timestamp : undefined;
}

function errorMessage(reason: unknown): string {
	return reason instanceof Error ? reason.message : String(reason);
}
