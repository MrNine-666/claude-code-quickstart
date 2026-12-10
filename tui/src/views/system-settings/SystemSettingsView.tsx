import {useCallback, useEffect, useMemo, useReducer, useRef, useState} from 'react';
import {useKeyboard} from '@opentui/react';
import {toast, type BusyOverlayState} from '../../components/index.js';
import {UnsavedChangesModal} from '../../components/unsaved-changes-modal.js';
import {readCcqSystemSettings, writeCcqSystemSettings, type CcqSystemSettings} from '../../core/system-settings.js';
import {piPackageOutcomeMessage} from '../../core/config-transfer-pi-packages.js';
import {defaultManualExportPath} from '../../core/native-file-dialog.js';
import type {ConfigTransferApplyOutcome} from '../../core/config-transfer-plan.js';
import {createConfigTransferService, type ConfigTransferService} from '../../services/config-transfer-service.js';
import {
	createInitialSystemSettingsState,
	reduceSystemSettingsState,
	systemSettingsBusyTitle,
	systemSettingsExportValidation,
	systemSettingsSubMode,
	type SystemSettingsAction,
	type SystemSettingsBusyState
} from '../../state/system-settings-state.js';
import {executeSystemSettingsOperation} from './system-settings-view-actions.js';
import {mapSystemSettingsKey} from './system-settings-view-input.js';
import {SystemSettingsPageView} from './SystemSettingsPageView.js';
import {
	SystemSettingsExportModal,
	SystemSettingsImportModal,
	SystemSettingsImportResultModal,
	SystemSettingsPathInputModal,
	systemSettingsImportResultEntries
} from './SystemSettingsModals.js';

// 系统设置模块 root：单页 wiring、键盘路由、busy overlay 投影与原生 picker 编排。
// 页面组件只 dispatch 纯 action；service 只由本层与 view-actions 调用。
// 三项偏好先留在草稿，Ctrl+S 原子保存后通知 App 更新自动更新运行态。

export type SystemSettingsPreferencesStore = {
	readonly load: typeof readCcqSystemSettings;
	readonly save: typeof writeCcqSystemSettings;
};
const DEFAULT_PREFERENCES_STORE: SystemSettingsPreferencesStore = {load: readCcqSystemSettings, save: writeCcqSystemSettings};

export type SystemSettingsViewProps = {
	readonly active: boolean;
	/** 测试注入点；默认使用真实 core/service。 */
	readonly service?: ConfigTransferService;
	readonly settingsStore?: SystemSettingsPreferencesStore;
	readonly autoUpdate: boolean;
	readonly autoUpdateError: string | null;
	/** 仅在系统设置文件成功保存后同步 App 中的运行态。 */
	readonly onAutoUpdateChange?: (value: boolean) => void;
	readonly onSettingsImported?: () => void;
	/** Skills 分类已开始写入（完成或失败回滚）后刷新 Skills 检测缓存，仍由官方 list 决定最终事实。 */
	readonly onSkillsImported?: () => void;
	readonly onSubModeChange?: (subMode: string) => void;
	readonly onBusyStateChange?: (state: BusyOverlayState | null) => void;
	readonly onExitToNav: () => void;
};

