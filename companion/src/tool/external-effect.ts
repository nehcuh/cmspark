import { isPlanReadonlyAllowed } from "./plan-readonly"

/** These additional reads can disclose private data, but cannot apply an external change. */
const OBSERVATION_TOOLS = new Set(["host_read", "terminal_tail_read"])

export function mayHaveExternalEffect(tool: string): boolean {
  return !isPlanReadonlyAllowed(tool) && !OBSERVATION_TOOLS.has(tool)
}
