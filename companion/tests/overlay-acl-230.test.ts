// #230 切片 B — 浮窗（summoner）最小权限：管理动作移除，显式 /技能名 保留。
//
// 钉住四件事：
//   ① 浮窗不再能调用 mcp.toggle_server / skill.activate / skill.deactivate（ACL 拒绝，
//      错误码 SUMMONER_ACL；lifecycle 在 dispatch 之前拒绝，故零效果）
//   ② 浮窗 HTTP 面不再派发这两个技能方法，/api/skills/toggle 返回 404 且不派发
//   ③ 用户显式输入 /技能名 的选择行为不变（pinSlashSkill 仍是同一扇诚实门）
//   ④ 托盘/侧栏（surface !== "summoner"）与只读列表不受影响
import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { assertSummonerAllowed } from "../src/ws/summoner-acl"
import { pinSlashSkill } from "../src/skills/skill-engine"
import { SUMMONER_WEB_DISPATCH_ALLOW, startSummonerWebServer, stopSummonerWebServer } from "../src/summoner-web"

test("#230 浮窗失去 MCP 开关与技能挂载（管理动作）", () => {
  for (const method of ["mcp.toggle_server", "skill.activate", "skill.deactivate"]) {
    const gate = assertSummonerAllowed("summoner", method)
    assert.equal(gate.ok, false, `${method} 必须对浮窗拒绝`)
    assert.equal(gate.ok === false ? gate.error_code : null, "SUMMONER_ACL")
  }
})

test("#230 浮窗保留只读列表与既有正常入口", () => {
  for (const method of [
    "mcp.list", "skill.list", "pack.list", "knowledge.list",
    "chat.create", "chat.steer", "chat.abort", "chat.regenerate",
    "thread.list", "thread.select", "thread.create", "thread.fork",
    "history.query", "composer.lease.get", "voice.stt.start", "meeting.list",
    "file.upload", "ui.command", "task_loop.arm", "thread.execution_policy.set",
    "pack.apply", "system.ping",
  ]) {
    assert.equal(assertSummonerAllowed("summoner", method).ok, true, `${method} 必须保持可用`)
  }
  // 浮窗仍然没有任何 security.* 方法：不能回答确认、不能改信任级。
  for (const method of ["security.confirmation.response", "security.unattended.arm", "mcp.update", "mcp.add"]) {
    assert.equal(assertSummonerAllowed("summoner", method).ok, false, `${method} 必须拒绝`)
  }
})

test("#230 托盘与侧栏不受影响", () => {
  for (const surface of [undefined, "tray", "panel"]) {
    for (const method of ["mcp.toggle_server", "skill.activate", "skill.deactivate", "mcp.update"]) {
      assert.equal(assertSummonerAllowed(surface, method).ok, true, `${surface ?? "undefined"} / ${method}`)
    }
  }
})

test("#230 用户显式输入 /技能名 的选择行为不变", () => {
  const skills = [{ name: "fictional-skill" }, { name: "other" }]
  const thread = { skill_selection_mode: "auto" as const, active_skill_ids: [] as string[] }
  const pin = pinSlashSkill(thread, "/fictional-skill 帮我做这件事", skills)
  assert.ok(pin, "显式 /技能名 仍必须命中")
  assert.equal(pin.skillName, "fictional-skill")
  assert.equal(pin.skill_selection_mode, "manual", "显式 /技能名 仍把对话切成按需")
  assert.deepEqual(pin.active_skill_ids, ["fictional-skill"])
  // 非 slash 消息与未知技能不改变任何东西。
  assert.equal(pinSlashSkill(thread, "普通消息", skills), null)
  assert.equal(pinSlashSkill(thread, "/unknown-skill", skills), null)
  assert.equal(pinSlashSkill(null, "/fictional-skill", skills), null)
})

