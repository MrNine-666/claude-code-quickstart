# ccq - OpenTUI Management Console

Claude Code Quickstart 的 **8 页面管理控制台**（工具管理 / 供应商 / 配置文件 / 全局规则 / MCP / Skills / 扩展 / 系统设置），基于 **OpenTUI + Bun**，经 `bun build --compile` 交叉编译为 6 个目标的单文件可执行产物（`ccq-windows-x64.exe` / `ccq-windows-arm64.exe` / `ccq-macos-x64` / `ccq-macos-arm64` / `ccq-linux-x64` / `ccq-linux-arm64`；Linux 仅 glibc，x64 使用 `bun-linux-x64-baseline`），contracts 内嵌进可执行文件。

> 本文面向开发者。架构与约束详见 [TUI Project Contracts](../.trellis/spec/project/tui/index.md)。用户安装与 CLI 使用说明见根目录 [README.md](../README.md#使用-ccq)；人工安装脚本打包见 [installer README](../installer/README.md#build)。

## Requirements

- 本地开发按 `package.json` 的 Bun engine 要求；复现 stable CI 使用 **Bun 1.3.14**。
- Windows ARM64 正式构建使用原生 runner 上经 revision proof 验证的 Bun canary，普通本机构建不能替代该验证。

## Local Development

```bash
# 从仓库根目录进入 TUI
cd tui

# 安装锁定依赖
bun install --frozen-lockfile

# 开发模式（直接运行 TS 入口）
bun run dev

# 类型检查
bun run typecheck

# 默认构建 6 个目标的 raw/gzip 到仓库根 ../dist/
bun run build

# 只构建一个目标
bun scripts/build.ts --target=windows-x64
```

默认多目标构建仍受宿主与 Bun 目标支持限制；不能把部分本地产物当作完整 Release。
构建只清理所选目标的 raw/gzip，保留人工生成的五个安装脚本。

## Antigravity CLI Settings

第四上下文 `agy` 复用八菜单；本阶段只接入供应商与通用设置以及对应迁移，不代表五模块完整适配已交付。原生文件为 `~/.gemini/antigravity-cli/settings.json`。

- `core/agy-settings.ts` 拥有严格读取、路径链接拒绝、原生 schema 校验、分权投影与原子写入；`modelProvider` / `model` / `customModelsConfig` 只归供应商，其余明确受管通用键归配置页。`gcp`、信任记录、废弃字段和未知字段保留在本机，不进入编辑或迁移。
- 供应商复用 `ProviderView` / `ProviderHomeView` 与 A/E/D/Enter 交互；`core/agy-provider.ts` 管理 `~/.ccq/agy/providers/<key>.json` 多份配置。没有授权证据时不显示官方账号或固定 Gemini 占位项，原生登录/退出仍交给 agy；当前官方文档没有非交互授权状态查询命令。
- `AgyProviderFormView` 复用共享表单编辑文件名、Gemini 兼容 Base URL、遮罩 Key、模型 label 与自定义模型 JSON。模型 JSON 不包含 Key；所有结构化字段与无效 JSON 草稿均受保存/放弃/取消保护。编辑活跃项自动同步，非活跃项保存不激活。
- `core/agy-environment.ts` 在激活时写 Windows User 环境或 macOS/Linux 的受管 shell 环境，并清除 `AGY_ADC_AUTH`，保留无关环境变量。持久值及受管脚本位于 `~/.ccq/agy/environment.*`；需新启动终端，不能改变已有终端或 agy 进程。Key 为明文，本机文件使用 `SECRET_FILE_MODE`；Windows Key 只经 PowerShell stdin 传递，脚本参数与诊断不携带值。原生设置或环境失败时执行恢复，恢复未确认必须显式报告。
- active 必须由原生 Provider 投影与持久环境唯一完整匹配得出；不使用最近选择记录，不代表 Key 有效或模型可访问。模型使用原生 label，自定义 identity、label 与 `modelName` URI 不混用。
- `core/config-transfer-agy.ts` 接入既有 registry、预览、merge/skip 与分类事务。供应商分类同时迁移 profile（Key 受凭据选项控制），不导入/激活系统环境；原生文档仅按当前分类投影恢复，profile 目录同分类快照/恢复，不复制 `gcp` 到临时目录，后续失败保留前序成功。
- `contracts/agy-settings-schema.json` 为官方滚动 schema 的本地快照，随 runtime 内嵌；来源 `https://antigravity.google/schemas/v1/settings.json`。它是静态校验证据，不是原生加载或统一最低版本承诺。
- `core/agy-mcp.ts` 拥有 App/CLI 共用的 `~/.gemini/config/mcp_config.json` 原生方言：strict 读取、链接拒绝、官方字段 allowlist、`serverUrl`↔`url` 与 `disabled:true` activation；共享列表、编辑、启停、全删与 `agy:mcp` 迁移经 `core/mcp.ts` / `config-transfer-mcp.ts` 接入，规则见 MCP runtime 合同。
- agy 上下文进入扩展页与 Claude Code / Codex 一致切到 Pi 扩展；工具接入目标标明不支持。Windows 安装 Antigravity CLI 后须通过 `agy --version` 读到版本才报成功；检测和更新可在当前 PATH 之外查找 `%LOCALAPPDATA%\agy\bin\agy.exe`。远程版本取自官方安装脚本的 manifest（`core/agy-update.ts`），更新执行 `agy update` 并重读版本。Skills 新增 Antigravity 安装目标（App/CLI 共用 `~/.gemini/config/skills`，上游 selector `antigravity-cli`，单独安装时为独立副本）；更新沿用来源级 `skills update`；`agy:skills` 离线迁移复用 `config-transfer-skills.ts`（root `agy`，只写独立副本与按名称的官方 lock）。既有非交互 Provider CLI 保持原范围。

Focused 验证（临时 HOME、真实文件和真实 OpenTUI 控件；App probe 仅替换外部进程/网络接口，不接触原生授权）：

```sh
bun test tests/core/agy-provider.test.ts tests/core/agy-settings.test.ts tests/core/agy-transfer.test.ts tests/components/agy-settings.test.tsx tests/components/agy-app.test.ts
bun test tests/core/agy-mcp.test.ts tests/core/agy-mcp-transfer.test.ts tests/components/mcp-agy-shared.test.tsx
```

真实 agy 加载、认证及 macOS/Linux 原生运行尚未验证；不可将上述自动化当作原生验收。

## Verification

```bash
# 最小 build 检查：typecheck + test + verify
bun run check

# 分别运行 gzip 确定性/映射测试、系统设置手动路径输入测试与四个 build verifier
bun run test
bun run verify
```

`verify` 检查 target/版本/清理行为、真实 compiled embedded-contract probe、raw/gzip
完整性与精确资产集合、隔离 Release API fixtures 和自更新字节/替换保护。
已删除的 UI、parser、业务状态机、迁移和 parity 套件不是现存覆盖；业务修改需按对应合同
做隔离 focused/manual 验证。format/lint 为可选本地工具，不是 Release 门禁。

PR/main 只运行一次最小 `check`；tag 额外构建六个目标并执行原生 smoke，Release 仅含十二个
raw/gzip 二进制资产。安装脚本由维护者另行打包，不参与 TUI CI。

## Directory Structure

```
tui/
├── src/              # TypeScript 源码（入口 index.tsx + app.tsx + core/services/state/views/components）
├── contracts/        # TUI 链契约（内嵌进可执行文件）：providers / mcp-servers / claude-config / templates
├── scripts/          # 构建（build.ts）与验证脚本（verify-*.mjs）
└── tests/            # 最小 build 测试与按需运行的业务 focused 测试
```

构建产物位于仓库根 `dist/`（即从本目录看 `../dist/`），不是 `tui/dist/`。

非交互（non-TTY / 管道 / CI）场景下 `ccq` 只输出只读提示并以退出码 0 退出，不进入交互 TUI。
