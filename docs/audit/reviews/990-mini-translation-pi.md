# Mini 翻译发布复审 · #991

2026-12-06，Pi 0.73.1 使用配置的 glm-5.4 复核从 `d2ab25be` 到 `bcad850e` 的实现与测试差异、两份独立复核和逐题结果。[功能复核](990-mini-translation-independent.md) · [Windows 增量复核](990-windows-incremental.md) · [13 项托管检查](https://github.com/nehcuh/cmspark/actions/runs/47626365978)

## 独立复核结论

**对两份非作者评审的裁定：均确认（APPROVE_WITH_NITS 成立），未发现阻断性缺陷。**

### 逐项核对

**接收方准入与身份**：`mini-actions.ts` 中转层剥离消息内自报的 `document_id`，改用 Chrome 提供的 `sender.documentId`，且翻译类操作强制要求该字段存在；伪造或缺失一律拒绝。测试（transport.test）覆盖了冒充文档、取消归属与迟到回包丢弃。`translation-service` 以 `[peer, document_id]` 为键管理活动任务，取消需匹配 peer+文档+request_id，他人取消无效——与评审描述一致。

**语言选择与混排**：`parseTranslation` 对文字模式要求原串逐字还原（`exactInput` 全等）；v2 编辑要求短语在格内唯一定位、字素边界完整、锚点（编号/时间/代码）序列不变；同语恒等替换返回待核对而非“翻译成功”。三份真实模型回包离线重放逐字段复现，评审数据可信。

**取消与副作用**：`abandon()` 仅在 pending 未清时发一次上游 cancel；超时、文档卸载、ws 关闭（`disconnectMiniTranslations`）均收敛到同一撤销路径。无新增持久化面，日志不落正文/图片。

**剪贴板与渲染**：渲染态单 ClipboardItem 同时给 HTML+纯文本；源码态只写字面源码；拒绝写入时退回手动选中。Markdown 转义经实际 markdown-it/marked 验证 `---` 与缩进不致结构化。HTML 输出经 `escapeHtml`，测试断言无 `<input>` 注入。

**Windows 快速拖动**：`ThreadFilterMessage` 缓存同 HWND、同消息类型、同时间戳的屏幕坐标，避免窗口自移动时客户端→屏幕投影漂移；缺样本回退原 WPF 路径，关闭时解绑。夹具增加偏心抓取且未放宽 3px/2px 精度与时限。修复针对性合理。

**Apps 排序改动**：NUL 拼接键 + `Array.Sort(keys, rows, Ordinal)` 与旧逐比较 ordinal 语义等价（同名按 app_id 决胜、前缀先于延长名）；新旧实现在 201/4096/4097 及混合控制字符输入上输出逐字节一致，且有独立 15 身份散列重算佐证。保留 4096 上限、受保护路径排除与 Default 桌面复核。无回归迹象。

**测试实际限度（nit，须在发布说明保留）**：真实 Wayland 桌面未验证；翻译真实样本仅单一模型（glm-5.4）、8 目标语、3 题发布候选实跑，首轮 12 题未全量重跑；Windows 原生仅代表该托管 VM 的 DPI/鼠标配置，未覆盖触控笔与跨 DPI 多屏。位置与字素校验本身不能判定同书写系统内的语言归属，需用户核对提示。这些均已被评审如实标注，不构成阻断。

**CI**：bcad850e 全部 13 项托管作业 SUCCESS，含此前两次失败点（Apps 15s 枚举 8.23s、WPF 拖动 5.50s 通过）；本地 tsc、40/40、2211/2211、9/9 与隔离回归均退出 0，与评审记录吻合。

两份评审的 APPROVE_WITH_NITS 均予确认。

VERDICT: APPROVE_WITH_NITS
