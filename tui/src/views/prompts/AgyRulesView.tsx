import React, {useEffect, useMemo, useState} from 'react';
import type {SyntaxStyle} from '@opentui/core';
import {useKeyboard} from '@opentui/react';
import {Modal, ScrollList, SingleLineInput, toast, ViewHeader, type ManagedDocumentAdapter} from '../../components/index.js';
import {ManagedDocumentView} from '../../components/managed-document/ManagedDocumentView.js';
import {PROMPTS_COMMANDS, promptsBindings, VIEW_COMMON_COMMANDS, viewCommonBindings} from '../../config/keybindings.js';
import {
	agyModuleRuleId,
	agyRulePath,
	createAgyRule,
	listAgyRules,
	openAgyRuleFile,
	readAgyRule,
	type AgyRuleFile
} from '../../services/prompts-service.js';
import {colors} from '../../theme/index.js';
import {matchesKeyBinding} from '../../utils/keyboard.js';

const SHARED = 'Antigravity App/CLI 共用';

// 与其他三侧一致：只预览 + O 外部打开 + 空文件 a 新增（创建后外部打开）；多文件时先在列表中选择。
async function createAndOpen(
	id: string
): Promise<{readonly ok: true; readonly created: boolean} | {readonly ok: false; readonly error: string}> {
	const created = createAgyRule(id);
	if (!created.ok) return created;
	const opened = await openAgyRuleFile(id);
	return opened.ok ? created : opened;
}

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
		saveSuccessMessage: '',
		openSuccessMessage: `已在外部应用中打开 ${path}`,
		load: () => {
			const content = read();
			return {content, hasContent: content.trim().length > 0, previewContent: content};
		},
		createInitial: read,
		openExternal: () => openAgyRuleFile(id),
		create: () => createAndOpen(id),
		createSuccessMessage: `已新建 ${path}，并在外部应用中打开`,
		save: () => ({ok: false, error: '全局规则仅预览'})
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

/** Antigravity 共享全局规则：文件列表选择单个原生文件，复用受管文档预览。 */
export function AgyRulesView({active, onSubModeChange, onExitToNav, onExitToHeader, syntaxStyle}: AgyRulesViewProps) {
	const [listing, setListing] = useState(listAgyRules);
	const [cursor, setCursor] = useState(0);
	const [openId, setOpenId] = useState<string | null>(null);
	const [naming, setNaming] = useState(false);
	const [name, setName] = useState('');
	const files = listing.files;
	const current = files[Math.min(cursor, files.length - 1)];
	const adapter = useMemo(() => (openId ? adapterFor(openId) : null), [openId]);

	useEffect(() => {
		if (active && !openId) onSubModeChange?.(naming ? 'agy-name' : 'agy-list');
	}, [active, openId, naming, onSubModeChange]);

	const refresh = (selectId?: string): void => {
		const next = listAgyRules();
		setListing(next);
		const index = selectId ? next.files.findIndex(file => file.id === selectId) : -1;
		if (index >= 0) setCursor(index);
	};
	const createModule = (value: string): void => {
		const id = agyModuleRuleId(value);
		if (!id.ok) {
			toast.error(id.error);
			return;
		}
		setNaming(false);
		void createAndOpen(id.data)
			.then(result => {
				refresh(id.data);
				if (result.ok) toast.success(`已新建 ${agyRulePath(id.data)}，并在外部应用中打开`);
				else toast.error(result.error);
			})
			.catch(error => toast.error(error instanceof Error ? error.message : String(error)));
	};

	useKeyboard(event => {
		if (!active || openId) return;
		const is = (command: string) =>
			[...promptsBindings, ...viewCommonBindings].some(
				binding => binding.cmd === command && typeof binding.key === 'string' && matchesKeyBinding(event, binding.key)
			);
		if (naming) {
			if (is(VIEW_COMMON_COMMANDS.EXIT_TO_NAV)) setNaming(false);
			return;
		}
		if (is(VIEW_COMMON_COMMANDS.EXIT_TO_NAV) || is(VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT)) onExitToNav();
		else if (is(PROMPTS_COMMANDS.ADD)) {
			setName('');
			setNaming(true);
		} else if (is(PROMPTS_COMMANDS.LIST_UP)) {
			if (cursor === 0) onExitToHeader?.();
			else setCursor(cursor - 1);
		} else if (is(PROMPTS_COMMANDS.LIST_DOWN)) setCursor(Math.min(cursor + 1, files.length - 1));
		else if (is(PROMPTS_COMMANDS.SELECT) && current) {
			if (current.state === 'unsafe') toast.error('规则路径是链接或非普通文件，已拒绝操作');
			else setOpenId(current.id);
		}
	});

	if (adapter) {
		return (
			<ManagedDocumentView
				adapter={adapter}
				active={active}
				editingEnabled={false}
				onSubModeChange={mode => onSubModeChange?.(`agy-doc-${mode}`)}
				syntaxStyle={syntaxStyle}
				onExitToNav={() => {
					setOpenId(null);
					refresh();
				}}
			/>
		);
	}

	return (
		<box flexDirection="column" flexGrow={1}>
			<ViewHeader title="全局规则管理" subtitle={`~/.gemini · ${SHARED}`} />
			{listing.warning ? <text fg={colors.warning}>{listing.warning}</text> : null}
			<ScrollList
				active={active && !naming}
				cursor={cursor}
				items={files.map(file => {
					const detail = describe(file);
					return {key: file.id, title: file.id, body: <text fg={detail.color}>{detail.text}</text>};
				})}
			/>
			{naming ? (
				<Modal active title="新增模块规则" width={60}>
					<SingleLineInput
						label="文件名"
						value={name}
						focused={active}
						placeholder="frontend → config/rules/frontend.md"
						onChange={setName}
						onSubmit={createModule}
					/>
				</Modal>
			) : null}
		</box>
	);
}
