import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'ccq-startup-imports-'));
});
afterEach(() => rmSync(home, {recursive: true, force: true}));

// Both routes import the same App module graph as dev, without opening a real TUI or user config.
test.each([
	{args: ['--help'], expected: '用法:'},
	{args: [], expected: '此工具需要交互式终端（TTY）运行。'}
])(
	'source entry links and starts with $args',
	async ({args, expected}) => {
		const child = Bun.spawn([process.execPath, 'run', fileURLToPath(new URL('../../src/index.tsx', import.meta.url)), ...args], {
			env: {
				...process.env,
				CCQ_HOME: home,
				HOME: home,
				USERPROFILE: home,
				PI_CODING_AGENT_DIR: join(home, '.pi/agent'),
				TEMP: home,
				TMP: home
			},
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe'
		});
		const timeout = setTimeout(() => child.kill(), 10_000);
		try {
			const [stdout, stderr, code] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited
			]);
			expect(stderr).toBe('');
			expect(code).toBe(0);
			expect(stdout).toContain(expected);
		} finally {
			clearTimeout(timeout);
			child.kill();
		}
	},
	15_000
);
