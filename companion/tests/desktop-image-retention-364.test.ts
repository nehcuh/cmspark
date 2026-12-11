// #364 — 桌面窗口图外发的留存披露与最小发送审计。
//
// 缺口（与 Claude Code 独立意见一致）：#909 已接上「主模型看图」，但发送路径
// 欠两件事——
//   ① 逐帧确认与桌面最大权限的发图勾选都没有说明「不承诺对方不留存」；
//   ② 每次通过核验、准备交本机传输的尝试没有可核验的审计（端点主机、确认关联号、
//      实际裁剪/遮罩状态）。这条审计记的是尝试，不是对端已收到。
//
// 本文件用本地合成帧（无真实屏幕、无客户正文）钉住：
//   - 同意 → 回环端点恰好收到一次，审计含 host / 关联号 / 遮罩状态，且不含像素、
//     正文、完整 URL、密钥或可授权的原始确认号
//   - 拒绝 → 零发送、零审计
//   - 撤销（授权失效 / 最大权限被撤）→ beforeSend 抛出，零发送、零审计
//   - 披露出现在逐帧确认文案与最大权限授权范围回执里
import "./helpers/require-isolated-config-825"
import test from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { getConfig } from "../src/config"
import { desktopFrameInspector } from "../src/computer/main-model-vision"
import { reviewDesktopMaximum, type DesktopMaximumPermit } from "../src/computer/desktop-maximum"
import { DESKTOP_IMAGE_RETENTION_DISCLOSURE } from "../src/computer/image-retention-disclosure"
import { logger } from "../src/logger"

// 1x1 合成像素：不是任何真实窗口的内容。
const SYNTHETIC_FRAME = "cGl4ZWxz"
const SYNTHETIC_APP = "Synthetic Pad"

type Logged = { event: string; fields: Record<string, unknown> }

function captureLogs(): { logged: Logged[]; restore(): void } {
  const logged: Logged[] = []
  const original = logger.info
  // logger.info 是模块级单例的实例方法；只在本用例内替换。
  ;(logger as { info: unknown }).info = (event: string, fields?: Record<string, unknown>) => {
    logged.push({ event, fields: fields ?? {} })
  }
  return { logged, restore: () => { (logger as { info: unknown }).info = original } }
}

async function withModelEndpoint<T>(run: (base: string, received: Array<{ path: string; body: unknown }>) => Promise<T>): Promise<T> {
  const received: Array<{ path: string; body: unknown }> = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    received.push({ path: req.url!, body: JSON.parse(Buffer.concat(chunks).toString()) })
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ choices: [{ message: { content: "synthetic circle" }, finish_reason: "stop" }] }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port
  try { return await run(base, received) } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

function frame(processing?: { cropped: boolean; masked_regions: number }) {
  return { image: SYNTHETIC_FRAME, app: SYNTHETIC_APP, assertCurrent() {}, ...(processing ? { processing } : {}) }
}

test("端口已关闭时仍记一条尝试审计，而对端收到零条（审计不是送达回执）", async () => {
  const probe = createServer()
  probe.listen(0, "127.0.0.1")
  await once(probe, "listening")
  const closedPort = (probe.address() as AddressInfo).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
    base_url: "http://127.0.0.1:" + closedPort + "/v1", api_key: "fixture-only" }
  const { logged, restore } = captureLogs()
  try {
    const inspector = desktopFrameInspector({ model, current: () => true }, async () => ({
      approved: true, confirmationId: "confirmation-fixture-id",
    }))
    const reply = await inspector.inspect(frame({ cropped: true, masked_regions: 1 }))
    assert.equal(reply, undefined, "传输失败不产生结果")
    const sends = logged.filter(entry => entry.event === "computer.desktop_image.send")
    assert.equal(sends.length, 1, "准备交本机传输的尝试仍记一条审计")
    assert.equal(sends[0].fields.endpoint_host, "127.0.0.1:" + closedPort)
    assert.equal(sends[0].fields.frame_cropped, true)
  } finally { restore() }
})

test("同意后只发送一次，审计含主机、关联号与遮罩状态，且不含敏感内容", async () => {
  await withModelEndpoint(async (base, received) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    const { logged, restore } = captureLogs()
    try {
      const inspector = desktopFrameInspector({ model, current: () => true }, async () => ({
        approved: true, confirmationId: "confirmation-fixture-id",
      }))
      const reply = await inspector.inspect(frame({ cropped: false, masked_regions: 2 }))
      assert.equal(reply, "synthetic circle")
      assert.equal(received.length, 1, "同意后恰好发送一次")

      const sends = logged.filter(entry => entry.event === "computer.desktop_image.send")
      assert.equal(sends.length, 1, "每次通过核验、准备交本机传输的尝试写一条审计")
      const fields = sends[0].fields
      assert.equal(fields.route, "per_frame")
      assert.equal(fields.endpoint_host, new URL(model.base_url).host)
      assert.equal(fields.frame_cropped, false)
      assert.equal(fields.frame_masked_regions, 2)
      assert.equal(typeof fields.confirmation_ref, "string")
      assert.ok((fields.confirmation_ref as string).length >= 8)
      // 关联号不得是原始确认号：它不能用来回答任何确认。
      assert.notEqual(fields.confirmation_ref, "confirmation-fixture-id")
      const serialized = JSON.stringify(logged)
      assert.equal(serialized.includes("confirmation-fixture-id"), false, "原始确认号不得入审计")
      assert.equal(serialized.includes(model.api_key), false, "密钥不得入审计")
      assert.equal(serialized.includes(SYNTHETIC_FRAME), false, "像素不得入审计")
      assert.equal(serialized.includes(model.base_url), false, "完整 URL 不得入审计")
      assert.equal(serialized.includes(SYNTHETIC_APP), false, "窗口正文/应用名不得入审计")
    } finally { restore() }
  })
})

