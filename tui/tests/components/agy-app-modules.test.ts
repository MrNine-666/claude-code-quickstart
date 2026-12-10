import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createTempHome} from '../helpers/temp-home.js';

test('真实 App：Antigravity 上下文逐个进入 MCP、Skills、扩展、系统设置与工具', () => {
	const home = createTempHome('ccq-agy-modules-host-');
	try {
		const result = spawnSync(process.execPath, [fileURLToPath(new URL('../helpers/agy-app-modules-probe.tsx', import.meta.url))], {
			env: {...process.env},
			encoding: 'utf8',
			timeout: 30_000
		});
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain('real App module walk probe passed');
	} finally {
		home.restore();
		home.cleanup();
	}
}, 30_000);
