export type DirectoryActivity = "idle" | "busy" | "unknown"

type Probe = (threadIds: readonly string[]) => DirectoryActivity

const probes = new Set<Probe>()

/** Desktop workspace actors register a fail-closed view of their own in-flight work. */
export function registerDesktopWorkspaceActivity(probe: Probe): () => void {
  probes.add(probe)
  return () => { probes.delete(probe) }
}

export function desktopWorkspaceMigrationActivity(threadIds: readonly string[]): DirectoryActivity {
  let busy = false
  for (const probe of probes) {
    let state: DirectoryActivity
    try { state = probe(threadIds) } catch { return "unknown" }
    if (state !== "idle" && state !== "busy" && state !== "unknown") return "unknown"
    if (state === "unknown") return "unknown"
    if (state === "busy") busy = true
  }
  return busy ? "busy" : "idle"
}

export function __resetDesktopWorkspaceActivityForTests(): void {
  probes.clear()
}
