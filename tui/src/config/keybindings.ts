import type {Binding} from '@opentui/keymap';
import {commandBindings} from '@opentui/keymap/extras';
import {appShortcutKey, editingShortcutKey} from '../utils/keyboard.js';

// ============================================================
// Phase 1B.2：声明式键绑定配置
// ============================================================
// 本文件定义 ccq 管理控制台的全局与视图级键绑定，供 keymap 注册。
// 结构：全局导航 commands + 6 个视图模块的 commands。
// commandBindings 接受 Record<command, key> 映射。

// ------------------------------------------------------------
// 全局导航 commands（nav 焦点时生效）
// ------------------------------------------------------------
export const NAV_COMMANDS = {
	NAV_UP: 'nav:up',
	NAV_DOWN: 'nav:down',
	NAV_ENTER: 'nav:enter',
	NAV_RIGHT: 'nav:right',
	QUIT: 'app:quit'
} as const;

export const navBindings: Binding[] = commandBindings({
	[NAV_COMMANDS.NAV_UP]: 'up',
	[NAV_COMMANDS.NAV_DOWN]: 'down',
	[NAV_COMMANDS.NAV_ENTER]: 'enter',
	[NAV_COMMANDS.NAV_RIGHT]: 'right',
	[NAV_COMMANDS.QUIT]: 'q'
});

// ------------------------------------------------------------
// Header commands（header 焦点时生效）
// ------------------------------------------------------------
export const HEADER_COMMANDS = {
	AGENT_PREV: 'header:agent-prev',
	AGENT_NEXT: 'header:agent-next',
	RETURN_TO_VIEW: 'header:return-to-view',
	RETURN_TO_VIEW_ESC: 'header:return-to-view-esc'
} as const;

export const headerBindings: Binding[] = commandBindings({
	[HEADER_COMMANDS.AGENT_PREV]: 'left',
	[HEADER_COMMANDS.AGENT_NEXT]: 'right',
	[HEADER_COMMANDS.RETURN_TO_VIEW]: 'down',
	[HEADER_COMMANDS.RETURN_TO_VIEW_ESC]: 'escape'
});

// ------------------------------------------------------------
// 视图通用 commands（所有视图共享）
// ------------------------------------------------------------
export const UNSAVED_COMMANDS = {UP: 'unsaved:up', DOWN: 'unsaved:down', CONFIRM: 'unsaved:confirm', CANCEL: 'unsaved:cancel'} as const;
export const unsavedBindings: Binding[] = commandBindings({
	[UNSAVED_COMMANDS.UP]: 'up',
	[UNSAVED_COMMANDS.DOWN]: 'down',
	[UNSAVED_COMMANDS.CONFIRM]: 'enter',
	[UNSAVED_COMMANDS.CANCEL]: 'escape'
});

export const VIEW_COMMON_COMMANDS = {
	EXIT_TO_NAV: 'view:exit-to-nav',
	EXIT_TO_NAV_LEFT: 'view:exit-to-nav-left'
} as const;

export const viewCommonBindings: Binding[] = commandBindings({
	[VIEW_COMMON_COMMANDS.EXIT_TO_NAV]: 'escape',
	[VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT]: 'left'
});

// ------------------------------------------------------------
// 供应商视图 commands
// ------------------------------------------------------------
export const PROVIDER_COMMANDS = {
	LIST_UP: 'provider:list-up',
	LIST_DOWN: 'provider:list-down',
	TOGGLE_ACTIVE: 'provider:toggle-active',
	ADD: 'provider:add',
	EDIT: 'provider:edit',
	DELETE: 'provider:delete',
	// form 子模式
	FORM_UP: 'provider:form-up',
	FORM_DOWN: 'provider:form-down',
	FORM_SAVE: 'provider:form-save',
	FORM_CANCEL: 'provider:form-cancel',
	FORM_DISCOVER: 'provider:form-discover',
	FORM_CONFIRM: 'provider:form-confirm',
	FORM_SOURCE_VIEW: 'provider:form-source-view',
	FORM_OPTION_PREV: 'provider:form-option-prev',
	FORM_OPTION_NEXT: 'provider:form-option-next',
	FORM_MULTI_SELECT_TOGGLE: 'provider:form-multi-select-toggle'
} as const;

