# DSH Desktop Pilot Integration Implementation Plan

> **For agentic workers:** Implement assigned file ownership in this isolated candidate; root coordinates contracts and final review.

**Goal:** 构筑可安装到 DSH 的测试应用原生单步操作插件，交付真实可复核的结果。

**Architecture:** DSH bundle 只产生固定提案、读取回执。原生 NSPanel 单独取得用户确认，由限制在 Fixture 的 AX 操作器执行；系统窗口选择器只提供内存预览。

**Tech Stack:** DSH rc.2 / Node 24.22.3、Swift/AppKit、Accessibility、ScreenCaptureKit。

**Spec:** `docs/superpowers/specs/2026-12-19-desktop-pilot-integration.md`

## Global Constraints

- 官方 SHA 保持 `5cbf6b8d614020bb10f4c1343b0f26c61a40767f`；无官方源码改动。
- 所有目录、会话及测试输出保留；不删除现有文件，不记录凭据或授权 URL。
- 原生最低 macOS 15.2；模型不暴露 confirm/execute API。

## Review Focus

- 窗口切走再切回不能复用旧确认票。
- 重复提案、重复确认及并发争抢不能造成二次执行。
- 停止与异步截图/读回竞态不能恢复许可或报告虚假成功。
- mailbox 链接、权限、属主、过大或畸形输入失败关闭。
- DSH 插件显式卸载/禁用之后，启动器不能静默重新启用。

## Task 1 — 插件包和严格 mailbox

- [x] 在 `desktop-pilot-plugin.mjs`、`mailbox.mjs`、`contracts.mjs` 实现固定提案与规范回执、取消、busy/过期和文件防护；模型工具只有 propose/result。
- [x] `package.json`、`index.mjs`、`cordis.patch.yml` 声明 opt-in bundle。
- [x] `Bridge.test.mjs` 验证严格输入、终态回执、恶意文件、并发和取消，测试目录保留。

## Task 2 — 原生授权、选择器与执行

- [x] `Gate.swift` / `GateCheck.swift` 验证一次性许可、到期、切窗、拒绝、停止和读回竞态。
- [x] `Mailbox.swift` / `Native.swift` 实现约定 JSON、私有文件 I/O、系统窗口选择器、独立批注和 Fixture 身份复查。
- [ ] 真实 AX 与系统选择器截图待用户在 macOS 授权后验收。GUI 已确认未授权时拒绝，开关未变化。

## Task 3 — 当前 DSH 接入与构筑

- [x] `launch-config.mjs` 增加显式 `--desktop-pilot`、`--pilot-mailbox`，仅 web/headless 且要求显式 data-dir。
- [x] `plugins/index.mjs` 注册独立 bundle；`desktop-pilot-integration.test.mjs` 覆盖默认关闭、隔离安装、禁用和卸载。
- [x] 改造 `build.sh`、`launch-dsh.sh`：无旧工作树硬编码、固定运行时、唯一保留输出、签名及版本回执。
- [x] `HostProbe.mjs` 在真实 rc.2 Web 的认证边界后测试工具；回执合成测试与真实 AX 分开。

## Task 4 — 复核与交付

- [x] 独立审查权限、窗口绑定、停止和 IPC 竞态。
- [x] 运行针对性回归、Swift 构筑、真实 DSH probe，检查产物与源码 SHA。
- [x] 下载目录生成新的版本目录与 ZIP，打开原生浮窗；系统权限或 GUI 验收未完成时明确记录。
