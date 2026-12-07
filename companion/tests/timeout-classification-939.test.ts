// #939 — isTimeoutFailure 的判定优先级。
//
// 反例（独立非作者复现）：EACCES 的消息仅因文件路径含 timeout 就被判成超时，
// 函数级兜底可能把权限失败写成 timeout 终态。这里钉住优先级：
//   取消身份 > 结构化非超时码 / 权限拒绝文案 > 超时码 / 超时错误名 > 超时文案。
// 纯超时、混合传输失败、取消与安全拒绝的原有终态不得改变。

import test from "node:test"
import assert from "node:assert/strict"
import { isTimeoutFailure } from "../src/llm/transport-error"

const withCode = (message: string, code: string, name?: string) =>
  Object.assign(new Error(message), { code, ...(name ? { name } : {}) })

test("结构化 EACCES / EPERM 的路径含 timeout 也不是超时", () => {
  assert.equal(isTimeoutFailure(withCode("EACCES: permission denied, open '/tmp/timeout-lock/history.db'", "EACCES")), false)
  assert.equal(isTimeoutFailure(withCode("EPERM: operation not permitted, open '/var/timeout/x'", "EPERM")), false)
  assert.equal(isTimeoutFailure(withCode("EACCES: permission denied, timeout", "EACCES")), false)
  // 结构化码在 cause 上同样优先。
  assert.equal(isTimeoutFailure(Object.assign(new Error("Request timed out."), {
    cause: withCode("EACCES: permission denied, open '/tmp/timeout/x'", "EACCES"),
  })), false)
})

test("权限拒绝文案（无结构化码）也不是超时", () => {
  assert.equal(isTimeoutFailure(new Error("permission denied while writing /tmp/timeout-cache")), false)
  assert.equal(isTimeoutFailure(new Error("权限拒绝：/tmp/timeout 目录")), false)
})

test("含 timeout 字样的 AbortError 仍是取消", () => {
  assert.equal(isTimeoutFailure(Object.assign(new Error("The operation was aborted: timeout"), { name: "AbortError" })), false)
  assert.equal(isTimeoutFailure(Object.assign(new Error("timeout"), { name: "AbortError", code: "ABORT_ERR" })), false)
  assert.equal(isTimeoutFailure(Object.assign(new Error("aborted"), { code: "ERR_CANCELED" })), false)
  // 取消包着超时 cause 也按取消算：用户停止不能变成超时。
  assert.equal(isTimeoutFailure(Object.assign(new Error("aborted"), {
    name: "AbortError",
    cause: Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }),
  })), false)
})

test("真实超时仍然被识别", () => {
  assert.equal(isTimeoutFailure(Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" })), true)
  assert.equal(isTimeoutFailure(Object.assign(new Error("timeout"), { name: "TimeoutError" })), true)
  assert.equal(isTimeoutFailure(withCode("connect ETIMEDOUT 127.0.0.1:443", "ETIMEDOUT")), true)
  assert.equal(isTimeoutFailure(withCode("Headers Timeout Error", "UND_ERR_HEADERS_TIMEOUT")), true)
  assert.equal(isTimeoutFailure(withCode("Body Timeout Error", "UND_ERR_BODY_TIMEOUT")), true)
  assert.equal(isTimeoutFailure(withCode("request timeout", "ERR_REQUEST_TIMEOUT")), true)
  assert.equal(isTimeoutFailure(new Error("Request timed out.")), true)
  assert.equal(isTimeoutFailure(new Error("operation timed out after 120000ms")), true)
  assert.equal(isTimeoutFailure(new Error("timeout")), true)
  assert.equal(isTimeoutFailure(new Error("模型请求超时")), true)
  assert.equal(isTimeoutFailure(new Error("fetch failed", { })), false, "没有超时证据的 fetch failed 不是超时")
  // cause 链上的真实超时仍然算超时。
  assert.equal(isTimeoutFailure(Object.assign(new Error("fetch failed"), {
    cause: withCode("connect ETIMEDOUT", "ETIMEDOUT"),
  })), true)
})

test("路径里的 timeout 不构成超时证据", () => {
  assert.equal(isTimeoutFailure(new Error("ENOENT: no such file or directory, open '/tmp/timeout-x/a.db'")), false)
  assert.equal(isTimeoutFailure(new Error("cannot read /var/lib/timeout/cache.json")), false)
  assert.equal(isTimeoutFailure(new Error("failed to load C:\\\\tmp\\\\timeout\\\\x")), false)
})

test("普通错误与循环引用不会误判", () => {
  assert.equal(isTimeoutFailure(new Error("Premature close")), false)
  assert.equal(isTimeoutFailure(undefined), false)
  assert.equal(isTimeoutFailure(null), false)
  assert.equal(isTimeoutFailure("timeout"), false, "字符串不是错误对象")
  const cyclic: Record<string, unknown> = { message: "boom" }
  cyclic.cause = cyclic
  assert.equal(isTimeoutFailure(cyclic), false)
})