export const providerBindings: Binding[] = commandBindings({
	[PROVIDER_COMMANDS.LIST_UP]: 'up',
	[PROVIDER_COMMANDS.LIST_DOWN]: 'down',
	[PROVIDER_COMMANDS.TOGGLE_ACTIVE]: 'enter',
	[PROVIDER_COMMANDS.ADD]: 'a',
	[PROVIDER_COMMANDS.EDIT]: 'e',
	[PROVIDER_COMMANDS.DELETE]: 'd',
	// form 子模式（与 list 模式复用按键，靠 layer active 控制生效时机）
	[PROVIDER_COMMANDS.FORM_UP]: 'up',
	[PROVIDER_COMMANDS.FORM_DOWN]: 'down',
	[PROVIDER_COMMANDS.FORM_SAVE]: editingShortcutKey('s'),
	[PROVIDER_COMMANDS.FORM_CANCEL]: 'escape',
	[PROVIDER_COMMANDS.FORM_DISCOVER]: appShortcutKey('d'),
	[PROVIDER_COMMANDS.FORM_CONFIRM]: 'enter',
	[PROVIDER_COMMANDS.FORM_SOURCE_VIEW]: 'tab',
	[PROVIDER_COMMANDS.FORM_OPTION_PREV]: 'left',
	[PROVIDER_COMMANDS.FORM_OPTION_NEXT]: 'right',
	[PROVIDER_COMMANDS.FORM_MULTI_SELECT_TOGGLE]: 'space'
});

// ------------------------------------------------------------
// MCP 视图 commands
// ------------------------------------------------------------
export const MCP_COMMANDS = {
	LIST_UP: 'mcp:list-up',
	LIST_DOWN: 'mcp:list-down',
	LIST_LEFT: 'mcp:list-left',
	LIST_RIGHT: 'mcp:list-right',
	// enter：打开开关目标 Modal（管理开关），取代原「切换状态」单侧语义
	MANAGE_TOGGLE: 'mcp:manage-toggle',
	ADD: 'mcp:add',
	EDIT: 'mcp:edit',
	// d：全量删除（两侧 runtime + 共享定义），取代原「删除单 server」
	DELETE: 'mcp:delete',
	// 开关目标 Modal：空格切换草稿开/关，Enter 统一应用差异，Esc 取消
	TOGGLE_TARGET_TOGGLE: 'mcp:toggle-target-toggle',
	TOGGLE_TARGET_CONFIRM: 'mcp:toggle-target-confirm',
	TOGGLE_TARGET_CANCEL: 'mcp:toggle-target-cancel',
	// form 子模式
	FORM_SAVE: 'mcp:form-save',
	FORM_CANCEL: 'mcp:form-cancel'
} as const;

export const mcpBindings: Binding[] = commandBindings({
	[MCP_COMMANDS.LIST_UP]: 'up',
	[MCP_COMMANDS.LIST_DOWN]: 'down',
	[MCP_COMMANDS.LIST_LEFT]: 'left',
	[MCP_COMMANDS.LIST_RIGHT]: 'right',
	[MCP_COMMANDS.MANAGE_TOGGLE]: 'enter',
	[MCP_COMMANDS.ADD]: 'a',
	[MCP_COMMANDS.EDIT]: 'e',
	[MCP_COMMANDS.DELETE]: 'd',
	// 开关目标 Modal（与 list 复用按键，靠视图子模式控制生效时机）
	[MCP_COMMANDS.TOGGLE_TARGET_TOGGLE]: 'space',
	[MCP_COMMANDS.TOGGLE_TARGET_CONFIRM]: 'enter',
	[MCP_COMMANDS.TOGGLE_TARGET_CANCEL]: 'escape',
	// form 子模式（与 list 复用按键，靠视图焦点/子模式控制生效时机）
	[MCP_COMMANDS.FORM_SAVE]: editingShortcutKey('s'),
	[MCP_COMMANDS.FORM_CANCEL]: 'escape'
});

