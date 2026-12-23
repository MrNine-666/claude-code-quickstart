import React from 'react';
import {TextAttributes, type ScrollBoxRenderable} from '@opentui/core';
import {
	Card,
	ListEmptyState,
	ListLoadingState,
	StatusDot,
	ThemedScrollbox,
	ViewHeader,
	type StatusDotKind
} from '../../components/index.js';
import type {DetectionState} from '../../services/async-detection.js';
import {AGENT_CONTEXT_LABELS} from '../../state/manage-state.js';
import {GRID_GAP} from '../../utils/grid.js';
import {itemStatusOf, type ComponentItemStatus, type ToolsViewState} from '../../state/tools-view-state.js';
import {colors} from '../../theme/index.js';
import {groupToolsForHome, toolStatusDot} from './tools-view-actions.js';
import type {ComponentId, ManagedComponent, SharedManagedComponent} from './tools-view-types.js';

export type ToolsHomeViewProps = {
	readonly view: ToolsViewState;
	readonly detectionStatus: DetectionState<ManagedComponent[]>['status'];
	readonly scrollRef: React.RefObject<ScrollBoxRenderable | null>;
	readonly active: boolean;
	readonly cardWidth: number;
};

export function ToolsHomeView({view, detectionStatus, scrollRef, active, cardWidth}: ToolsHomeViewProps) {
	const waiting = detectionStatus === 'idle' || detectionStatus === 'loading';
	return (
		<box flexDirection="column" flexGrow={1}>
			<ViewHeader title="工具管理" subtitle={waiting ? '正在检测安装状态与可用更新…' : '管理常用 CLI 工具的安装、更新与卸载'} />
			{waiting && !view.loaded ? <ListLoadingState message="检测中..." /> : renderGrid(view, scrollRef, active, cardWidth)}
		</box>
	);
}

export function toolCardId(component: ManagedComponent, index: number): string {
	return `tools-grid-item-${index}-${component.id}`;
}

function renderGrid(
	view: ToolsViewState,
	scrollRef: React.RefObject<ScrollBoxRenderable | null>,
	active: boolean,
	cardWidth: number
): React.ReactNode {
	if (view.components.length === 0) {
		return view.loaded ? <ListEmptyState message="未检测到可管理的组件" /> : null;
	}
	const sections = groupToolsForHome(view.components);
	return (
		<ThemedScrollbox ref={scrollRef} style={{flexGrow: 1, marginTop: 1}} viewportCulling scrollY scrollX={false}>
			<box flexDirection="column">
				{sections.map(section => (
					<box key={section.group} flexDirection="column" marginBottom={1}>
						<text
							fg={colors.primary}
							attributes={TextAttributes.BOLD}
							selectionBg={colors.selectionBg}
							selectionFg={colors.selectionFg}
						>
							{section.label}
						</text>
						<box flexDirection="row" flexWrap="wrap" columnGap={GRID_GAP}>
							{section.components.map(component => {
								const index = view.components.findIndex(item => item.id === component.id);
								return (
									<box key={component.id} id={toolCardId(component, index)} marginBottom={0} flexShrink={0}>
										<ToolCard
											component={component as SharedManagedComponent}
											focused={active && index === view.cursor}
											status={itemStatusOf(view, component.id)}
											width={cardWidth}
										/>
									</box>
								);
							})}
						</box>
					</box>
				))}
			</box>
		</ThemedScrollbox>
	);
}

function ToolCard({
	component,
	focused,
	status,
	width
}: {
	readonly component: SharedManagedComponent;
	readonly focused: boolean;
	readonly status: ComponentItemStatus;
	readonly width: number;
}) {
	const titleRight =
		component.id === 'CcgWorkflow' ? (
			component.checking === 'local' || component.hasUpdate === true || status !== 'idle' ? (
				<StatusRight dot={toolStatusDot(component, status)} />
			) : undefined
		) : (
			<StatusRight dot={toolStatusDot(component, status)} />
		);
	return (
		<Card title={component.name} titleRight={titleRight} focused={focused} width={width} multiLine>
			<CardBody component={component} />
		</Card>
	);
}

function StatusRight({dot}: {readonly dot: {readonly kind: StatusDotKind; readonly label: string}}) {
	return <StatusDot kind={dot.kind} label={dot.label} />;
}

function CardBody({component}: {readonly component: SharedManagedComponent}) {
	if (component.sharingKind === 'shared-cli-per-agent-inject') {
		return (
			<box flexDirection="column">
				{[0, 2].map(start => {
					const contexts = component.applicableContexts.slice(start, start + 2);
					if (!contexts.length) return <StatusHint key={start} text={component.statusHint} />;
					return (
						<box key={start} flexDirection="row" height={1} overflow="hidden" gap={2}>
							{contexts.map(context => {
								const snapshot = component.injectByAgent?.[context];
								return (
									<InjectBadge
										key={context}
										label={AGENT_CONTEXT_LABELS[context]}
										injected={Boolean(snapshot?.integrated)}
										version={snapshot?.version}
										unavailable={Boolean(snapshot?.statusHint)}
									/>
								);
							})}
						</box>
					);
				})}
				<box height={1} overflow="hidden">
					<DocsLink text={component.description} url={component.docsUrl} />
				</box>
			</box>
		);
	}
	return (
		<box flexDirection="column">
			<box height={1} />
			<StatusHint text={component.statusHint} />
			<box height={1} overflow="hidden">
				<DocsLink text={component.description} url={component.docsUrl} />
			</box>
		</box>
	);
}

function StatusHint({text}: {readonly text?: string}) {
	return (
		<box height={1} overflow="hidden">
			<text fg={colors.warning} attributes={TextAttributes.DIM} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
				{text ?? ''}
			</text>
		</box>
	);
}

function DocsLink({text, url}: {readonly text: string; readonly url?: string}) {
	if (!url) {
		return (
			<text fg={colors.muted} attributes={TextAttributes.DIM} selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
				{text}
			</text>
		);
	}
	return (
		<text selectionBg={colors.selectionBg} selectionFg={colors.selectionFg}>
			<a href={url} fg={colors.primary} attributes={TextAttributes.UNDERLINE}>
				{text}
			</a>
		</text>
	);
}

function InjectBadge({
	label,
	injected,
	version,
	unavailable
}: {
	readonly label: string;
	readonly injected: boolean;
	readonly version?: string;
	readonly unavailable: boolean;
}) {
	const suffix = injected && version ? ` ${version}` : '';
	return (
		<text
			fg={unavailable ? colors.warning : injected ? colors.success : colors.muted}
			selectionBg={colors.selectionBg}
			selectionFg={colors.selectionFg}
		>
			{`${unavailable ? '⊘' : injected ? '●' : '○'} ${label}${suffix}`}
		</text>
	);
}

export function agentExclusiveScope(id: ComponentId): string {
	switch (id) {
		case 'Ccline':
			return '仅 Claude Code';
		case 'ClaudeCode':
			return 'Claude Code 本体';
		case 'CodexCli':
			return 'Codex 本体';
		default:
			return '';
	}
}
