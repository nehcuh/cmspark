import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { resolveAcpSpawn, acpSpawnUsesCmdHost } from "./win-spawn"
import { isAcpObject, acpIdentifier } from "./permission"
import type { AcpSessionRecord } from "./types"

// Ephemeral, held only by AcpManager. No credentials, prompt, path or approval
// are stored with the remote id, and the id never comes from a browser/client.
export interface ResumeTarget {
  sessionId: string
  launch: string
  peer: string
  turn: string
}

function identity(file: string, directory = false) {
  const real = fs.realpathSync(file)
  const stat = fs.statSync(real, { bigint: true })
  if (!stat.ino || (directory ? !stat.isDirectory() : !stat.isFile())) throw new Error("unbound")
  return [real, String(stat.dev), String(stat.ino), String(stat.birthtimeNs),
    ...directory ? [] : [String(stat.size), String(stat.ctimeNs), String(stat.mtimeNs)]]
}

function executable(command: string, env: NodeJS.ProcessEnv) {
  if (path.isAbsolute(command)) return command
  // Relative launch paths or shell resolution cannot be rebound safely.
  if (process.platform !== "win32" && !command.includes("/")) {
    for (const dir of (env.PATH || "").split(path.delimiter)) {
      if (!path.isAbsolute(dir)) break
      const file = path.join(dir, command)
      try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file } catch { continue }
    }
  }
  throw new Error("unknown command")
}

export function launchIdentity(opts: {
  command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; session: AcpSessionRecord
}): string | undefined {
  try {
    const { command, args, cwd, env, session } = opts
    const spec = resolveAcpSpawn(command, args)
    if (process.platform === "win32" && acpSpawnUsesCmdHost(spec)) return
    const program = identity(executable(spec.command, env))
    const scripts = spec.args.filter(arg => path.isAbsolute(arg) && /\.(?:[mc]?js|ts|py|rb|sh)$/i.test(arg)).map(arg => identity(arg))
    const environment = Object.keys(env).sort().filter(key => key !== "CMSPARK_ACP_SESSION").map(key => [key, env[key]])
    // The digest is private and discarded on process exit. Do not write it to logs or history.
    return createHash("sha256").update(JSON.stringify([
      session.agent_id, session.thread_id, session.mode, identity(cwd, true),
      command, args, program, scripts, spec.args, environment,
    ])).digest("hex")
  } catch { return undefined }
}

export function loadPeer(init: unknown): string | undefined {
  if (!isAcpObject(init) || !isAcpObject(init.agentCapabilities) || init.agentCapabilities.loadSession !== true) return
  if (init.agentInfo === undefined) return "unreported"
  const info = init.agentInfo
  if (!isAcpObject(info) || !acpIdentifier(info.name) || !acpIdentifier(info.version)) return
  return JSON.stringify([info.name, info.version])
}

/** A successful RPC alone does not prove the last answer was persisted. Compare
 * the last prompt and all its public answer chunks, with bounded transient text. */
export function turnIdentity(question: string, answer: string) {
  return createHash("sha256").update(JSON.stringify([question, answer])).digest("hex")
}

export class AcpReplay {
  private question = ""
  private answer = ""
  private invalid = false
  constructor(private readonly target: ResumeTarget) {}

  observe(params: unknown) {
    if (!isAcpObject(params) || params.sessionId !== this.target.sessionId || !isAcpObject(params.update)) return
    const { sessionUpdate, content } = params.update
    if (sessionUpdate !== "agent_message_chunk" && sessionUpdate !== "user_message_chunk") return
    if (!isAcpObject(content) || content.type !== "text" || typeof content.text !== "string") {
      this.invalid = true
      return
    }
    if (sessionUpdate === "user_message_chunk") {
      if (this.answer) {
        this.question = ""
        this.answer = ""
        this.invalid = false
      }
      if (this.question.length + content.text.length > 64 * 1024) this.invalid = true
      else this.question += content.text
    } else {
      if (this.answer.length + content.text.length > 256 * 1024) this.invalid = true
      else this.answer += content.text
    }
  }

  matches() {
    return !this.invalid && !!this.question && !!this.answer &&
      turnIdentity(this.question, this.answer) === this.target.turn
  }
}
