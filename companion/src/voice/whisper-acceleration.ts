import { existsSync } from "node:fs"
import path from "node:path"

import { getConfigDir } from "../config"
import { defaultWhisperBinaryInstallDir, resolveWhisperArch } from "./binary-resolve"
import { probeWhisperBinaryInstallAsync } from "./whisper-binary-download"
import type { WhisperBinaryManifest } from "./whisper-binary-manifest"
import {
  adapterLabel,
  getWindowsWhisperHardware,
  isVirtualDisplayDevice,
  type WindowsWhisperAdapter,
  type WindowsWhisperHardware,
} from "./whisper-windows-hardware"

export { parseWindowsWhisperAdapters } from "./whisper-windows-hardware"

export const WHISPER_GPU_BACKENDS = ["cuda", "vulkan"] as const
export type WhisperGpuBackend = typeof WHISPER_GPU_BACKENDS[number]
export type WhisperBackend = "cpu" | WhisperGpuBackend
export type WhisperFallbackReason = `${WhisperGpuBackend}_failed` | `${WhisperGpuBackend}_unproven` | "metal_failed" | "metal_unproven"
export type WhisperExecution = Readonly<{
  backend: WhisperBackend | "metal"
  device?: string
  fallbackReason?: WhisperFallbackReason
  /** Metal is not in the public package. A true value is a candidate result, not a shipped promise. */
  candidate?: true
  ms: number
  at: number
}>

type AvailabilityReason =
  | "unsupported_platform"
  | "runtime_missing"
  | "runtime_incomplete"
  | "inventory_unavailable"
  | "no_nvidia_adapter"
  | "no_physical_adapter"
  | "cuda_driver_missing"
  | "vulkan_loader_missing"

export type WhisperRuntimeStatus = {
  status: "ready" | "absent" | "incomplete"
  available: boolean
  reason?: AvailabilityReason
}

export type WhisperAccelerationState = {
  supported: boolean
  adapters: WindowsWhisperAdapter[]
  runtimes: Record<WhisperGpuBackend, WhisperRuntimeStatus>
  plannedBackend: WhisperBackend
  latest?: WhisperExecution
  downloadingBackend?: WhisperBackend
}

export type WhisperRuntimeChoice =
  | { backend: "cpu" }
  | { backend: WhisperGpuBackend; binaryPath: string }
  | { backend: "metal"; binaryPath: string }

/**
 * The public macOS package is the CPU build. A separate Metal build still
 * initializes Metal before `-ng` takes effect, so it must not become the
 * default binary or the fallback binary. No archive is published yet.
 */
export const MAC_METAL_CANDIDATE_PUBLISHED = false

export type MetalCandidateState = {
  candidate: true
  published: false
  selected: false
  reason: "unpublished"
}

export function metalCandidateState(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): MetalCandidateState | undefined {
  // Intel, Windows, and Linux have no checked Metal package. Do not offer the choice there.
  if (platform !== "darwin" || arch !== "arm64") return undefined
  return { candidate: true, published: MAC_METAL_CANDIDATE_PUBLISHED, selected: false, reason: "unpublished" }
}

type WindowsRuntimeOptions = {
  dataDir?: string
  platform?: NodeJS.Platform
  arch?: string
  manifest?: WhisperBinaryManifest
  detectHardware?: () => Promise<WindowsWhisperHardware>
  signal?: AbortSignal
}

export function isWhisperGpuBackend(backend: unknown): backend is WhisperGpuBackend {
  return backend === "cuda" || backend === "vulkan"
}

export function supportsWindowsWhisperAcceleration(platform = process.platform, arch: string = process.arch): boolean {
  return resolveWhisperArch(platform, arch) === "win-x64"
}

export function whisperGpuInstallTarget(backend: WhisperGpuBackend, dataDir = getConfigDir()) {
  return {
    arch: `win-x64-${backend}`,
    destDir: path.resolve(defaultWhisperBinaryInstallDir("win-x64", dataDir), backend),
  }
}

