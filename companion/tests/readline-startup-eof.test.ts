import { PassThrough } from "node:stream"
import test from "node:test"
import assert from "node:assert/strict"

import { ReadlineTrayAdapter, terminalCloseQuits } from "../src/tray/readline-tray"

function menu(input: PassThrough & { isTTY?: boolean }) {
  const output = new PassThrough()
  const tray = new ReadlineTrayAdapter()
  const actions: string[] = []
  tray.onAction((action) => actions.push(action.type))
  tray.openMenu(input, output)
  return { tray, actions }
}

test("a closed stdin at startup is not an interactive quit", async () => {
  assert.equal(terminalCloseQuits({}), false)
  assert.equal(terminalCloseQuits({ isTTY: false }), false)

  const input = new PassThrough()
  const { tray, actions } = menu(input)
  input.end()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions, [])
  await tray.stop()
})

test("closing an interactive terminal still quits", async () => {
  assert.equal(terminalCloseQuits({ isTTY: true }), true)

  const input = new PassThrough() as PassThrough & { isTTY?: boolean }
  input.isTTY = true
  const { tray, actions } = menu(input)
  input.end()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions, ["quit"])
  await tray.stop()
})

test("the quit command still stops a non-interactive menu", async () => {
  const input = new PassThrough()
  const { tray, actions } = menu(input)
  input.write("q\n")
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions, ["quit"])
  await tray.stop()
})
