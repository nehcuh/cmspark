# Project Context

## Session Handoff

<!-- handoff:start -->

### 2027-01-02 · 后台窗口 #1105

- [#1104](https://github.com/nehcuh/cmspark/pull/1104) 已合入 `main` 的 `55754eb9`，文件与 `a08e85e2` 一致。`codex/background-browser-1105` 的 [#1107](https://github.com/nehcuh/cmspark/pull/1107) 基于该候选，待合并后核对正式标签。上一公开版本仍为 [v1.17.2](https://github.com/nehcuh/cmspark/releases/tag/v1.17.2)。本机日用桌面和扩展为 1.17.1 试用构建。
- [单次后台窗口](docs/superpowers/specs/2027-01-02-background-browser.md)与现有 Chrome 登录共享站点数据。窗口由用户保留，切入即停止。复验入口在 [TESTING](docs/TESTING.md#后台窗口1105)，权限与队列反例在[治理记录](docs/governance/architecture-entropy-progress.md)。`df310d34` 首轮审查发现的并发回执、分支重放、验证码和授权页、遮挡控件及草稿归属问题已分别补测。第二轮在 `28b03e9b` 复核时，补入延迟交付、编辑区及提交按钮反例。`a2a3d353` 复核又增加原生表单、跨元素提示、关联列表和伪元素遮挡用例。`b1e2d0e4` 复核再补二步验证、隐藏提交目标和变换遮罩的反例。`0b282139` 复核修复外部表单及已排队、在途许可的撤销时序。`8b916b85` 复核又补入等待开窗时撤权、正常记住站点和输入时禁用容器的用例。`93f7d295` 后复验原生列表与下拉框，隐藏、禁用、歧义和输入后改变用途时停止。`1bfc73b1`、`96469912` 后补入原生字段标签、名称引用、替代文字与隐藏验证提示的本地核对。

### 2027-01-02 · 集成版 1.18.0 发布准备

- `codex/provider-voice-workspace` 基于主线 `a6ef4d30`。核对维护版 [v1.17.2](https://github.com/nehcuh/cmspark/releases/tag/v1.17.2) 的三个已交付修复后，按[变更记录](CHANGELOG.md)归档本次版本。发布前依赖更新见 `d73a721e`。
- 本机后续已安装 `67a0919c` 的 1.17.1 开发包。Chrome 从应用内目录加载同版扩展，弹窗及侧栏显示已连接，服务端确认扩展鉴权。该试用包与本次发布候选分别计数。

### 2027-01-02 · 模型、语音、协作与 ACP

- 本地分支 `codex/provider-voice-workspace` 从 `a6ef4d30` 开始。打包与复验对应 `67a0919c`，源码版本 1.17.1。最新公开版 [v1.17.2](https://github.com/nehcuh/cmspark/releases/tag/v1.17.2) 对应 `4d515b82`。本机只在临时配置加载了本次 1.17.1 应用资源与同包扩展，没有安装、推送或发布。
- 设计与复验见[四种模型格式](docs/superpowers/specs/2027-01-01-model-protocols.md)、[本机语音](docs/superpowers/specs/2027-01-01-tinyasr.md)、[协作与上下文](docs/superpowers/specs/2027-01-01-context-cooperation.md)和[编程接力](docs/superpowers/specs/2027-01-01-acp-continuity.md)。界面遵循 [Mini 设计约定](DESIGN.md)。跟踪文件与 macOS arm64 完整压缩归档各低于 100 MB，安装体积另计。
- [会话记录](memory/session.md)列出本机验收。待补完整 Xcode、辅助功能授权、指定托管环境的终端用例和真实供应商的回传读数。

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
