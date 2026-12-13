// isCompanionUiOwner — Windows path + macOS bundle-id matching.
// isCompanionUiHostExe — the strict form the #723 mask relies on.

import test from "node:test"
import assert from "node:assert/strict"
import { isCompanionUiHostExe, isCompanionUiOwner } from "../src/computer/self-ui"

const ALLOW = ["chrome", "msedge", "firefox", "brave", "arc", "opera", "cmspark-agent"]

test("Windows chrome.exe path matches", () => {
  assert.equal(
    isCompanionUiOwner(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      ALLOW,
    ),
    true,
  )
})

test("macOS com.google.Chrome bundle id matches (3ffkgl root cause)", () => {
  // exeBasename alone would yield "com" — must still match via bundle rules.
  assert.equal(isCompanionUiOwner("com.google.Chrome", ALLOW), true)
  assert.equal(isCompanionUiOwner("com.google.chrome.canary", ALLOW), true)
})

test("macOS Edge / Firefox / Arc / Brave bundle ids match", () => {
  assert.equal(isCompanionUiOwner("com.microsoft.edgemac", ALLOW), true)
  assert.equal(isCompanionUiOwner("org.mozilla.firefox", ALLOW), true)
  assert.equal(isCompanionUiOwner("company.thebrowser.browser", ALLOW), true)
  assert.equal(isCompanionUiOwner("com.brave.browser", ALLOW), true)
})

test("WeChat / foreign apps do NOT match", () => {
  assert.equal(isCompanionUiOwner("com.tencent.xinWeChat", ALLOW), false)
  assert.equal(isCompanionUiOwner("com.apple.Safari", ALLOW), false)
  assert.equal(isCompanionUiOwner("C:\\Apps\\WeChat.exe", ALLOW), false)
})

test("null / empty never match", () => {
  assert.equal(isCompanionUiOwner(null, ALLOW), false)
  assert.equal(isCompanionUiOwner("", ALLOW), false)
  assert.equal(isCompanionUiOwner("com.google.Chrome", []), false)
})

test("cmspark-tray is NOT process-level self-UI continue (S23 window-rect instead)", () => {
  assert.equal(isCompanionUiOwner("cmspark-tray", ALLOW), false)
  assert.equal(
    isCompanionUiOwner("/Applications/CMspark.app/Contents/MacOS/cmspark-tray", ALLOW),
    false,
  )
  assert.equal(
    isCompanionUiOwner("C:\\Program Files\\CMspark\\cmspark-tray.exe", ALLOW),
    false,
  )
})

test("cmspark-tray never self-UI continues even if present on the allow-list", () => {
  const allow = [...ALLOW, "cmspark-tray"]
  assert.equal(isCompanionUiOwner("cmspark-tray", allow), false)
  assert.equal(
    isCompanionUiOwner("/Applications/CMspark.app/Contents/MacOS/cmspark-tray", allow),
    false,
  )
  assert.equal(isCompanionUiOwner("C:\\Program Files\\CMspark\\cmspark-tray.exe", allow), false)
  assert.equal(isCompanionUiOwner("chrome", allow), true)
})

test("Darwin bundle ids com.cmspark.agent/host never self-UI continue (S23 landmine)", () => {
  const allow = [...ALLOW, "cmspark-agent", "com.cmspark.agent"]
  assert.equal(isCompanionUiOwner("com.cmspark.agent", allow), false)
  assert.equal(isCompanionUiOwner("com.cmspark.host", allow), false)
  assert.equal(isCompanionUiOwner("com.cmspark.tray", allow), false)
  assert.equal(isCompanionUiOwner("com.google.Chrome", allow), true)
})

// ---- strict form, for the #723 dialog frame-pair mask ----
// The mask suppresses a pause and its human confirmation, so the program
// behind an occluder row must BE a listed host. A folder or a file that merely
// carries a host's name does not count.

test("#723 the mask host is matched by its executable file name only", () => {
  // File names on the list.
  assert.equal(isCompanionUiHostExe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", ALLOW), true)
  assert.equal(isCompanionUiHostExe("msedge.exe", ALLOW), true)
  assert.equal(isCompanionUiHostExe("C:\\Users\\u\\scoop\\apps\\brave\\current\\brave.exe", ALLOW), true)
  assert.equal(isCompanionUiHostExe("C:\\Program Files\\CMspark\\cmspark-agent.exe", ALLOW), true)
  // Bundle ids on macOS.
  assert.equal(isCompanionUiHostExe("com.google.Chrome", ALLOW), true)
  assert.equal(isCompanionUiHostExe("com.google.chrome.canary", ALLOW), true)
  assert.equal(isCompanionUiHostExe("com.microsoft.edgemac", ALLOW), true)
  assert.equal(isCompanionUiHostExe("org.mozilla.firefox", ALLOW), true)
  assert.equal(isCompanionUiHostExe("company.thebrowser.browser", ALLOW), true)
  assert.equal(isCompanionUiHostExe("com.brave.browser", ALLOW), true)
  // A foreign program, a folder or a file that merely carries a host's name.
  assert.equal(isCompanionUiHostExe("C:\\Firefox Downloads\\ledger.exe", ALLOW), false)
  assert.equal(isCompanionUiHostExe("C:\\Tools\\firefox-export\\tool.exe", ALLOW), false)
  assert.equal(isCompanionUiHostExe("C:\\Apps\\chrome.exe\\dialog.exe", ALLOW), false)
  assert.equal(isCompanionUiHostExe("C:\\Apps\\chrome.helper.exe", ALLOW), false)
  assert.equal(isCompanionUiHostExe("C:\\Apps\\WeChat.exe", ALLOW), false)
  assert.equal(isCompanionUiHostExe("com.tencent.xinWeChat", ALLOW), false)
  assert.equal(isCompanionUiHostExe("com.apple.Safari", ALLOW), false)
  // The foreground-yield recovery keeps its wider fallbacks: it only re-raises the target window.
  assert.equal(isCompanionUiOwner("C:\\Tools\\firefox-export\\tool.exe", ALLOW), true)
  assert.equal(isCompanionUiOwner("C:\\Apps\\chrome.exe\\dialog.exe", ALLOW), true)
  // Nothing to match against.
  assert.equal(isCompanionUiHostExe(null, ALLOW), false)
  assert.equal(isCompanionUiHostExe("", ALLOW), false)
  assert.equal(isCompanionUiHostExe("com.google.Chrome", []), false)
})

test("#723 cmspark-tray and the agent bundle ids never host the mask, even when listed (S23)", () => {
  const allow = [...ALLOW, "cmspark-tray", "com.cmspark.agent"]
  assert.equal(isCompanionUiHostExe("cmspark-tray", allow), false)
  assert.equal(isCompanionUiHostExe("/Applications/CMspark.app/Contents/MacOS/cmspark-tray", allow), false)
  assert.equal(isCompanionUiHostExe("C:\\Program Files\\CMspark\\cmspark-tray.exe", allow), false)
  assert.equal(isCompanionUiHostExe("com.cmspark.agent", allow), false)
  assert.equal(isCompanionUiHostExe("com.cmspark.host", allow), false)
  assert.equal(isCompanionUiHostExe("chrome", allow), true)
})
