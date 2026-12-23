import React, {useCallback, useEffect, useMemo, useReducer, useRef} from 'react';
import {useKeyboard} from '@opentui/react';
import {toast, type BusyOverlayState} from '../../components/index.js';
import type {DetectionState} from '../../services/async-detection.js';
import type {DetectionCache} from '../../hooks/use-detection-cache.js';
import {useScrollIntoView} from '../../hooks/use-scroll-into-view.js';
import {useTaskCancellation} from '../../hooks/use-task-cancellation.js';
import {gridLayout} from '../../utils/grid.js';
import {
	createInitialToolsViewState,
	reduceToolsViewState,
	resolveToolsPrimaryAction,
	type ToolsViewAction
} from '../../state/tools-view-state.js';
import {
	projectToolsComponentsAction,
	createToolsBusyOverlayState,
	isToolsInjectable,
	openCurrentDocsAction,
	runPrimaryAction,
	updateAll,
	updateInjectableCurrent,
	applyInjectDraft,
	runUninstall
} from './tools-view-actions.js';
import {resolveToolsGridIntent, resolveToolsInjectIntent} from './tools-view-input.js';
import {ToolsHomeView, toolCardId} from './ToolsHomeView.js';
import {ToolsInjectTargetModal, ToolsUninstallConfirm} from './ToolsModals.js';
import type {ManagedComponent, ToolsViewProps} from './tools-view-types.js';

export type {ToolsViewProps} from './tools-view-types.js';
export type {InjectChangesResult, ToolsViewServices, UninstallOptions} from './tools-view-types.js';
export {
	applyInjectDraft,
	groupToolsForHome,
	injectChangesAction,
	runInjectChanges,
	settleBatchUpdateComponents,
	successfulInstallPatch,
	successfulUpdatePatch,
	toolStatusDot,
	uninstallSuccessPatch
} from './tools-view-actions.js';

type Dispatch = React.Dispatch<ToolsViewAction>;

