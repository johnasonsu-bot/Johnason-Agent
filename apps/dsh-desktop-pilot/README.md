# DSH Desktop Pilot 0.2.0 — Mac 原生验证版

仅操作随附 **DSH Fixture** 的测试开关。macOS 15.2+；当前交付为 Apple Silicon 本机构筑、ad-hoc 签名，未经 Apple 公证。`DSH Pilot.app` 与 `DSH Fixture.app` 必须放在同一目录。

## 启动与验收

1. 打开 **DSH Pilot.app**。需要 DSH 会话联动时，双击交付目录内的 **启动 DSH Pilot.command**，它会同时打开浮窗和一个全新的独立 DSH Web 会话。现有 DSH、Vault、会话和桌面入口不会被改写。
2. 浮窗可输入“切换测试开关”或 `toggle fixture` 并提交。提交只准备本机测试指令，不观察、不执行；其他指令会被拒绝。也可直接点 **打开测试窗口**。
3. 首次操作时，在 **系统设置 → 隐私与安全性 → 辅助功能** 中自行添加并允许交付目录内的 **DSH Pilot.app**。如系统要求，重新打开该应用。屏幕共享和辅助功能是两项独立权限。
4. 让 **DSH Fixture** 保持前台，点击浮窗 **只观察并标注 → 确认执行一次**。预期仅测试开关翻转，浮窗显示读回“开/关”。观察不执行；每次确认只消费一次许可。
5. **系统选择并预览** 为可选步骤：在 macOS 系统选择器中选择 Fixture。其他窗口会被拒绝；图片仅驻留本机内存，不写文件、不传给模型。预览之后须重新观察再确认。
6. 每次操作结束、拒绝或停止后，要继续测试必须显式点 **开始新任务**。停止拒绝后续动作，不能撤回已派发动作。

请分别验证：观察后切到其他应用再切回，旧确认不能执行；拒绝后确认不能执行；停止后确认不能执行；重复确认不能再次翻转；观察超过 60 秒不能执行。动作前若控件值已被手动改变，也会拒绝旧确认。

## DSH 插件与复制提示词

插件名 `@johnason/dsh-desktop-pilot`。只有显式使用 `--desktop-pilot --data-dir <独立目录>` 才启用；后续普通启动同一配置也会禁用 Pilot。安装后可在原生插件管理中看到，用户禁用/卸载不会被启动器自动撤销。

只注册两个工具：

| 工具 | 入参 | 行为 |
| --- | --- | --- |
| `dsh_desktop_pilot_propose` | `{}` | 提交固定 Fixture 开关提案，不执行 |
| `dsh_desktop_pilot_result` | `{"requestId":"上一步实际返回的 ID"}` | 查询回执，不观察、不执行 |

在独立 DSH 聊天中复制：

```text
请仅调用一次 dsh_desktop_pilot_propose，参数为 {}，把实际返回的 requestId 和状态告诉我。不要操作其他工具，不要自动重试。等待我在 Mac 原生浮窗中完成确认；在我回复“已确认”后，用该 requestId 调用 dsh_desktop_pilot_result。只有 verified 且有布尔 value 才报告成功；其他状态按原样说明。
```

浮窗点 **读取 DSH 提案 → 打开测试窗口 → 只观察并标注 → 确认执行一次**。需要重启任务时先 **开始新任务**。模型配置仍由独立 DSH 的正常设置完成，启动器不复制旧凭据。交付包的启动入口绑定这台 Mac 的配套 Node 与候选工作树，并校验运行源码 SHA-256；源码改变时要求重新构筑，不会静默使用别的版本。原生两 App 可独立打开，DSH 联动入口不是跨机器的完整离线 DSH 发行包。

## 协议与安全边界

`悬浮窗 / DSH 提案 → 本机单步确认 → 固定 Fixture 的 AXPress → 读回 → 回执`。

- `--pilot-mailbox <绝对私有目录>` 与 Native 的 `--mailbox <同一目录>` 对接；两端验证所有者、目录/文件权限、类型、大小、符号链接和严格 JSON。邮箱只含请求 ID、固定动作、时间、状态和布尔值。
- 提案有效期 120 秒，观察许可 60 秒。未处理且未过期的提案返回 `busy`；不会排队、覆盖或自动重试。过期或终态后，只有新一次显式提案才创建新 ID，旧提案保留为归档。
- 执行前保存 `unverified` 占位，再次核验前台 App、路径/PID、窗口、控件身份、原值和焦点变化后派发一次。切窗、停止、拒绝或超时都使旧许可失效。未核实结果不等于成功。
- 损坏回执、崩溃残留锁或邮箱身份变化均失败关闭，需人工检查；不会自动删除或重放。
- 同一 macOS 用户下的任意程序不是这个文件邮箱可隔离的攻击边界。首版仅测试应用，不用于真实业务授权。
- 不支持语音、任意坐标、键盘注入、多步执行、真实业务应用或远程执行。网页和应用文字不能代替本机确认。

## 构筑与复验

```bash
DSH_PILOT_NODE=/absolute/path/to/supported/node bash build.sh
/absolute/path/to/supported/node HostProbe.mjs --evidence-dir /absolute/new/private/evidence
```

构筑输出每次新建目录，保留所有文件。构筑脚本运行 Swift 门禁/邮箱检查、Node 桥接与启动器检查，再生成两份应用、签名验证和 SHA-256 溯源回执。`--diagnose` 仅报告进程辅助功能授权状态，不提示授权、不执行动作；终端诊断不能替代真实 GUI 验收。

HostProbe 使用真实 rc.2 DSH Web 和工具调用协议，测试匿名/Origin 拒绝、取消、提案、busy、pending 与**合成回执**。测试专用 HTTP 探针不进入生产插件。它不代表真实 AX 点击或系统选择器已验收；GUI 结果须另行记录。

借鉴仅限交互设计：[OpenAI Skydive 介绍](https://openai.com/index/meet-skydive/)；原生实现基于 [Apple 系统窗口选择器](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker) 和 Accessibility，并未接入 Skydive 私有操作器。