test("#230 浮窗 HTTP 面：/api/skills/toggle 返回 404 且不派发", async () => {
  assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("skill.activate"), false)
  assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("skill.deactivate"), false)
  assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("skill.list"), true)

  const dispatched: string[] = []
  // 端口必须给具体值：findAvailablePort(0) 会返回 0（listen 的「任意端口」），
  // 那样拿到的 port 无法用于回连。
  const { port, token } = await startSummonerWebServer({
    preferredPort: 23951,
    dispatch: (async (msg: { type?: string }) => {
      dispatched.push(String(msg?.type))
      return { type: "ok" }
    }) as never,
  })
  try {
    assert.equal(port > 0, true, `必须拿到可回连端口，实际 ${port}`)
    const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port, path, method: "GET",
        headers: { "x-cmspark-overlay-token": token },
      }, (res) => {
        let body = ""
        res.setEncoding("utf8").on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on("error", reject)
      req.end()
    })
    const post = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port, path, method: "POST",
        headers: {
          "x-cmspark-overlay-token": token,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(JSON.stringify({ thread_id: "t1", skill_name: "fictional-skill", on: true })),
        },
      }, (res) => {
        let body = ""
        res.setEncoding("utf8").on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on("error", reject)
      req.end(JSON.stringify({ thread_id: "t1", skill_name: "fictional-skill", on: true }))
    })
    // 旧缓存页面的展示逻辑原文：if(d.error||d.type==="error") throw new Error(d.error||"保存失败")
    // → setStatus(e.message)。这里照抄它，证明旧页实际会显示什么。
    const oldPageStatus = (d: { error?: string; type?: string }): string =>
      (d.error || d.type === "error") ? (d.error || "保存失败") : ""

    const toggled = await post("/api/skills/toggle")
    assert.equal(toggled.status, 404, `必须 404，实际 ${toggled.status}：${toggled.body}`)
    assert.equal(JSON.parse(toggled.body).error_code, "SUMMONER_ACL", "拒绝必须可辨别（B4）")
    assert.equal(oldPageStatus(JSON.parse(toggled.body)), "请在侧栏操作", "旧页面必须实际显示侧栏指引")
    assert.equal(dispatched.includes("skill.activate"), false, "不得派发 skill.activate")
    assert.equal(dispatched.includes("skill.deactivate"), false, "不得派发 skill.deactivate")
    assert.equal(dispatched.length, 0, "被拒路由不得产生任何派发")

    const mcpToggled = await post("/api/mcp/toggle")
    assert.equal(mcpToggled.status, 404)
    assert.equal(JSON.parse(mcpToggled.body).error_code, "SUMMONER_ACL", "MCP 管理动作同样可辨别")
    assert.equal(oldPageStatus(JSON.parse(mcpToggled.body)), "请在侧栏操作", "旧页面同样显示侧栏指引")
    assert.equal(dispatched.length, 0, "被拒路由不得产生任何派发")

    // 正常用户入口：浮窗页面本身不再含挂/摘调用，并给出准确的入口说明。
    const page = await get("/")
    assert.equal(page.status, 200)
    assert.equal(page.body.includes("/api/skills/toggle"), false, "浮窗页面不得再调用已移除的路由")
    assert.equal(page.body.includes("输入 /技能名 可把该技能挂到当前对话"), true, "必须写明显式选择的真实作用")
    assert.equal(page.body.includes("停用请在侧栏技能列表取消勾选"), true, "停用只能写已核实的侧栏入口")
    assert.equal(page.body.includes("启用或停用"), false, "不得声称斜杠命令可以停用")
    assert.equal(page.body.includes('error_code==="SUMMONER_ACL"'), true, "被拒管理动作必须按码显示侧栏引导")
    assert.equal(page.body.includes("请在侧栏操作"), true, "被拒时显示侧栏引导而不是通用失败")
  } finally {
    stopSummonerWebServer()
  }

  // 重开：重新起服务后同一入口仍是只读 + 404。
  const reopened = await startSummonerWebServer({
    preferredPort: 23961,
    dispatch: (async (msg: { type?: string }) => {
      dispatched.push(String(msg?.type))
      return { type: "ok" }
    }) as never,
  })
  try {
    const again = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port: reopened.port, path: "/api/skills/toggle", method: "POST",
        headers: {
          "x-cmspark-overlay-token": reopened.token,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(JSON.stringify({ thread_id: "t1", skill_name: "fictional-skill", on: true })),
        },
      }, (res) => {
        let body = ""
        res.setEncoding("utf8").on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on("error", reject)
      req.end(JSON.stringify({ thread_id: "t1", skill_name: "fictional-skill", on: true }))
    })
    assert.equal(again.status, 404, "重开后仍必须 404")
    assert.equal(dispatched.length, 0, "重开后被拒路由仍不得派发")
  } finally {
    stopSummonerWebServer()
  }
})
