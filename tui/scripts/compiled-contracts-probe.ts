#!/usr/bin/env bun
import {loadContract, loadTextContract} from '../src/core/contracts.js';

type JsonObject = Record<string, unknown>;

function assertObject(name: string, value: unknown): asserts value is JsonObject {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`${name} 应加载为 JSON 对象`);
	}
}

function assertThrows(name: string, action: () => unknown): void {
	let threw = false;
	try {
		action();
	} catch {
		threw = true;
	}

	if (!threw) {
		throw new Error(`${name} 已清理出运行时内嵌 Map，不应加载成功`);
	}
}

try {
	const providers = loadContract('providers.json');
	assertObject('providers.json', providers);
	if (!('BuiltinProviders' in providers)) {
		throw new Error('providers.json 缺少 BuiltinProviders');
	}

	const mcpServers = loadContract('mcp-servers.json');
	assertObject('mcp-servers.json', mcpServers);

	const claudeConfig = loadContract('claude-config.json');
	assertObject('claude-config.json', claudeConfig);

	// 内嵌 Map 里的 Pi 契约必须能被编译模式加载。
	for (const name of ['pi-config.json', 'pi-providers.json', 'pi-header-presets.json', 'agy-settings-schema.json']) {
		assertObject(name, loadContract(name));
	}
	if (!('Presets' in (loadContract('pi-header-presets.json') as JsonObject))) {
		throw new Error('pi-header-presets.json 缺少 Presets');
	}
	const agySchema = loadContract<JsonObject>('agy-settings-schema.json');
	assertObject('agy schema properties', agySchema.properties);
	if (!('modelProvider' in agySchema.properties) || !('gcp' in agySchema.properties)) throw new Error('agy schema 缺少原生字段');
	assertThrows('templates/index.json', () => loadContract('templates/index.json'));
	for (const template of [
		'templates/claude-md.base.md',
		'templates/claude-md.platform-windows.md',
		'templates/codex-md.md',
		'templates/pi-md.md'
	]) {
		assertThrows(template, () => loadTextContract(template));
	}

	console.log(
		JSON.stringify({
			status: 'PROBE_PASS',
			providers: Object.keys((providers as JsonObject).BuiltinProviders as JsonObject).length
		})
	);
} catch (error) {
	console.error(`PROBE_FAIL: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
