import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createTempHome} from '../helpers/temp-home.js';

test('真实 App：第四上下文切换、未保存保护与未接入规则反馈', () => {
	const home = createTempHome('ccq-agy-app-host-');
	try {
		const result = spawnSync(process.execPath, [fileURLToPath(new URL('../helpers/agy-app-probe.tsx', import.meta.url))], {
			env: {...process.env},
			encoding: 'utf8',
			timeout: 30_000
		});
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain('real App context/dirty/navigation probe passed');
	} finally {
		home.restore();
		home.cleanup();
	}
});