function probeRuntime(backend: WhisperGpuBackend, opts: WindowsRuntimeOptions) {
  const target = whisperGpuInstallTarget(backend, opts.dataDir)
  return probeWhisperBinaryInstallAsync(target.destDir, target.arch, opts.manifest, opts.signal)
}

/** Strict acceptance still uses the packaged pins and the private install layout. */
export async function verifiedWindowsWhisperRuntime(
  backend: WhisperGpuBackend,
  dataDir?: string,
  signal?: AbortSignal,
): Promise<Extract<WhisperRuntimeChoice, { binaryPath: string }> | undefined> {
  if (!supportsWindowsWhisperAcceleration()) return undefined
  const probe = await probeRuntime(backend, { dataDir, signal })
  if (probe.status !== "ready" || !probe.primaryPath) return undefined
  return { backend, binaryPath: probe.primaryPath }
}

function hardwareBlocker(backend: WhisperGpuBackend, hardware: WindowsWhisperHardware): AvailabilityReason | undefined {
  if (!hardware.inventoryAvailable) return "inventory_unavailable"
  const physical = hardware.adapters.filter((a) => a.kind === "physical" && !a.driverIssue)
  if (backend === "cuda") {
    if (!physical.some((a) => a.vendor === "nvidia")) return "no_nvidia_adapter"
    if (!hardware.cudaDriver) return "cuda_driver_missing"
  } else {
    if (!physical.length) return "no_physical_adapter"
    if (!hardware.vulkanLoader) return "vulkan_loader_missing"
  }
}

export async function selectWindowsWhisperRuntime(opts: WindowsRuntimeOptions = {}): Promise<WhisperRuntimeChoice> {
  opts.signal?.throwIfAborted()
  if (!supportsWindowsWhisperAcceleration(opts.platform, opts.arch)) return { backend: "cpu" }
  const installed = WHISPER_GPU_BACKENDS.filter((backend) => existsSync(whisperGpuInstallTarget(backend, opts.dataDir).destDir))
  if (!installed.length) return { backend: "cpu" }
  const hardware = await (opts.detectHardware ?? getWindowsWhisperHardware)()
  opts.signal?.throwIfAborted()
  for (const backend of installed) {
    if (hardwareBlocker(backend, hardware)) continue
    // Fresh verification before every use. The inventory cache never bypasses the file pins.
    const probe = await probeRuntime(backend, opts)
    if (probe.status === "ready" && probe.primaryPath) return { backend, binaryPath: probe.primaryPath }
  }
  return { backend: "cpu" }
}

export async function inspectWhisperAcceleration(opts: WindowsRuntimeOptions = {}): Promise<WhisperAccelerationState> {
  if (!supportsWindowsWhisperAcceleration(opts.platform, opts.arch)) {
    const unsupported = { status: "absent", available: false, reason: "unsupported_platform" } as const
    return { supported: false, adapters: [], runtimes: { cuda: unsupported, vulkan: unsupported }, plannedBackend: "cpu" }
  }
  const hardware = await (opts.detectHardware ?? getWindowsWhisperHardware)()
  async function inspect(backend: WhisperGpuBackend): Promise<WhisperRuntimeStatus> {
    const probe = await probeRuntime(backend, opts)
    const reason = probe.status === "incomplete" ? "runtime_incomplete" :
      hardwareBlocker(backend, hardware) ?? (probe.status === "absent" ? "runtime_missing" : undefined)
    return { status: probe.status, available: !reason, ...(reason ? { reason } : {}) }
  }
  const [cuda, vulkan] = await Promise.all([inspect("cuda"), inspect("vulkan")])
  const runtimes = { cuda, vulkan }
  return {
    supported: true,
    adapters: hardware.adapters,
    runtimes,
    plannedBackend: WHISPER_GPU_BACKENDS.find((backend) => runtimes[backend].available) ?? "cpu",
    ...(latestExecution && latestExecution.backend !== "metal" ? { latest: latestExecution } : {}),
  }
}

