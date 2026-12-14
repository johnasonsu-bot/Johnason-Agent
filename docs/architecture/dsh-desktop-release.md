# DSH 桌面发布记录

桌面入口只读取 `~/.local/share/johnason-dsh-launcher/current.json`。记录同时绑定候选仓库、提交、官方版本、Node、Python、日常数据目录、工作区和验收证据，避免“构筑成功，但桌面仍打开旧 checkout”。

工具为仓库根目录的 `scripts/desktop-release.mjs`。`check` 只读；`activate` 默认只验证，只有加 `--apply` 才发布；`launch` 每次重新检查后启动。不得手工将空测试 profile 写入桌面记录。

## 发布输入

所有路径为不含控制字符的绝对路径。`profile` 指 DSH `--data-dir` 根目录，而非其 `profiles/web` 子目录。SHA 必须为完整 40 位小写十六进制。

```json
{
  "schema": "johnason.desktop-release.v1",
  "repositoryRoot": "/absolute/path/to/Johnason-Agent",
  "repositoryHead": "<candidate Git HEAD, 40 hex characters>",
  "officialRevision": "<official Git revision, 40 hex characters>",
  "node": "/absolute/path/to/node",
  "python": "/absolute/path/to/python3",
  "profile": "/absolute/path/to/existing-daily-profile",
  "workspace": "/absolute/path/to/retained-workspace",
  "port": 3081,
  "localOllama": true,
  "overlay": "/absolute/path/to/profile/johnason-ecosystem.patch.json",
  "verification": "/absolute/path/to/desktop-verification.json"
}
```

不接受其他启动参数或任意 shell 命令。Node 必须满足所固定官方 `package.json` 的 `engines.node`，使用该官方工作树已安装的 `semver` 验证；alpha.2 的范围为 `^24.22.3 || >=26.13.1`。Python 执行现有源码溯源门禁，不安装新依赖。

检查及启动的 `PATH` 依次放入记录的 Node 目录、该官方工作树的 `node_modules/.bin`，再继承安全环境中的原 PATH；pnpm 等构筑依赖由已验证工作树解析。

## 验收输入

验收文件由实际构筑、回归和数据连续性检查完成后生成，不能仅因同步了上游 SHA 就标为通过。工具验证记录及证据存在，并重新执行来源门禁；它不会重新运行五组完整验收。

```json
{
  "schema": "johnason.desktop-verification.v1",
  "status": "passed",
  "repositoryRoot": "/absolute/path/to/Johnason-Agent",
  "repositoryHead": "<same candidate SHA>",
  "officialRevision": "<same official SHA>",
  "checks": {
    "officialBuild": { "status": "passed", "evidence": "/absolute/path/official-build.log" },
    "app": { "status": "passed", "evidence": "/absolute/path/app-tests.log" },
    "sidecar": { "status": "passed", "evidence": "/absolute/path/sidecar-tests.log" },
    "ecosystem": { "status": "passed", "evidence": "/absolute/path/ecosystem.json" },
    "ollama": { "status": "passed", "evidence": "/absolute/path/ollama.json" }
  },
  "continuity": {
    "status": "passed",
    "targetProfile": "/absolute/path/to/existing-daily-profile",
    "sourceSessionIds": ["parent-session-id", "child-session-id"],
    "sourceWorkspacePaths": ["/absolute/path/to/retained-workspace"],
    "missing": [],
    "eventPrefixesUnchanged": true,
    "workspaceIndex": "/absolute/path/to/existing-daily-profile/storages/workspace.json",
    "sessions": [
      { "id": "parent-session-id", "file": "/absolute/path/to/profile/sessions/project/parent/session.v4.jsonl.zstd" },
      { "id": "child-session-id", "file": "/absolute/path/to/profile/sessions/project/child/session.v4.jsonl.zstd" }
    ]
  }
}
```

`sourceSessionIds` 和 `sourceWorkspacePaths` 必须非空、无重复，并包含恢复基线的全部会话和原工作区路径。本次基线为 28 个会话（含 4 个子会话）和 5 个工作区，不能仅填 24 个主会话。

`workspaceIndex` 使用官方 JSON storage 格式：`global.workspaceIds` 是有效工作区顺序，`tables.workspaces[id]` 包含 `path`、`sessionIds`。每次检查要求原工作区及所选工作区仍登记且目录存在；会话文件必须位于目标 profile 内，首行须是 `type: "session"`、`version: 4`、匹配 `id` 的头记录。普通会话必须登记在工作区；未直接登记的子会话只有在头记录 `origin: "subagent"` 且 `parentSession` 指向已登记、同时包含在基线中的父会话时才允许。

普通 `.jsonl` 只逐字节读取首行；真实日常 profile 的 `.jsonl.zstd` 由独立 Node 子进程调用已固定官方 `JsonlSessionPersistence.list()` 元数据 API，使用官方首帧扫描，只解压头帧，不解码会话事件、迁移或修复日志。子进程只返回所需头字段及文件位置，原输出被捕获且不会透传；它不启动 profile 或 Vault。旧事件前缀不变由独立兼容验收记录 `eventPrefixesUnchanged` 证明。正常追加会话事件不会触发 hash 漂移：工具不冻结会话文件 hash。工作区记录中的新增会话也不会被删除或覆盖。

此外，`profiles/web/package.json` 中 `@johnason/dsh-local-models`、`@johnason/dsh-memory-ui`、`@johnason/dsh-model-api` 三项 `file:` 依赖必须分别指向记录仓库的 `apps/dsh-agent/local-model-browser`、`browser`、`model-api-browser`。新仓库搭配旧 checkout 的本地插件引用会被拒绝。

若当前记录已绑定不同 profile，必须另有 `continuity.migration`：

