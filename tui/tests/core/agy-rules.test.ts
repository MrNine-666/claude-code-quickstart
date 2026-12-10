import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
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

test('同名不同来源的全局规则分别列出与读取，不拼接；缺失文件读为空', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	seed('AGENTS.md', 'ROOT');
	seed('config/AGENTS.md', 'CONFIG');
	seed('config/rules/db.md', '---\ntrigger: always_on\n---\nDB');
	expect(rules.listAgyRules().files.map(file => [file.id, file.state])).toEqual([
		['AGENTS.md', 'file'],
		['GEMINI.md', 'missing'],
		['config/AGENTS.md', 'file'],
		['config/GEMINI.md', 'missing'],
		['config/rules/db.md', 'file']
	]);
	expect(rules.readAgyRule('AGENTS.md')).toEqual({ok: true, data: 'ROOT'});
	expect(rules.readAgyRule('config/AGENTS.md')).toEqual({ok: true, data: 'CONFIG'});
	expect(rules.readAgyRule('GEMINI.md')).toEqual({ok: true, data: ''});
	expect(rules.readAgyRule('../escape.md').ok).toBe(false);
});

test('模块规则按原生 frontmatter 如实标记；只列 config/rules 直接子 .md', async () => {
	const rules = await import('../../src/services/prompts-service.js');
	seed('config/rules/legacy.md', '---\ntrigger: alwaysOn\n---\nKEEP');
	seed('config/rules/manual.md', '---\ntrigger: manual\n---\nM');
	seed('config/rules/glob.md', '---\r\ntrigger: glob\r\nglob: "*.ts, *.tsx"\r\nowner: team # unknown\r\n---\r\nBODY');
	seed('config/rules/decide.md', '---\ntrigger: model_decision\n---\n');
	seed('config/rules/nested/deep.md', 'NOT MANAGED');
	seed('config/rules/notes.txt', 'NOT A RULE');
	const modules = rules.listAgyRules().files.filter(file => file.kind === 'module');
	expect(modules.map(file => file.id)).toEqual([
		'config/rules/decide.md',
		'config/rules/glob.md',
		'config/rules/legacy.md',
		'config/rules/manual.md'
	]);
	expect(modules[0]?.issue).toContain('description');
	expect(modules[1]).toMatchObject({trigger: 'glob'});
	expect(modules[1]?.issue).toBeUndefined();
	expect(modules[2]?.issue).toContain('trigger');
	expect(modules[3]?.trigger).toBe('manual');
});

test('规则路径链上的链接或 junction 只标记身份，不跟随读取越界目标', async () => {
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
	expect(rules.readAgyRule('AGENTS.md')).toEqual({ok: true, data: 'ROOT'});
});
