/** 卡片最小宽度：容纳 MCP 四侧状态行、工具卡双态徽章行（内容 40 + 边框 2 + 内边距 2）。 */
export const GRID_MIN_CARD_WIDTH = 44;
export const GRID_GAP = 1;
const SCROLLBAR_WIDTH = 1;

export type GridLayout = {
	readonly columns: number;
	readonly cardWidth: number;
};

/**
 * 按内容区宽度决定列数，并让卡片平分整行。
 *
 * 始终为滚动条预留 1 列：否则滚动条一出现，刚好占满的一行就会被 flexWrap 挤成少一列。
 * 卡片宽度取整数：小数宽度会在渲染取整时裁掉右侧文字。
 */
export function gridLayout(contentWidth: number): GridLayout {
	const width = Math.max(1, contentWidth - SCROLLBAR_WIDTH);
	const columns = Math.max(1, Math.floor((width + GRID_GAP) / (GRID_MIN_CARD_WIDTH + GRID_GAP)));
	return {columns, cardWidth: Math.floor((width - GRID_GAP * (columns - 1)) / columns)};
}
