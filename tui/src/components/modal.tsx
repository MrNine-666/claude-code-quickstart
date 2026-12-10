import React from 'react';
import {TextAttributes} from '@opentui/core';
import {colors, PRIMARY} from '../theme/index.js';
import {upperizeKey, type Shortcut} from './shortcut-bar.js';

export type ModalTone = 'default' | 'warning' | 'danger';

export type ModalProps = {
	readonly active: boolean;
	readonly title: string;
	readonly hint?: string;
	/** 从 shortcut registry 派生的底部快捷键；与 hint 二选一。 */
	readonly shortcuts?: readonly Shortcut[];
	readonly tone?: ModalTone;
	readonly width?: number;
	readonly height?: number;
	readonly children: React.ReactNode;
};

const DEFAULT_MODAL_WIDTH = 40;
export function Modal({active, title, hint, shortcuts, tone = 'default', width = DEFAULT_MODAL_WIDTH, height, children}: ModalProps) {
	if (!active) {
		return null;
	}

	const accent = accentForTone(tone);

	return (
		<box
			position="absolute"
			left={0}
			top={0}
			width="100%"
			height="100%"
			zIndex={100}
			flexDirection="column"
			justifyContent="center"
			alignItems="center"
		>
			<box
				width={width}
				height={height}
				flexDirection="column"
				borderStyle="rounded"
				borderColor={accent}
				backgroundColor={colors.modalBackground}
				paddingX={1}
				title={title}
				titleColor={accent}
			>
				<box marginTop={1} flexDirection="column" flexGrow={1} minHeight={0}>
					{children}
				</box>
				{shortcuts ? (
					<box marginTop={1} flexShrink={0} width="100%">
						<ModalShortcuts shortcuts={shortcuts} />
					</box>
				) : hint ? (
					<box marginTop={1} flexShrink={0} width="100%">
						<ModalHint hint={hint} />
					</box>
				) : null}
			</box>
		</box>
	);
}

// hint 中高亮为主题色的按键 token：方向/空格/确认/取消键统一加粗主色，其余文案走 muted。
const HINT_KEY_TOKENS = new Set(['↑/↓', '空格', 'Space', 'Enter', 'Esc']);
const HINT_KEY_SPLIT = /(↑\/↓|空格|Space|Enter|Esc)/g;

function ModalHint({hint}: {readonly hint: string}) {
	return (
		<box flexDirection="row" flexWrap="wrap" width="100%" justifyContent="flex-end">
			{hint.split(/ {2,}/).map((item, index) => (
				<text key={index} marginLeft={index === 0 ? 0 : 2} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
					{item.split(HINT_KEY_SPLIT).map((part, partIndex) => {
						const isKey = HINT_KEY_TOKENS.has(part);
						return (
							<span
								key={`${part}-${partIndex}`}
								fg={isKey ? PRIMARY : colors.muted}
								attributes={isKey ? TextAttributes.BOLD : 0}
							>
								{part}
							</span>
						);
					})}
				</text>
			))}
		</box>
	);
}

function ModalShortcuts({shortcuts}: {readonly shortcuts: readonly Shortcut[]}) {
	return (
		<box flexDirection="row" flexWrap="wrap" width="100%" justifyContent="flex-end">
			{shortcuts.map((shortcut, index) => (
				<text
					key={shortcut.label}
					marginLeft={index === 0 ? 0 : 2}
					selectionBg={colors.selectionBg}
					selectionFg={colors.selectionFg}
				>
					<span fg={PRIMARY} attributes={TextAttributes.BOLD}>
						{upperizeKey(shortcut.key)}
					</span>
					<span fg={colors.muted}>{` ${shortcut.label}`}</span>
				</text>
			))}
		</box>
	);
}

function accentForTone(tone: ModalTone): string {
	switch (tone) {
		case 'danger':
			return colors.danger;
		case 'warning':
			return colors.warning;
		case 'default':
			return PRIMARY;
	}
}
