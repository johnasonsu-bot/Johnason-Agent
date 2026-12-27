# DSH 每日更新与 Johnason 插件

本轮在独立分支 `codex/dsh-ecosystem-20261227` 构筑 DSH 0.4.0-rc.1；原工作树、未提交功能和历史数据保留。官方核心保持原样，Johnason 的 Vault、记忆恢复、模型配置与跨系统授权由本地插件提供，平台适配集中在 `apps/dsh-agent/src/platform/`。

## 版本与来源

| 组件 | 固定版本 | 来源 |
| --- | --- | --- |
| 官方 DSH | 0.4.0-rc.1 / `a27af8b2726eccfcbdbffc1c79b5100248bb81bc` | deepseek-ai/deepseek-harness |
| dsh-web-ui（现名 dsh-web） | `@linxin666/dsh-web-all@0.4.15` | zhu1090093659/dsh-web |
| 订阅插件 | `dsh-plugin-subscriptions@0.9.12-johnason.1` | V1ki/dsh-plugin-subscriptions 的 `be350cd7`，增加本地钥匙串适配 |
| 插件市场 | `@deepseek-ai/dsh-experimental-plugin-market-bundle` | 官方 DSH 内置版本 |

官方更新每天 09:00（Asia/Shanghai，北京时间）同步到 `johnasonsu-bot/deepseek-harness`。机器及 Codex 自动化宿主需在线。自动化在新候选中验证构筑与插件兼容，成功后推送 Johnason 集成分支；失败保留原版本。子模块仍使用官方 URL，以保留原有严格来源校验；用户 fork 独立保存同一官方 SHA。详见 [同步规则](dsh-upstream-sync.md)。

## 本地构筑和安装

要求 macOS、Node >=24.9、系统钥匙串可用、已登录的 GitHub CLI。官方包管理器固定为 pnpm 11.28.5；订阅源码使用其自己的 pnpm 10.26.2。以下从仓库根目录执行：

```sh
git submodule update --init third_party/deepseek-harness
node apps/dsh-agent/scripts/build.mjs
export PATH="$PWD/third_party/deepseek-harness/node_modules/.bin:$PATH"
npm ci --prefix apps/dsh-agent --ignore-scripts
corepack pnpm@10.26.2 --dir apps/dsh-agent/community/subscriptions install --frozen-lockfile --ignore-scripts
corepack pnpm@10.26.2 --dir apps/dsh-agent/community/subscriptions run build
node apps/dsh-agent/scripts/provision-ecosystem.mjs --apply \
  --data-dir "$HOME/.johnason-dsh-ecosystem-20261224" --workspace "$PWD" --port 3083
```

省略 `--apply` 只显示计划。脚本的兼容默认值仍是旧数据根 `~/.johnason-dsh-ecosystem-20261105` 与端口 3081；升级候选必须像上例显式指定新数据根与端口 3083，保留旧配置；可用 `--data-dir`、`--workspace`、`--port`、`--ollama-model` 指定独立配置。未知的既有数据目录或用户修改过的组合配置会被保留并拒绝覆盖。

订阅源码构筑后，安装器按运行文件摘要创建独立包，剥离开发依赖和安装脚本，使用 `file:` 安装。已有包摘要不一致时停止，不覆盖原件。它不链接含旧版开发依赖的源码目录。社区远程桥接、远程任务和 SSH 默认禁用。

## 启动与使用

```sh
node apps/dsh-agent/src/cli.mjs web \
  --data-dir "$HOME/.johnason-dsh-ecosystem-20261224" \
  --workspace "$PWD" --local-ollama --port 3083 \
  --patch "$HOME/.johnason-dsh-ecosystem-20261224/johnason-ecosystem.patch.json" \
  --no-open
```

打开本次启动终端提供的认证链接。重启会使旧浏览器认证失效，需要重新进入；不要保存或分享带认证参数的链接。候选主页为 `http://127.0.0.1:3083/`。

