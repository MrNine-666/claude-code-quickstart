import {lstatSync, readdirSync, readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {isAgySafePath, type AgyResult} from './agy-settings.js';
import {atomicWrite} from './fs-utils.js';
import {resolveHome} from './paths.js';

// Antigravity App/CLI 共用的全局规则：四个固定 standalone 与 config/rules 直接子 .md。
// identity 是 ~/.gemini 下的 POSIX 相对路径；项目、插件、manifest/includes 不在受管范围。

export const AGY_STANDALONE_RULES = ['AGENTS.md', 'GEMINI.md', 'config/AGENTS.md', 'config/GEMINI.md'] as const;
const MODULE_DIR = 'config/rules';
// 前缀大小写敏感：Windows 上 CONFIG/rules 与 config/rules 是同一目录，不能成为两个 identity。
const MODULE_RULE = /^config\/rules\/[^/\\:*?"<>|]+\.[mM][dD]$/;
const TRIGGERS = ['always_on', 'model_decision', 'glob', 'manual'];
const UNSAFE = '规则路径是链接或非普通文件，已拒绝操作';

export type AgyRuleFile = {
	readonly id: string;
	readonly kind: 'standalone' | 'module';
	readonly state: 'missing' | 'file' | 'unsafe';
	/** 模块规则 frontmatter 问题：原生会忽略该规则。 */
	readonly issue?: string;
	readonly trigger?: string;
};

export function agyRulesRoot(): string {
	return join(resolveHome(), '.gemini');
}
export function isAgyRuleId(id: string): boolean {
	return (AGY_STANDALONE_RULES as readonly string[]).includes(id) || MODULE_RULE.test(id);
}
export function agyRulePath(id: string): string {
	return join(agyRulesRoot(), ...id.split('/'));
}

function field(frontmatter: string, key: string): string | undefined {
	const raw = new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'm').exec(frontmatter)?.[1]?.trim();
	if (raw === undefined) return undefined;
	const quoted = /^(["'])(.*)\1$/.exec(raw);
	return quoted ? quoted[2] : raw.replace(/\s+#.*$/, '');
}

function frontmatterOf(content: string): string | undefined {
	return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
}

/** 按原生规则 frontmatter 语义校验模块规则；只检查，不改写未知键或正文。 */
export function agyModuleRuleIssue(content: string): string | null {
	const frontmatter = frontmatterOf(content);
	if (frontmatter === undefined) return '缺少 YAML frontmatter';
	const trigger = field(frontmatter, 'trigger');
	if (!trigger || !TRIGGERS.includes(trigger)) return 'trigger 必须为 always_on、model_decision、glob 或 manual';
	if (trigger === 'model_decision' && !field(frontmatter, 'description')) return 'model_decision 规则必须填写 description';
	if (trigger === 'glob' && !(field(frontmatter, 'globs') || field(frontmatter, 'glob'))) return 'glob 规则必须填写 globs';
	return null;
}

function inspect(id: string): AgyRuleFile {
	const kind = id.startsWith(`${MODULE_DIR}/`) ? 'module' : 'standalone';
	const path = agyRulePath(id);
	if (!isAgySafePath(path)) return {id, kind, state: 'unsafe'};
	try {
		lstatSync(path);
	} catch {
		return {id, kind, state: 'missing'};
	}
	if (kind === 'standalone') return {id, kind, state: 'file'};
	try {
		const content = readFileSync(path, 'utf8');
		const issue = agyModuleRuleIssue(content);
		return {id, kind, state: 'file', ...(issue ? {issue} : {trigger: field(frontmatterOf(content) ?? '', 'trigger')})};
	} catch {
		return {id, kind, state: 'unsafe'};
	}
}

export function listAgyRules(): {readonly files: readonly AgyRuleFile[]; readonly warning?: string} {
	const files = AGY_STANDALONE_RULES.map(inspect);
	const dir = join(agyRulesRoot(), ...MODULE_DIR.split('/'));
	if (!isAgySafePath(dir, 'directory')) return {files, warning: `${MODULE_DIR} 是链接或非目录，模块规则未列出`};
	let names: string[] = [];
	try {
		names = readdirSync(dir).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return {files, warning: `${MODULE_DIR} 无法读取`};
	}
	const modules = names.map(name => `${MODULE_DIR}/${name}`).filter(isAgyRuleId);
	return {files: [...files, ...modules.map(inspect)]};
}

function checked(id: string): AgyResult<string> {
	if (!isAgyRuleId(id)) return {ok: false, error: '不受管的规则路径'};
	const path = agyRulePath(id);
	return isAgySafePath(path) ? {ok: true, data: path} : {ok: false, error: UNSAFE};
}

/** 读取规则；缺失返回空字符串，仅在保存时创建。 */
export function readAgyRule(id: string): AgyResult<string> {
	const path = checked(id);
	if (!path.ok) return path;
	try {
		return {ok: true, data: readFileSync(path.data, 'utf8')};
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {ok: true, data: ''} : {ok: false, error: '规则文件无法读取'};
	}
}

/** 新模块规则 identity；不写盘，已存在时拒绝以免覆盖。 */
export function createAgyModuleRuleId(name: string): AgyResult<string> {
	const base = name.trim().replace(/\.md$/i, '');
	if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(base) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base))
		return {ok: false, error: '规则文件名只能包含字母、数字、点、下划线与连字符'};
	const id = `${MODULE_DIR}/${base}.md`;
	const file = inspect(id);
	return file.state === 'missing' ? {ok: true, data: id} : {ok: false, error: '规则文件已存在'};
}

export function saveAgyRule(id: string, content: string): AgyResult<void> {
	const path = checked(id);
	if (!path.ok) return path;
	const issue = id.startsWith(`${MODULE_DIR}/`) ? agyModuleRuleIssue(content) : null;
	if (issue) return {ok: false, error: issue};
	try {
		atomicWrite(path.data, content);
		return {ok: true, data: undefined};
	} catch {
		return {ok: false, error: '规则文件写入失败，请检查目录权限'};
	}
}

/** 删除单个受管普通文件；不删目录、不跟随链接。 */
export function deleteAgyRule(id: string): AgyResult<void> {
	const path = checked(id);
	if (!path.ok) return path;
	try {
		if (!lstatSync(path.data).isFile()) return {ok: false, error: UNSAFE};
		unlinkSync(path.data);
		return {ok: true, data: undefined};
	} catch {
		return {ok: false, error: '规则文件不存在或无法删除'};
	}
}
