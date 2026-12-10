import {useKeyboard} from '@opentui/react';
import {ErrorPanel, ListEmptyState, Modal, ScrollList, StatusDot, ViewHeader, type ScrollListItem} from '../../components/index.js';
import {colors} from '../../theme/index.js';
import type {ProviderHomeRow} from './provider-view-adapter.js';

const HOME_MODAL_WIDTH = 56;

export type ProviderHomeViewProps = {
	readonly rows: readonly ProviderHomeRow[];
	readonly selectedIndex: number;
	readonly active: boolean;
	readonly isCodex: boolean;
	readonly isPi: boolean;
	readonly addEnabled?: boolean;
	readonly migrationFailures: readonly {readonly key: string; readonly reason?: string}[];
	readonly loadFailures: readonly {readonly key: string; readonly reason: string}[];
	readonly currentKey?: string;
	readonly currentIsActive: boolean;
	readonly switchEnabled: boolean;
	readonly confirmingDelete: boolean;
	readonly onMove: (delta: number) => void;
	readonly onSwitch: () => void;
	readonly onAdd: () => void;
	readonly onEdit: () => void;
	readonly onDelete: () => void;
	readonly onExit: () => void;
	readonly onExitToHeader?: () => void;
	readonly onCancelDelete: () => void;
	readonly onConfirmDelete: () => void;
};

export function ProviderHomeView({
	rows,
	selectedIndex,
	active,
	isCodex,
	isPi,
	addEnabled = true,
	migrationFailures,
	loadFailures,
	currentKey,
	currentIsActive,
	switchEnabled,
	confirmingDelete,
	onMove,
	onSwitch,
	onAdd,
	onEdit,
	onDelete,
	onExit,
	onExitToHeader,
	onCancelDelete,
	onConfirmDelete
}: ProviderHomeViewProps) {
	const items: ScrollListItem[] = rows.map(row => ({
		key: row.key,
		title: row.title ?? row.key,
		// Pi 供应商列表卡片不展示状态圆点；Claude/Codex 保留活跃标记。
		leading: isPi ? undefined : row.isActive ? <StatusDot kind="latest" /> : <text fg={colors.muted}>●</text>,
		body: (
			<text fg={colors.muted} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
				{row.summary}
			</text>
		)
	}));

	return (
		<box flexDirection="column" flexGrow={1}>
			<ViewHeader title="供应商管理" subtitle="管理供应商与官方账号；登录/退出由 Agent 原生命令管理" />
			{migrationFailures.length > 0 ? (
				<box marginBottom={1}>
					<ErrorPanel
						message={`${migrationFailures.length} 个供应商迁移失败，可恢复（旧文件已保留）：${migrationFailures.map(failure => failure.key).join('、')}`}
					/>
				</box>
			) : null}
			{loadFailures.length > 0 ? (
				<box marginBottom={1}>
					<ErrorPanel
						message={`${loadFailures.length} 个供应商配置无法读取，已跳过：${loadFailures.map(failure => `${failure.key}（${failure.reason}）`).join('、')}`}
					/>
				</box>
			) : null}
			{rows.length === 0 ? (
				<ListEmptyState
					message="暂无供应商配置"
					hint={
						addEnabled
							? {
									label: isPi
										? '添加第一个自定义供应商；订阅供应商请在 Pi 中使用 /login'
										: isCodex
											? '添加第一个供应商（可在表单内选择类型；官方账号请运行 codex login）'
											: '添加第一个供应商（可在表单内选择类型，含自定义）',
									enabled: true
								}
							: undefined
					}
				/>
			) : (
				<ScrollList items={items} cursor={selectedIndex} active={active && !confirmingDelete} />
			)}
			{confirmingDelete && currentKey ? (
				<Modal
					active
					title={currentIsActive ? '禁止删除活跃供应商' : '确认删除供应商'}
					hint="Enter 确认  Esc 取消"
					tone="danger"
					width={HOME_MODAL_WIDTH}
				>
					<text fg={colors.text} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
						{currentIsActive
							? isPi
								? `${currentKey} 是当前默认 Pi Provider，删除前请先在 Pi 配置页修改 defaultProvider。`
								: `${currentKey} 是当前活跃供应商，删除前请先切换到其他供应商。`
							: `即将删除供应商 ${currentKey}，此操作不可撤销。`}
					</text>
				</Modal>
			) : null}
			<ProviderListInput
				active={active && !confirmingDelete}
				hasCurrent={currentKey !== undefined}
				switchEnabled={switchEnabled}
				atTop={selectedIndex === 0}
				onMove={onMove}
				onSwitch={onSwitch}
				onAdd={onAdd}
				onEdit={onEdit}
				onDelete={onDelete}
				onExit={onExit}
				onExitToHeader={onExitToHeader}
			/>
			<ProviderDeleteInput active={active && confirmingDelete} onCancel={onCancelDelete} onConfirm={onConfirmDelete} />
		</box>
	);
}

function ProviderListInput({
	active,
	hasCurrent,
	switchEnabled,
	atTop,
	onMove,
	onSwitch,
	onAdd,
	onEdit,
	onDelete,
	onExit,
	onExitToHeader
}: {
	readonly active: boolean;
	readonly hasCurrent: boolean;
	readonly switchEnabled: boolean;
	readonly atTop: boolean;
	readonly onMove: (delta: number) => void;
	readonly onSwitch: () => void;
	readonly onAdd: () => void;
	readonly onEdit: () => void;
	readonly onDelete: () => void;
	readonly onExit: () => void;
	readonly onExitToHeader?: () => void;
}) {
	useKeyboard(keyEvent => {
		if (!active) return;
		switch (keyEvent.name.toLowerCase()) {
			case 'up':
			case 'arrowup':
				if (atTop && onExitToHeader) onExitToHeader();
				else onMove(-1);
				break;
			case 'down':
			case 'arrowdown':
				onMove(1);
				break;
			case 'escape':
			case 'left':
			case 'arrowleft':
				onExit();
				break;
			case 'enter':
			case 'return':
				if (hasCurrent && switchEnabled) onSwitch();
				break;
			case 'a':
				onAdd();
				break;
			case 'e':
				if (hasCurrent) onEdit();
				break;
			case 'd':
				if (hasCurrent) onDelete();
				break;
		}
	});
	return null;
}

function ProviderDeleteInput({
	active,
	onCancel,
	onConfirm
}: {
	readonly active: boolean;
	readonly onCancel: () => void;
	readonly onConfirm: () => void;
}) {
	useKeyboard(keyEvent => {
		if (!active) return;
		const name = keyEvent.name.toLowerCase();
		if (name === 'escape') onCancel();
		if (name === 'enter' || name === 'return') onConfirm();
	});
	return null;
}
