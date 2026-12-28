# Project Context

## Session Handoff

<!-- handoff:start -->

### 2026-12-28 · Windows Mini 交付复盘

- [#916](https://github.com/nehcuh/cmspark/pull/916) 随 [v1.11.0](https://github.com/nehcuh/cmspark/releases/tag/v1.11.0) 发布。小球隐藏时从其他应用按 Ctrl+Alt+空格可展开菜单，Esc 恢复隐藏。会议记录入口打开已配对 Chrome 的工作台，录制须由用户启动。
- 验收以接收端为准。热键要校验实际焦点，会议入口要读回页面和录制状态。详见[会话记录](memory/session.md)与[复验方法](memory/project-knowledge.md)。
- 交接时远端主线 `f5c185c3` 的源码版本为 1.17.1。最新公开包 [v1.17.2](https://github.com/nehcuh/cmspark/releases/tag/v1.17.2) 来自维护分支。接手时先核对所在分支和该版本包含的提交。
- 本机安装目录的扩展清单为 1.17.1。下一步在实际使用的 Chrome 配置中核对扩展加载路径、版本和配对状态，再从其他应用复验召唤及会议入口。

### 2026-10-26 · 0.7.0 发布准备

- 用户指定产品版本 0.7.0，包含此前全部已实现的未发布优化与修复；延期需求与企业里程碑不因版本号自动完成。包、锁根、CLI/ACP/MCP/LCU 客户端及安装器同步，完整 Unreleased 归档到 0.7.0。
- 版本同步前基线 main `b4a84a0651a3738e32fe9c9948450a198369ab00` 全 8 CI 通过，Windows 公开逐项回执为 9491 PASS / 65 SKIP / 0 FAIL。#780 历史物理原因 UNKNOWN；本版本提交仍需独立复审和正式 CI。
- 源码、发行包与本机安装分别记账；macOS 换装已授权但须等本批完成。保留有未提交、独有或未知状态的 worktree，不强制清理。

<!-- handoff:end -->