- **Codex 订阅**：设置 → 订阅 → Codex → 登录，在 OpenAI 官方页面选择有订阅的账户并完成授权。登录成功后在会话模型选择器选择插件提供的 Codex 模型。它使用独立 OAuth，不复制本机 Codex CLI 的刷新令牌。
- **Ollama**：本机服务 `http://127.0.0.1:11434/v1`，默认模型 `gemma4:e4b`，在会话中选择 `Ollama 本机`。Ollama 使用 DSH 原生兼容接口；subscriptions 本身没有 Ollama provider。`--local-ollama` 仅为无认证本机服务提供固定非秘密占位值，其他云模型与业务授权仍由 Vault 控制。
- **Johnason 本地功能**：插件 → 已安装，打开 memory-ui、local-models 或 model-api。Forge/Data Platform 需按 [启动器说明](../../apps/dsh-agent/README.md) 使用 `--systems` 指定可信适配器，并在 Vault 解锁后登录。本轮未自动迁移旧业务授权或历史数据。
- **插件市场**：插件 → 发现 → 添加索引源。默认没有索引源，请仅使用可信的 HTTPS 索引。安装第三方插件等于信任它在本机执行代码。

OAuth、刷新令牌和代理密码由 macOS Keychain 保存，不写入源码、普通配置或 auth.json。钥匙串异常时停止，不回退明文。相同订阅目录同一时间只允许一个宿主使用；锁助手异常后必须重启宿主。

## 当前兼容边界

web-all 0.4.15 的可选 Agents 面板引用新版官方已移除的内部接口，本组合显式关闭该面板。新 Web 配置首次创建时启用官方自定义插件索引，允许手动关闭，不修改旧配置，web-all 自带的重复市场关闭。Codex/Ollama 组合同时关闭会在 Vault 解锁前读取凭据的 DeepSeek 账户登录模块及 rc.2 新增的 `ui-account-notifications`；没有削弱 Vault 锁定规则。

本轮真实 Ollama 对话已返回 `OLLAMA_DSH_OK`。Codex 本轮不执行 OAuth，原有待用户授权状态不变；实际范围见 [验收记录](../testing/2026-11-19-dsh-ecosystem.md)。现有 3081 服务、历史会话、Vault 与纯色背景设置均未迁移到候选。

rc.3 的 Cordis 根上下文通过本地 platform SDK 适配，浏览器签名记录仍仅保存在进程内存中。新版原生 `authentication-token` 保持启用；Vault、记忆及系统页面均要求浏览器认证。社区顶层版本保持不变。标准安装器在原生 Web profile 初始化后，通过该 profile 的 pnpm-workspace.yaml 顶层 overrides 固定 4 个 Web 子包为 0.4.18、marked 为 18.2.0；已有冲突配置会拒绝覆盖。这 5 项固定不等于全部传递依赖冻结，安装后仍须与上次验收锁文件逐项比较 registry 包版本及完整性摘要，通过后才启动社区组合。实际安装锁文件及 peer 警告保留在验收证据中。

rc.4 的默认 bundle 已移除 `working_directory` 工具；旧 `working-directory/change` 历史不再用于恢复当前目录，官方改用 `workspace-root/change`。本轮只验证全新隔离工作区，不据此宣称旧会话迁移完成。侧车将新的 `CONTENT_REFUSED` 归类为模型服务拒绝，保留未知错误的运行时失败分类，公共事件仍不泄露模型原始错误正文。

用户已于 2026-11-18 单独打开 rc.4 预览：端口 3082、数据根 `~/.johnason-dsh-ecosystem-20261118`、工作区 `~/Documents/DSH-Preview-20261118`。后续日更必须保留该预览及旧 3081 profile，不覆盖、重装、迁移或重启；本轮候选仅使用新隔离测试目录。

rc.5 网页搜索默认按模型路由选择 provider，显式配置仍优先；Codex/Ollama 不会因此自动获得搜索凭据。原生文件访问和 sandbox 跟随会话当前目录，本地固定目录记忆 sandbox 在目录不匹配时明确拒绝。实验性持久终端为可选入口，本轮未启用。