// ------------------------------------------------------------
// Skills 视图 commands
// ------------------------------------------------------------
export const SKILLS_COMMANDS = {
	LIST_UP: 'skills:list-up',
	LIST_DOWN: 'skills:list-down',
	TOGGLE_FOCUS: 'skills:toggle-focus',
	INSTALL: 'skills:install',
	// enter：列表行 → 管理安装 Modal（切 Claude Code symlink）；安装页 → 安装目标 Modal
	MANAGE_INSTALL: 'skills:manage-install',
	SELECT_TARGET: 'skills:select-target',
	SUBMIT_SEARCH: 'skills:submit-search',
	TOGGLE_RESULT: 'skills:toggle-result',
	TOGGLE_INSTALLED: 'skills:toggle-installed',
	SELECT_ALL: 'skills:select-all',
	TOGGLE_LAYOUT: 'skills:toggle-layout',
	TOGGLE_ALL_GROUPS: 'skills:toggle-all-groups',
	OPEN_SOURCE: 'skills:open-source',
	UPDATE_SELECTED: 'skills:update-selected',
	UNINSTALL: 'skills:uninstall',
	REFRESH: 'skills:refresh',
	// 安装目标 / 管理安装 Modal：空格切草稿（仅 Claude Code），Enter 应用，Esc 取消
	TARGET_TOGGLE: 'skills:target-toggle',
	TARGET_CONFIRM: 'skills:target-confirm',
	TARGET_CANCEL: 'skills:target-cancel'
} as const;

export const skillsBindings: Binding[] = commandBindings({
	[SKILLS_COMMANDS.LIST_UP]: 'up',
	[SKILLS_COMMANDS.LIST_DOWN]: 'down',
	[SKILLS_COMMANDS.TOGGLE_FOCUS]: 'tab',
	// 列表页：i 进安装页（footer 显示 I）；安装页 SELECT_ALL 仍用 a（不同子模式，靠视图分发隔离）
	[SKILLS_COMMANDS.INSTALL]: 'i',
	[SKILLS_COMMANDS.MANAGE_INSTALL]: 'enter',
	[SKILLS_COMMANDS.SELECT_TARGET]: 'enter',
	[SKILLS_COMMANDS.SUBMIT_SEARCH]: 'enter',
	[SKILLS_COMMANDS.TOGGLE_RESULT]: 'space',
	[SKILLS_COMMANDS.TOGGLE_INSTALLED]: 'space',
	[SKILLS_COMMANDS.SELECT_ALL]: 'a',
	[SKILLS_COMMANDS.TOGGLE_LAYOUT]: 'v',
	[SKILLS_COMMANDS.TOGGLE_ALL_GROUPS]: 'e',
	[SKILLS_COMMANDS.OPEN_SOURCE]: 'o',
	[SKILLS_COMMANDS.UPDATE_SELECTED]: 'u',
	[SKILLS_COMMANDS.UNINSTALL]: 'd',
	[SKILLS_COMMANDS.REFRESH]: 'r',
	// 目标 / 管理 Modal（与 list 复用按键，靠视图子模式控制生效时机）
	[SKILLS_COMMANDS.TARGET_TOGGLE]: 'space',
	[SKILLS_COMMANDS.TARGET_CONFIRM]: 'enter',
	[SKILLS_COMMANDS.TARGET_CANCEL]: 'escape'
});

// ------------------------------------------------------------
// 全局规则视图 commands（view-first：只读展示 ↔ a/e 编辑）
// ------------------------------------------------------------
export const PROMPTS_COMMANDS = {
	// view 态入口（只读展示 / 空状态）
	ADD: 'prompts:add', // a 新建（空白编辑器）
	EDIT_ENTRY: 'prompts:edit-entry', // e 编辑现有（载入磁盘内容）
	OPEN_FILE: 'prompts:open-file', // o 使用系统默认关联应用打开规则文件
	// edit 态主操作
	EDITOR_SAVE: 'prompts:editor-save', // macOS Cmd+S / 其他平台 Ctrl+S 保存（编辑语义）
	EDITOR_CANCEL: 'prompts:editor-cancel', // escape 取消编辑回 view
	// 滚动（view 展示）
	PREVIEW_UP: 'prompts:preview-up', // up 滚动
	PREVIEW_DOWN: 'prompts:preview-down', // down 滚动
	// Antigravity 多文件规则列表
	LIST_UP: 'prompts:list-up',
	LIST_DOWN: 'prompts:list-down',
	SELECT: 'prompts:select', // Enter 打开文件 / 确认新建或删除
	DELETE: 'prompts:delete' // d 删除选中的单个规则文件（强确认）
} as const;

