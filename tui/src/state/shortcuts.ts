import type {Binding} from '@opentui/keymap';
import type {Shortcut} from '../components/index.js';
import {editingShortcutKey, formatShortcutKey} from '../utils/keyboard.js';
import {
	CONFIG_COMMANDS,
	UNSAVED_COMMANDS,
	unsavedBindings,
	EXTENSIONS_COMMANDS,
	HEADER_COMMANDS,
	MCP_COMMANDS,
	NAV_COMMANDS,
	PROMPTS_COMMANDS,
	PROVIDER_COMMANDS,
	SKILLS_COMMANDS,
	SYSTEM_SETTINGS_COMMANDS,
	TOOLS_COMMANDS,
	VIEW_COMMON_COMMANDS,
	configBindings,
	extensionsBindings,
	headerBindings,
	systemSettingsBindings,
	mcpBindings,
	navBindings,
	promptsBindings,
	providerBindings,
	skillsBindings,
	toolsBindings,
	viewCommonBindings
} from '../config/keybindings.js';
import type {ManageModuleId} from './manage-state.js';

// footer 动态快捷键集中解析：删除各视图内部 ShortcutBar，由 App footer
// 按「当前菜单 + 焦点 + 视图上报的子模式」统一渲染。各视图通过 onSubModeChange 上报
// 自己的子模式字符串；这里把 (menuId, subMode) 映射为快捷键列表。

// 视图子模式：各视图自定义的内部状态标识（list/detail/grid/form/search/...）。
export type ViewSubMode = string;

type ShortcutSpec = {
	readonly command: string;
	readonly label: string;
};

const bindingLookup = new Map<string, readonly Binding[]>();
for (const binding of [
	...unsavedBindings,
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
]) {
	if (typeof binding.cmd !== 'string') continue;
	const bindings = bindingLookup.get(binding.cmd) ?? [];
	bindingLookup.set(binding.cmd, [...bindings, binding]);
}

// Header 切换 Agent 上下文（Claude Code ↔ Codex）：Header 获焦后用 ←/→ 切换。
export function agentCycleShortcuts(): readonly Shortcut[] {
	return buildShortcuts([
		{command: HEADER_COMMANDS.AGENT_PREV, label: '上个 Agent'},
		{command: HEADER_COMMANDS.AGENT_NEXT, label: '下个 Agent'}
	]);
}

export function headerShortcuts(): readonly Shortcut[] {
	return buildShortcuts([
		{command: HEADER_COMMANDS.AGENT_PREV, label: '上个 Agent'},
		{command: HEADER_COMMANDS.AGENT_NEXT, label: '下个 Agent'},
		{command: HEADER_COMMANDS.RETURN_TO_VIEW, label: '返回视图'},
		{command: HEADER_COMMANDS.RETURN_TO_VIEW_ESC, label: '返回视图'}
	]);
}

// 左侧导航（菜单焦点）。
export function navShortcuts(): readonly Shortcut[] {
	return buildShortcuts([
		{command: NAV_COMMANDS.NAV_UP, label: '菜单'},
		{command: NAV_COMMANDS.NAV_DOWN, label: '菜单'},
		{command: NAV_COMMANDS.NAV_ENTER, label: '进入'},
		{command: NAV_COMMANDS.NAV_RIGHT, label: '进入'},
		{command: NAV_COMMANDS.QUIT, label: '退出'}
	]);
}

// 左侧导航（「检查更新」按钮选中时）。
export function updateButtonShortcuts(): readonly Shortcut[] {
	return buildShortcuts([
		{command: NAV_COMMANDS.NAV_UP, label: '菜单'},
		{command: NAV_COMMANDS.NAV_DOWN, label: '菜单'},
		{command: NAV_COMMANDS.NAV_ENTER, label: '检查更新'},
		{command: NAV_COMMANDS.QUIT, label: '退出'}
	]);
}

