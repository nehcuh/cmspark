// User-facing copy for capability / scene / security gates.
// Keep English machine tokens in the string so classifyError() still matches recoverability.
// Lock-step: chrome-extension/src/sidepanel/utils/gate-error-copy.ts key phrases.

/** Exact host-generated MCP refusal suffixes, including older installed builds. */
function mcpConfirmationFailureKind(raw: string): "denied" | "timeout" | "disconnect" | "unavailable" | undefined {
  const value = raw.trim()
  if (!/^Security Block:\s*MCP (?:tool|meta-tool) [^\r\n]+/i.test(value)) return
  if (/ (?:confirmation timed out before dispatch|timeout by user)$/i.test(value)) return "timeout"
  if (/ (?:confirmation channel disconnected before dispatch|disconnect by user)$/i.test(value)) return "disconnect"
  if (/ (?:confirmation unavailable before dispatch|unavailable by user)$/i.test(value)) return "unavailable"
  if (/ denied by user$/i.test(value)) return "denied"
  return
}

/**
 * Legacy / edge gate when an explicit bind is still required by a caller.
 * Happy path: workspace_* uses the user default root, then ~/CMspark-project, without pick.
 * Keep English machine tokens for classifyError recoverability.
 */
export const WORKSPACE_ROOT_NOT_SET_ERROR =
  "未绑定真实项目目录时，本机读写默认使用沙箱 ~/CMspark-project。\n" +
  "若需真实仓库：打开侧栏「场景」→「选择工作区」绑定后重试。\n" +
  "（协议解锁 / 自动批准与场地绑定无关。）\n" +
  "[workspace_root not set — pick a folder first]"

/**
 * Scene / thread tool whitelist — Mission Pack or bare tool_whitelist surface.
 * Product 2026-08: three-flag full-autonomy cruise expands surface for non-workers;
 * single flags (God-mode alone) do not. Primary recovery is THIS conversation.
 */
export function sceneToolNotAllowedError(toolLabelZh: string, packId: string | null): string {
  if (packId) {
    return (
      `当前场景不允许使用「${toolLabelZh}」。\n` +
      `下一步：顶栏点「退出场景」恢复全工具，或侧栏「场景」→「退出场景，回到通用助手」后重试。\n` +
      `（仅开协议解锁/单旗无效；三旗全自动巡航会对普通对话放开工具面。Worker 永不放开。）\n` +
      `[tool_not_allowed / 当前场景不允许 / 可退出场景后重试]`
    )
  }
  return (
    `当前对话不允许使用「${toolLabelZh}」（工具白名单已收窄）。\n` +
    `下一步：顶栏点「恢复全工具」立即对本对话生效；勿新建对话（会再次中招）。\n` +
    `（三旗全自动巡航也会放开普通对话的工具面；仅协议解锁不够。）\n` +
    `[tool_not_allowed / not in thread tool_whitelist]`
  )
}

/**
 * Soften chat.error prefixes for user-actionable gates.
 * Input may already be Chinese + machine token lines.
 */
