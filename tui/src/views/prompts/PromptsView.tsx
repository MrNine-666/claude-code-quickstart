import React, {useMemo} from 'react';
import type {SyntaxStyle} from '@opentui/core';
import {ManagedDocumentView} from '../../components/managed-document/ManagedDocumentView.js';
import {createPromptsDocumentAdapter} from './prompts-document-adapter.js';
import {AgyRulesView} from './AgyRulesView.js';
import type {AgentContext} from '../../state/manage-state.js';

export type PromptsViewProps = {
	readonly agentContext: AgentContext;
	readonly active: boolean;
	readonly onSubModeChange?: (subMode: string) => void;
	readonly onExitToNav: () => void;
	readonly onExitToHeader?: () => void;
	readonly syntaxStyle?: SyntaxStyle | null;
};

export function PromptsView(props: PromptsViewProps) {
	return props.agentContext === 'agy' ? <AgyRulesView {...props} /> : <SingleRulesView {...props} />;
}

function SingleRulesView(props: PromptsViewProps) {
	const adapter = useMemo(() => createPromptsDocumentAdapter(props.agentContext), [props.agentContext]);
	return <ManagedDocumentView {...props} adapter={adapter} editingEnabled={false} />;
}
