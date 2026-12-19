# DSH Desktop Pilot 0.2.0 安装回归与构建验收

本次只在隔离环境构建和安装。3084 的活动配置、桌面入口和已登录会话保持原样。官方子模块仍为 `0.3.0-rc.2`，提交 `5cbf6b8d614020bb10f4c1343b0f26c61a40767f`。

## 故障与修复

旧 Web 配置由 pnpm 10.28.2 在独立构建目录生成。`node_modules/.modules.yaml` 记录了该目录下的 v10 存储。桌面启动器优先使用官方构建附带的 pnpm 11.28.5，默认指向用户目录下的 v11 存储。即使在终端改用 pnpm 10，默认路径仍与历史路径不同。旧启动代码在依赖副本上复现了 `ERR_PNPM_UNEXPECTED_STORE`。

- CLI 和 Web 使用相同的 DSH 原生包管理器接口。每次操作都在选中配置的目录读取元数据，按主版本选择锁定的可执行包，显式传入历史存储的父目录。新配置沿用官方版本。
- 已存在的 v10 配置使用 Agent 锁文件固定的 pnpm 10.28.2。遇到不支持的版本、路径冲突、历史存储丢失、链接的依赖目录或残缺的虚拟存储时停止。先恢复已验证的存储，或在新目录用锁文件构建并验收。禁止对活动目录强制重装。
- 首次安装有时会把本地模型插件的继承配置替换成空模板，造成热加载时缺少 `implementation`。只在原配置符合启动器生成格式且新内容恰好等于原始模板时恢复。通过新文件原子替换，避免写穿硬链接。用户补丁和普通 Web 的 Pilot 禁用状态保持不变。

## 安装验收

1. 仅复制依赖树、工作区声明、锁文件、兼容性声明及所需的公开包。隔离工作区使用独立的存储副本和临时端口。没有复制或访问生产会话内容、Vault 和业务数据库。
2. 在真实 CLI 和 Web 上安装本地包。Web 使用与插件页面相同的 `pluginManager/installBundle` 和 `listBundles`，未认证请求得到 401。认证安装得到 `applied`，重启后仍返回 `installed=true`、`enabled=false`、`version=0.2.0`。安装成功不授予任何桌面操作权限。
3. 直接传入绝对目录时 pnpm 10 生成链接。采用 `file:` 并将 6 个公开文件放入有版本和摘要的固定目录后，安装目录为独立目录。锁文件仍依赖固定源目录，以便后续重装。
4. 首次纯离线解析缺少 `@deepseek-ai/schemastery` 的公开元数据。补齐后，`install --frozen-lockfile --offline --ignore-scripts` 通过。对比时只归一化隔离路径，原 6 个直接依赖、68 个包及对应快照均保留，其中 64 个有注册表完整性摘要。安装文件与交付包逐字节一致。
5. 在副本中重绑定三个内置 Web 包到候选工作树，并从固定目录再安装、重启和离线复验。原服务的 8 个配置和依赖元数据文件及桌面发布记录的 SHA-256 均未变。

## 本地复验和 CI

在干净的独立工作树用锁文件安装并重新构建，结果如下。

| 验证范围 | 本地结果 |
| --- | --- |
| 官方 DSH 构建 | 11/11 通过，平台版本和子模块一致 |
| Agent、Web、插件、凭据和 Vault | 172/172 通过，含 7 项包管理回归 |
| Pilot 桥接与启动器 | 15/15 通过 |
| Swift 单步控制和邮箱 | 131/131 通过 |
| 真实宿主与模拟回执 | 通过，未触发 macOS 辅助功能动作 |
| ZIP | 解压后双应用签名和 6 个公开文件校验通过 |

本次本地 ZIP 的 SHA-256 为 `4990ce4a395e4904bc432ef331eda1627e2682317a95051da2c5ec7d4c949111`。此摘要对应本次产物。安装修复位于 Agent 平台适配层，单独替换 Pilot ZIP 不会改变正在运行的宿主。

在全新的 macOS 候选工作树执行以下命令，需要 Node 24.22.3、Corepack 和可构建 macOS 15.2 目标的 Xcode。不要在活动工作树或用户配置目录执行依赖安装。

```bash
set -eu
git submodule update --init -- third_party/deepseek-harness
npm ci --prefix apps/dsh-agent --ignore-scripts --no-audit --no-fund
node apps/dsh-agent/scripts/check-platform.mjs
node apps/dsh-agent/scripts/build.mjs
out="$(mktemp -d "${TMPDIR:-/tmp}/dsh-ci.XXXXXXXX")"
bash apps/dsh-agent/scripts/verify-pilot.sh "$out/pilot-check"
```

工作流 `.github/workflows/dsh-pilot.yml` 用只读仓库权限运行相同步骤。相关 PR 或手工触发时仅归档通过验证的测试 ZIP 和 SHA-256 文件。ZIP 包含两个临时签名的测试 App 和 6 个插件文件，未公证。真实点击与辅助功能读回需单独验收。工作流不发布 Release、不切换用户的桌面入口。

## 待执行的更新步骤

1. 目标为 `johnasonsu-bot/Johnason-Agent` 的 `codex/fix-dsh-pilot-store-20261219`。该分支包含已有 Pilot 提交 `10634c9`，建议向其基线 `codex/dsh-ecosystem-20261215` 提交草稿 PR。保留官方仓和主分支。
2. 等待远端 CI 通过。在新候选目录按提交冻结构建，生成 sidecar 和源码溯源回执，再做插件组合、Ollama 和工作区连续性校验。核实旧存储仍可用，保留上个可运行版本。
3. 待活动任务空闲，备份启动记录和配置。只在可回滚的候选副本调整内置包路径，用固定版本目录的 `file:` 源安装 Pilot，默认禁用。检查工作区、会话、依赖快照和重启结果。
4. 先运行 `scripts/desktop-release.mjs check --spec` 和 `activate --spec` 预检。验收通过才执行激活、重启并核验 3084 及桌面启动器的 `--check`。如有异常，恢复原入口和配置，保留候选用于排查。
