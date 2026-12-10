import "./_companion-client-auth-setup" // FIRST — pins DATA_DIR so nothing reads the user's real ~/.cmspark-agent
import test from "node:test"
import assert from "node:assert/strict"

import { CompanionClient, COMPANION_NOT_CONNECTED } from "../src/tray/companion-client"

// #917: quick chat surfaces this rejection verbatim in its status line — the
// composer's lease step (`/api/lease`) rejects before `/api/chat` when Companion
// is stopped, so this string IS the user's send-failure feedback. A raw English
// transport string left the user with neither the state nor the next step.
test("a companion that is not connected rejects with localized, actionable copy", async () => {
  assert.match(COMPANION_NOT_CONNECTED, /未连接/)
  assert.match(COMPANION_NOT_CONNECTED, /托盘/)

  const client = new CompanionClient({
    host: "127.0.0.1",
    port: 1,
    reconnectInterval: 1000,
    maxReconnectAttempts: 0,
  })
  await assert.rejects(
    () => client.sendAppRequest("composer.lease.claim", { thread_id: "t-917" }, 500),
    (error: Error) => {
      assert.equal(error.message, COMPANION_NOT_CONNECTED)
      return true
    },
  )
})