export function humanizeChatErrorForUser(raw: string): string {
  const e = (raw || "").trim()
  if (!e) return "出错了，请重试。"

  // Strip scary prefixes then re-classify
  const body = e
    .replace(/^安全阻断:\s*/i, "")
    .replace(/^不可恢复错误:\s*/i, "")
    .replace(/^❌\s*/u, "")
    .trim()

  const mcpConfirmation = mcpConfirmationFailureKind(e)
  if (mcpConfirmation === "timeout") return "MCP 工具的安全确认等待超时，尚未获得批准，工具未执行。\n请查看确认台；如需继续，请重新发起并明确批准。"
  if (mcpConfirmation === "denied") return "你拒绝了这次 MCP 工具调用，工具未执行。\n如需继续，请重新发起并在确认台批准。"
  if (mcpConfirmation === "disconnect") return "MCP 工具的确认连接已断开，未能获得有效批准，工具未执行。\n请重新连接后查看确认台；如需继续，请重新发起。"
  if (mcpConfirmation === "unavailable") return "MCP 工具需要安全确认，但确认通道不可用，工具未执行。\n请连接确认台后重新发起。"

  // Keep lockstep with sidepanel gate-error-copy.ts: preserve already-normalized or human-edited
  // guidance that names a concrete destination or shell/NetSec explanation without raw machine tokens.
  const hasRawGateToken =
    /default_sandbox_unavailable|cannot create default sandbox|workspace_root not set|pick a folder first|tool_not_allowed|not in thread tool_whitelist|image_fetch_file_requires_cruise|file_requires_cruise|module_disabled|module_unavailable|module not available:|enterprise_profile|SHELL_PROVISION_RESULT_UNKNOWN|shell_switch_removed|NETSEC_SCOPE|allowlist|file: URL is invalid|WebSocket is not connected|scheme is not allowed|local path is not allowed|contains high-risk APIs|User denied/i.test(
      body + e,
    )
  if (
    !hasRawGateToken &&
    /设置 → 工具与集成 →|不要去找 shell 电源|无独立电源|无单独电源|shell 随 enterprise 档提供|能力档确认|网络扫描（NetSec）|本机能力当前不可用/.test(
      body,
    )
  ) {
    return body
  }

  if (/default_sandbox_unavailable|cannot create default sandbox/i.test(body)) {
    return (
      "默认工作区沙箱不可用\n" +
      "请检查本机 ~/CMspark-project 是否可创建；或打开侧栏「场景」→「选择工作区」绑定明确目录后重试。\n" +
      "说明：未绑定时会回落到 ~/CMspark-project，不会自动写入线程 workspace_root。"
    )
  }

  // Soft path: happy path no longer requires pick; only create-fail / module_disabled hard-gate.
  if (/workspace_root not set|pick a folder first|需要先绑定工作区|默认使用沙箱/i.test(body)) {
    return (
      "本机读写可用默认沙箱 ~/CMspark-project\n" +
      "一般无需选择文件夹；若要真实项目目录，打开侧栏「场景」→「选择工作区」后说「继续」。\n" +
      "说明：协议解锁 / 自动批准与场地绑定无关。"
    )
  }

  if (/tool_not_allowed|当前场景不允许|not in thread tool_whitelist|可退出场景|工具白名单/i.test(body)) {
    return (
      "本对话工具面已收窄，拦下了该工具\n" +
      "请顶栏「恢复全工具」或「退出场景」后重试（立即对本对话生效）。\n" +
      "说明：三旗全自动巡航会放开普通对话工具面；仅协议解锁/无人值守两旗不够。"
    )
  }

  if (/image_fetch_file_requires_cruise|不能拉取 file:|file_requires_cruise/i.test(body)) {
    return (
      "分析本地 file: 图片需要三旗全自动巡航（风险自担）\n" +
      "这不是确认弹窗：默认模式禁止拉取 file://；开三旗后会放行本地图并跳过图片拉取确认。\n" +
      "仍会硬拦云元数据等疑似 SSRF。未开巡航时请用 screenshot。"
    )
  }

  if (/module_unavailable:netsec\b|module not available:\s*netsec\b/i.test(body)) {
    return (
      "网络扫描（NetSec）当前不可用\n" +
      "当前安装通道或本机环境未提供网络扫描模块，无法开启。可在「设置 → 工具与集成 → 网络授权」核对状态。\n" +
      "说明：这与确认弹窗 / 协议解锁不是同一道门。"
    )
  }

  if (/module_disabled:netsec\b/i.test(body)) {
    return (
      "网络扫描（NetSec）未开启\n" +
      "请到「设置 → 工具与集成 → 网络授权」开启网络扫描模块并配置允许目标（若当前为 community 档，请先在「设置 → 工具与集成 → 本机能力」切换到 enterprise 档）。\n" +
      "说明：这与确认弹窗 / 协议解锁不是同一道门。"
    )
  }

  if (/enterprise_profile_required|module_disabled:shell|module not available: shell|SHELL_PROVISION_RESULT_UNKNOWN|shell_switch_removed/.test(body)) {
    return (
      "本机能力未开启或当前安装通道不足\n" +
      "shell 随 enterprise 档提供。请打开设置 → 工具与集成 → 本机能力的能力档确认升档。不要去找 shell 电源。\n" +
      "说明：这与确认弹窗 / 协议解锁不是同一道门。"
    )
  }

  if (/module_unavailable|module not available:/i.test(body)) {
    return (
      "本机能力当前不可用\n" +
      "当前安装通道或本机环境未提供该能力模块，无法开启。\n" +
      "说明：这与确认弹窗 / 协议解锁不是同一道门。"
    )
  }

  if (/module_disabled|enterprise_profile/i.test(body)) {
    return (
      "本机能力未开启或当前安装通道不足\n" +
      "请到侧栏「场景」→「本机能力」开启对应电源；企业能力还需 enterprise 配置。\n" +
      "说明：这与确认弹窗 / 协议解锁不是同一道门。"
    )
  }

  if (/NETSEC_SCOPE|allowlist|任务授权|authorize/i.test(body)) {
    return (
      "网络扫描范围未授权\n" +
      "请到「设置 → 工具与集成 → 网络授权」配置允许的目标，并授权本对话后再试。"
    )
  }

  // L4: second condition must be file-specific — a bare /file/i mislabels
  // "…untrusted domain files.example.com… WebSocket is not connected" as a
  // local-file error.
  if (/file: URL is invalid|WebSocket is not connected/i.test(body) && /local file|file: URL/i.test(body)) {
    return (
      "无法打开该本地文件地址\n" +
      "这不是确认弹窗：链接无效或侧栏未连上 Companion。\n" +
      "不是 MCP 允许列表，也不是域名白名单。"
    )
  }

  if (/scheme is not allowed/i.test(body)) {
    return (
      "浏览器不能打开该地址（协议不被允许）\n" +
      "这不是确认弹窗：javascript: / chrome: / data: 等非 http(s) 协议默认硬拦。\n" +
      "若要看本机文件：请明确说「在浏览器打开」，或把文件拖进对话让我读内容。"
    )
  }

  if (/local path is not allowed \(sensitive\/system\/unc\)/i.test(body)) {
    return (
      "该本地路径不能在浏览器中打开\n" +
      "这不是确认弹窗：系统目录、常见凭据路径、家目录以外或网络路径被硬拦。\n" +
      "不是 MCP 允许列表，也不是域名白名单。"
    )
  }

  if (/contains high-risk APIs/i.test(body)) {
    const apis = body.match(/high-risk APIs \(([^)]*)\)/i)?.[1]?.trim() || "高风险 API"
    if (/User denied/i.test(body)) {
      return `你拒绝了在页面执行含 ${apis} 的脚本。\n可重新发起并在确认台选择批准。`
    }
    if (/timed out/i.test(body)) {
      return `页面脚本（${apis}）确认超时。\n请看侧栏确认台，下次出现时及时批准或拒绝。`
    }
    if (/disconnected|unavailable/i.test(body)) {
      return (
        `页面脚本（${apis}）需要确认，但确认通道不可用。\n` +
        `这不是确认弹窗：侧栏未连上或确认台不可用，不是你拒绝了。`
      )
    }
    return (
      `页面脚本含 ${apis}，批准后仍被后端误拦。\n` +
      `这不是确认弹窗：确认已经结束，不应再用同一黑名单硬拒。`
    )
  }

  // Keep original for true security / unknown, but avoid double "安全阻断"
  if (/^安全阻断/i.test(e) || /^不可恢复/.test(e)) return e
  return body
}

