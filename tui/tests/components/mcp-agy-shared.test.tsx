import {expect, test} from 'bun:test';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {McpHomeView, type McpHomeMode} from '../../src/views/mcp/McpHomeView.js';
import {GRID_MIN_CARD_WIDTH} from '../../src/utils/grid.js';
import type {McpViewRow} from '../../src/views/mcp/mcp-view-actions.js';

const on = {active: true, disabled: false, supported: true} as const;
const off = {active: false, disabled: true, supported: true} as const;
const row: McpViewRow = {
	Id: 'bookclub',
	Name: 'bookclub',
	McpType: 'http',
	HasCredentials: false,
	hasDefinition: true,
	injectByAgent: {cc: off, cx: off, pi: {active: false, disabled: false, supported: false, reason: 'Pi 原生 MCP 能力尚未检测'}, agy: on}
};
const noop = () => {};

async function frameOf(mode: McpHomeMode, current: McpViewRow = row): Promise<string> {
	const setup = await testRender(
		<McpHomeView
			rows={[current]}
			selectedIndex={0}
			current={current}
			mode={mode}
			active
			loading={false}
			cardWidth={GRID_MIN_CARD_WIDTH}
			toggleDraft={{cc: false, cx: false, pi: false, agy: true}}
			toggleIndex={3}
			onMove={noop}
			onMoveHorizontal={noop}
			onOpenToggle={noop}
			onAdd={noop}
			onEdit={noop}
			onDelete={noop}
			onExit={noop}
			onMoveToggle={noop}
			onToggleDraft={noop}
			onApplyToggle={noop}
			onCancelModal={noop}
			onConfirmRemove={noop}
		/>,
		{width: 120, height: 36}
	);
	try {
		for (let i = 0; i < 3; i++) await act(async () => await setup.renderOnce());
		return setup.captureCharFrame();
	} finally {
		act(() => setup.renderer.destroy());
	}
}

test('MCP 卡片、开关弹窗包含 Antigravity；弹窗不再显示提示文案；全量删除确认包含 Antigravity 但不再说明 App/CLI 共用', async () => {
	expect(await frameOf('list')).toContain('● Antigravity');
	const toggle = await frameOf('select-toggle-target');
	expect(toggle).toContain('› Antigravity');
	expect(toggle).toContain('● 已开启');
	expect(toggle).not.toContain('App/CLI 共用');
	expect(toggle).not.toContain('pi mcp login');
	const remove = await frameOf('confirm-remove');
	expect(remove).toContain('Antigravity');
	expect(remove).not.toContain('App/CLI');
});

test('开关弹窗中长不支持原因不挤压 Agent 名称，原因单独成行', async () => {
	const reason = 'Antigravity mcp_config.json 无法读取或结构无效';
	const unsupported: McpViewRow = {
		...row,
		injectByAgent: {...row.injectByAgent, agy: {active: false, disabled: false, supported: false, reason}}
	};
	const lines = (await frameOf('select-toggle-target', unsupported)).split('\n');
	const labelLine = lines.find(line => line.includes('› Antigravity'));
	expect(labelLine).toContain('⊘ 不支持');
	expect(lines.some(line => line.includes(reason))).toBe(true);
	expect(lines.some(line => /│\s*ity\s/.test(line))).toBe(false);
});
