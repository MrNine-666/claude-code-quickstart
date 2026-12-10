import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createTempHome} from '../helpers/temp-home.js';

// 四侧配置文件与全局规则的“新增”：只在文件缺失时创建初始内容，之后由外部应用编辑；绝不覆盖已有文件。
let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-document-create-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});
const at = (relative: string) => join(home.path, ...relative.split('/'));

test('配置文件新增：缺失时按格式创建最小合法文件，已存在不覆盖', async () => {
	const {createConfigFile} = await import('../../src/services/config-service.js');
	const expected = [
		['cc', '.claude/settings.json', '{}\n'],
		['cx', '.codex/config.toml', ''],
		['pi', '.pi/agent/settings.json', '{}\n']
	] as const;
	for (const [target, path, content] of expected) {
		expect(createConfigFile(target)).toEqual({ok: true, created: true});
		expect(readFileSync(at(path), 'utf8')).toBe(content);
		writeFileSync(at(path), 'USER-CONTENT');
		expect(createConfigFile(target)).toEqual({ok: true, created: false});
		expect(readFileSync(at(path), 'utf8')).toBe('USER-CONTENT');
	}
	expect(createConfigFile('agy')).toEqual({ok: true, created: true});
	expect(JSON.parse(readFileSync(at('.gemini/antigravity-cli/settings.json'), 'utf8'))).toEqual({});
	writeFileSync(at('.gemini/antigravity-cli/settings.json'), '{"gcp":{"project":"KEEP"}}');
	expect(createConfigFile('agy')).toEqual({ok: true, created: false});
	expect(readFileSync(at('.gemini/antigravity-cli/settings.json'), 'utf8')).toBe('{"gcp":{"project":"KEEP"}}');
});

test('全局规则新增：三侧缺失时创建空文件，已存在不覆盖', async () => {
	const {createRulesFile} = await import('../../src/services/prompts-service.js');
	for (const [target, path] of [
		['cc', '.claude/CLAUDE.md'],
		['cx', '.codex/AGENTS.md'],
		['pi', '.pi/agent/AGENTS.md']
	] as const) {
		expect(createRulesFile(target)).toEqual({ok: true, created: true});
		expect(readFileSync(at(path), 'utf8')).toBe('');
		writeFileSync(at(path), 'USER-RULE');
		expect(createRulesFile(target)).toEqual({ok: true, created: false});
		expect(readFileSync(at(path), 'utf8')).toBe('USER-RULE');
	}
});

test('agy 规则新增：固定文件创建空文件；模块规则按文件名创建并带 trigger 模板；拒绝重名、非法名与链接路径', async () => {
	const {createAgyRule, agyModuleRuleId} = await import('../../src/services/prompts-service.js');
	expect(createAgyRule('config/GEMINI.md')).toEqual({ok: true, created: true});
	expect(readFileSync(at('.gemini/config/GEMINI.md'), 'utf8')).toBe('');
	expect(agyModuleRuleId('frontend')).toEqual({ok: true, data: 'config/rules/frontend.md'});
	expect(agyModuleRuleId('db.md')).toEqual({ok: true, data: 'config/rules/db.md'});
	for (const bad of ['', '../x', 'a/b', 'con', '.hidden']) expect(agyModuleRuleId(bad).ok).toBe(false);
	expect(createAgyRule('config/rules/frontend.md')).toEqual({ok: true, created: true});
	expect(readFileSync(at('.gemini/config/rules/frontend.md'), 'utf8')).toBe('---\ntrigger: always_on\n---\n\n');
	expect(agyModuleRuleId('frontend').ok).toBe(false);
	writeFileSync(at('.gemini/config/rules/frontend.md'), 'USER-RULE');
	expect(createAgyRule('config/rules/frontend.md')).toEqual({ok: true, created: false});
	expect(readFileSync(at('.gemini/config/rules/frontend.md'), 'utf8')).toBe('USER-RULE');
	expect(createAgyRule('config/rules/nested/x.md').ok).toBe(false);
	// config 目录被重定向为链接时拒绝创建，不在外部目录落文件。
	const outside = at('outside');
	mkdirSync(outside, {recursive: true});
	const configDir = at('.gemini/config');
	renameSync(configDir, at('moved-config'));
	symlinkSync(outside, configDir, process.platform === 'win32' ? 'junction' : 'dir');
	expect(createAgyRule('config/AGENTS.md').ok).toBe(false);
	expect(existsSync(join(outside, 'AGENTS.md'))).toBe(false);
});
