import type {CodePreviewFiletype} from '../code-preview.js';
import type {EditorFiletype} from '../editor/TextareaEditor.js';

export type ManagedDocumentSnapshot = {
	readonly content: string;
	readonly hasContent: boolean;
	readonly previewContent: string;
};

export type ManagedDocumentSaveResult = {
	readonly ok: boolean;
	readonly error?: string;
	readonly warning?: string;
};

export type ManagedDocumentImportResult =
	| {readonly ok: true; readonly text: string; readonly message: string}
	| {readonly ok: false; readonly error: string};

export type ManagedDocumentOpenResult = {readonly ok: true} | {readonly ok: false; readonly error: string};

/** 新增：文件缺失时创建并交给外部应用；created=false 表示文件已存在、只打开。 */
export type ManagedDocumentCreateResult = {readonly ok: true; readonly created: boolean} | {readonly ok: false; readonly error: string};

export type ManagedDocumentAdapter = {
	readonly key: string;
	readonly title: string;
	readonly subtitle: string;
	readonly emptyMessage: string;
	readonly emptyHintLabel: string;
	readonly editorTitle: string;
	readonly recommendationTitle?: string;
	readonly recommendationUnavailableMessage?: string;
	readonly recommendationContent?: string;
	readonly previewFiletype: CodePreviewFiletype;
	readonly recommendationFiletype?: CodePreviewFiletype;
	readonly editorFiletype: EditorFiletype;
	readonly editorIsJson?: boolean;
	readonly saveSuccessMessage: string;
	readonly openSuccessMessage?: string;
	readonly load: () => ManagedDocumentSnapshot;
	readonly createInitial: () => string;
	readonly importInto?: (editorText: string) => ManagedDocumentImportResult;
	readonly openExternal?: () => Promise<ManagedDocumentOpenResult>;
	/** 只预览页面的新增入口（空页按 a）；不提供内嵌编辑。 */
	readonly create?: () => Promise<ManagedDocumentCreateResult>;
	readonly createSuccessMessage?: string;
	readonly save: (content: string) => ManagedDocumentSaveResult;
};
