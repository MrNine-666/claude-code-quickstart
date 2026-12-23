import {useEffect, type RefObject} from 'react';
import {CliRenderEvents, type ScrollBoxRenderable} from '@opentui/core';
import {useRenderer, useTerminalDimensions} from '@opentui/react';

/** 光标移动或终端尺寸变化后，让当前项保持在滚动容器可视区内。 */
export function useScrollIntoView(ref: RefObject<ScrollBoxRenderable | null>, itemId: string | null | undefined): void {
	const renderer = useRenderer();
	const {width, height} = useTerminalDimensions();

	useEffect(() => {
		if (itemId) ref.current?.scrollChildIntoView(itemId);
	}, [ref, itemId]);

	useEffect(() => {
		if (!itemId) return;
		// 尺寸变化会重排网格，新坐标要等下一帧布局完成后才可用。
		const scroll = (): void => ref.current?.scrollChildIntoView(itemId);
		renderer.once(CliRenderEvents.FRAME, scroll);
		return () => {
			renderer.off(CliRenderEvents.FRAME, scroll);
		};
	}, [renderer, ref, itemId, width, height]);
}
