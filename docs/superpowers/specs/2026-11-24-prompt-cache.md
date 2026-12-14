# 浏览器 Agent 的提示词缓存

GitHub: [#898](https://github.com/nehcuh/cmspark/issues/898)

同一会话在同一页继续调用工具时，前一个请求的系统指令、工具定义和消息历史应尽量保持相同。缓存按开头的连续内容匹配。Claude Code 团队曾因时间戳和工具顺序的变化丢失整段前缀。xAI 也指出，编辑旧消息会截断其后的复用范围。[Claude Code 工程实践](https://claude.dev/blog/lessons-from-building-claude-code-prompt-caching-is-everything/) · [xAI 多轮缓存](https://docs.x.ai/developers/advanced-api-usage/prompt-caching/multi-turn)

## 请求如何变化

- 每轮仍向浏览器确认当前页面。采集时间保存在站点快照中。模型侧收到标签、地址、路径和导航标识，同页重读时这些字段稳定，真实导航会刷新页面及相关知识。
- 桌面选定标签的提示放在通用浏览器规则之后。MCP 工具按分配好的工具名排序，服务器断开后立即从可用集合移除。
- 在已识别的官方 xAI Chat 上，同一线程使用稳定的不透明会话键。官方 Claude Messages 对话请求使用自动 5 分钟断点。供应商可以因长度、缓存过期或负载调度而仅命中部分内容。[xAI 缓存指南](https://docs.x.ai/developers/model-capabilities/text/best-practices) · [Anthropic 缓存指南](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- Magpie v0.1.4685 的 Messages→Grok 路径依靠相同前缀。该版本的 Chat 协议可把正文中的缓存键传入 Grok 插件。专项实测未见加键收益，继续使用网关默认行为。[Magpie Chat 转换](https://github.com/yetone/magpie/blob/v0.1.4685/internal/gateway/chat.go#L132) · [Grok 插件](https://github.com/magpie-community/plugins/blob/9696b6f37a0d4afe1128d7fbe78f2613bacd8669/packages/grok/index.mjs#L1256)

## 按路由验收

在仓库根目录运行以下命令。传入指定日期的日志文件可以限定对照窗口。目录模式会读取其中的 Companion 日志及轮转文件。

```sh
node scripts/prompt-cache-report.mjs ~/.cmspark-agent/logs
```

用相同主机、协议、模型和请求类型比较发布前后的流量。有多个账户或上游时，用网关账本进一步核对。将每组的 `cached_input_tokens` 总数除以 `measured_input_tokens` 总数，得到按输入 token 加权的命中率。已知的零命中计入分母。缺少任一计数的请求进入 `unknown_requests`。全组未知或分母为零时，百分比为 `null`。同时检查覆盖数与样本量。

`chat.round_1` 表示一次聊天运行的第一次模型调用，包括同一旧会话中的新用户轮。`chat.round_2_plus` 是同次运行的工具续轮。标题和任务评估分别统计。缓存读写均已包含在规范化的总输入中，写入不算命中。旧版 Companion 日志只能配合网关读数恢复历史基线。

请求回归测试覆盖同页重读和导航。受控流式实验比较固定输入的供应商读数。上线后按连续窗口分别观察同一路由的首轮和续轮。


## Magpie 受控对照（2026-11-24）

使用同一个 Grok 4.7 模型和 localhost 网关。各会话用独立合成标记。表中每个百分比按供应商实际返回的 token 总和计算。

| 实验 | 每种条件的样本 | 对照 | 候选 |
| --- | --- | ---: | ---: |
| Messages，同页固定工具轨迹，约 4,900 token | 2 个会话，各 1 首轮、2 续轮 | 每次读 1,152 | 每次读 1,152 |
| Messages，约 12,000 token，逐字追加真实回答 | 2 个会话，各 1 首轮、2 续轮 | 续轮 4,608 / 48,500（9.50%） | 续轮 26,112 / 48,419（53.93%） |
| Chat Completions，约 10,300 token，稳定前缀与真实回答 | 2 个会话，各 1 首轮、2 续轮 | 无显式键 40,960 / 41,278（99.23%） | 显式键 31,872 / 41,278（77.21%） |

较长的 Messages 实验按新版、旧版、旧版、新版各跑一个独立会话。系统消息使用生产站点上下文构造器生成的页面信息，第一条用户消息包含 660 行固定库存数据。每轮更新采集时间，复用此前消息，调用实际流式 Messages 接口，最多输出 256 token。新旧首轮均读到 1,152 个 token。两个新版会话均在第三次请求读到 11,904 个，旧版四个续轮各读到 1,152 个。

三个对照分别检验同页前缀、追加历史和网关亲和键。输入长度、历史和工具集只在同一行内可比。样本仅用于判断哪些改动值得合入。发布后的正常聊天独立统计。

## 2026-12-12 复测与任务退出检查

本次沿用 [#898](https://github.com/nehcuh/cmspark/issues/898)、[#1094](https://github.com/nehcuh/cmspark/issues/1094) 和 [#391](https://github.com/nehcuh/cmspark/issues/391)。原生工作台经 Companion 调用模型。独立版直连本机兼容接口，数据范围见 [Native 使用说明](../../../rust/desktop/README.md)。

### 复现方式

```sh
nvm use
node scripts/prompt-cache-report.mjs --details --from 2026-12-05T00:00Z --until 2026-12-12T00:00Z ~/.cmspark-agent/logs
node scripts/prompt-cache-report.mjs --details --by-source --by-setup --by-gap ~/.cmspark-agent/logs
cd companion
npx --no-install tsc -p tsconfig.test.json
node scripts/run-tests.mjs .test-dist/tests/{prompt-cache-report,site-context-service,site-context-chat,adapter-usage,live-rebuild-continuity,loop-kernel,loop-unattended,loop-tier-status-390}.test.js
node scripts/cooperation-synthetic-eval.cjs
```

- 时间边界使用带时区的 ISO 时间，含起点、排除终点。缺失时间戳的行在限定窗口时单独提示并排除。默认输出兼容旧格式。报告包含主机名及模型名，跨设备分享前应脱敏。
- `--details` 补充已报告请求中发生读取的比例、用量覆盖率、已知未复用输入、同轮重试数和重试标记缺失数。单次模型尝试只结算一次。多条累计用量采用末次快照，残缺的总量保留前一次有效值。失败和重试各自保留已收到的读数。计数边界是进入供应商适配器，不能据此推算供应商实际收款或网关内部重试。
- `--by-source` 分开 Companion 版本和适配器入口。原生对话为 `desktop`，部分旧入口合用 `tray`。老日志标为 unknown。路由仍按主机、协议和模型区分，同主机端口、账号、网关动态分配的上游及不同 OpenAI 子接口可能共用一行。
- `--by-gap` 使用传入日志中相同路由、相同线程的相邻聊天用量事件间隔。先按时间排序，窗口前的数据可建立前序。区间为 ≤5 分钟、>5 至 60 分钟、>60 分钟。first_seen 仅表示所读文件中首次出现。间隔包含推理耗时，无法反推缓存寿命。
- `--by-setup` 在单次运行内对比首条系统消息和生效工具结构。first、unchanged、system、tools、both 分别表示首次、两者未变、仅系统变动、仅工具变动、两者均变。只写分类。此标志不涵盖消息历史、推理参数或网关改写，因此仍须以实际返回的缓存读数验收。
- 同条件验收需固定服务、真实上游、工具集及顺序、输入长度、任务轨迹、等待间隔和冷热状态。每组记录未知量、首轮与续轮的读取比例、未复用输入量和每个验收通过任务的用量。仅凭样本构成不同的两个自然周，无法识别客户端或代码变更的因果收益。

### 开源实践与取舍

[OpenAI 缓存指南](https://developers.openai.com/api/docs/guides/prompt-caching) 说明连续前缀复用条件。[OpenCode 的上下文压缩](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/compaction.ts) 会保留已有前缀，并推迟替换摘要。这里把每轮重新解析的页面数据放在所选技能和知识之后。导航后仍重新查目标、权限和知识，安全指令仍在末尾。未启用跨任务回答缓存，未增加共享网关的路由键或额外摘要调用。工具回放按线程内持久化行标识及调用标识定位，避免不同轮复用相同工具调用标识时覆盖旧结果。

使用本机 Qwen4-35B-A3B-4bit 的 tokenizer.json，对照 `22532163` 与本次的 `buildSiteContext`。沿用 site-context-service.test.ts 中同一标签从 orders 到 returns 的合成案例。对两次返回的 prompt 单独编码，关闭特殊 token，逐个比较开头相等的 token。数值只覆盖站点片段，未计完整历史、工具、模型聊天模板和服务端分块。

| 固定说明重复行数 | 原共同前缀 | 本次共同前缀 |
| ---: | ---: | ---: |
| 0 | 68 | 68 |
| 64 | 68 | 516 |
| 256 | 68 | 1,860 |

[AutoGen 的终止条件](https://github.com/microsoft/autogen/blob/main/python/packages/autogen-agentchat/src/autogen_agentchat/base/_termination.py) 用于控制何时停止，[Anthropic 的评测实践](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) 强调检查环境结果。这里按非草稿清单、收口轮工具调用、待确认项和子任务的执行归属核对结果。达到上限、缺确认、截断、无证据、受阻等情况分别提示。既有 unattended 的 completed 可表示交还用户复核，统计成功率时还需查清单和交付物。合成协作测试使用固定报告并逐波重读验收证据，只验证分派、回收、复核和重试机制。用户目标的真实性、事实准确性和实际耗时需用独立任务集验收。
