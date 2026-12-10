import {useEffect, useState} from 'react';
import {useKeyboard} from '@opentui/react';
import {ErrorPanel, toast} from '../../components/index.js';
import {UnsavedChangesModal} from '../../components/unsaved-changes-modal.js';
import {ProviderFormView} from './ProviderFormView.js';
import type {ProviderFormAdapter, ProviderFormModelBase} from '../../types/provider-form-adapter.js';
import type {FormField} from '../../components/form/field-types.js';
import {loadAgyProviderProfile, saveAgyProviderProfile} from '../../services/agy-provider-service.js';
import {parseAgySettingsText} from '../../core/agy-settings.js';
import type {AgyProviderProfile} from '../../core/agy-provider.js';
import type {AgyEnvironmentStore} from '../../core/agy-environment.js';

type Values = {
	readonly profileKey: string;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly model: string;
	readonly customModelsConfig?: AgyProviderProfile['customModelsConfig'];
	readonly activateAfterSave: boolean;
};
type Model = ProviderFormModelBase<Values> & {readonly mode: 'add' | 'edit'};
type Input = {readonly mode: 'add' | 'edit'; readonly values: Values};
const textOf = (values: Values) => JSON.stringify({model: values.model, customModelsConfig: values.customModelsConfig}, null, 2);
const profileOf = (values: Values): AgyProviderProfile => ({
	model: values.model,
	customModelsConfig: values.customModelsConfig,
	env: {GEMINI_API_KEY: values.apiKey, ...(values.baseUrl.trim() ? {GOOGLE_GEMINI_BASE_URL: values.baseUrl.trim()} : {})}
});
function fieldsOf(values: Values, edit: boolean): readonly FormField[] {
	return [
		{id: 'profileKey', type: edit ? 'readonly' : 'text', label: '文件名', value: values.profileKey},
		{id: 'baseUrl', type: 'text', label: 'Base URL', value: values.baseUrl, helpText: 'Gemini 兼容端点；留空使用 Google 默认端点。'},
		{id: 'apiKey', type: 'secret', label: 'API Key', value: values.apiKey},
		{
			id: 'model',
			type: 'text',
			label: '模型 label',
			value: values.model,
			helpText: '留空使用原生默认模型；自定义模型在下方 JSON 中定义。'
		},
		...(!edit
			? [
					{
						id: 'activateAfterSave',
						type: 'radio' as const,
						label: '保存后激活',
						value: String(values.activateAfterSave),
						options: [
							{value: 'false', label: '否'},
							{value: 'true', label: '是'}
						]
					}
				]
			: [])
	];
}
const buildForm = ({mode, values}: Input): Model => ({mode, values, fields: fieldsOf(values, mode === 'edit')});
const adapter: ProviderFormAdapter<Input, Values, Model> = {
	title: model => (model.mode === 'add' ? '添加供应商' : '编辑供应商'),
	textLabel: '模型配置（JSON）',
	textHelpText: '自定义模型 modelName 使用 gemini-api://<base_url>/models/<model>。激活写入用户环境，新终端生效。',
	savedMessage: () => '供应商已保存',
	valuesToRecord: values => ({
		profileKey: values.profileKey,
		baseUrl: values.baseUrl,
		apiKey: values.apiKey,
		model: values.model,
		activateAfterSave: String(values.activateAfterSave)
	}),
	recordToValues: (record, fallback) => ({
		...fallback,
		profileKey: record.profileKey ?? fallback.profileKey,
		baseUrl: record.baseUrl ?? fallback.baseUrl,
		apiKey: record.apiKey ?? fallback.apiKey,
		model: record.model ?? fallback.model,
		activateAfterSave: record.activateAfterSave === 'true'
	}),
	buildText: textOf,
	parseText: (base, raw) => {
		const parsed = parseAgySettingsText(raw, 'models');
		return parsed.ok
			? {ok: true, values: {...base, model: parsed.data.model ?? '', customModelsConfig: parsed.data.customModelsConfig}}
			: parsed;
	},
	makeProviderTypeInput: () => ({mode: 'add', values: {profileKey: '', baseUrl: '', apiKey: '', model: '', activateAfterSave: false}}),
	makeSubmitInput: model => ({mode: model.mode, values: model.values})
};

type Props = {
	readonly active: boolean;
	readonly profileKey?: string;
	readonly environment?: AgyEnvironmentStore;
	readonly onSubModeChange?: (mode: string) => void;
	readonly onCancel: () => void;
	readonly onSaved: (message: string, warning?: string) => void;
};
export function AgyProviderFormView({active, profileKey, environment, onSubModeChange, onCancel, onSaved}: Props) {
	const [loaded] = useState(() => {
		const result = profileKey ? loadAgyProviderProfile(profileKey) : {ok: true as const, data: {env: {}} as AgyProviderProfile};
		if (!result.ok) return result;
		const p = result.data;
		return {
			ok: true as const,
			data: buildForm({
				mode: profileKey ? 'edit' : 'add',
				values: {
					profileKey: profileKey ?? '',
					baseUrl: p.env.GOOGLE_GEMINI_BASE_URL ?? '',
					apiKey: p.env.GEMINI_API_KEY ?? '',
					model: p.model ?? '',
					customModelsConfig: p.customModelsConfig,
					activateAfterSave: false
				}
			})
		};
	});
	const [pending, setPending] = useState<{text: string; values: Values} | null>(null);
	useEffect(() => {
		if (active) onSubModeChange?.(pending ? 'unsaved-confirm' : 'form');
	}, [active, onSubModeChange, pending]);
	useKeyboard(event => {
		if (active && !loaded.ok && event.name === 'escape') onCancel();
	});
	if (!loaded.ok) return <ErrorPanel message={loaded.error} />;
	const model = loaded.data;
	const save = (_input: Input, values: Values) =>
		saveAgyProviderProfile(profileKey ?? values.profileKey.trim(), JSON.stringify(profileOf(values)), model.mode, {
			activate: values.activateAfterSave,
			environment
		});
	return (
		<>
			<ProviderFormView
				model={model}
				active={active && !pending}
				adapter={adapter}
				buildForm={buildForm}
				validate={() => []}
				save={save}
				onCancel={onCancel}
				onSaved={onSaved}
				onDraftCancel={(text, values) => {
					if (text === textOf(model.values) && JSON.stringify(values) === JSON.stringify(model.values)) onCancel();
					else setPending({text, values});
				}}
			/>
			{pending ? (
				<UnsavedChangesModal
					onSave={() => {
						const parsed = adapter.parseText(pending.values, pending.text);
						if (!parsed.ok) {
							toast.error(parsed.error);
							return;
						}
						const saved = save({mode: model.mode, values: parsed.values}, parsed.values);
						if (saved.ok) onSaved('供应商已保存', saved.warning);
						else toast.error(saved.error);
					}}
					onDiscard={onCancel}
					onCancel={() => setPending(null)}
				/>
			) : null}
		</>
	);
}
