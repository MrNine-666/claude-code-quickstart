import {parseSemver} from './semver.js';

// Antigravity CLI 远程最新版本：官方安装脚本（install.ps1 / install.sh）读取
// `<base>/manifests/<platform>.json`（`{version, url, sha512}`）。agy 本身没有只检查不安装的命令。
// 该地址来自官方安装脚本而非公开文档，任何失败都退回“无法获取”，不阻断检测。

const AGY_MANIFEST_BASE_URL = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const AGY_MANIFEST_TIMEOUT_MS = 5000;

/** 与官方安装脚本一致的平台名；不支持的平台返回 null。 */
export function agyManifestPlatform(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	musl: boolean = isMusl()
): string | null {
	const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
	if (!cpu) return null;
	if (platform === 'win32') return `windows_${cpu}`;
	if (platform === 'darwin') return `darwin_${cpu}`;
	if (platform === 'linux') return musl ? `linux_${cpu}_musl` : `linux_${cpu}`;
	return null;
}

function isMusl(): boolean {
	if (process.platform !== 'linux') return false;
	const header = (process.report?.getReport() as {header?: {glibcVersionRuntime?: string}} | undefined)?.header;
	return !header?.glibcVersionRuntime;
}

/** 读取当前平台 manifest 的版本；网络、平台或内容无效时返回 null。 */
export async function fetchAgyLatestVersion(fetchImpl: typeof fetch = fetch): Promise<string | null> {
	const platform = agyManifestPlatform();
	if (!platform) return null;
	try {
		const response = await fetchImpl(`${AGY_MANIFEST_BASE_URL}/manifests/${platform}.json`, {
			signal: AbortSignal.timeout(AGY_MANIFEST_TIMEOUT_MS)
		});
		if (!response.ok) return null;
		const body = (await response.json()) as {version?: unknown};
		return typeof body.version === 'string' && parseSemver(body.version) ? body.version.trim() : null;
	} catch {
		return null;
	}
}