/**
 * whisper.cpp v1.7.6 reports the actual initialized backend and the model
 * buffer's backend device. Enumeration, host buffers and exit status aren't proof.
 */
export function parseWhisperBackendEvidence(backend: WhisperGpuBackend, stderr: string): { device: string } | undefined {
  const initialized = /^whisper_backend_init_gpu: using (CUDA|Vulkan)(\d+) backend\s*$/mi.exec(stderr)
  if (!initialized || initialized[1]?.toLowerCase() !== backend) return undefined
  if (/^whisper_backend_init_gpu: failed to initialize /mi.test(stderr)) return undefined
  const buffers = stderr.matchAll(/^whisper_model_load:\s+(CUDA|Vulkan)(\d+) total size\s*=\s*(\d+(?:\.\d+)?) MB\s*$/gmi)
  if (![...buffers].some((row) => row[1] === initialized[1] && row[2] === initialized[2] && Number(row[3]) > 0)) return undefined

  const names = backend === "cuda"
    ? stderr.matchAll(/^\s*Device (\d+): (.+?), compute capability \d+\.\d+, VMM: (?:yes|no)\s*$/gmi)
    : stderr.matchAll(/^ggml_vulkan:\s*(\d+) = (.+?) \([^\r\n]*?\) \| uma:[^\r\n]*(\r?\nggml_vulkan: Warning: Device type is CPU\.)?/gmi)
  for (const row of names) {
    if (row[1] !== initialized[2] || row[3]) continue
    const device = adapterLabel(row[2])
    if (device && !isVirtualDisplayDevice(device)) return { device }
  }
}

/**
 * whisper.cpp reports Metal only after the model buffer is on that device.
 * Device init alone is not proof: the same binary still runs ggml_metal_device_init
 * when `-ng` forces CPU.
 */
export function parseWhisperMetalEvidence(stderr: string): { device: string } | undefined {
  if (!/^whisper_init_with_params_no_state:\s+use gpu\s+=\s+1\s*$/m.test(stderr)) return undefined
  if (/^whisper_backend_init_gpu:\s+(?:no GPU found|failed to initialize)\b/mi.test(stderr)) return undefined
  const initialized = /^whisper_backend_init_gpu:\s+using (MTL\d+) backend\s*$/mi.exec(stderr)
  const id = initialized?.[1]
  if (!id) return undefined
  const buffers = stderr.matchAll(/^whisper_model_load:\s+(MTL\d+) total size\s*=\s*(\d+(?:\.\d+)?) MB\s*$/gmi)
  if (![...buffers].some((row) => row[1] === id && Number(row[2]) > 0)) return undefined
  for (const row of stderr.matchAll(/^ggml_metal_device_init:\s+GPU name:\s+(MTL\d+) \(([^)\r\n]+)\)\s*$/gmi)) {
    if (row[1] !== id) continue
    const device = row[2]?.trim()
    if (device) return { device }
  }
}

/** Unpublished candidate. This never returns a Metal binary. */
export function selectExplicitMetalRuntime(): Promise<WhisperRuntimeChoice> {
  return Promise.resolve({ backend: "cpu" })
}

let latestExecution: WhisperExecution | undefined
const executionObservers = new Set<(execution: WhisperExecution) => void>()

export function observeWhisperExecution(listener: (execution: WhisperExecution) => void): () => void {
  executionObservers.add(listener)
  return () => { executionObservers.delete(listener) }
}

export function recordWhisperExecution(execution: WhisperExecution): void {
  const { backend, device, fallbackReason, ms, at } = execution
  const record: WhisperExecution = Object.freeze({
    backend,
    ...(device ? { device } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
    ms,
    at,
  })
  latestExecution = record
  for (const notify of executionObservers) {
    try { notify(record) } catch { /* Observers cannot fail an inference. */ }
  }
}