export function SystemSettingsView({
	active,
	service: injectedService,
	settingsStore = DEFAULT_PREFERENCES_STORE,
	autoUpdate,
	autoUpdateError,
	onAutoUpdateChange,
	onSettingsImported,
	onSkillsImported,
	onSubModeChange,
	onBusyStateChange,
	onExitToNav
}: SystemSettingsViewProps) {
	const service = useMemo(() => injectedService ?? createConfigTransferService(), [injectedService]);
	const [state, dispatch] = useReducer(reduceSystemSettingsState, undefined, createInitialSystemSettingsState);
	const [draftAutoUpdate, setDraftAutoUpdate] = useState(autoUpdate);
	const [savedSettings, setSavedSettings] = useState<CcqSystemSettings>({autoUpdate, backupEncryption: false, backupPassword: ''});
	const [discardConfirm, setDiscardConfirm] = useState(false);
	const [importResult, setImportResult] = useState<{readonly outcome: ConfigTransferApplyOutcome; readonly cursor: number} | null>(null);
	const importResultEntries = useMemo(
		() => (importResult ? systemSettingsImportResultEntries(importResult.outcome) : []),
		[importResult?.outcome]
	);
	const loadPreferences = useCallback(() => {
		const settings = settingsStore.load();
		if (settings.status === 'invalid') {
			dispatch({type: 'show-error', message: settings.error});
			return;
		}
		setSavedSettings(settings.value);
		setDraftAutoUpdate(settings.value.autoUpdate);
		dispatch({type: 'load-backup-preferences', encryption: settings.value.backupEncryption, password: settings.value.backupPassword});
	}, [settingsStore]);
	useEffect(() => loadPreferences(), [loadPreferences]);
	const [progress, setProgress] = useState<string | undefined>(undefined);
	const cancelledRef = useRef(false);
	const importingRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const toastedRef = useRef<unknown>(null);

	const subMode = discardConfirm ? 'unsaved-confirm' : importResult ? 'import-result' : systemSettingsSubMode(state);
	useEffect(() => {
		if (active) onSubModeChange?.(subMode);
	}, [active, onSubModeChange, subMode]);

	const cancelBusy = useCallback(() => {
		cancelledRef.current = true;
		// 让 service 在下一个 mutating 步骤前停下：取消不能只隐藏进度而继续写盘。
		abortRef.current?.abort();
		dispatch({type: 'cancel-busy'});
		if (!importingRef.current) toast.info('已取消配置迁移操作');
	}, []);

	const runBusy = useCallback(
		(busy: SystemSettingsBusyState) => {
			cancelledRef.current = false;
			importingRef.current = busy.operation === 'apply-import';
			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;
			setProgress(undefined);
			void executeSystemSettingsOperation(
				busy,
				service,
				message => {
					if (!cancelledRef.current) setProgress(message);
				},
				action => {
					if (controller.signal.aborted) {
						// Import cancellation still carries external landing facts. Never discard this report.
						if (busy.operation === 'apply-import' && action.type === 'import-applied') {
							toast.warning(
								action.outcome.packages ? piPackageOutcomeMessage(action.outcome.packages) : '已取消配置迁移操作'
							);
						}
					} else if (abortRef.current === controller && !cancelledRef.current) dispatch(action);
				},
				controller.signal
			);
		},
		[service]
	);

	// 唯一执行入口：reducer 进入 busy 后由 effect 启动，避免 picker 异步回调持有过期 state。
	useEffect(() => {
		if (state.mode === 'busy') runBusy(state);
	}, [state, runBusy]);

	const busyTitle = state.mode === 'busy' ? systemSettingsBusyTitle(state.operation) : null;
	const busyMessage = state.mode === 'busy' ? progress : undefined;
	useEffect(() => {
		if (busyTitle === null) {
			onBusyStateChange?.(null);
			return;
		}

		onBusyStateChange?.({title: busyTitle, ...(busyMessage === undefined ? {} : {message: busyMessage}), onCancel: cancelBusy});
	}, [busyTitle, busyMessage, cancelBusy, onBusyStateChange]);
	useEffect(() => () => onBusyStateChange?.(null), [onBusyStateChange]);

	// 操作结果只提示一次：导出用 toast，导入打开结果明细弹窗。
	useEffect(() => {
		const lastResult = state.mode === 'page' ? state.lastResult : null;
		if (!lastResult || toastedRef.current === lastResult) {
			return;
		}

		toastedRef.current = lastResult;
		if (
			lastResult.kind === 'import' &&
			lastResult.outcome.completed.some(item => item.tool === 'ccq' && item.category === 'system-settings')
		) {
			onSettingsImported?.();
			loadPreferences();
		}
		if (
			lastResult.kind === 'import' &&
			[...lastResult.outcome.completed, ...lastResult.outcome.failed].some(item => item.category === 'skills')
		) {
			onSkillsImported?.();
		}
		if (lastResult.kind === 'export') {
			toast.success('配置导出完成');
			return;
		}

		setImportResult({outcome: lastResult.outcome, cursor: 0});
	}, [state, onSettingsImported, onSkillsImported, loadPreferences]);

	const lastPageFeedback = useRef<string | null>(null);
	useEffect(() => {
		if (!active) return;
		if (state.mode !== 'page') {
			lastPageFeedback.current = null;
			return;
		}
		const message = state.error ?? state.notice;
		if (message && message !== lastPageFeedback.current) {
			if (state.error) toast.error(message);
			else toast.warning(message);
		}
		lastPageFeedback.current = message;
	}, [active, state]);

	const savePreferences = useCallback((): boolean => {
		if (state.mode !== 'page' || state.exportModal || state.importModal) return false;
		const next = {autoUpdate: draftAutoUpdate, backupEncryption: state.encryption, backupPassword: state.password};
		const written = settingsStore.save(next);
		if (!written.ok) {
			toast.error(written.error);
			return false;
		}
		setSavedSettings(next);
		onAutoUpdateChange?.(next.autoUpdate);
		toast.success('系统设置已保存');
		return true;
	}, [draftAutoUpdate, onAutoUpdateChange, settingsStore, state]);

	// Ctrl+O：先采集内容摘要，再打开导出明细弹窗；勾选与确认都在弹窗内完成。
	const requestExport = useCallback((): void => {
		dispatch({type: 'request-export'});
	}, []);

	// 导出弹窗 Enter：校验本地选择；通过后才调起系统另存为。
	const confirmExport = useCallback(async (): Promise<void> => {
		if (state.mode !== 'page' || state.exportModal === null) {
			return;
		}

		const validation = systemSettingsExportValidation(state.exportModal, state.encryption, state.password);
		if (!validation.ok) {
			dispatch({type: 'export-modal-error', message: validation.error});
			return;
		}

		const outcome = await service.pickExportPath();
		if (outcome.kind === 'selected') {
			dispatch({type: 'export-path-picked', path: outcome.path});
			return;
		}

		if (outcome.kind === 'unavailable') {
			toast.warning(`${outcome.reason}，请手动输入路径`);
			dispatch({type: 'open-path-input', kind: 'export', value: defaultManualExportPath()});
		}
		// cancelled：留在弹窗，可重试。
	}, [service, state]);

	// Ctrl+I：先系统打开文件对话框；取消不报错。
	const requestImport = useCallback(async (): Promise<void> => {
		if (state.mode !== 'page' || state.exportModal !== null || state.importModal !== null) {
			return;
		}

		const outcome = await service.pickImportPath();
		if (outcome.kind === 'selected') {
			dispatch({type: 'import-picked', path: outcome.path, savedPassword: savedSettings.backupPassword});
			return;
		}

		if (outcome.kind === 'unavailable') {
			toast.warning(`${outcome.reason}，请手动输入路径`);
			dispatch({type: 'open-path-input', kind: 'import', value: ''});
		}
		// cancelled：静默返回本页，不报失败。
	}, [state, service, savedSettings.backupPassword]);

	// 手动路径通过校验后进入与对话框 selected 完全相同的 picked 流程。
	const submitPathInput = useCallback(
		(value: string): void => {
			if (state.mode !== 'page' || state.pathInput === null) {
				return;
			}

			const resolved = service.resolveManualPath(state.pathInput.kind, value);
			if (!resolved.ok) {
				dispatch({type: 'path-input-error', message: resolved.error});
			} else if (state.pathInput.kind === 'export') {
				dispatch({type: 'export-path-picked', path: resolved.path});
			} else {
				dispatch({type: 'import-picked', path: resolved.path, savedPassword: savedSettings.backupPassword});
			}
		},
		[state, service, savedSettings.backupPassword]
	);

	const pageState = state.mode === 'page' ? state : state.restore;
	const dirty =
		draftAutoUpdate !== savedSettings.autoUpdate ||
		pageState.encryption !== savedSettings.backupEncryption ||
		pageState.password !== savedSettings.backupPassword;

	useKeyboard(keyEvent => {
		if (!active) {
			return;
		}

		// UnsavedChangesModal 独占输入。
		if (discardConfirm) return;

		if (importResult) {
			keyEvent.preventDefault?.();
			const key = keyEvent.name.toLowerCase();
			if (key === 'enter' || key === 'return' || key === 'escape') setImportResult(null);
			else if (key === 'up' || key === 'down') {
				const delta = key === 'up' ? -1 : 1;
				const last = Math.max(0, importResultEntries.length - 1);
				setImportResult({...importResult, cursor: Math.min(last, Math.max(0, importResult.cursor + delta))});
			}
			return;
		}

		const intent = mapSystemSettingsKey(state, keyEvent);
		if (intent.kind === 'exit') {
			keyEvent.preventDefault?.();
			if (dirty) {
				setDiscardConfirm(true);
				return;
			}
			onExitToNav();
			return;
		}

		if (intent.kind === 'save') {
			keyEvent.preventDefault?.();
			savePreferences();
			return;
		}

		if (intent.kind === 'toggle-auto-update') {
			keyEvent.preventDefault?.();
			setDraftAutoUpdate(value => !value);
			return;
		}

		if (intent.kind === 'clear-saved-password') {
			keyEvent.preventDefault?.();
			dispatch({type: 'password-input', value: ''});
			toast.info('已清除密码草稿；按 Ctrl+S 保存');
			return;
		}

		if (intent.kind === 'open-export') {
			keyEvent.preventDefault?.();
			requestExport();
			return;
		}

		if (intent.kind === 'confirm-export') {
			keyEvent.preventDefault?.();
			void confirmExport();
			return;
		}

		if (intent.kind === 'pick-import') {
			keyEvent.preventDefault?.();
			void requestImport();
			return;
		}

		if (intent.kind === 'action') {
			keyEvent.preventDefault?.();
			dispatch(intent.action);
		}
	});

	const modalActive =
		state.mode === 'page' &&
		(state.exportModal !== null || state.importModal !== null || state.pathInput !== null || discardConfirm || importResult !== null);
	const pageActive = active && state.mode === 'page' && !modalActive;
	return (
		<box flexDirection="column" flexGrow={1} minHeight={0}>
			<SystemSettingsPageView
				state={pageState}
				active={pageActive}
				autoUpdate={draftAutoUpdate}
				autoUpdateError={autoUpdateError}
				onAutoUpdateChange={setDraftAutoUpdate}
				onEncryptionChange={value => dispatch({type: 'set-encryption', value})}
				onPasswordChange={value => dispatch({type: 'password-input', value})}
			/>
			{state.mode === 'page' && state.exportModal ? (
				<SystemSettingsExportModal active={state.pathInput === null} modal={state.exportModal} encryption={state.encryption} />
			) : null}
			{state.mode === 'page' && state.pathInput ? (
				<SystemSettingsPathInputModal
					active
					pathInput={state.pathInput}
					onChange={value => dispatch({type: 'path-input-change', value})}
					onSubmit={submitPathInput}
				/>
			) : null}
			{state.mode === 'page' && state.importModal ? (
				<SystemSettingsImportModal active modal={state.importModal} dispatch={action => dispatch(action as SystemSettingsAction)} />
			) : null}
			{state.mode === 'page' && importResult ? (
				<SystemSettingsImportResultModal
					active
					outcome={importResult.outcome}
					entries={importResultEntries}
					cursor={importResult.cursor}
				/>
			) : null}
			{active && discardConfirm ? (
				<UnsavedChangesModal
					message="自动更新、加密选项或密码有未保存的修改，是否保存后返回？"
					onSave={() => {
						setDiscardConfirm(false);
						if (savePreferences()) onExitToNav();
					}}
					onDiscard={() => {
						setDiscardConfirm(false);
						setDraftAutoUpdate(savedSettings.autoUpdate);
						dispatch({
							type: 'load-backup-preferences',
							encryption: savedSettings.backupEncryption,
							password: savedSettings.backupPassword
						});
						onExitToNav();
					}}
					onCancel={() => setDiscardConfirm(false)}
				/>
			) : null}
		</box>
	);
}
