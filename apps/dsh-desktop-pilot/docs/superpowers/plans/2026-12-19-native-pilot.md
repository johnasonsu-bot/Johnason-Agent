# DSH Native Pilot Implementation Plan
> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans.
**Goal:** 可证伪的测试开关闭环。
**Architecture:** AppKit 浮窗 → 本地单步授权 → 定向 AX 适配器 → 读回；DSH 插件只交付有限提案。
**Tech Stack:** Swift/AppKit/ApplicationServices，Node 内置库。
**Spec:** ../specs/2026-12-19-native-pilot.md
- [ ] 测试授权期限、撤销、目标变化、重复消费和状态读回。
- [ ] 构建两个 macOS bundle，核对签名和入口。
- [ ] 测试 DSH 插件只交付指定提案；用模型无关夹具联验。
- [ ] 验收 GUI 权限窗口和真实 AX 回执；不可验证时列明。