```json
{
  "status": "passed",
  "fromProfile": "/absolute/path/to/previous-profile",
  "toProfile": "/absolute/path/to/target-profile",
  "sourceSessionIds": ["all IDs from previous release continuity"],
  "sourceWorkspacePaths": ["all paths from previous release continuity"],
  "credentialHandling": "reauthorized-for-target-profile"
}
```

迁移基线和新的连续性列表都必须覆盖旧验收列表。工具不会迁移数据、复制 Token 或改变 Keychain。日常 profile 路径不变时不需要该字段；保留原路径可维持已有 Keychain 命名空间。

## 命令与检查顺序

使用候选指定的 Node，`NODE` 仅代表当前 shell 中自行设置的路径变量：

```sh
"$NODE" scripts/desktop-release.mjs check --spec /absolute/path/desktop-release-spec.json
"$NODE" scripts/desktop-release.mjs activate --spec /absolute/path/desktop-release-spec.json
"$NODE" scripts/desktop-release.mjs activate --spec /absolute/path/desktop-release-spec.json --apply
"$NODE" scripts/desktop-release.mjs check
"$NODE" scripts/desktop-release.mjs launch
```

测试或受控安装可指定 `--state /absolute/path/current.json`；`activate` 还可指定 `--launcher /absolute/path/Start.command`。默认 launcher 是 `~/Desktop/启动 Johnason Agent 新版.command`。双击启动；终端执行 `"/absolute/path/启动 Johnason Agent 新版.command" --check` 只检查。薄启动器拒绝其他参数，通过 macOS `plutil` 每次读取记录中的 Node 和仓库，不硬编码旧 checkout。

每次 `check`、`activate`、`launch` 验证：

1. 仓库根目录、当前 HEAD、HEAD 中官方 gitlink、唯一 `platform-release.json` 与验收 SHA 一致。
2. 候选无未验证源码改动；只允许源码门禁产生的 `mvp/sidecars/deepseek-harness/dist/build-receipt.json` 和 `mvp/src/workbench/runtime/deepseek_harness/source_manifest.json` 更新，其余跟踪及未跟踪变更拒绝。提交源码后刷新这两份来源回执，再激活。
3. 五项验收为 `passed`，证据文件非空，连续性记录及实际 profile 元数据通过。
4. 依次执行原样门禁：`node apps/dsh-agent/scripts/check-platform.mjs`；`node apps/dsh-agent/src/cli.mjs doctor`；`PYTHONPATH=<repo>/mvp/src <python> mvp/scripts/verify_deepseek_harness_source.py`。最后必须返回 `GO_DSH_SOURCE_READY`。

首次无 state 可以独立激活；已有 state 必须属于新版 schema，或恰好包含 `updatedAt`、`verification`、`launcherSha256`、`repositoryHead`、`officialRevision`、`profile`、`port` 的已知旧记录。缺 profile、未知结构或不合法标识均拒绝。

`activate --apply` 在验证前保存 state、桌面入口和验收/overlay 的原字节快照。完成验证后取得激活锁，在锁内复核快照与 profile 迁移基线，备份前、发布前和每次原子替换前再次比较；若其他操作已修改入口则停止，保留对方编辑。随后在 state 同级的独立 `activation-*` 目录保存旧 `current.json`、桌面命令及回执，再原子写入。发布文件失败时只恢复仍属于本次写入的入口，不覆盖后来的外部编辑，并记录恢复结果；这不代表运行失败会自动回滚服务。失败产物和锁目录保留，不删除文件。新记录增加 `activation`，含 `status: "active"`、时间、备份位置，以及验收文件和 overlay 的 SHA256；后续检查拒绝这两份文件被悄悄替换。

`active` 表示桌面入口已发布，不等于服务已成功启动。启动时打印确切版本、仓库、SHA、profile 和工作区，再检查端口。已监听进程必须是同一 Node、同一仓库的 `native-runner.mjs`，且 profile、工作区、官方目录、Ollama 选择、端口和 overlay 相符。Web 参数顺序不影响比较，允许原服务带 `--no-open`；未知参数或重复参数拒绝。匹配时通过当前用户专属的本地 Unix socket 请求该宿主重新打开官方授权入口，浏览器无需已有 Cookie；入口和 Token 只在宿主进程内传递给系统浏览器，不返回给桌面客户端或写入日志。不匹配时拒绝，绝不 kill 进程。旧版本没有重开控制端点时明确报错，不退回裸网址并假报成功。

空闲端口调用记录中的 CLI：`web --data-dir ... --workspace ... --local-ollama --port ... --patch ...`，由原生 Web 服务完成首次浏览器授权打开。所有参数使用参数数组，无 shell 拼接；运行输出只在内存逐行脱敏后显示。包含 Authorization、Token、密码、密钥或 Cookie 字段的整行被隐藏，避免空格、Bearer 或 JSON 形式泄漏字段后半部分；不写原始日志或认证 URL。

## 验证

```sh
"$NODE" --test scripts/desktop-release.test.mjs scripts/dsh-sync.test.mjs
```

测试使用独立临时 Git 仓库、profile 和元数据、真实参数数组及已有 `semver`；外部构筑门禁在夹具内提供确定性独立命令，端口进程查询只模拟 OS 边界。真实 Zstandard fixture 调用官方元数据读取，保留损坏的大正文尾部以验证不会解码事件或更改文件。测试同时覆盖失败不改入口、SHA/源码漂移、空 profile、缺少会话或工作区、父子会话归属、官方 Node engine、显式迁移、动态桌面入口与 `--check`、带空格和 shell 字符的路径、端口身份、敏感值 canary、并发入口修改、旧 state schema 以及本地插件仓库归属。临时文件保留，不访问真实桌面、profile、Token 或 Keychain。
