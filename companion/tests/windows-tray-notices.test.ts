import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import test from "node:test"
import { WindowsTrayNotices } from "../src/tray/windows-notices"

test("Windows keeps one transient and one acknowledged notice and retires both on tray shutdown", t => {
  const launched: { child: EventEmitter & { killed: boolean; stdin: PassThrough; kill: () => boolean }; payload: string; options: any; args: string[] }[] = []
  const fake = (_exe: string, args: string[], options: any) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), killed: false, kill() { this.killed = true; return true },
    })
    const run = { child, payload: "", options, args }
    child.stdin.on("data", chunk => { run.payload += chunk.toString("utf8") })
    launched.push(run)
    return child
  }
  t.mock.method(childProcess, "execFile", fake)
  const notices = new WindowsTrayNotices()
  const fail = () => assert.fail("unexpected fallback")
  const notice = { title: "CMspark", message: "普通提示", seconds: 3 }
  const detail = { title: "配对", message: '粘贴到设置：$env:USERPROFILE “本机”' }
  notices.show(notice, fail)
  notices.show({ ...notice, message: "再一条" }, fail)
  assert.equal(launched[0].child.killed, true)
  notices.show(detail, fail)
  notices.show(detail, fail)
  notices.show({ title: "状态", message: "", fields: [{ label: "连接", value: "已连接" }] }, fail)
  assert.equal(launched.length, 3)
  assert.equal(launched[2].options.timeout, 0)
  assert.equal(launched[2].options.windowsHide, true)
  assert.deepEqual(JSON.parse(launched[2].payload), detail)
  assert.ok(!launched[2].args.join(" ").includes(detail.message))
  assert.ok(launched[1].options.timeout > 3_000)
  launched[0].child.emit("close", 0)
  launched[2].child.emit("close", 0)
  assert.equal(launched.length, 4)
  assert.equal(JSON.parse(launched[3].payload).fields[0].value, "已连接")
  notices.show({ title: "排队", message: "稍后" }, fail)
  notices.close()
  assert.equal(launched[1].child.killed, true)
  assert.equal(launched[3].child.killed, true)
  launched[3].child.emit("close", 0)
  assert.equal(launched.length, 4)
})