export function ToolsView({
	services,
	cache,
	agentContext,
	active = true,
	contentWidth,
	onSubModeChange,
	onBusyStateChange,
	onExitToNav
}: ToolsViewProps) {
	const [view, dispatch] = useReducer(reduceToolsViewState, undefined, createInitialToolsViewState);
	const detection = cache.state;
	const taskCancellation = useTaskCancellation();
	const {columns, cardWidth} = gridLayout(contentWidth ?? 52);
	const scrollRef = useRef<import('@opentui/core').ScrollBoxRenderable>(null);

	// 依赖只取 cache.refresh（引用稳定）而非整个 cache：cache 会随检测 state 变化而重建，
	// 若整体入依赖会带着 busyOverlayState 一起失效，触发 onBusyStateChange 循环。
	const refreshCache = cache.refresh;
	const cancelBusyTask = useCallback(() => {
		if (!taskCancellation.cancel()) return;
		dispatch({type: 'cancel-busy'});
		toast.info('已取消任务，正在刷新状态');
		refreshCache({forceRefresh: true});
	}, [refreshCache, taskCancellation]);

	useEffect(() => {
		if (detection.status === 'success' || (detection.status === 'loading' && detection.result)) {
			dispatch({type: 'components-loaded', components: projectToolsComponentsAction(detection.result ?? [])});
		}
		if (detection.status === 'error') {
			dispatch({type: 'detection-error', error: detection.error ?? '检测失败'});
		}
	}, [detection.error, detection.result, detection.status]);

	useEffect(() => {
		if (detection.status === 'error') toast.error('检测失败，可按 r 重试', 6000);
	}, [detection.status]);

	const cursorCard = view.components[view.cursor];
	const activeCardId = cursorCard ? toolCardId(cursorCard, view.cursor) : null;
	const busyOverlayState = useMemo(() => createToolsBusyOverlayState(view, cancelBusyTask), [cancelBusyTask, view]);
	const cursorInjectable = cursorCard ? isToolsInjectable(cursorCard.id) : false;

	useEffect(() => {
		if (!active) return;
		const subMode =
			view.mode === 'busy'
				? 'busy'
				: view.mode === 'confirm-uninstall'
					? 'confirm-uninstall'
					: view.mode === 'select-inject-target'
						? 'select-inject-target'
						: cursorInjectable
							? 'grid-inject'
							: 'grid';
		onSubModeChange?.(subMode);
	}, [active, cursorInjectable, onSubModeChange, view.mode]);

	useEffect(() => {
		onBusyStateChange?.(busyOverlayState);
	}, [busyOverlayState, onBusyStateChange]);

	useEffect(() => () => onBusyStateChange?.(null), [onBusyStateChange]);

	useScrollIntoView(scrollRef, activeCardId);

	useKeyboard(keyEvent => {
		if (!active) return;
		const key = keyEvent.name;
		if (view.mode === 'confirm-uninstall' || view.mode === 'busy') return;
		if (view.mode === 'select-inject-target') {
			const intent = resolveToolsInjectIntent(key);
			switch (intent.kind) {
				case 'nav':
					dispatch({type: 'inject-target-nav', delta: intent.delta});
					break;
				case 'toggle':
					dispatch({type: 'inject-target-toggle'});
					break;
				case 'cancel':
					dispatch({type: 'cancel'});
					break;
				case 'apply':
					applyInjectDraft(view, services, dispatch, cache, taskCancellation);
					break;
			}
			return;
		}

		const intent = resolveToolsGridIntent(key, view, columns);
		// 占位卡不是“未安装”；本地事实齐备后，只有依赖远程版本的操作需要等候。
		if (cursorCard?.checking) {
			const primary = intent.kind === 'primary';
			const needsVersion =
				intent.kind === 'update-all' ||
				(intent.kind === 'update-one' && cursorInjectable) ||
				(primary && resolveToolsPrimaryAction(cursorCard) === 'latest');
			const needsLocal = cursorCard.checking === 'local' && (primary || intent.kind === 'request-uninstall');
			if (needsLocal || needsVersion) {
				if (detection.status === 'error') toast.error('检测失败，可按 r 重试');
				else toast.info(needsLocal ? '正在检测安装状态' : '正在检查更新');
				return;
			}
		}
		switch (intent.kind) {
			case 'exit':
				onExitToNav?.();
				break;
			case 'nav':
				dispatch({type: 'nav', delta: intent.delta});
				break;
			case 'primary':
				runPrimaryAction(view, services, dispatch, cache, taskCancellation, agentContext);
				break;
			case 'update-one':
				updateInjectableCurrent(view, services, dispatch, cache, taskCancellation, agentContext);
				break;
			case 'update-all':
				updateAll(view, services, dispatch, cache, taskCancellation, agentContext);
				break;
			case 'request-uninstall':
				dispatch({type: 'request-uninstall'});
				break;
			case 'refresh':
				cache.refresh({forceRefresh: true});
				break;
			case 'open-docs':
				openCurrentDocsAction(view);
				break;
		}
	});

	return (
		<box flexDirection="column" flexGrow={1}>
			<ToolsHomeView
				view={view}
				detectionStatus={detection.status as DetectionState<ManagedComponent[]>['status']}
				scrollRef={scrollRef}
				cardWidth={cardWidth}
				active={active && view.mode === 'grid'}
			/>
			{view.mode === 'confirm-uninstall' ? (
				<ToolsUninstallConfirm
					view={view}
					active={active}
					onCancel={() => dispatch({type: 'cancel'})}
					onConfirm={(component, fullUninstall) =>
						runUninstall(component, services, dispatch, cache, fullUninstall, taskCancellation, agentContext)
					}
				/>
			) : null}
			{view.mode === 'select-inject-target' ? <ToolsInjectTargetModal view={view} /> : null}
		</box>
	);
}