// 右侧视图：按菜单 + 子模式解析。subMode 为空时给出该视图的默认（list/grid）快捷键。
export function viewShortcuts(menuId: ManageModuleId, subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'unsaved-confirm')
		return buildShortcuts([
			{command: UNSAVED_COMMANDS.UP, label: '选择'},
			{command: UNSAVED_COMMANDS.DOWN, label: '选择'},
			{command: UNSAVED_COMMANDS.CONFIRM, label: '确认'},
			{command: UNSAVED_COMMANDS.CANCEL, label: '继续编辑'}
		]);
	switch (menuId) {
		case 'provider':
			return providerShortcuts(subMode);
		case 'mcp':
			return mcpShortcuts(subMode);
		case 'skills':
			return skillsShortcuts(subMode);
		case 'prompts':
			return promptsShortcuts(subMode);
		case 'config':
			return configShortcuts(subMode);
		case 'tools':
			return toolsShortcuts(subMode);
		case 'extensions':
			return extensionsShortcuts(subMode);
		case 'system-settings':
			return systemSettingsShortcuts(subMode);
		default:
			return [];
	}
}

function systemSettingsShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'discard-confirm') {
		return manualShortcuts([
			{key: 'Enter', label: '放弃修改'},
			{key: 'Esc', label: '继续编辑'}
		]);
	}
	if (subMode === 'import-result') {
		return manualShortcuts([
			{key: '↑/↓', label: '滚动'},
			{key: 'Enter', label: '关闭'}
		]);
	}
	if (subMode === 'busy') {
		return manualShortcuts([{key: '请稍候', label: '执行中'}]);
	}

	const exportShortcut: ShortcutSpec = {command: SYSTEM_SETTINGS_COMMANDS.EXPORT, label: '导出'};
	const importShortcut: ShortcutSpec = {command: SYSTEM_SETTINGS_COMMANDS.IMPORT, label: '导入'};
	const saveShortcut: ShortcutSpec = {command: SYSTEM_SETTINGS_COMMANDS.SAVE, label: '保存'};
	const backShortcut = (label: string): ShortcutSpec => ({command: SYSTEM_SETTINGS_COMMANDS.BACK, label});

	// 导出/导入明细弹窗：树多选 + Enter 主操作，背景页面失活。
	if (subMode === 'export-modal') {
		return buildShortcuts([
			{command: SYSTEM_SETTINGS_COMMANDS.UP, label: '选择'},
			{command: SYSTEM_SETTINGS_COMMANDS.DOWN, label: '选择'},
			{command: SYSTEM_SETTINGS_COMMANDS.TOGGLE, label: '勾选'},
			{command: SYSTEM_SETTINGS_COMMANDS.FOLD, label: '折叠/展开'},
			{command: SYSTEM_SETTINGS_COMMANDS.EXPAND, label: '折叠/展开'},
			{command: SYSTEM_SETTINGS_COMMANDS.PRIMARY, label: '导出'},
			backShortcut('取消')
		]);
	}

	if (subMode === 'import-password') {
		return buildShortcuts([{command: SYSTEM_SETTINGS_COMMANDS.PRIMARY, label: '解析密码'}, backShortcut('取消导入')]);
	}

	if (subMode === 'path-input') {
		return buildShortcuts([{command: SYSTEM_SETTINGS_COMMANDS.PRIMARY, label: '确认路径'}, backShortcut('取消')]);
	}

	if (subMode === 'import-confirm') {
		return manualShortcuts([
			{key: 'Enter', label: '确认覆盖并导入'},
			{key: 'Esc', label: '返回明细'}
		]);
	}

	if (subMode === 'import-preview') {
		return buildShortcuts([
			{command: SYSTEM_SETTINGS_COMMANDS.UP, label: '选择'},
			{command: SYSTEM_SETTINGS_COMMANDS.DOWN, label: '选择'},
			{command: SYSTEM_SETTINGS_COMMANDS.TOGGLE, label: '合并/覆盖/跳过'},
			{command: SYSTEM_SETTINGS_COMMANDS.FOLD, label: '折叠/展开'},
			{command: SYSTEM_SETTINGS_COMMANDS.EXPAND, label: '折叠/展开'},
			{command: SYSTEM_SETTINGS_COMMANDS.PRIMARY, label: '执行导入'},
			backShortcut('取消导入')
		]);
	}

	// 密码输入焦点：输入框自己消费字符，footer 只提示焦点切换、文件对话框与返回。
	if (subMode === 'page-password') {
		return buildShortcuts([
			{command: SYSTEM_SETTINGS_COMMANDS.UP, label: '字段/卡片'},
			{command: SYSTEM_SETTINGS_COMMANDS.DOWN, label: '字段/卡片'},
			{command: SYSTEM_SETTINGS_COMMANDS.CLEAR_PASSWORD, label: '清除密码'},
			saveShortcut,
			exportShortcut,
			importShortcut,
			backShortcut('返回菜单')
		]);
	}

	const pageShortcuts: ShortcutSpec[] = [];
	if (subMode === 'page-auto-update' || subMode === 'page-encryption' || subMode === 'page-encryption-enabled') {
		pageShortcuts.push(
			{command: SYSTEM_SETTINGS_COMMANDS.OPTION_PREV, label: '切换'},
			{command: SYSTEM_SETTINGS_COMMANDS.OPTION_NEXT, label: '切换'},
			{command: SYSTEM_SETTINGS_COMMANDS.PRIMARY, label: '切换'}
		);
	}

	return buildShortcuts([
		...pageShortcuts,
		saveShortcut,
		exportShortcut,
		importShortcut,
		{command: SYSTEM_SETTINGS_COMMANDS.UP, label: '字段/卡片'},
		{command: SYSTEM_SETTINGS_COMMANDS.DOWN, label: '字段/卡片'},
		backShortcut('返回菜单')
	]);
}

function extensionsShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'empty') {
		return buildShortcuts([{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'}]);
	}
	if (subMode === 'confirm') {
		return manualShortcuts([
			{key: 'Enter', label: '确认执行'},
			{key: 'Esc', label: '取消'}
		]);
	}
	if (subMode === 'search') {
		return buildShortcuts([
			{command: EXTENSIONS_COMMANDS.FOCUS_CYCLE, label: '切换焦点'},
			{command: EXTENSIONS_COMMANDS.PRIMARY_ACTION, label: '搜索'}
		]);
	}
	if (subMode === 'searching') {
		return manualShortcuts([{key: '请稍候', label: '搜索中'}]);
	}
	const pageShortcuts: readonly ShortcutSpec[] =
		subMode === 'installed-grid'
			? []
			: [
					{command: EXTENSIONS_COMMANDS.PAGE_PREVIOUS, label: '翻页'},
					{command: EXTENSIONS_COMMANDS.PAGE_NEXT, label: '翻页'}
				];
	const uninstallShortcut: readonly ShortcutSpec[] =
		subMode === 'grid-uninstalled' ? [] : [{command: EXTENSIONS_COMMANDS.UNINSTALL, label: '卸载'}];
	return buildShortcuts([
		{command: EXTENSIONS_COMMANDS.UP, label: '选择'},
		{command: EXTENSIONS_COMMANDS.DOWN, label: '选择'},
		{command: EXTENSIONS_COMMANDS.LEFT, label: '选择/返回菜单'},
		{command: EXTENSIONS_COMMANDS.RIGHT, label: '选择'},
		{command: EXTENSIONS_COMMANDS.FOCUS_CYCLE, label: '切换焦点'},
		{command: EXTENSIONS_COMMANDS.PRIMARY_ACTION, label: '安装/更新'},
		{command: EXTENSIONS_COMMANDS.UPDATE_ALL, label: '全部更新'},
		{command: EXTENSIONS_COMMANDS.OPEN_DETAILS, label: '查看详情'},
		...pageShortcuts,
		...uninstallShortcut,
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'}
	]);
}

function providerShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'confirm-delete') {
		return manualShortcuts([
			{key: 'Enter', label: '确认删除'},
			{key: 'Esc', label: '取消'}
		]);
	}

	if (subMode === 'form-pi') {
		return buildShortcuts([
			{command: PROVIDER_COMMANDS.FORM_UP, label: '字段/模型'},
			{command: PROVIDER_COMMANDS.FORM_DOWN, label: '字段/模型'},
			{command: PROVIDER_COMMANDS.FORM_OPTION_PREV, label: '选项'},
			{command: PROVIDER_COMMANDS.FORM_OPTION_NEXT, label: '选项'},
			{command: PROVIDER_COMMANDS.FORM_MULTI_SELECT_TOGGLE, label: '选中/取消/来源'},
			{command: PROVIDER_COMMANDS.FORM_DISCOVER, label: '获取上游模型'},
			{command: PROVIDER_COMMANDS.FORM_SAVE, label: '保存'},
			{command: PROVIDER_COMMANDS.FORM_CANCEL, label: '取消'}
		]);
	}

	if (subMode === 'form-pi-source') {
		return [
			...buildShortcuts([
				{command: PROVIDER_COMMANDS.FORM_UP, label: '来源'},
				{command: PROVIDER_COMMANDS.FORM_DOWN, label: '来源'},
				{command: PROVIDER_COMMANDS.FORM_SOURCE_VIEW, label: '摘要/JSON'},
				{command: PROVIDER_COMMANDS.FORM_SAVE, label: '保存'}
			]),
			...manualShortcuts([
				{key: 'Enter', label: '确认来源'},
				{key: 'Esc', label: '返回'}
			])
		];
	}

	if (subMode === 'form-model') {
		return [
			...buildShortcuts([
				{command: PROVIDER_COMMANDS.FORM_UP, label: '字段/候选'},
				{command: PROVIDER_COMMANDS.FORM_DOWN, label: '字段/候选'},
				{command: PROVIDER_COMMANDS.FORM_DISCOVER, label: '获取/刷新模型'},
				{command: PROVIDER_COMMANDS.FORM_SAVE, label: '保存'},
				{command: PROVIDER_COMMANDS.FORM_CANCEL, label: '取消/关闭列表'}
			]),
			...manualShortcuts([{key: 'Enter', label: '选择模型'}])
		];
	}

	if (subMode === 'form') {
		return buildShortcuts([
			{command: PROVIDER_COMMANDS.FORM_UP, label: '字段'},
			{command: PROVIDER_COMMANDS.FORM_DOWN, label: '字段'},
			{command: PROVIDER_COMMANDS.FORM_OPTION_PREV, label: '选项'},
			{command: PROVIDER_COMMANDS.FORM_OPTION_NEXT, label: '选项'},
			{command: PROVIDER_COMMANDS.FORM_SAVE, label: '保存'},
			{command: PROVIDER_COMMANDS.FORM_CANCEL, label: '取消'}
		]);
	}

	if (subMode === 'empty') {
		return buildShortcuts([
			{command: PROVIDER_COMMANDS.ADD, label: '添加供应商'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}

	if (subMode === 'list-pi') {
		return buildShortcuts([
			{command: PROVIDER_COMMANDS.LIST_UP, label: '选择'},
			{command: PROVIDER_COMMANDS.LIST_DOWN, label: '选择'},
			{command: PROVIDER_COMMANDS.ADD, label: '添加'},
			{command: PROVIDER_COMMANDS.EDIT, label: '编辑'},
			{command: PROVIDER_COMMANDS.DELETE, label: '删除'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}

	return buildShortcuts([
		{command: PROVIDER_COMMANDS.LIST_UP, label: '选择'},
		{command: PROVIDER_COMMANDS.LIST_DOWN, label: '选择'},
		{command: PROVIDER_COMMANDS.TOGGLE_ACTIVE, label: '切换活跃'},
		{command: PROVIDER_COMMANDS.ADD, label: '添加'},
		{command: PROVIDER_COMMANDS.EDIT, label: '编辑'},
		{command: PROVIDER_COMMANDS.DELETE, label: '删除'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
	]);
}

function mcpShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'form') {
		return manualShortcuts([
			{key: '↑/↓', label: '字段'},
			{key: '←/→', label: '选项'},
			{key: formatShortcutKey(editingShortcutKey('s')), label: '保存'},
			{key: 'Esc', label: '取消'}
		]);
	}

	if (subMode === 'select-toggle-target') {
		return buildShortcuts([
			{command: MCP_COMMANDS.LIST_UP, label: '选择'},
			{command: MCP_COMMANDS.LIST_DOWN, label: '选择'},
			{command: MCP_COMMANDS.TOGGLE_TARGET_TOGGLE, label: '切换开/关'},
			{command: MCP_COMMANDS.TOGGLE_TARGET_CONFIRM, label: '应用'},
			{command: MCP_COMMANDS.TOGGLE_TARGET_CANCEL, label: '取消'}
		]);
	}

	if (subMode === 'confirm-remove') {
		return manualShortcuts([
			{key: 'Enter', label: '确认全量删除'},
			{key: 'Esc', label: '取消'}
		]);
	}

	if (subMode === 'empty') {
		return buildShortcuts([
			{command: MCP_COMMANDS.ADD, label: '新增'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}

	return buildShortcuts([
		{command: MCP_COMMANDS.LIST_UP, label: '选择'},
		{command: MCP_COMMANDS.LIST_DOWN, label: '选择'},
		{command: MCP_COMMANDS.LIST_LEFT, label: '选择'},
		{command: MCP_COMMANDS.LIST_RIGHT, label: '选择'},
		{command: MCP_COMMANDS.MANAGE_TOGGLE, label: '管理开关'},
		{command: MCP_COMMANDS.ADD, label: '新增'},
		{command: MCP_COMMANDS.EDIT, label: '编辑'},
		{command: MCP_COMMANDS.DELETE, label: '全量删除'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
	]);
}

function skillsShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	// 安装目标 / 管理安装 Modal：↑/↓ 选侧、空格切换安装/卸载（仅 Claude Code）、Enter 应用、Esc 取消
	if (subMode === 'select-install-target' || subMode === 'manage-inject') {
		return buildShortcuts([
			{command: SKILLS_COMMANDS.LIST_UP, label: '选择'},
			{command: SKILLS_COMMANDS.LIST_DOWN, label: '选择'},
			{command: SKILLS_COMMANDS.TARGET_TOGGLE, label: '切换安装/卸载'},
			{command: SKILLS_COMMANDS.TARGET_CONFIRM, label: '应用'},
			{command: SKILLS_COMMANDS.TARGET_CANCEL, label: '取消'}
		]);
	}

	if (subMode === 'confirm-uninstall') {
		return manualShortcuts([
			{key: 'Enter', label: '确认批量卸载（所有 Agent）'},
			{key: 'Esc', label: '取消'}
		]);
	}

	if (subMode === 'confirm-topology-change' || subMode === 'confirm-source-replacement') {
		return buildShortcuts([
			{command: SKILLS_COMMANDS.TARGET_CONFIRM, label: '确认执行'},
			{command: SKILLS_COMMANDS.TARGET_CANCEL, label: '取消'}
		]);
	}

	if (subMode === 'busy') {
		return manualShortcuts([{key: '请稍候', label: '执行中'}]);
	}

	// 安装页搜索框：Enter 由原生 input 提交搜索，Tab 切到结果列表。
	if (subMode === 'install-search') {
		return buildShortcuts([
			{command: SKILLS_COMMANDS.TOGGLE_FOCUS, label: '切换焦点'},
			{command: SKILLS_COMMANDS.SUBMIT_SEARCH, label: '搜索'}
		]);
	}

	// 安装页结果列表：选中 skill Enter 弹安装目标 Modal。
	// 键位全部从 keybinding registry 派生（Tab/↑↓ 复用 TOGGLE_FOCUS/LIST_*，Enter=SELECT_TARGET，Esc=返回列表页），
	// 不硬编码字面量（skills-tui R6：footer SHALL advertise the install-target action sourced from the keybinding registry）。
	if (subMode === 'install' || subMode === 'install-list') {
		return buildShortcuts([
			{command: SKILLS_COMMANDS.TOGGLE_FOCUS, label: '切换焦点'},
			{command: SKILLS_COMMANDS.LIST_UP, label: '选择 skill'},
			{command: SKILLS_COMMANDS.LIST_DOWN, label: '选择 skill'},
			{command: SKILLS_COMMANDS.TOGGLE_RESULT, label: '选择/取消'},
			{command: SKILLS_COMMANDS.SELECT_ALL, label: '全选'},
			{command: SKILLS_COMMANDS.SELECT_TARGET, label: '选择安装目标'},
			{command: SKILLS_COMMANDS.REFRESH, label: '刷新状态'},
			{command: SKILLS_COMMANDS.TARGET_CANCEL, label: '返回列表页'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}

	// 已安装页过滤框：输入框拥有文本编辑焦点，只有 Tab 回到列表。
	if (subMode === 'list-filter') {
		return buildShortcuts([{command: SKILLS_COMMANDS.TOGGLE_FOCUS, label: '切换焦点'}]);
	}

	// 列表页（默认）：单列 flat/grouped + 多选批量维护。
	const groupToggleShortcut: readonly ShortcutSpec[] =
		subMode === 'list-grouped' ? [{command: SKILLS_COMMANDS.TOGGLE_ALL_GROUPS, label: '全部展开/收起'}] : [];
	return buildShortcuts([
		{command: SKILLS_COMMANDS.TOGGLE_FOCUS, label: '切换焦点'},
		{command: SKILLS_COMMANDS.LIST_UP, label: '选择'},
		{command: SKILLS_COMMANDS.LIST_DOWN, label: '选择'},
		{command: SKILLS_COMMANDS.TOGGLE_INSTALLED, label: '选择/展开'},
		{command: SKILLS_COMMANDS.SELECT_ALL, label: '全选/取消'},
		{command: SKILLS_COMMANDS.MANAGE_INSTALL, label: '管理安装'},
		{command: SKILLS_COMMANDS.UPDATE_SELECTED, label: '更新'},
		{command: SKILLS_COMMANDS.UNINSTALL, label: '卸载'},
		{command: SKILLS_COMMANDS.TOGGLE_LAYOUT, label: '切换布局'},
		...groupToggleShortcut,
		{command: SKILLS_COMMANDS.OPEN_SOURCE, label: '打开来源'},
		{command: SKILLS_COMMANDS.INSTALL, label: '安装'},
		{command: SKILLS_COMMANDS.REFRESH, label: '刷新'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
	]);
}

function promptsShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'agy-list')
		return buildShortcuts([
			{command: PROMPTS_COMMANDS.LIST_UP, label: '选择'},
			{command: PROMPTS_COMMANDS.LIST_DOWN, label: '选择'},
			{command: PROMPTS_COMMANDS.SELECT, label: '打开'},
			{command: PROMPTS_COMMANDS.ADD, label: '新建模块规则'},
			{command: PROMPTS_COMMANDS.DELETE, label: '删除'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'}
		]);
	if (subMode === 'agy-name' || subMode === 'agy-delete')
		return buildShortcuts([
			{command: PROMPTS_COMMANDS.SELECT, label: subMode === 'agy-name' ? '创建' : '确认删除'},
			{command: PROMPTS_COMMANDS.EDITOR_CANCEL, label: '取消'}
		]);
	if (subMode === 'view-render-agy' || subMode === 'view-empty-agy')
		return buildShortcuts([
			{command: subMode === 'view-empty-agy' ? PROMPTS_COMMANDS.ADD : PROMPTS_COMMANDS.EDIT_ENTRY, label: '编辑规则'},
			...(subMode === 'view-render-agy' ? [{command: PROMPTS_COMMANDS.OPEN_FILE, label: '打开文件'}] : []),
			{command: PROMPTS_COMMANDS.EDITOR_CANCEL, label: '返回列表'}
		]);
	if (subMode === 'edit-agy')
		return buildShortcuts([
			{command: PROMPTS_COMMANDS.EDITOR_SAVE, label: '保存'},
			{command: PROMPTS_COMMANDS.EDITOR_CANCEL, label: '返回/确认草稿'}
		]);
	if (subMode === 'view-render') {
		return buildShortcuts([
			{command: PROMPTS_COMMANDS.PREVIEW_UP, label: '滚动'},
			{command: PROMPTS_COMMANDS.PREVIEW_DOWN, label: '滚动'},
			{command: PROMPTS_COMMANDS.OPEN_FILE, label: '打开文件'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}
	return buildShortcuts([
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
	]);
}

function configShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'view-render-agy' || subMode === 'view-empty-agy')
		return buildShortcuts([
			{command: subMode === 'view-empty-agy' ? CONFIG_COMMANDS.ADD : CONFIG_COMMANDS.EDIT_ENTRY, label: '编辑通用设置'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'}
		]);
	if (subMode === 'edit-agy')
		return buildShortcuts([
			{command: CONFIG_COMMANDS.EDITOR_SAVE, label: '保存'},
			{command: CONFIG_COMMANDS.EDITOR_CANCEL, label: '返回/确认草稿'}
		]);
	if (subMode === 'view-render') {
		return buildShortcuts([
			{command: CONFIG_COMMANDS.PREVIEW_UP, label: '滚动'},
			{command: CONFIG_COMMANDS.PREVIEW_DOWN, label: '滚动'},
			{command: CONFIG_COMMANDS.OPEN_FILE, label: '打开文件'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
			{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
		]);
	}
	return buildShortcuts([
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV_LEFT, label: '返回菜单'}
	]);
}

function toolsShortcuts(subMode: ViewSubMode): readonly Shortcut[] {
	if (subMode === 'busy') {
		return manualShortcuts([{key: '请稍候', label: '执行中'}]);
	}

	if (subMode === 'confirm-uninstall') {
		return manualShortcuts([
			{key: 'Enter', label: '确认卸载'},
			{key: 'Esc', label: '取消'}
		]);
	}

	if (subMode === 'select-inject-target') {
		return buildShortcuts([
			{command: TOOLS_COMMANDS.UP, label: '选择'},
			{command: TOOLS_COMMANDS.DOWN, label: '选择'},
			{command: TOOLS_COMMANDS.INJECT_TARGET_TOGGLE, label: '切换开/关'},
			{command: TOOLS_COMMANDS.INJECT_TARGET_CONFIRM, label: '应用'},
			{command: TOOLS_COMMANDS.INJECT_TARGET_CANCEL, label: '取消'}
		]);
	}

	// Enter 是统一主操作：inject 类打开管理 Modal；普通工具按状态安装/更新。
	const primaryShortcut: ShortcutSpec =
		subMode === 'grid-inject'
			? {command: TOOLS_COMMANDS.PRIMARY_ACTION, label: '管理开关'}
			: {command: TOOLS_COMMANDS.PRIMARY_ACTION, label: '安装/更新'};
	const updateShortcut: readonly ShortcutSpec[] = subMode === 'grid-inject' ? [{command: TOOLS_COMMANDS.UPDATE_ONE, label: '更新'}] : [];
	return buildShortcuts([
		{command: TOOLS_COMMANDS.UP, label: '选择'},
		{command: TOOLS_COMMANDS.DOWN, label: '选择'},
		{command: TOOLS_COMMANDS.LEFT, label: '选择'},
		{command: TOOLS_COMMANDS.RIGHT, label: '选择'},
		primaryShortcut,
		...updateShortcut,
		{command: TOOLS_COMMANDS.UPDATE_ALL, label: '更新全部'},
		{command: TOOLS_COMMANDS.UNINSTALL, label: '卸载'},
		{command: TOOLS_COMMANDS.OPEN_DOCS, label: '打开文档'},
		{command: TOOLS_COMMANDS.REFRESH, label: '重新检测'},
		{command: VIEW_COMMON_COMMANDS.EXIT_TO_NAV, label: '返回菜单'}
	]);
}

function buildShortcuts(specs: readonly ShortcutSpec[]): readonly Shortcut[] {
	return compactShortcuts(
		specs.map(({command, label}) => ({
			key: formatCommand(command),
			label
		}))
	);
}

function manualShortcuts(shortcuts: readonly Shortcut[]): readonly Shortcut[] {
	return compactShortcuts(shortcuts);
}

function compactShortcuts(shortcuts: readonly Shortcut[]): readonly Shortcut[] {
	const merged = new Map<string, Shortcut>();
	for (const shortcut of shortcuts) {
		const existing = merged.get(shortcut.label);
		if (!existing) {
			merged.set(shortcut.label, shortcut);
			continue;
		}

		merged.set(shortcut.label, {
			key: mergeKeys(existing.key, shortcut.key),
			label: shortcut.label
		});
	}

	return [...merged.values()].filter(shortcut => shortcut.key.length > 0);
}

function mergeKeys(left: string, right: string): string {
	if (left === right) return left;
	const parts = [...left.split('/'), ...right.split('/')].filter(Boolean);
	return [...new Set(parts)].join('/');
}

function formatCommand(command: string): string {
	const bindings = bindingLookup.get(command) ?? [];
	return bindings
		.map(binding => formatShortcutKey(bindingKeyToString(binding.key)))
		.filter(Boolean)
		.join('/');
}

function bindingKeyToString(key: Binding['key']): string {
	return typeof key === 'string' ? key : key.name;
}
