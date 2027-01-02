import test from "node:test"
import assert from "node:assert/strict"
import { estimateImagePartTokens, hydrateUserImageParts } from "../src/llm/image-parts"
import { archiveNotice } from "../src/llm/history-notice"
import { isOmitNotice } from "../src/llm/context-budget"

const att = {
  kind: "image" as const,
  name: "截图 2026-08-17 15:58",
  mime: "image/png" as const,
  sha256: "abc",
  bytes: 100,
}

test("archived diagnostic notices neither shift image ownership nor become user-turn pins", () => {
  const notice = archiveNotice(["timeout"])
  const rebuilt = [notice, { role: "user" as const, content: "看这张截图" }]
  const persisted = [{ role: "user", content: "看这张截图", attachments: [att] }]
  const out = hydrateUserImageParts(rebuilt, persisted, { useNative: true, maxImages: 4,
    readImage: a => ({ base64: "image-data", mime: a.mime }) })
  assert.equal(out[0].content, notice.content)
  assert.ok(Array.isArray(out[1].content))
  assert.ok((out[1].content as any[]).some(p => p.type === "image_url"))
  assert.equal(isOmitNotice(out[0]), true)
  const quoted = JSON.parse(JSON.stringify(notice))
  assert.equal(isOmitNotice(quoted), false)
  const viewed = hydrateUserImageParts([quoted], [{ ...quoted, attachments: [att] }], { useNative: true, maxImages: 4,
    readImage: a => ({ base64: "image-data", mime: a.mime }) })
  assert.ok(Array.isArray(viewed[0].content))
})

test("estimateImagePartTokens: default 1600; square 2800", () => {
  assert.equal(estimateImagePartTokens(), 1600)
  assert.equal(estimateImagePartTokens(1920, 1080), 1600)
  assert.equal(estimateImagePartTokens(1300, 1000), 1600)
  assert.equal(estimateImagePartTokens(1568, 1568), 2800)
})

test("hydrate: native loads parts newest-4; text-only strips", () => {
  const rebuilt = [
    { role: "user" as const, content: "a\n📎 one" },
    { role: "assistant" as const, content: "ok" },
    { role: "user" as const, content: "b\n📎 two" },
  ]
  const persisted = [
    { role: "user", content: "a\n📎 one", attachments: [{ ...att, name: "one", sha256: "1" }] },
    { role: "assistant", content: "ok" },
    { role: "user", content: "b\n📎 two", attachments: [{ ...att, name: "two", sha256: "2" }] },
  ]
  const readImage = (a: typeof att) => ({ base64: `b64-${a.sha256}`, mime: a.mime })

  const native = hydrateUserImageParts(rebuilt, persisted, { useNative: true, maxImages: 4, readImage })
  const last = native[2]
  assert.equal(last.role, "user")
  assert.ok(Array.isArray(last.content))
  const parts = last.content as any[]
  assert.equal(parts.some((p) => p.type === "image_url"), true)
  assert.equal(parts.some((p) => p.type === "text" && String(p.text).includes('<untrusted-image name="two">')), true)
  assert.equal(parts.some((p) => p.type === "text" && p.text === "</untrusted-image>"), true)

  const stripped = hydrateUserImageParts(rebuilt, persisted, { useNative: false, maxImages: 4, readImage })
  assert.equal(typeof stripped[2].content, "string")
  assert.match(String(stripped[2].content), /📎/)
})

test("hydrate: missing sidecar → 图片丢失 stub", () => {
  const rebuilt = [{ role: "user" as const, content: "x\n📎 gone" }]
  const persisted = [{ role: "user", content: "x\n📎 gone", attachments: [att] }]
  const out = hydrateUserImageParts(rebuilt, persisted, {
    useNative: true, maxImages: 4, readImage: () => null,
  })
  assert.match(JSON.stringify(out[0].content), /图片丢失/)
})

test("hydrate: passes dims onto image_url and wraps untrusted-image", () => {
  const rebuilt = [{ role: "user" as const, content: "x\n📎 shot" }]
  const persisted = [{
    role: "user",
    content: "x\n📎 shot",
    attachments: [{ ...att, width: 1568, height: 1568 }],
  }]
  const out = hydrateUserImageParts(rebuilt, persisted, {
    useNative: true,
    maxImages: 4,
    readImage: () => ({ base64: "QQ==", mime: "image/png" }),
  })
  const parts = out[0].content as any[]
  const img = parts.find((p) => p.type === "image_url")
  assert.equal(img.width, 1568)
  assert.equal(img.height, 1568)
  assert.match(JSON.stringify(parts), /untrusted-image/)
})
