# Project Overview (Cold layer)

> Low-frequency status. Prefer session.md for hot work; this file is remote-synced snapshot.

**核对日期** 2026-12-28。主线 `f5c185c3` 的源码版本为 1.17.1。维护分支已发布 [v1.17.2](https://github.com/nehcuh/cmspark/releases/tag/v1.17.2)，交接见 [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md)。

## Windows Mini

- 扇形菜单、全局快捷键、隐藏召唤和会议记录入口已随 [v1.11.0](https://github.com/nehcuh/cmspark/releases/tag/v1.11.0) 交付。当前用法见[个人工作区](../docs/personal-workspace.md)。
- 下次核对本机 Companion 与浏览器实际加载的扩展是否配套，详见[跨会话任务](session.md#in-flight-tasks-cross-session)。

## 2026-10-02 历史快照

**Updated**: 2026-10-02 · **v0.6.11 已发布**（`4158cffe`）· 本机已换装工作区试装（CDHash `167c71c0…`，含未提交的缺标签 / UIA Invoke / run epoch 修复）

### CMspark — 产品 0.6.10

| 轴 | 状态 |
|----|------|
| Side Panel ↔ Companion | 交付 |
| Trust / Confirm / Pack / MCP / Multi-agent | 交付 |
| CU 实验定位 | **仅 Qwen3-VL** |
| 听写+ / 本机 Whisper / 会议 | 交付（ADR-023/024）；overlay 会议台 on main |
| Outbound MCP / 租手 | opt-in；T1 L7 **PASS 带 nit**（#228）；**禁扩**默认 profile |
| 知识诚实 Wave 0–3 + 检索 A/B + 文件夹 + 开闸 + 查重 | **on main** #272–#274/#280/#281/#283 |
| 形态切片 1–3 / 5 / 6 | **on main** |
| ChatShell / Overlay Capture 卡 | **on main**（#240/#242/#246） |
| 体检 A–F | **on main** #246/#248/#250/#252/#254 |

### Branch lock (S104)

- 包装 **0.6.9**：租手确认台到前面 / Windows 租手路径 / 舰队 kick 收口。本机已换装，GitHub Release 已挂三端 zip + Setup.exe。0.7.0 企业双场景仍未验收。
- 包装 **0.6.10**：**[已发布](https://github.com/nehcuh/cmspark/releases/tag/v0.6.10)**（三端 zip + Windows Setup.exe + SHA256SUMS；Setup sha256 `59d49e08…`）。内容为 0.6.9 拉取批次对抗评审的三条 BLOCKING 修复（#544 pivot 投递进 untrusted 通道 / #545 fleet 快照读路径抹租约 / #546 Windows 测试静默空转，经 PR #549 合入；#547 tag 脱节经 PR #551 切版归档、PR #553 落地 release-guard 防复发机制）。tag `v0.6.10` == main HEAD `fc5935e2`。
- **评审弧闭环**：c39d7d3e..26949cbb 四路对抗 7 MAJOR 全修（#261–#264），main tip `18d843d1`。
- S104 起 origin 已含开闸+查重（#280–#283）；评审波次（#286–#295）十张 PR 已合入，见 GATE-SUMMARY。
- **活票**：#230 冻 F-S-10 / overlay-acl。T1 #228 已关，**禁扩** profile。#258–#260 已在树（embedding experimental）。
- **不要**：overlay Allow/Deny；第二扩展；`ws_secret` 当 grant；#230 整票「继续」；宣称 Capture/CU/F-S-10 闭合；StatusRail 手风琴 / Wave 2 FocusBand。

### Next

- ~~`#559`~~ **已解决**（PR #561 `bb325d90`）：image 家族 7 码已登记为 recoverable + 补齐无码路径。
- ~~`#560`~~ **已解决**（PR #562 机制 + PR #564 `827809ed` 第二半）：等级判定收敛为「码优先」；四条待决策等级已落地。剩余站点迁移 → **#563**（无码 ~96 处 + 有码未登记 ≥108）。 —— **A 批已合并**（PR #565 `d958b70b`，registry 109；剩 B 产出点修法 / C 模型派生插值 / D ComputerErrorCode）
- `#539`：前提已更正（管道是通的）；若确要断开期不丢日志，建议只加计数、不缓冲（该路径有回环事故史）。

- 重载 unpacked 扩展 `chrome-extension/build/chrome-mv3-prod/`，狗食租手确认是否把确认台拉到前面。
- 不要提交本机 `host-integrity.ts`（build-host 改写的 SHA）。
- #230 禁止整票实现。

### Docs SoT

- 当时切点：`CHANGELOG.md` **0.6.11** + `[Unreleased]` 本机试装修复
- 0.5.3 快照：`docs/superpowers/specs/2026-08-27-post-227-status.md`（SNAPSHOT）
- 用户 / 架构：`docs/README.md` · `PRODUCT.md`
