import test from "node:test"
import assert from "node:assert/strict"
import { auxiliaryReasoningEffort } from "../src/llm/reasoning-effort"

test("auxiliaryReasoningEffort defaults to low and only accepts none/low", () => {
  assert.equal(auxiliaryReasoningEffort(undefined), "low")
  assert.equal(auxiliaryReasoningEffort("none"), "none")
  assert.equal(auxiliaryReasoningEffort("low"), "low")
  assert.equal(auxiliaryReasoningEffort("high"), "low")
  assert.equal(auxiliaryReasoningEffort("medium"), "low")
  assert.equal(auxiliaryReasoningEffort("max"), "low")
})

test("llmExtract forwards auxiliary effort rather than the chat effort", async t => {
  const calls: any[] = []
  const provider = await import("../src/llm/provider")
  const previous = provider.createProvider
  ;(provider as any).createProvider = ((config: any) => ({
    complete: async (params: any) => { calls.push({ config, params }); return { content: "ok" } },
  })) as typeof previous
  t.after(() => { (provider as any).createProvider = previous })
  const { llmExtract } = await import("../src/llm/llm-extract")
  await llmExtract({
    systemPrompt: "s", userContent: "u",
    config: { base_url: "http://x", api_key: "k", model_name: "m", temperature: 0, reasoning_effort: "high" },
  })
  assert.equal(calls[0].params.reasoning_effort, "low")
  await llmExtract({
    systemPrompt: "s", userContent: "u", reasoningEffort: "none",
    config: { base_url: "http://x", api_key: "k", model_name: "m", temperature: 0, reasoning_effort: "high" },
  })
  assert.equal(calls[1].params.reasoning_effort, "none")
})
