# 模型请求格式

GitHub: [#1100](https://github.com/nehcuh/cmspark/issues/1100)

## 选择与兼容

同一份协议表驱动 Companion、扩展和本机设置页，默认值沿用已有 OpenAI 兼容配置。格式与模型名称、网关厂商分开。旧配置未指定格式时保留既有 Chat 路径，包括已有官方工具调用特例。用户选择 Responses 后，普通对话、工具和一次性任务都应使用 Responses。显式未知格式在保存或加载时给出错误，禁止降级发送。

| 界面 | 保存值 | 端点与消息 |
| --- | --- | --- |
| OpenAI Compatible | `openai` | [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/)，messages |
| OpenAI Responses | `openai-responses` | [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create/)，input 和 function_call_output |
| Anthropic Messages | `anthropic` | [Messages](https://platform.claude.com/docs/en/api/messages/create)，system、content blocks 和 tool_result |
| Gemini | `gemini` | [Gemini API](https://ai.google.dev/api/generate-content)，systemInstruction、contents、parts 和 functionResponse |

## 约束与验证

沿用 `createProvider`、规范化消息及事件。主对话流、标题、连通性、工具回复、会议、图像和独立模型使用同一协议分派。校验重试、分片、缺终态、异常、安全拦截、输入图片和取消。只回放对应请求所需的不透明推理项，保留并行调用顺序。长任务沿用原调用方的超时预算。用量缺报和零值分别保留。

T3。保留端点检查、密钥遮盖、模型接收方授权与独立视觉配置。切换格式不隐式换服务，切换接收方不借用旧密钥，授权变更必须重新核对。离线 HTTP 夹具覆盖线上传输代码，付费服务实测单独记账。参照 ADR-020、ADR-030。

## Gemini 预设和能力

根据 Google 的[迁移时间表](https://ai.google.dev/gemini-api/docs/deprecations)，官方的 2.5 Flash 和 Pro 接口已从 2026 年 12 月 1 日起转往其他型号。新建时使用 `gemini-3.5-flash-lite`。旧名称由用户控制，保存和发送时原样保留。只对已知官方地址采用对应的[采样限制](https://ai.google.dev/gemini-api/docs/whats-new-gemini-3.6)和[思考档位](https://ai.google.dev/gemini-api/docs/thinking)。独立的 `gemini-2.5-flash-lite` 继续使用 token 预算。未知中继不会因为使用同一型号名称而自动套用这些参数。

## 辅助请求的去向

自动推荐把用户本轮消息和技能说明交给语义排序。聊天、重试和上传先计算最终模型，再把同一份配置传给排序和生成。匹配结果只在当前轮复用，手选技能及显式清空均不触发排序。只有候选中的技能可进入推荐，同名项取最高分。站点和当前手动激活的技能在每次构建上下文时重新核对。

核验时设置两个回环服务，各自使用独立临时密钥。在同一个扩展对话中，先请求第一个服务的 Chat Completions，再改用第二个服务的 Responses、Anthropic Messages 和 Gemini。每轮检查主请求和辅助请求的目的地址、格式及认证。选择能进入低置信度排序的查询，检查每轮恰有一次技能排序，旧服务不再收到后续请求。

### 解包后的复验

在 macOS 本机使用自行构建并通过签名验证的 `CMspark.app`。测试需要空闲的 `127.0.0.1:23401`。若该端口有程序在用，测试直接退出。首次准备 Playwright 需要下载 Chromium。

```sh
nvm use
uv run --no-project --with playwright python -m playwright install chromium
uv run --no-project --with playwright python scripts/tests/packaged-panel.py /path/to/CMspark.app
```

脚本使用临时浏览器资料，加载应用包内的 MV3 扩展，用临时密钥配对沙箱中的 Companion。两个回环 HTTP 服务返回合成的流式工具请求与一次性答复。每次切换格式检查请求结构和密钥、`cooperation_status` 的真实回传、模型签名或加密项、最终答复、缓存分母和审计按钮。缓存读数取固定夹具的 1,536 / 4,096，不能用于推断线上命中率。

可追加 `--tinyasr-fixtures /path/to/fixtures`。按[本机转写复验](2027-01-01-tinyasr.md)准备 `zh.tzf.gz`、`silero_vad.onnx.gz` 和合成的 `sample-zh.wav`。将预期识别结果写入 `sample-zh.txt`，本轮使用「今天下午3点开会，我们一起讨论项目计划。」。脚本核对实际选择和识别结果，听写期间两个模型服务均拒绝请求。
