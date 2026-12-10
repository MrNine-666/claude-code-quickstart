import React, {useEffect, useMemo, useState} from 'react';
import type {SyntaxStyle} from '@opentui/core';
import {useKeyboard} from '@opentui/react';
import {Modal, ScrollList, SingleLineInput, toast, ViewHeader, type ManagedDocumentAdapter} from '../../components/index.js';
import {ManagedDocumentView} from '../../components/managed-document/ManagedDocumentView.js';
import {PROMPTS_COMMANDS, promptsBindings, VIEW_COMMON_COMMANDS, viewCommonBindings} from '../../config/keybindings.js';
import {
	agyRulePath,
	createAgyModuleRuleId,
	deleteAgyRule,
	listAgyRules,
	openAgyRuleFile,
	readAgyRule,
	saveAgyRule,
	type AgyRuleFile
} from '../../services/prompts-service.js';
import {colors} from '../../theme/index.js';
import {matchesKeyBinding} from '../../utils/keyboard.js';

const MODULE_TEMPLATE = '---\ntrigger: always_on\n---\n\n';
const SHARED = 'Antigravity App/CLI 共用';

function adapterFor(id: string): ManagedDocumentAdapter {
	const path = agyRulePath(id);
	const read = (): string => {
		const result = readAgyRule(id);
		return result.ok ? result.data : '';
	};
	return {
		key: id,
		title: '全局规则管理',
		subtitle: `${path} · ${SHARED}`,
		emptyMessage: '规则文件尚未创建',
		emptyHintLabel: `新建 ${path}`,
		editorTitle: '',
		previewFiletype: 'markdown',
		editorFiletype: 'markdown',
		saveSuccessMessage: `已保存 ${path}`,
		openSuccessMessage: `已在外部应用中打开 ${path}`,
		load: () => {
			const content = read();
			return {content, hasContent: content.trim().length > 0, previewContent: content};
		},
		createInitial: () => read() || (id.startsWith('config/rules/') ? MODULE_TEMPLATE : ''),
		openExternal: () => openAgyRuleFile(id),
		save: content => {
			const result = saveAgyRule(id, content);
			return result.ok ? {ok: true} : {ok: false, error: result.error};
		}
	};
}

function describe(file: AgyRuleFile): {readonly text: string; readonly color: string} {
	if (file.state === 'unsafe') return {text: '链接或非普通文件，不可操作', color: colors.danger};
	if (file.state === 'missing') return {text: '未创建', color: colors.muted};
	if (file.issue) return {text: `${file.issue}；原生将忽略此规则`, color: colors.warning};
	if (file.trigger === 'manual') return {text: 'manual：CLI 不支持 @ 提及，仅 App 可手动引用', color: colors.warning};
	return {text: file.kind === 'module' ? `trigger: ${file.trigger}` : '常驻规则', color: colors.muted};
}

export type AgyRulesViewProps = {
	readonly active: boolean;
	readonly onSubModeChange?: (subMode: string) => void;
	readonly onExitToNav: () => void;
	readonly onExitToHeader?: () => void;
	readonly syntaxStyle?: SyntaxStyle | null;
};

