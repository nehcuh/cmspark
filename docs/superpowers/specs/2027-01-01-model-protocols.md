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

## 辅助请求的去向

自动推荐把用户本轮消息和技能说明交给语义排序。聊天、重试和上传先计算最终模型，再把同一份配置传给排序和生成。匹配结果只在当前轮复用，手选技能及显式清空均不触发排序。只有候选中的技能可进入推荐，同名项取最高分。站点和当前手动激活的技能在每次构建上下文时重新核对。

核验时设置两个回环服务，各自使用独立临时密钥。在同一个扩展对话中，先请求第一个服务的 Chat Completions，再改用第二个服务的 Responses、Anthropic Messages 和 Gemini。每轮检查主请求和辅助请求的目的地址、格式及认证。选择能进入低置信度排序的查询，检查每轮恰有一次技能排序，旧服务不再收到后续请求。
