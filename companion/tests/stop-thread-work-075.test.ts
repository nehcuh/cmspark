import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { stopThreadWork } from "../src/threads/stop-thread-work"
import { acquireOrRenewTabLease, getTabLease, releaseTabLease } from "../src/orchestrator/tab-lease"
import { __testSetLlmActiveForTests } from "../src/llm/active-runs"
import { enqueueNextRun, peekNextRunCount, _resetRunQueuesForTests } from "../src/llm/run-queues"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("G-024: stopThreadWork atomically clears controller, nextRun queue, and tab leases", async () => {
  _resetRunQueuesForTests()
  const tid = "thr-stop-075"
  __testSetLlmActiveForTests(tid, true)
  enqueueNextRun(tid, "queued followup")
  const lease = acquireOrRenewTabLease({ tabId: 9075, holderThreadId: tid, needsL2: false } as any)
  assert.equal(lease.ok, true)

  const report = await stopThreadWork(tid, { reason: "worker.pause" })
  assert.equal(report.stopped, true)
  assert.equal(report.cancelledNextRun, 1)
  assert.equal(report.leasesReleased, 1)
  assert.equal(peekNextRunCount(tid), 0)
  assert.equal(getTabLease(9075), null)
  releaseTabLease(9075, "cleanup", tid)
})

function validateStopThreadWorkDelegation(
  routerSrc: string,
  confirmSrc: string,
  dispatchSrc: string,
  lifecycleSrc: string,
): string[] {
  const errs: string[] = []
  for (const label of ['case "chat.abort":', 'case "fleet.stop_all":', 'case "worker.pause":']) {
    const idx = routerSrc.indexOf(label)
    const slice = idx >= 0 ? routerSrc.slice(idx, idx + 2200) : ""
    if (!slice.includes("stopThreadWork(")) {
      errs.push(`message-router ${label} must delegate cleanup to stopThreadWork`)
    }
  }
  if (!confirmSrc.includes("stopThreadWork(")) {
    errs.push("confirm-response stopThread must delegate cleanup to stopThreadWork")
  }
  const cancelIdx = dispatchSrc.indexOf('case "worker_cancel":')
  const cancelSlice = cancelIdx >= 0 ? dispatchSrc.slice(cancelIdx, cancelIdx + 2400) : ""
  if (!cancelSlice.includes("stopThreadWork(")) {
    errs.push("companion-dispatch worker_cancel must delegate cleanup to stopThreadWork")
  }
  const lcAbortIdx = lifecycleSrc.indexOf('if (msg.type === "chat.abort")')
  const lcAbortSlice = lcAbortIdx >= 0 ? lifecycleSrc.slice(lcAbortIdx, lcAbortIdx + 300) : ""
  if (lcAbortSlice.includes("abortShellRunsForThread")) {
    errs.push("ws/lifecycle chat.abort must not duplicate abortShellRunsForThread (owned by stopThreadWork)")
  }
  return errs
}

test("Batch 075 Architecture Guard + Deletion Test negative checks for stopThreadWork", () => {
  const routerSrc = fs.readFileSync(repoPath("companion/src/message-router.ts"), "utf8")
  const confirmSrc = fs.readFileSync(repoPath("companion/src/security/confirm-response.ts"), "utf8")
  const dispatchSrc = fs.readFileSync(repoPath("companion/src/tool/companion-dispatch.ts"), "utf8")
  const lifecycleSrc = fs.readFileSync(repoPath("companion/src/ws/lifecycle.ts"), "utf8")

  assert.deepEqual(validateStopThreadWorkDelegation(routerSrc, confirmSrc, dispatchSrc, lifecycleSrc), [])

  // Negative checks: removing delegation from any caller or re-duplicating shell abort in lifecycle must fail
  assert.ok(validateStopThreadWorkDelegation(routerSrc.replaceAll("stopThreadWork(", "legacyStop("), confirmSrc, dispatchSrc, lifecycleSrc).length >= 3)
  assert.ok(validateStopThreadWorkDelegation(routerSrc, confirmSrc.replace("stopThreadWork(", "legacyStop("), dispatchSrc, lifecycleSrc).length > 0)
  assert.ok(validateStopThreadWorkDelegation(routerSrc, confirmSrc, dispatchSrc.replace("stopThreadWork(", "legacyStop("), lifecycleSrc).length > 0)
  assert.ok(validateStopThreadWorkDelegation(routerSrc, confirmSrc, dispatchSrc, lifecycleSrc.replace("flipAllComputerTaskAborts()", "flipAllComputerTaskAborts(); abortShellRunsForThread(tid)")).length > 0)

  // Review #1: confirm-response & companion-dispatch must statically import stopThreadWork (no await import before #307 sync abort)
  assert.equal(confirmSrc.includes('await import("../threads/stop-thread-work")'), false)
  assert.equal(dispatchSrc.includes('await import("../threads/stop-thread-work")'), false)
})

test("Review #1/#2: stopThreadWork clears nextRun synchronously before first await and honors injected deps", async () => {
  _resetRunQueuesForTests()
  const tid = "thr-stop-sync-075"
  __testSetLlmActiveForTests(tid, true)
  enqueueNextRun(tid, "must-clear-sync")

  let injectedRejectWorker = 0
  let injectedRejectThread = 0
  const promise = stopThreadWork(tid, {
    reason: "stop_thread",
    deps: {
      securityConfirmations: {
        rejectForWorker: () => {
          injectedRejectWorker++
          return 2
        },
      },
      rejectPendingForThread: () => {
        injectedRejectThread++
        return 3
      },
      hasPendingForTab: () => false,
      rejectPendingForTab: () => 0,
    },
  })
  // Synchronously (before awaiting!) nextRun must already be cleared (#307).
  assert.equal(peekNextRunCount(tid), 0, "nextRun must be cleared synchronously before first await")
  const report = await promise
  assert.equal(report.confirmsRejected, 2)
  assert.equal(report.rejectedPending, 3)
  assert.equal(injectedRejectWorker, 1)
  assert.equal(injectedRejectThread, 1)
})