/** Antigravity 共享全局规则：文件列表选择单个原生文件，复用受管文档编辑器。 */
export function AgyRulesView({active, onSubModeChange, onExitToNav, onExitToHeader, syntaxStyle}: AgyRulesViewProps) {
	const [listing, setListing] = useState(listAgyRules);
	const [cursor, setCursor] = useState(0);
	const [mode, setMode] = useState<'list' | 'document' | 'name' | 'delete'>('list');
	const [openId, setOpenId] = useState<string | null>(null);
	const [name, setName] = useState('');
	const files = listing.files;
	const current = files[Math.min(cursor, files.length - 1)];
	const adapter = useMemo(() => (openId ? adapterFor(openId) : null), [openId]);

	useEffect(() => {
		if (active && mode !== 'document') onSubModeChange?.(`agy-${mode}`);
	}, [active, mode, onSubModeChange]);

	const refresh = (selectId?: string): void => {
		const next = listAgyRules();
		setListing(next);
		const index = selectId ? next.files.findIndex(file => file.id === selectId) : -1;
		if (index >= 0) setCursor(index);
		else setCursor(value => Math.min(value, next.files.length - 1));
	};
	const open = (id: string): void => {
		setOpenId(id);
		setMode('document');
	};

	useKeyboard(event => {
		if (!active || mode === 'document') return;
		const is = (command: string) =>
			[...promptsBindings, ...viewCommonBindings].some(
				binding => binding.cmd === command && typeof binding.key === 'string' && matchesKeyBinding(event, binding.key)
			);
		if (mode === 'name') {
			if (is(PROMPTS_COMMANDS.EDITOR_CANCEL)) setMode('list');
			return;
		}
		if (mode === 'delete') {
			if (is(PROMPTS_COMMANDS.EDITOR_CANCEL)) setMode('list');
			if (is(PROMPTS_COMMANDS.SELECT) && current) {
				const result = deleteAgyRule(current.id);
				if (result.ok) toast.success(`已删除 ${agyRulePath(current.id)}`);
				else toast.error(result.error);
				setMode('list');
				refresh();
			}
			return;
		}
		if (is(VIEW_COMMON_COMMANDS.EXIT_TO_NAV) || is(VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT)) onExitToNav();
		else if (is(PROMPTS_COMMANDS.LIST_UP)) {
			if (cursor === 0) onExitToHeader?.();
			else setCursor(cursor - 1);
		} else if (is(PROMPTS_COMMANDS.LIST_DOWN)) setCursor(Math.min(cursor + 1, files.length - 1));
		else if (is(PROMPTS_COMMANDS.ADD)) {
			setName('');
			setMode('name');
		} else if (current?.state === 'unsafe' && (is(PROMPTS_COMMANDS.SELECT) || is(PROMPTS_COMMANDS.DELETE)))
			toast.error('规则路径是链接或非普通文件，已拒绝操作');
		else if (is(PROMPTS_COMMANDS.SELECT) && current) open(current.id);
		else if (is(PROMPTS_COMMANDS.DELETE) && current?.state === 'file') setMode('delete');
	});

	if (mode === 'document' && adapter) {
		return (
			<ManagedDocumentView
				adapter={adapter}
				active={active}
				confirmUnsaved
				onSubModeChange={onSubModeChange}
				syntaxStyle={syntaxStyle}
				onExitToNav={() => {
					setMode('list');
					refresh(openId ?? undefined);
				}}
			/>
		);
	}

	return (
		<box flexDirection="column" flexGrow={1}>
			<ViewHeader title="全局规则管理" subtitle={`~/.gemini · ${SHARED}`} />
			{listing.warning ? <text fg={colors.warning}>{listing.warning}</text> : null}
			<ScrollList
				active={active && mode === 'list'}
				cursor={cursor}
				items={files.map(file => {
					const detail = describe(file);
					return {key: file.id, title: file.id, body: <text fg={detail.color}>{detail.text}</text>};
				})}
			/>
			{mode === 'name' ? (
				<Modal active title="新建模块规则" width={60}>
					<SingleLineInput
						label="文件名"
						value={name}
						focused={active}
						placeholder="frontend → config/rules/frontend.md"
						onChange={setName}
						onSubmit={value => {
							const id = createAgyModuleRuleId(value);
							if (!id.ok) {
								toast.error(id.error);
								return;
							}
							refresh();
							open(id.data);
						}}
					/>
				</Modal>
			) : null}
			{mode === 'delete' && current ? (
				<Modal active title="删除规则文件" tone="danger" width={64}>
					<text fg={colors.danger}>{`删除 ${agyRulePath(current.id)}？`}</text>
					<text fg={colors.warning}>Antigravity App 与 CLI 共用此文件；只删除该文件，不删除目录。</text>
				</Modal>
			) : null}
		</box>
	);
}
