import React from "react"
import { LLM_PROTOCOLS } from "../utils/protocol"

export function ProtocolOptions() {
  return <>{LLM_PROTOCOLS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</>
}
