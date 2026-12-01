import { execFile, type ChildProcess } from "node:child_process"
import { resolvePowerShellExe, resolveWinScript } from "../host-use/win/powershell"

export interface WindowsNotice {
  title: string
  message: string
  fields?: { label: string; value: string }[]
  /** Omit for information the user must explicitly dismiss. */
  seconds?: number
}

interface Entry { notice: WindowsNotice; fallback: () => void }

/** At most one transient and one explicitly dismissed window, both owned by this tray. */
export class WindowsTrayNotices {
  private transient?: ChildProcess
  private detail?: ChildProcess
  private pending: Entry[] = []
  private openDetail?: WindowsNotice

  show(notice: WindowsNotice, fallback: () => void): void {
    if (notice.seconds) {
      this.transient?.kill()
      this.transient = this.launch({ notice, fallback })
    } else if (this.detail) {
      if (JSON.stringify(this.openDetail) === JSON.stringify(notice)) return
      const index = this.pending.findIndex(e => e.notice.title === notice.title && e.notice.message === notice.message)
      if (index >= 0) this.pending[index] = { notice, fallback }
      else this.pending.push({ notice, fallback })
    } else {
      this.openDetail = notice
      this.detail = this.launch({ notice, fallback })
    }
  }

  private launch(entry: Entry): ChildProcess {
    const { notice, fallback } = entry
    const child = execFile(resolvePowerShellExe(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA",
      "-ExecutionPolicy", "Bypass", "-File", resolveWinScript("tray-notice.ps1")], {
      windowsHide: true,
      timeout: notice.seconds ? (notice.seconds + 20) * 1000 : 0,
      env: { ...process.env, CMSPARK_NOTICE_OWNER: String(process.pid) },
    }, error => { if (error && !child.killed) fallback() })
    // Literal UTF-8 data. No message content is interpreted as PowerShell or placed on its command line.
    child.stdin?.on("error", () => {})
    child.stdin?.end(JSON.stringify(notice), "utf8")
    child.once("close", () => {
      if (this.transient === child) this.transient = undefined
      if (this.detail !== child) return
      this.detail = undefined
      this.openDetail = undefined
      const next = this.pending.shift()
      if (next) this.show(next.notice, next.fallback)
    })
    return child
  }

  close(): void {
    this.pending = []
    this.transient?.kill()
    this.detail?.kill()
    this.transient = this.detail = this.openDetail = undefined
  }
}