export const promptsBindings: Binding[] = commandBindings({
	[PROMPTS_COMMANDS.ADD]: 'a',
	[PROMPTS_COMMANDS.EDIT_ENTRY]: 'e',
	[PROMPTS_COMMANDS.EDITOR_SAVE]: editingShortcutKey('s'),
	[PROMPTS_COMMANDS.EDITOR_CANCEL]: 'escape',
	[PROMPTS_COMMANDS.OPEN_FILE]: 'o',
	[PROMPTS_COMMANDS.PREVIEW_UP]: 'up',
	[PROMPTS_COMMANDS.PREVIEW_DOWN]: 'down',
	[PROMPTS_COMMANDS.LIST_UP]: 'up',
	[PROMPTS_COMMANDS.LIST_DOWN]: 'down',
	[PROMPTS_COMMANDS.SELECT]: 'enter',
	[PROMPTS_COMMANDS.DELETE]: 'd'
});

// 配置文件视图 commands（view-first：只读展示 ↔ a/e 编辑 ↔ 普通保存）
export const CONFIG_COMMANDS = {
	ADD: 'config:add',
	EDIT_ENTRY: 'config:edit-entry',
	OPEN_FILE: 'config:open-file',
	EDITOR_SAVE: 'config:editor-save',
	EDITOR_CANCEL: 'config:editor-cancel',
	PREVIEW_UP: 'config:preview-up',
	PREVIEW_DOWN: 'config:preview-down'
} as const;

export const configBindings: Binding[] = commandBindings({
	[CONFIG_COMMANDS.ADD]: 'a',
	[CONFIG_COMMANDS.EDIT_ENTRY]: 'e',
	[CONFIG_COMMANDS.EDITOR_SAVE]: editingShortcutKey('s'),
	[CONFIG_COMMANDS.EDITOR_CANCEL]: 'escape',
	[CONFIG_COMMANDS.OPEN_FILE]: 'o',
	[CONFIG_COMMANDS.PREVIEW_UP]: 'up',
	[CONFIG_COMMANDS.PREVIEW_DOWN]: 'down'
});

// ------------------------------------------------------------
// 工具管理视图 commands
// ------------------------------------------------------------
export const TOOLS_COMMANDS = {
	UP: 'tools:up',
	DOWN: 'tools:down',
	LEFT: 'tools:left',
	RIGHT: 'tools:right',
	// Enter：普通工具按状态安装/更新，inject 类打开管理开关 Modal
	PRIMARY_ACTION: 'tools:primary-action',
	// u：仅 inject 类保留单项更新，避免管理 Modal 被更新状态阻塞
	UPDATE_ONE: 'tools:update-one',
	UPDATE_ALL: 'tools:update-all',
	// d：全量卸载（inject 类 = CLI + 全部注入）
	UNINSTALL: 'tools:uninstall',
	REFRESH: 'tools:refresh',
	// o：用系统默认浏览器打开当前卡片的 docsUrl（官方文档 / GitHub），终端不支持 OSC-8 点击时的键盘等价入口
	OPEN_DOCS: 'tools:open-docs',
	// 开关管理 Modal：空格切换草稿开/关，Enter 统一应用
	INJECT_TARGET_TOGGLE: 'tools:inject-target-toggle',
	INJECT_TARGET_CONFIRM: 'tools:inject-target-confirm',
	INJECT_TARGET_CANCEL: 'tools:inject-target-cancel'
} as const;

export const toolsBindings: Binding[] = commandBindings({
	[TOOLS_COMMANDS.UP]: 'up',
	[TOOLS_COMMANDS.DOWN]: 'down',
	[TOOLS_COMMANDS.LEFT]: 'left',
	[TOOLS_COMMANDS.RIGHT]: 'right',
	[TOOLS_COMMANDS.PRIMARY_ACTION]: 'enter',
	[TOOLS_COMMANDS.UPDATE_ONE]: 'u',
	[TOOLS_COMMANDS.UPDATE_ALL]: 'a',
	[TOOLS_COMMANDS.UNINSTALL]: 'd',
	[TOOLS_COMMANDS.REFRESH]: 'r',
	[TOOLS_COMMANDS.OPEN_DOCS]: 'o',
	[TOOLS_COMMANDS.INJECT_TARGET_TOGGLE]: 'space',
	[TOOLS_COMMANDS.INJECT_TARGET_CONFIRM]: 'enter',
	[TOOLS_COMMANDS.INJECT_TARGET_CANCEL]: 'escape'
});

