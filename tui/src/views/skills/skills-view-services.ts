import {toast} from '../../components/index.js';
import {bindExecSignal} from '../../core/exec.js';
import type {SkillsExecFn} from '../../core/skills-actions.js';
import {transitionSkillAgents} from '../../services/skills-adoption.js';
import {
	cleanupConfirmedReplacementSnapshots,
	installSearchResultsToTargets,
	searchSkillCatalogue,
	uninstallSkillInstances,
	updateSkillInstances
} from '../../services/skills-service.js';
import {createSkillsDetectionRunner, runSkillsDetection} from '../../services/view-detection.js';
import type {SkillsViewServices} from './skills-view-types.js';

export function createSkillsViewServices(exec?: SkillsExecFn): SkillsViewServices {
	return {
		searchSkills: query => searchSkillCatalogue(query),
		installBatchToTargets: (results, targets, onProgress, installed, signal) =>
			installSearchResultsToTargets(results, targets, onProgress, signal ? bindExecSignal(signal, exec) : exec, {
				...(installed ? {installed} : {})
			}),
		finalizeReplacementSnapshots: (replacements, confirmedKeys) => cleanupConfirmedReplacementSnapshots(replacements, confirmedKeys),
		transitionAgents: (item, target, onProgress, signal, installed) =>
			transitionSkillAgents(item, target, onProgress, signal ? bindExecSignal(signal, exec) : exec, {installed}),
		updateInstances: (items, onProgress, signal) =>
			updateSkillInstances(items, onProgress, signal ? bindExecSignal(signal, exec) : exec),
		uninstallInstances: (items, allItems, onProgress, signal) =>
			uninstallSkillInstances(items, allItems, onProgress, signal ? bindExecSignal(signal, exec) : exec),
		createDetectionRunner: onChange => createSkillsDetectionRunner(onChange),
		runDetection: runner => runSkillsDetection(runner, exec, message => toast.warning(message))
	};
}
