# DSH Desktop Pilot 0.2.0 验证回执

插件和原生应用已构筑，自动检查与真实 DSH 宿主联动通过。真实 GUI 的辅助功能授权仍未完成，不能宣称已验证 AX 点击/读回或系统选择器截屏。

## 基线与交付

- 隔离分支：`codex/dsh-desktop-pilot-20261219`。
- 基线提交：`3d0e82eacd09f8c0c6c4b67f886fa26a1c683be4`；官方 DSH 固定 rc.2 `5cbf6b8d614020bb10f4c1343b0f26c61a40767f`，未改官方源码。
- Node 24.22.3；Swift 编译目标 arm64-apple-macos15.2。复用同一官方 SHA 已验证的公共依赖及构筑产物，未重新构筑官方 DSH。
- 新插件：`apps/dsh-desktop-pilot`，`@johnason/dsh-desktop-pilot@0.2.0`。
- 本机交付目录：`/Users/sushi/Downloads/DSH-Desktop-Pilot-0.2.0-20261219`。两 App ad-hoc 签名并严格验证；没有 Apple 公证。
- 构筑证据根：`/Users/sushi/.local/share/johnason-dsh-sync/runs/20261219-desktop-pilot`。

## 实际验证

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| Swift Gate / mailbox / 真实主 RunLoop 竞态 | 131 项通过 | `native-build-2/gate-test.log` |
| Node Bridge / 启动器信号 / 构筑一致性 | 15 项通过 | `native-build-2/bridge-test.log` |
| DSH 启动、插件注册、配置、禁用与卸载 | 29 项通过 | `integration-tests.log` |
| 真实 rc.2 Web + 工具执行 | 通过 | `host-probe-final/synthetic-verification.json` |
| 两 App 构筑、签名、源码和二进制 SHA | 通过 | `native-build-2/build-receipt.json` |
| GUI 文字输入、未授权拒绝、停止锁定 | 通过，Fixture 一直为关闭 | `gui-verification.json` |
| 真实 AX 切换及读回 | 待用户辅助功能授权 | GUI 明确显示权限未可用 |
| 系统 picker 捕获 | 未执行 | 与自动测试明确分开 |

真实宿主测试使用原生认证及批量 `ctx.tools.execute`，覆盖匿名 401、错误 Origin 403 且不产生提案、取消、提案、busy、pending 和 **synthetic verified** 回执。测试专用 HTTP 路由只加载在独立探针 profile，不进入生产包；没有模型推理或操作系统动作。启动凭据只在内存中，未写入回执或日志。

## 审查修复

- 新开关只在 launcher 前缀解析，任务文本中的 `--desktop-pilot` 不会启用权限。
- 已安装的配置在无开关启动时明确禁用 Pilot；显式禁用、卸载均保留。
- 独立启动器进程组避免 Ctrl-C 重复传递，正常释放资源；输出不暴露 Web 授权 URL。
- 停止/拒绝为粘性终态；慢 AX 查询改到后台，主线程保持焦点与停止事件处理，派发前再检查身份、epoch 和有效期。审查修复后已复审通过。
- 打包启动入口校验绑定运行源码与 Node 版本，版本不一致时拒绝启动而非回退。

第一轮构筑因审查问题标记 `superseded-not-for-delivery`，保留作证据；交付仅使用 `native-build-2`。所有新测试目录、日志、旧源码和旧包均保留。

## 用户下一步

在系统设置 → 隐私与安全性 → 辅助功能中允许交付目录内的 DSH Pilot，然后打开浮窗，点击“开始新任务 → 打开测试窗口 → 只观察并标注 → 确认执行一次”。以界面实际读回值验收成功，并验证切窗、拒绝、停止和重复确认不会再派发。预览通过系统选择器单独选择 Fixture，不代表已授权执行。
