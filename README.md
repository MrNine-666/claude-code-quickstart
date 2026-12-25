# Claude Code Quickstart (CCQ)

Windows / macOS / Linux 上的 CLI Agent 环境安装器 + 管理控制台，支持 Claude Code、Codex、Pi 与 Antigravity CLI。

一条命令装好 Node.js、Git 和 `ccq`，之后在 `ccq` 里统一管理三个 Agent 的工具、供应商、MCP、Skills 和扩展，预览配置与全局规则，并按分类备份和迁移配置。

---

## 目录

- [它能做什么](#它能做什么)
- [系统要求](#系统要求)
- [安装](#安装)
- [使用 ccq](#使用-ccq)
- [常见问题](#常见问题)

---

## 它能做什么

- **装环境一条命令**：Windows 走 PowerShell，macOS 走 Homebrew / zsh，Linux 走发行版包管理器 / Bash，自动装好 Node.js 和 Git；已经装好的自动跳过，重复执行也不会出错
- **四个设置上下文**：顶部 Header 切换 Claude Code / Codex / Pi / Antigravity CLI；Antigravity 已接入供应商、通用设置、App/CLI 共用的全局规则、MCP 及对应迁移，以及 Skills 安装目标、生命周期与离线迁移
- **换供应商不碰其它配置**：每个供应商单独一份，切换或设默认只改供应商相关的东西，语言、权限等设置原样保留
- **模型信息自动填**：从上游拉出模型列表，再自动补上上下文窗口、输出上限、价格、思考等级
- **中转不认 Pi 就伪装**：内置 Claude Code / Codex CLI / Gemini CLI 请求头预设，选一下就能以对应客户端身份请求
- **MCP / Skills / 扩展统一维护**：凭据填一次多处复用，装了什么、有没有更新一眼可见
- **配置按需迁移**：按分类导入 / 导出 CCQ、Claude Code、Codex 和 Pi 配置，支持可选加密，不迁移 OAuth 登录态和本机设备标识
- **误删有保护**：卸载、删除与分类覆盖前需要确认；导入默认合并，更新前自动留一份可回滚的备份

---

## 系统要求

|  | Windows | macOS | Linux |
|---|---|---|---|
| 系统 | Windows 10 1903+ / Windows 11 | macOS 12 及以上 | Ubuntu 22.04+ / Debian 12+ / Fedora 42+ / CentOS Stream 9、10 / Arch（x64 / arm64，glibc） |
| 权限 | 建议用管理员 | 普通用户即可 | 普通用户运行，装系统包时按需 `sudo`；不要用 root |
| Node.js | 已有达标版本就复用，否则自动装 LTS | 同左 | 同左（通过 nvm 装到当前用户） |

网络需要能访问 GitHub 与 npm registry。

Linux 正式测试基线为 Ubuntu 24.04、Debian 13、Fedora 44、CentOS Stream 10 与 Arch；Linux Mint、Rocky、AlmaLinux、Manjaro 等衍生版和 WSL2 会提示“未经验证”后尽力安装，Alpine（musl）与 WSL1 不支持。Linux 上的 `ccq` 暂不支持写入剪贴板；配置导入 / 导出没有系统文件对话框，改为在控制台内手动输入路径。

---

## 安装

### 方式一 一条命令安装

Windows：以**管理员身份**打开 PowerShell，执行

```powershell
Set-ExecutionPolicy Bypass -Scope Process -Force
irm 'https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/install.ps1' | iex
```

macOS（12+）/ Linux：用普通用户执行

```sh
curl -fsSL "https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/install.sh" | bash
```

装完**新开一个终端**，运行 `ccq` 进入控制台。

![Windows 安装界面](./assets/screenshots/windows-install.png)

#### 只装 ccq 控制台（不装 Node.js / Git）

Windows：

```powershell
Set-ExecutionPolicy Bypass -Scope Process -Force
irm 'https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/download-tui.ps1' | iex
```

macOS / Linux：

```sh
curl -fsSL "https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/download-tui.sh" | bash
```

macOS 上原来的 `download-tui.zsh | zsh` 命令仍然可用。这些入口只装 `ccq` 本体，不装 Node.js、Git 和三个 Agent。

![macOS 安装界面](./assets/screenshots/macos-install.png)

首次安装会下载最新稳定版 `ccq`。已安装的 `ccq` 会保留，升级时运行 `ccq update`。如果之前使用旧安装命令，请改用上面的命令。

### 方式二 下载脚本执行

下载 [Windows 安装脚本](https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/install.ps1) 或 [macOS / Linux 安装脚本](https://raw.githubusercontent.com/MrNine-666/claude-code-quickstart/main/dist/install.sh)，保存后运行。脚本会下载最新稳定版二进制：

```powershell
# Windows
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force
.\install.ps1
```

```sh
# macOS / Linux
bash ./install.sh
```

---

安装脚本只负责基础环境和 `ccq` 本体。Claude Code / Codex / Pi 以及周边工具，装完后在 `ccq` 的「工具管理」里按需安装。

---

## 使用 ccq

直接运行 `ccq` 进入控制台。控制台有 8 个页面，常用操作也有命令行命令。

### 常用命令

| 命令 | 说明 |
|---|---|
| `ccq` | 打开控制台 |
| `ccq ls [--tool claude\|codex\|pi]` | 列出供应商，默认 `claude` |
| `ccq use <名字> [--tool claude\|codex]` | 设为默认供应商 |
| `ccq update [--check]` | 检查或更新 `ccq` 本体 |
| `ccq tools update [名字]` | 更新全部工具，或只更新指定工具 |
| `ccq tools uninstall <名字> [-y]` | 卸载工具，默认要 y/N 确认 |
| `ccq uninstall [-y]` | 卸载 `ccq`，默认要 y/N 确认 |

脚本、管道等非交互场景记得加 `--yes` 或 `-y`。

### 八个页面

**1）工具管理**：安装 / 更新 / 卸载 Claude Code、Codex、Pi，以及 Ccline、OpenSpec、Trellis、CodeGraph 等公共工具。侧边栏底部可以更新 `ccq` 自己。

工具卡片先显示本地检测结果，后台检查可用更新。选中 CodeGraph 按 Enter，可用空格分别切换 Claude Code、Codex、Pi 和 Antigravity CLI 的接入，再按 Enter 应用。只会应用你手动切换的目标，单独关闭不会卸载共享 CLI。

Pi 需 1.0.0 或更高正式版；版本不满足时仍可移除已有接入。接入后执行 `/reload` 或重启。Antigravity CLI 与 App 共用 MCP 配置；首次使用请先启动 Antigravity，生成 `~/.gemini/config/mcp_config.json`，接入后重启生效。

![工具管理](./assets/screenshots/tui-tool.png)

**2）供应商**：给三个 Agent 各配一套供应商。内置智谱 GLM、DeepSeek、Kimi Coding Plan、MiniMax 模板，填个 Key 就能用，也可以自己加。

- **拉模型**：填好地址和 API Key，按 `Ctrl+D` 自动列出可用模型
- **自动补信息**：在模型列表按 `Space`，自动补上上下文窗口、输出上限、价格、思考等级；同名多来源会先给你看摘要，按 `Ctrl+S` 保存
- **配置 Pi 的请求头**：有些中转会认客户端身份，在「请求头」上方左右键选 Claude Code / Codex CLI / Gemini CLI，按 `Enter` 应用即可
- Kimi 两个模板同一端点、同一 Key，只差上下文档位：1M 版需 Allegretto 及以上套餐，256K 版 Moderato 及以上即可，token 消耗约为 1M 版一半

Antigravity CLI 复用同一供应商列表，支持新增、编辑、删除多份 Gemini 兼容供应商配置。`Enter` 激活时写入原生模型设置与持久用户环境（`GEMINI_API_KEY` / 可选 `GOOGLE_GEMINI_BASE_URL`，清除 ADC 开关）；需重新启动终端后运行 agy，已有进程不变。官方账号由 agy 原生登录/退出，未确认授权时隐藏，不再显示固定账号或 Gemini 占位项。配置文件包含明文 Key，请妥善保管；不读取原生登录凭据或代办登录。

![供应商管理](./assets/screenshots/tui-providers.png)

**3）配置文件**：只读预览 Claude Code / Codex / Pi / Antigravity CLI 的普通配置，按 `O` 使用系统默认应用打开文件编辑；文件不存在时按 `A` 新建。供应商、MCP 等设置在对应页面管理。

![配置文件管理](./assets/screenshots/tui-config.png)

**4）全局规则**：只读预览四个 Agent 的全局规则文件，按 `O` 使用系统默认应用打开编辑，让 Agent 每次对话都遵守你的要求。Antigravity 有多个原生规则文件，先选文件再预览；按 `A` 新建模块规则。

![全局规则管理](./assets/screenshots/tui-prompt.png)

**5）MCP**：`A` 新增、`E` 编辑、`D` 删除、`Enter` 启用 / 停用。内置 Context7、DeepWiki、Tavily、Playwright、Exa Search、Figma、Chrome DevTools 等常用 MCP，凭据填一次就存下来。

Pi MCP 需要 **Pi >=1.0.0**。修改后在 Pi 中运行 `/reload` 或重开会话；需要 OAuth 登录时使用 `pi mcp login`。Antigravity 的 MCP 写入 App/CLI 共用的 `~/.gemini/config/mcp_config.json`，开关同时影响两者，OAuth 登录在原生 `/mcp` 完成。删除确认会清理四侧的同名配置，包括并非由 CCQ 创建的配置。

![MCP 管理](./assets/screenshots/tui-mcp.png)

**6）Skills**：一眼看到每个 Skill 在 Claude Code / Codex / Pi / Antigravity 里装没装（Antigravity App 与 CLI 共用 `~/.gemini/config/skills`，算一个目标）。更新按 Skill 来源执行，不区分 Agent。按 `a` 进安装页可搜索并多选安装；遇到同名不同来源会逐项问你，不会误覆盖。

![Skills 管理](./assets/screenshots/tui-skills.png)

**7）扩展**：给 Pi 装扩展。空搜索框列出已装的，输入关键词按 `Enter` 搜索 npm 上的 Pi package（扩展、Skill、Prompt、主题），`F` 切换类型；`Enter` 安装 / 更新，`A` 更新全部，`D` 卸载。卸载只删扩展本身，不动你的设置和凭据。

![扩展管理](./assets/screenshots/tui-extensions.png)

**8）系统设置**：设置自动更新偏好，并按分类备份 / 迁移配置。

- **导出**：`Ctrl+O` 打开分类选择弹窗，按 `Space` 勾选、方向键折叠 / 展开，`Enter` 选择保存位置，生成 `.ccq-backup` 文件
- **导入**：`Ctrl+I` 选择备份文件，再按分类选择合并 / 覆盖 / 跳过；默认合并，保留备份中未出现的本机内容。覆盖目前支持全局规则与 CCQ 自动更新偏好；MCP 按 server id 整体替换，只能覆盖或跳过。覆盖执行前需要再次确认；其它分类只支持合并 / 跳过
- **自动更新**：默认关闭；开启后启动时静默下载新版，正常退出时应用已验证的更新
- **保存设置**：`Ctrl+S` 保存自动更新、加密选项与备份密码；密码字段聚焦时 `Ctrl+K` 清空草稿，再按 `Ctrl+S` 才会持久清除

Antigravity 的「供应商与模型」「通用设置」两类均为 CLI 专有设置；整个 `gcp`、本机信任记录与未知字段只在本机保留，不进入编辑或备份。损坏文件与含链接/junction 的设置路径拒绝写入。配置写入成功不表示 agy 已加载或认证成功；非交互 Provider 命令的 `--tool` 范围不变。

**备份安全**：导出默认包含所选分类的 API Key 等文件型凭据，未开启加密时备份为明文，请勿公开分享。开启加密并设置密码后，备份使用 AES-256-GCM 加密。本机保存的备份密码仍以明文存放在 `~/.ccq/system-settings.json`；能读取该文件的人或程序，可能用它解密备份。OAuth 登录态、设备标识、本机备份密码与加密偏好不迁移；新电脑的 OAuth 登录仍需重新完成。

![系统设置](./assets/screenshots/tui-system-settings.png)

### 临时指定供应商

`ccq` 只管配置，不接管 Agent 进程。临时换供应商直接调底层命令：

```powershell
claude --settings ~/.claude/providers/custom.json
codex --profile custom
pi --provider custom --model model-id
```

参数可以直接追加，例如 `codex --profile custom -m gpt-5`。要长期生效，Claude Code / Codex 用 `ccq use custom --tool claude`、`ccq use custom --tool codex`；Pi 在「配置文件」页按 `O` 外部打开 `settings.json`，修改 `defaultProvider`。

---

## 常见问题

**安装失败了怎么办？**

重新跑一遍安装脚本就行。已经装好的会自动跳过，重复执行是安全的。

**找不到 `ccq` 命令？**

先新开一个终端。还不行就在当前终端临时补一下 PATH：

```powershell
# Windows
$env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
```

```sh
# macOS / Linux
export PATH="$HOME/.local/bin:$PATH"
```

**怎么卸载？**

`ccq uninstall` 卸掉控制台本体，或在「工具管理」里逐个卸载工具。卸载不会动你已有的配置和用户数据。

---

## 许可证

[MIT](LICENSE)

---

## 相关链接

- [LINUX DO](https://linux.do/)
