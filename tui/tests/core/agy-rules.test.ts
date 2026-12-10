import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {createTempHome} from '../helpers/temp-home.js';

let home: ReturnType<typeof createTempHome>;
beforeEach(() => {
	home = createTempHome('ccq-agy-rules-');
});
afterEach(() => {
	home.restore();
	home.cleanup();
});
function seed(relative: string, content: string): string {
	const path = join(home.path, '.gemini', ...relative.split('/'));
	mkdirSync(dirname(path), {recursive: true});
	writeFileSync(path, content);
	return path;
}

test('同名不同来源的全局规则分别列出、读取与保存，不拼接覆盖', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	const root = seed('AGENTS.md', 'ROOT');
	const config = seed('config/AGENTS.md', 'CONFIG');
	seed('config/rules/db.md', '---\ntrigger: always_on\n---\nDB');
	const listed = rules.listAgyRules();
	expect(listed.files.map(file => [file.id, file.state])).toEqual([
		['AGENTS.md', 'file'],
		['GEMINI.md', 'missing'],
		['config/AGENTS.md', 'file'],
		['config/GEMINI.md', 'missing'],
		['config/rules/db.md', 'file']
	]);
	expect(rules.readAgyRule('config/AGENTS.md')).toEqual({ok: true, data: 'CONFIG'});
	expect(rules.saveAgyRule('config/AGENTS.md', 'CONFIG-2').ok).toBe(true);
	expect(readFileSync(config, 'utf8')).toBe('CONFIG-2');
	expect(readFileSync(root, 'utf8')).toBe('ROOT');
	expect(rules.saveAgyRule('GEMINI.md', 'NEW').ok).toBe(true);
	expect(readFileSync(join(home.path, '.gemini/GEMINI.md'), 'utf8')).toBe('NEW');
	expect(existsSync(join(home.path, '.claude/CLAUDE.md'))).toBe(false);
});

test('模块规则按原生 frontmatter 校验；无效既有规则如实标记且不被修造，未知键原样保存', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	const invalid = seed('config/rules/legacy.md', '---\ntrigger: alwaysOn\n---\nKEEP');
	seed('config/rules/manual.md', '---\ntrigger: manual\n---\nM');
	seed('config/rules/nested/deep.md', 'NOT MANAGED');
	seed('config/rules/notes.txt', 'NOT A RULE');
	const listed = rules.listAgyRules().files.filter(file => file.kind === 'module');
	expect(listed.map(file => file.id)).toEqual(['config/rules/legacy.md', 'config/rules/manual.md']);
	expect(listed[0]?.issue).toContain('trigger');
	expect(listed[1]?.trigger).toBe('manual');
	expect(readFileSync(invalid, 'utf8')).toBe('---\ntrigger: alwaysOn\n---\nKEEP');
	for (const content of ['NO FRONTMATTER', '---\ntrigger: model_decision\n---\n', '---\ntrigger: glob\ndescription: x\n---\n']) {
		expect(rules.saveAgyRule('config/rules/legacy.md', content).ok).toBe(false);
	}
	expect(readFileSync(invalid, 'utf8')).toBe('---\ntrigger: alwaysOn\n---\nKEEP');
	const valid = '---\r\ntrigger: glob\r\nglob: "*.ts, *.tsx"\r\nowner: team # unknown\r\n---\r\nBODY';
	expect(rules.saveAgyRule('config/rules/legacy.md', valid).ok).toBe(true);
	expect(readFileSync(invalid, 'utf8')).toBe(valid);
	expect(rules.saveAgyRule('config/rules/nested/deep.md', '---\ntrigger: always_on\n---\n').ok).toBe(false);
	expect(rules.saveAgyRule('../escape.md', 'X').ok).toBe(false);
});

test('新建单个模块规则不覆盖已有文件；删除只针对选中的普通文件，不删目录', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	seed('config/rules/exists.md', '---\ntrigger: always_on\n---\n');
	seed('config/rules/nested/deep.md', 'KEEP');
	expect(rules.createAgyModuleRuleId('frontend')).toEqual({ok: true, data: 'config/rules/frontend.md'});
	expect(rules.createAgyModuleRuleId('exists.md').ok).toBe(false);
	for (const bad of ['', '../x', 'a/b', 'con']) expect(rules.createAgyModuleRuleId(bad).ok).toBe(false);
	expect(existsSync(join(home.path, '.gemini/config/rules/frontend.md'))).toBe(false);
	expect(rules.deleteAgyRule('config/rules/exists.md').ok).toBe(true);
	expect(existsSync(join(home.path, '.gemini/config/rules/exists.md'))).toBe(false);
	expect(rules.deleteAgyRule('config/rules/exists.md').ok).toBe(false);
	expect(rules.deleteAgyRule('config/rules/nested').ok).toBe(false);
	expect(readFileSync(join(home.path, '.gemini/config/rules/nested/deep.md'), 'utf8')).toBe('KEEP');
	mkdirSync(join(home.path, '.gemini/config/GEMINI.md'), {recursive: true});
	expect(rules.deleteAgyRule('config/GEMINI.md').ok).toBe(false);
	expect(existsSync(join(home.path, '.gemini/config/GEMINI.md'))).toBe(true);
});

test('规则路径链上的链接或 junction 只标记身份，不跟随读写或删除越界目标', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	const external = join(home.path, 'external');
	mkdirSync(join(external, 'rules'), {recursive: true});
	writeFileSync(join(external, 'AGENTS.md'), 'EXTERNAL');
	writeFileSync(join(external, 'rules/x.md'), '---\ntrigger: always_on\n---\nEXTERNAL');
	mkdirSync(join(home.path, '.gemini'), {recursive: true});
	symlinkSync(external, join(home.path, '.gemini/config'), process.platform === 'win32' ? 'junction' : 'dir');
	seed('AGENTS.md', 'ROOT');
	const listed = rules.listAgyRules();
	expect(listed.files.find(file => file.id === 'config/AGENTS.md')?.state).toBe('unsafe');
	expect(listed.files.some(file => file.id === 'config/rules/x.md')).toBe(false);
	expect(listed.warning).toContain('config/rules');
	expect(rules.readAgyRule('config/AGENTS.md').ok).toBe(false);
	expect(rules.saveAgyRule('config/AGENTS.md', 'HIJACK').ok).toBe(false);
	expect(rules.deleteAgyRule('config/rules/x.md').ok).toBe(false);
	expect(readFileSync(join(external, 'AGENTS.md'), 'utf8')).toBe('EXTERNAL');
	expect(existsSync(join(external, 'rules/x.md'))).toBe(true);
	expect(rules.readAgyRule('AGENTS.md')).toEqual({ok: true, data: 'ROOT'});
});