test("逐帧确认文案带留存披露", async () => {
  await withModelEndpoint(async (base) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    let seen = ""
    const inspector = desktopFrameInspector({ model, current: () => true }, async details => {
      seen = details.fullPreview ?? details.code
      return { approved: false, confirmationId: "confirmation-fixture-id" }
    })
    assert.equal(await inspector.inspect(frame()), undefined)
    assert.ok(seen.includes(DESKTOP_IMAGE_RETENTION_DISCLOSURE))
    assert.ok(seen.includes("不承诺对方不留存"))
  })
})

test("拒绝后零发送、零审计", async () => {
  await withModelEndpoint(async (base, received) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    const { logged, restore } = captureLogs()
    try {
      const inspector = desktopFrameInspector({ model, current: () => true }, async () => ({
        approved: false, confirmationId: "confirmation-fixture-id",
      }))
      assert.equal(await inspector.inspect(frame()), undefined)
      assert.equal(received.length, 0)
      assert.equal(logged.filter(entry => entry.event === "computer.desktop_image.send").length, 0)
    } finally { restore() }
  })
})

test("确认后授权被撤销：零发送、零审计", async () => {
  await withModelEndpoint(async (base, received) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    let current = true
    const { logged, restore } = captureLogs()
    try {
      const inspector = desktopFrameInspector({ model, current: () => current }, async () => {
        current = false
        return { approved: true, confirmationId: "confirmation-fixture-id" }
      })
      assert.equal(await inspector.inspect(frame()), undefined)
      assert.equal(received.length, 0, "撤销后不得发送")
      assert.equal(logged.filter(entry => entry.event === "computer.desktop_image.send").length, 0)
    } finally { restore() }
  })
})

test("桌面最大权限路径同样写审计，且关联号来自本次授权", async () => {
  await withModelEndpoint(async (base, received) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    let authorized = true
    const permit: DesktopMaximumPermit = {
      current: () => authorized,
      allowsModel: candidate => candidate === model && authorized,
      signal: new AbortController().signal,
      auditRef: () => "grant-fixture-ref",
    }
    const { logged, restore } = captureLogs()
    try {
      const inspector = desktopFrameInspector({ model, current: () => true }, async () => {
        throw new Error("最大权限路径不得再弹逐帧确认")
      }, undefined, permit)
      assert.equal(await inspector.inspect(frame({ cropped: false, masked_regions: 0 })), "synthetic circle")
      assert.equal(received.length, 1)
      const send = logged.find(entry => entry.event === "computer.desktop_image.send")!
      assert.equal(send.fields.route, "desktop_maximum")
      assert.equal(send.fields.confirmation_ref, "grant-fixture-ref")
      assert.equal(send.fields.frame_masked_regions, 0)

      // 撤销最大权限后：零发送、零审计。
      authorized = false
      const before = received.length
      assert.equal(await inspector.inspect(frame()), undefined)
      assert.equal(received.length, before)
      assert.equal(logged.filter(entry => entry.event === "computer.desktop_image.send").length, 1)
    } finally { restore() }
  })
})

test("最大权限授权范围回执带同一句留存披露", () => {
  const reviewed = reviewDesktopMaximum({})
  assert.equal(reviewed.type, "computer.maximum.reviewed")
  assert.equal(reviewed.retention_disclosure, DESKTOP_IMAGE_RETENTION_DISCLOSURE)
})

test("逐帧请求行写在确认回调之前，只带固定路线；最大权限路径不写这一行", async () => {
  await withModelEndpoint(async (base) => {
    const model = { ...getConfig().llm, model_name: "vision-fixture", protocol: "openai" as const,
      base_url: base + "/v1", api_key: "fixture-only" }
    const { logged, restore } = captureLogs()
    try {
      const requested = () => logged.filter(entry => entry.event === "computer.desktop_image.confirm_requested")
      const inspector = desktopFrameInspector({ model, current: () => true }, async () => {
        logged.push({ event: "approve-called", fields: {} })
        return { approved: false, confirmationId: "confirmation-fixture-id" }
      })
      assert.equal(await inspector.inspect(frame()), undefined)
      assert.equal(requested().length, 1, "逐帧确认只请求一次，就写一行")
      assert.deepEqual(requested()[0].fields, { route: "per_frame" })
      assert.ok(logged.indexOf(requested()[0]) < logged.findIndex(entry => entry.event === "approve-called"), "请求行先于确认回调")
      for (const privateValue of [SYNTHETIC_FRAME, SYNTHETIC_APP, model.api_key, model.base_url, "confirmation-fixture-id"]) {
        assert.equal(JSON.stringify(requested()).includes(privateValue), false)
      }

      const permit: DesktopMaximumPermit = { current: () => true, allowsModel: candidate => candidate === model,
        signal: new AbortController().signal, auditRef: () => "grant-fixture-ref" }
      const automatic = desktopFrameInspector({ model, current: () => true }, async () => {
        throw new Error("最大权限路径不得再弹逐帧确认")
      }, undefined, permit)
      assert.equal(await automatic.inspect(frame()), "synthetic circle")
      assert.equal(requested().length, 1, "最大权限路径没有逐帧请求，也就没有这一行")
    } finally { restore() }
  })
})
