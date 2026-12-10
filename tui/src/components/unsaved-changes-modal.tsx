import {useKeyboard} from '@opentui/react';
import {Modal} from './modal.js';
import {colors} from '../theme/index.js';
import {UNSAVED_COMMANDS, unsavedBindings} from '../config/keybindings.js';
import {matchesKeyBinding} from '../utils/keyboard.js';
import {unsavedShortcuts} from '../state/shortcuts.js';

/** 所有表单共用的未保存确认：一句提示，三个动作在底部快捷键区。弹窗独占输入。 */
export function UnsavedChangesModal({
	message = '有未保存的修改，是否保存后返回？',
	onSave,
	onDiscard,
	onCancel
}: {
	readonly message?: string;
	readonly onSave: () => void;
	readonly onDiscard: () => void;
	readonly onCancel: () => void;
}) {
	useKeyboard(event => {
		const matches = (command: string) =>
			unsavedBindings.some(
				binding => binding.cmd === command && typeof binding.key === 'string' && matchesKeyBinding(event, binding.key)
			);
		if (matches(UNSAVED_COMMANDS.CANCEL)) onCancel();
		else if (matches(UNSAVED_COMMANDS.SAVE)) onSave();
		else if (matches(UNSAVED_COMMANDS.DISCARD)) onDiscard();
		else return;
		event.preventDefault?.();
	});
	return (
		<Modal active title="未保存的编辑" width={52} shortcuts={unsavedShortcuts()}>
			<text fg={colors.text}>{message}</text>
		</Modal>
	);
}
