import {useState} from 'react';
import {useKeyboard} from '@opentui/react';
import {Modal} from './modal.js';
import {colors} from '../theme/index.js';
import {UNSAVED_COMMANDS, unsavedBindings} from '../config/keybindings.js';
import {matchesKeyBinding} from '../utils/keyboard.js';
import {viewShortcuts} from '../state/shortcuts.js';

export function UnsavedChangesModal({
	onSave,
	onDiscard,
	onCancel
}: {
	readonly onSave: () => void;
	readonly onDiscard: () => void;
	readonly onCancel: () => void;
}) {
	const [selected, setSelected] = useState(0);
	const labels = ['保存并返回', '放弃修改', '取消，继续编辑'];
	useKeyboard(event => {
		const matches = (command: string) =>
			unsavedBindings.some(
				binding => binding.cmd === command && typeof binding.key === 'string' && matchesKeyBinding(event, binding.key)
			);
		if (matches(UNSAVED_COMMANDS.CANCEL)) {
			onCancel();
			return;
		}
		if (matches(UNSAVED_COMMANDS.UP)) setSelected(index => (index + 2) % 3);
		if (matches(UNSAVED_COMMANDS.DOWN)) setSelected(index => (index + 1) % 3);
		if (matches(UNSAVED_COMMANDS.CONFIRM)) [onSave, onDiscard, onCancel][selected]!();
	});
	return (
		<Modal
			active
			title="未保存的编辑"
			hint={viewShortcuts('config', 'unsaved-confirm')
				.map(shortcut => `${shortcut.key} ${shortcut.label}`)
				.join('  ')}
		>
			{labels.map((label, index) => (
				<text
					key={label}
					fg={selected === index ? colors.primary : colors.muted}
				>{`${selected === index ? '›' : ' '} ${label}`}</text>
			))}
		</Modal>
	);
}