/** True deny copy — must not match「不是你拒绝了」(C-N2). */
export function looksLikeUserDeniedGateCopy(s: string): boolean {
  if (/User denied/i.test(s)) return true
  if (/不是你拒绝了/.test(s)) return false
  return /你拒绝了这次|你拒绝了在页面执行/.test(s)
}

/** Map error_level + raw message → chat.error string shown in Side Panel. */
export function formatChatErrorLine(
  errorLevel: "recoverable" | "non_recoverable" | "security",
  rawError: string,
): string {
  const human = humanizeChatErrorForUser(rawError)
  // Setup gates: never brand as 安全阻断 / 不可恢复
  if (
    /需要先绑定工作区|默认使用沙箱|本机读写可用默认沙箱|默认工作区沙箱不可用|工具面已收窄|当前场景限制|本机能力未开启|本机能力当前不可用|网络扫描（NetSec）未开启|网络扫描（NetSec）当前不可用|网络扫描范围未授权|三旗全自动巡航|不能拉取 file:|这不是确认弹窗/.test(
      human,
    )
  ) {
    return human
  }
  if (errorLevel === "security") {
    if (mcpConfirmationFailureKind(rawError)) return `操作未通过安全确认：${human}`
    if (looksLikeUserDeniedGateCopy(`${rawError}\n${human}`)) {
      return `操作未通过安全确认：${human}\n若你已拒绝弹窗，可重新发起并选择批准；企业 shell/netsec 可能仍需单独确认。`
    }
    if (/timed out|确认超时/i.test(`${rawError}\n${human}`)) {
      return `操作未通过安全确认：${human}\n确认等待超时，请看侧栏确认台；不是已经拒绝。`
    }
    if (/disconnected|unavailable|确认通道不可用|未连上/i.test(`${rawError}\n${human}`)) {
      return `操作未通过安全确认：${human}\n确认没送到（连接断开或确认台不可用），不是你拒绝了弹窗。`
    }
    return `操作未通过安全确认：${human}\n请看侧栏确认台批准；若刚批过仍出现，是批准后被误拦。`
  }
  if (errorLevel === "non_recoverable") {
    return `无法继续：${human}`
  }
  return human
}