// ------------------------------------------------------------
// Pi 扩展管理视图 commands
// ------------------------------------------------------------
export const EXTENSIONS_COMMANDS = {
	UP: 'extensions:up',
	DOWN: 'extensions:down',
	LEFT: 'extensions:left',
	RIGHT: 'extensions:right',
	FOCUS_CYCLE: 'extensions:focus-cycle',
	PRIMARY_ACTION: 'extensions:primary-action',
	OPEN_DETAILS: 'extensions:open-details',
	UPDATE_ALL: 'extensions:update-all',
	UNINSTALL: 'extensions:uninstall',
	PAGE_PREVIOUS: 'extensions:page-previous',
	PAGE_NEXT: 'extensions:page-next'
} as const;

export const extensionsBindings: Binding[] = commandBindings({
	[EXTENSIONS_COMMANDS.UP]: 'up',
	[EXTENSIONS_COMMANDS.DOWN]: 'down',
	[EXTENSIONS_COMMANDS.LEFT]: 'left',
	[EXTENSIONS_COMMANDS.RIGHT]: 'right',
	[EXTENSIONS_COMMANDS.FOCUS_CYCLE]: 'tab',
	[EXTENSIONS_COMMANDS.PRIMARY_ACTION]: 'enter',
	[EXTENSIONS_COMMANDS.OPEN_DETAILS]: 'o',
	[EXTENSIONS_COMMANDS.UPDATE_ALL]: 'a',
	[EXTENSIONS_COMMANDS.UNINSTALL]: 'd',
	[EXTENSIONS_COMMANDS.PAGE_PREVIOUS]: 'pageup',
	[EXTENSIONS_COMMANDS.PAGE_NEXT]: 'pagedown'
});

// ------------------------------------------------------------
// 系统设置视图 commands
// ------------------------------------------------------------
export const SYSTEM_SETTINGS_COMMANDS = {
	UP: 'system-settings:up',
	DOWN: 'system-settings:down',
	TOGGLE: 'system-settings:toggle',
	FOLD: 'system-settings:fold',
	EXPAND: 'system-settings:expand',
	OPTION_PREV: 'system-settings:option-prev',
	OPTION_NEXT: 'system-settings:option-next',
	CYCLE_FOCUS: 'system-settings:cycle-focus',
	PRIMARY: 'system-settings:primary',
	EXPORT: 'system-settings:export',
	IMPORT: 'system-settings:import',
	CLEAR_PASSWORD: 'system-settings:clear-password',
	SAVE: 'system-settings:save',
	BACK: 'system-settings:back'
} as const;

export const systemSettingsBindings: Binding[] = commandBindings({
	[SYSTEM_SETTINGS_COMMANDS.UP]: 'up',
	[SYSTEM_SETTINGS_COMMANDS.DOWN]: 'down',
	[SYSTEM_SETTINGS_COMMANDS.TOGGLE]: 'space',
	[SYSTEM_SETTINGS_COMMANDS.FOLD]: 'left',
	[SYSTEM_SETTINGS_COMMANDS.EXPAND]: 'right',
	[SYSTEM_SETTINGS_COMMANDS.OPTION_PREV]: 'left',
	[SYSTEM_SETTINGS_COMMANDS.OPTION_NEXT]: 'right',
	[SYSTEM_SETTINGS_COMMANDS.CYCLE_FOCUS]: 'down',
	[SYSTEM_SETTINGS_COMMANDS.PRIMARY]: 'enter',
	[SYSTEM_SETTINGS_COMMANDS.EXPORT]: appShortcutKey('o'),
	[SYSTEM_SETTINGS_COMMANDS.IMPORT]: appShortcutKey('i'),
	[SYSTEM_SETTINGS_COMMANDS.CLEAR_PASSWORD]: 'ctrl+k',
	[SYSTEM_SETTINGS_COMMANDS.SAVE]: appShortcutKey('s'),
	[SYSTEM_SETTINGS_COMMANDS.BACK]: 'escape'
});

// ------------------------------------------------------------
// 全局 bindings 合集（供 App.tsx 注册）
// ------------------------------------------------------------
export const allBindings: Binding[] = [
	...navBindings,
	...headerBindings,
	...viewCommonBindings,
	...providerBindings,
	...mcpBindings,
	...skillsBindings,
	...promptsBindings,
	...configBindings,
	...toolsBindings,
	...extensionsBindings,
	...systemSettingsBindings
];
