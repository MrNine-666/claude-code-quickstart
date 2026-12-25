import {execCommand} from '../core/exec.js';
import {readInstalledPiPackageManifest} from '../core/pi-package-source.js';
import {parseSemver} from '../core/semver.js';
import {
	PI_MCP_ADAPTER_ID,
	PI_MCP_ADAPTER_SPEC,
	fetchPiPackageMonthlyDownloads,
	installPiMcpAdapter,
	installPiPackage,
	installedPiPackagePlaceholder,
	inspectPiPackage,
	listPiPackages,
	packageFromManifest,
	removePiPackage,
	requestPiPackageCatalog,
	searchPiPackageCatalogPage,
	updatePiPackage,
	type ExtensionCommandDeps,
	type PiExtensionPackage,
	type PiExtensionResult,
	type PiExtensionSearchPage,
	type PiPackageManifestCache,
	type PiPackageTypeFilter
} from '../core/extensions.js';

export type ExtensionsService = {
	/** publish 会先收到本机清单，远程元数据补齐后 Promise 返回最终列表。 */
	readonly loadInstalled: (publish?: (items: readonly PiExtensionPackage[]) => void) => Promise<readonly PiExtensionPackage[]>;
	readonly search: (query: string, page?: number, typeFilter?: PiPackageTypeFilter) => Promise<PiExtensionSearchPage>;
	readonly inspect: (name: string) => Promise<PiExtensionPackage | null>;
	readonly install: (name: string, signal?: AbortSignal) => Promise<PiExtensionResult>;
	readonly update: (name: string, signal?: AbortSignal) => Promise<void>;
	readonly remove: (name: string, signal?: AbortSignal) => Promise<void>;
	readonly installMcpAdapter: (signal?: AbortSignal) => Promise<PiExtensionResult>;
};

export function createExtensionsService(deps: ExtensionCommandDeps = {}): ExtensionsService {
	const exec = deps.exec ?? execCommand;
	// 注入 exec 的测试/嵌入环境不应因为读取本地列表而偷偷访问网络；正式服务仍使用
	// npm 官方请求，测试若要覆盖下载统计则显式注入 request。
	const metadataRequest = deps.request ?? (exec === execCommand ? requestPiPackageCatalog : undefined);
	// 翻页与切换类型复用已读 manifest，避免每次重新读取全部匹配项。
	const manifests: PiPackageManifestCache = new Map();
	return {
		loadInstalled: async publish => {
			const sources = await listPiPackages(exec);
			const locals = sources.map(source => {
				const packageSource = packageSourceFromListEntry(source);
				const manifest = readInstalledPiPackageManifest(packageSource);
				const installedVersion = typeof manifest?.version === 'string' && parseSemver(manifest.version) ? manifest.version : '';
				const localInfo = manifest ? packageFromManifest(manifest, {installed: true, source: packageSource}) : null;
				return {packageSource, installedVersion, localInfo, npm: packageSource.startsWith('npm:')};
			});
			publish?.(
				locals.map(({packageSource, installedVersion, localInfo, npm}) => ({
					...(localInfo ?? installedPiPackagePlaceholder(packageSource)),
					version: '',
					installed: true,
					source: packageSource,
					installedVersion,
					...(npm ? {checking: true} : {})
				}))
			);
			return Promise.all(
				locals.map(async ({packageSource, installedVersion, localInfo, npm}): Promise<PiExtensionPackage> => {
					const [registryInfo, monthlyDownloads] = await Promise.all([
						npm
							? inspectPiPackage(packageSource, exec).catch(error => {
									// Keep local versions/resources usable when the registry is offline/private.
									console.error('[extensions] npm 元数据读取失败', packageSource, error);
									return null;
								})
							: null,
						metadataRequest && npm ? fetchPiPackageMonthlyDownloads(packageSource, metadataRequest) : undefined
					]);
					const packageInfo = localInfo ?? registryInfo ?? installedPiPackagePlaceholder(packageSource);
					return {
						...packageInfo,
						...(registryInfo ?? {}),
						// Local resources/identity and current version stay independent of latest metadata.
						name: packageInfo.name,
						resourceTypes: packageInfo.resourceTypes,
						author: registryInfo?.author && registryInfo.author !== '未知作者' ? registryInfo.author : packageInfo.author,
						version: registryInfo?.version ?? '',
						installed: true,
						source: packageSource,
						installedVersion,
						...(monthlyDownloads === undefined ? {} : {monthlyDownloads})
					};
				})
			);
		},
		search: (query, page = 0, typeFilter = 'all') =>
			searchPiPackageCatalogPage(query, page, typeFilter, {request: deps.request, manifests}),
		inspect: name => inspectPiPackage(name, exec, metadataRequest),
		install: (name, signal) => installPiPackage(name, signal ? {...deps, signal} : deps),
		update: async (name, signal) => {
			await updatePiPackage(name, signal ? {...deps, signal} : deps);
		},
		remove: async (name, signal) => {
			await removePiPackage(name, signal ? {...deps, signal} : deps);
		},
		installMcpAdapter: signal => installPiMcpAdapter(signal ? {...deps, signal} : deps)
	};
}

export {PI_MCP_ADAPTER_ID, PI_MCP_ADAPTER_SPEC};

function packageSourceFromListEntry(source: string): string {
	return /^(?:npm:|git:|https?:\/\/|file:|~|\.{1,2}[\\/]|[A-Za-z]:[\\/]|\/)/.test(source) ? source : `npm:${source}`;
}
