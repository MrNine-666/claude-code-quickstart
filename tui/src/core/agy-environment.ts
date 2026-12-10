import {spawnSync} from 'node:child_process';
import {existsSync, lstatSync, readFileSync, unlinkSync} from 'node:fs';
import {basename, join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {ccqDir, resolveHome} from './paths.js';
import {atomicWrite, SECRET_FILE_MODE} from './fs-utils.js';
import {isAgyObject, isAgySafePath} from './agy-settings.js';

const KEYS = ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH'] as const;
export type AgyEnvironmentValues = Partial<Record<(typeof KEYS)[number], string>>;
export type AgyEnvironmentStore = {
	readonly read: () => AgyEnvironmentValues;
	/** Transactional: restore environment/startup files if persistence fails. */
	readonly write: (values: AgyEnvironmentValues) => void;
};
type Options = {
	readonly platform?: NodeJS.Platform;
	readonly shell?: string;
	readonly run?: (script: string, input?: string) => string;
};
const BEGIN = '# >>> ccq agy environment >>>';
const END = '# <<< ccq agy environment <<<';
const FAILED = '用户环境无法读取或写入，请检查权限与受管配置';
const WINDOWS_ENCODING =
	"$ErrorActionPreference='Stop'; [Console]::InputEncoding=New-Object Text.UTF8Encoding; [Console]::OutputEncoding=New-Object Text.UTF8Encoding;";
export class AgyEnvironmentWriteError extends Error {
	constructor(readonly restored: boolean) {
		super(restored ? FAILED : '用户环境写入失败且恢复未确认，请检查受管环境配置');
	}
}
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function parseValues(value: unknown): AgyEnvironmentValues {
	if (
		!isAgyObject(value) ||
		Object.entries(value).some(
			([key, item]) => !(KEYS as readonly string[]).includes(key) || typeof item !== 'string' || item.includes('\0')
		)
	)
		throw new Error(FAILED);
	return value as AgyEnvironmentValues;
}
function shellText(values: AgyEnvironmentValues, fish: boolean): string {
	return (
		'# Managed by ccq: agy\n' +
		KEYS.map(key => {
			const value = values[key];
			if (fish) return value === undefined ? `set -e ${key}` : `set -gx ${key} ${quote(value)}`;
			return value === undefined ? `unset ${key}` : `export ${key}=${quote(value)}`;
		}).join('\n') +
		'\n'
	);
}
function updateBlock(text: string, block: string): string {
	const start = text.indexOf(BEGIN),
		end = text.indexOf(END);
	if (start < 0 && end < 0) return text + (text && !text.endsWith('\n') ? '\n' : '') + block + '\n';
	if (start < 0 || end < start || text.indexOf(BEGIN, start + BEGIN.length) >= 0 || text.indexOf(END, end + END.length) >= 0)
		throw new Error(FAILED);
	return text.slice(0, start) + block + text.slice(end + END.length);
}

export function createAgyEnvironmentStore(options: Options = {}): AgyEnvironmentStore {
	const platform = options.platform ?? process.platform;
	const root = join(ccqDir(), 'agy');
	const statePath = join(root, 'environment.json');
	const shell = basename(options.shell ?? process.env.SHELL ?? '/bin/bash');
	const fish = shell === 'fish';
	const scriptPath = join(root, fish ? 'environment.fish' : 'environment.sh');
	const home = resolveHome();
	const startupPaths = () => {
		if (shell === 'fish')
			return [
				join(
					process.env.CCQ_HOME ? join(home, '.config') : process.env.XDG_CONFIG_HOME || join(home, '.config'),
					'fish/conf.d/ccq-agy.fish'
				)
			];
		if (shell === 'zsh') {
			const zdir = process.env.CCQ_HOME ? home : process.env.ZDOTDIR || home;
			return [join(zdir, '.zshrc'), join(zdir, '.zprofile')];
		}
		if (shell !== 'bash' && shell !== 'sh') throw new Error('暂不支持此 shell 的持久环境配置');
		const login = ['.bash_profile', '.bash_login', '.profile'].find(name => existsSync(join(home, name))) ?? '.profile';
		return shell === 'sh' ? [join(home, '.profile')] : [join(home, '.bashrc'), join(home, login)];
	};
	const block = `${BEGIN}\n${fish ? `source ${quote(scriptPath.replaceAll('\\', '/'))}` : `. ${quote(scriptPath.replaceAll('\\', '/'))}`}\n${END}`;
	const run =
		options.run ??
		((script: string, input?: string) => {
			// CCQ_HOME is the test-home boundary, not an isolated Windows registry hive.
			if (process.env.CCQ_HOME) throw new Error('隔离 HOME 下禁止访问真实 Windows 用户环境');
			const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
			const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
				input,
				encoding: 'utf8',
				timeout: 5000,
				windowsHide: true
			});
			if (result.error || result.status !== 0) throw new Error(FAILED);
			return result.stdout;
		});
	const readWindows = () =>
		parseValues(
			JSON.parse(
				run(
					`${WINDOWS_ENCODING} $v=@{}; foreach($k in @('${KEYS.join("','")}')) { $x=[Environment]::GetEnvironmentVariable($k,'User'); if($null -ne $x) {$v[$k]=$x} }; ConvertTo-Json -InputObject $v -Compress`
				)
			)
		);
	const writeWindows = (values: AgyEnvironmentValues) => {
		run(
			`${WINDOWS_ENCODING} $v=([Console]::In.ReadToEnd() | ConvertFrom-Json); foreach($k in @('${KEYS.join("','")}')) { [Environment]::SetEnvironmentVariable($k,$v.$k,'User') }`,
			JSON.stringify(values)
		);
	};
	const readText = (path: string): string | null => {
		if (!isAgySafePath(path)) throw new Error(FAILED);
		return existsSync(path) ? readFileSync(path, 'utf8') : null;
	};
	const readState = (): AgyEnvironmentValues | null => {
		const text = readText(statePath);
		return text === null ? null : parseValues(JSON.parse(text));
	};
	return {
		read() {
			const state = readState();
			if (state === null) return {};
			if (platform === 'win32') {
				const actual = readWindows();
				if (!isDeepStrictEqual(actual, state)) throw new Error('用户环境已在外部改变，请重新激活供应商');
			} else {
				if (readText(scriptPath) !== shellText(state, fish)) throw new Error(FAILED);
				if (startupPaths().some(path => !readText(path)?.includes(block))) return {};
			}
			return state;
		},
		write(values) {
			parseValues(values);
			const previousState = readState();
			if (Object.keys(values).length === 0 && previousState === null) return;
			const beforeWindows = platform === 'win32' ? readWindows() : null;
			if (beforeWindows && Object.keys(values).length === 0 && !isDeepStrictEqual(beforeWindows, previousState))
				throw new Error('用户环境已在外部改变，拒绝清除');
			const updates = [{path: statePath, text: JSON.stringify(values, null, 2), secret: true}];
			if (platform !== 'win32') {
				for (const style of [false, true]) {
					const path = join(root, style ? 'environment.fish' : 'environment.sh');
					const previousScript = readText(path);
					if (style !== fish && previousScript === null) continue;
					if (previousState && previousScript !== null && previousScript !== shellText(previousState, style))
						throw new Error(FAILED);
					updates.push({path, text: shellText(values, style), secret: true});
				}
				for (const path of startupPaths()) updates.push({path, text: updateBlock(readText(path) ?? '', block), secret: false});
			}
			const snapshots = updates.map(({path}) => ({
				path,
				text: readText(path),
				mode: existsSync(path) ? lstatSync(path).mode & 0o777 : SECRET_FILE_MODE
			}));
			try {
				if (platform === 'win32') writeWindows(values);
				for (const update of updates) atomicWrite(update.path, update.text, update.secret ? {mode: SECRET_FILE_MODE} : {});
			} catch {
				let restored = true;
				for (const snapshot of snapshots.reverse()) {
					try {
						if (snapshot.text === null) {
							if (existsSync(snapshot.path)) unlinkSync(snapshot.path);
						} else atomicWrite(snapshot.path, snapshot.text, {mode: snapshot.mode});
					} catch {
						restored = false;
					}
				}
				if (beforeWindows) {
					try {
						writeWindows(beforeWindows);
					} catch {
						restored = false;
					}
				}
				throw new AgyEnvironmentWriteError(restored);
			}
		}
	};
}
