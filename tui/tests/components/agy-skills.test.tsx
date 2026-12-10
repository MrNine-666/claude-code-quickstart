import {expect, test} from 'bun:test';
import {act} from 'react';
import {testRender} from '@opentui/react/test-utils';
import {createInitialSkillsViewState, type SkillsViewState} from '../../src/state/skills-view-state.js';
import {SkillsInstallTargetModal, SkillsTopologyConfirmModal} from '../../src/views/skills/SkillsModals.js';
import {SkillsHomeView} from '../../src/views/skills/SkillsHomeView.js';
import {groupInstalledSkillItems} from '../../src/core/skills-installed.js';
const [item] = groupInstalledSkillItems([
	{
		name: 'demo',
		path: '/home/test/.gemini/config/skills/demo',
		scope: 'global',
		agents: ['Antigravity', 'Antigravity CLI'],
		source: 'owner/repo'
	}
]);
async function frame(node: React.ReactNode) {
	const setup = await testRender(node, {width: 100, height: 32});
	try {
		for (let i = 0; i < 3; i++) await act(async () => await setup.renderOnce());
		return setup.captureCharFrame();
	} finally {
		act(() => setup.renderer.destroy());
	}
}
test('安装与管理只有一个 Antigravity 目标，卡片合并 App/CLI badge，确认说明共享影响', async () => {
	const view: SkillsViewState = {
		...createInitialSkillsViewState(),
		installed: [item!],
		pendingInstanceId: item!.id,
		mode: 'manage-inject',
		installDraft: {cc: false, cx: false, agy: true},
		targetIndex: 2
	};
	const modal = await frame(<SkillsInstallTargetModal view={view} />);
	expect(modal).toContain('› Antigravity');
	expect(modal).not.toContain('App/CLI');
	expect(modal.match(/Antigravity/g)).toHaveLength(1);
	const home = await frame(<SkillsHomeView view={{...view, mode: 'list'}} active dispatch={() => {}} />);
	expect(home).toContain('● Antigravity');
	expect(home.match(/Antigravity/g)).toHaveLength(1);
	const confirm = await frame(
		<SkillsTopologyConfirmModal view={{...view, mode: 'confirm-topology-change', installDraft: {cc: false, cx: true, agy: true}}} />
	);
	expect(confirm).not.toContain('App/CLI');
	expect(confirm).not.toContain('安全备份');
	expect(confirm).toContain('本次新增：Codex / Pi');
});
