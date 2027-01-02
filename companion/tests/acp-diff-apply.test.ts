import { describe, it } from "node:test"
import assert from "node:assert/strict"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import {
  extractDiffText,
  applyHunksToLines,
  parseUnifiedDiff,
  applyParsedDiffs,
  summarizeDiffFiles,
} from "../src/acp/diff-apply"
import { formatHandbackChatMessage, stripUntrustedFrame } from "../src/acp/handback-format"
import { resolveLaunchArgs, resolveProtocolArgs } from "../src/acp/launch-presets"

describe("diff extract/parse/apply", () => {
  it("extracts fenced diff", () => {
    const t = extractDiffText("hello\n```diff\n--- a/x\n+++ b/x\n@@\n+hi\n```\n")
    assert.ok(t)
    assert.match(t!, /\+\+\+/)
  })

  it("treats HTML, inline fences and trailing spaces as patch data and rejects multiple patches", () => {
    const header = "--- /dev/null\n+++ b/file.html\n@@ -0,0 +1 @@\n+"
    const wrap = (patch: string) => "summary\n```diff\n" + patch + "\n```\n"
    for (const content of ["<body>hello</body></html>", "const s = '```';", "keep  "]) {
      for (const output of [header + content, wrap(header + content)]) {
        assert.equal(parseUnifiedDiff(extractDiffText(output)!)[0]?.newContent, content + "\n")
      }
    }
    const markdown = "--- a/readme.md\n+++ b/readme.md\n@@ -1,3 +1,3 @@\n ```ts\n-old\n+new\n ```"
    for (const body of [markdown, wrap(markdown)]) {
      const [file] = parseUnifiedDiff(extractDiffText(body)!)
      assert.equal(applyHunksToLines(["```ts", "old", "```"], file.hunks), "```ts\nnew\n```\n")
    }
    const first = wrap(header + "first")
    for (const output of [first + wrap(header), first + "```patch\n" + header, first + header, header + "first\n" + first]) {
      assert.equal(extractDiffText(output), null)
    }
  })

  it("deleting an unterminated last line preserves the separator on retained lines", () => {
    for (const eol of ["\n", "\r\n"]) for (const hunk of ["@@ -1,2 +1 @@\n one", "@@ -2 +1,0 @@"]) {
      const [file] = parseUnifiedDiff("--- a/x\n+++ b/x\n" + hunk + "\n-two\n\\ No newline at end of file\n")
      assert.equal(applyHunksToLines(["one","two"], file.hunks, false, eol), "one" + eol)
    }
    const [empty] = parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1 +0,0 @@\n-two\n\\ No newline at end of file\n")
    assert.equal(applyHunksToLines(["two"], empty.hunks, false), "")
  })

  it("parses and applies new file under workspace", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-diff-"))
    const diff = [
      "diff --git a/hello.txt b/hello.txt",
      "--- /dev/null",
      "+++ b/hello.txt",
      "@@ -0,0 +1,2 @@",
      "+hello",
      "+world",
      "",
    ].join("\n")
    const files = parseUnifiedDiff(diff)
    assert.ok(files.length >= 1)
    const r = applyParsedDiffs(root, files)
    assert.equal(r.ok, true)
    assert.ok(r.applied.includes("hello.txt") || r.applied.some((p) => p.endsWith("hello.txt")))
    const body = fs.readFileSync(path.join(root, "hello.txt"), "utf8")
    assert.match(body, /hello/)
    fs.rmSync(root, { recursive: true, force: true })
  })

  it("applies partial hunk without truncating rest of file (Pi B1)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-diff-"))
    const big = Array.from({ length: 20 }, (_, i) => `line${i}`).join("\n") + "\n"
    fs.writeFileSync(path.join(root, "big.txt"), big)
    const diff = [
      "diff --git a/big.txt b/big.txt",
      "--- a/big.txt",
      "+++ b/big.txt",
      "@@ -5,3 +5,3 @@",
      " line4",
      "-line5",
      "+LINE5-CHANGED",
      " line6",
      "",
    ].join("\n")
    const files = parseUnifiedDiff(diff)
    const r = applyParsedDiffs(root, files)
    assert.equal(r.ok, true, JSON.stringify(r))
    const result = fs.readFileSync(path.join(root, "big.txt"), "utf8")
    const lines = result.replace(/\n$/, "").split("\n")
    assert.equal(lines.length, 20, `expected 20 lines got ${lines.length}: ${result}`)
    assert.equal(lines[5], "LINE5-CHANGED")
    assert.equal(lines[0], "line0")
    assert.equal(lines[19], "line19")
    fs.rmSync(root, { recursive: true, force: true })
  })

  it("never accepts the valid prefix of a malformed multi-file patch", () => {
    const good = "diff --git a/x b/x\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+ok\n"
    for (const tail of [
      "diff --git a/y b/y\n--- /dev/null\n+++ b/y\n@@ -0,0 +1,2 @@\n+partial\n",
      "diff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-one\n+two\n+extra\n",
      "diff --git a/y b/y\n--- a/different\n+++ b/y\n@@ -1 +1 @@\n-one\n+two\n",
      "diff --git a/y b/y\n--- a/y\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n",
      "diff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-one\n+two\n@@ invalid\n",
      "diff --git a/y b/y\n--- a/y\n+++ b/y\n",
      good,
    ]) assert.deepEqual(parseUnifiedDiff(good + tail), [], tail)
  })

  it("preserves unrelated lines, insertion offsets, CRLF and missing newline markers", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-insert-"))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const file = path.join(root, "x")
    fs.writeFileSync(file, "one\r\ntwo\r\nthree")
    const diff = "--- a/x\n+++ b/x\n@@ -1,0 +2 @@\n+between\n@@ -3 +4 @@\n-three\n\\ No newline at end of file\n+end\n\\ No newline at end of file\n"
    assert.ok(applyParsedDiffs(root, parseUnifiedDiff(diff)).ok)
    assert.equal(fs.readFileSync(file, "utf8"), "one\r\nbetween\r\ntwo\r\nend")
  })

  it("reports successful, failed and untouched targets when a later write fails", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-partial-"))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const diff = ["one", "two", "three"].map(name =>
      "--- /dev/null\n+++ b/" + name + "\n@@ -0,0 +1 @@\n+value\n").join("")
    const real = fs.writeFileSync
    t.mock.method(require("node:fs"), "writeFileSync", (...args: Parameters<typeof real>) => {
      if (path.basename(String(args[0])) === "two") throw new Error("locked")
      return real(...args)
    })
    const result = applyParsedDiffs(root, parseUnifiedDiff(diff))
    assert.deepEqual(result.applied, ["one"])
    assert.deepEqual(result.skipped, [
      { path: "two", reason: "target_changed_or_unavailable" },
      { path: "three", reason: "not_attempted" },
    ])
    assert.equal(result.ok, false)
    assert.deepEqual(fs.readdirSync(root), ["one"])
  })

  it("rejects non-matching deletes, symlinks and pre-existing new files before any writes", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-apply-"))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const file = path.join(root, "x")
    fs.writeFileSync(file, "own\nkeep\n")
    const first = parseUnifiedDiff("--- /dev/null\n+++ b/nested/first\n@@ -0,0 +1 @@\n+ok\n")
    const refuse = (diff: string) => {
      const last = parseUnifiedDiff(diff)
      assert.equal(last.length, 1)
      const result = applyParsedDiffs(root, [...first, ...last], { allowDelete: true })
      assert.equal(result.ok, false)
      assert.deepEqual(result.applied, [])
      assert.equal(fs.existsSync(path.join(root, "nested")), false)
      assert.equal(fs.readFileSync(file, "utf8"), "own\nkeep\n")
    }
    refuse("--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-own\n")
    refuse("--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+overwrite\n")
    if (process.platform !== "win32") {
      fs.symlinkSync(file, path.join(root, "link"))
      refuse("--- a/link\n+++ b/link\n@@ -1 +1 @@\n-own\n+edited\n")
      fs.symlinkSync(root, path.join(root, "alias"))
      refuse("--- /dev/null\n+++ b/alias/cannot/create\n@@ -0,0 +1 @@\n+no\n")
      assert.equal(fs.existsSync(path.join(root, "cannot")), false)
    }
  })

  it("rejects path escape", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-diff-"))
    const files = [
      {
        relPath: "../evil.txt",
        hunk: "",
        newContent: "x",
        isNew: true,
        isDelete: false,
        hunks: [],
      },
    ]
    const r = applyParsedDiffs(root, files)
    assert.equal(r.applied.length, 0)
    assert.ok(r.skipped.some((s) => s.reason === "path_escape"))
    fs.rmSync(root, { recursive: true, force: true })
  })

  it("summarizeDiffFiles non-empty", () => {
    const s = summarizeDiffFiles([
      { relPath: "a.ts", hunk: "", newContent: "1", isNew: true, isDelete: false, hunks: [] },
    ])
    assert.match(s, /a\.ts/)
  })
})

describe("handback format", () => {
  it("strips frame and formats chat with 路径/摘要/建议验收 sections", () => {
    const framed =
      "<<<UNTRUSTED_ACP_HANDBACK agent=x session=s profile=review_readonly partial=false>\n<source>x</source>\n<body>\nfinding one\n</body>\n<<<END_UNTRUSTED_ACP_HANDBACK>>>"
    assert.match(stripUntrustedFrame(framed), /finding one/)
    const chat = formatHandbackChatMessage({
      agentId: "claude",
      mode: "review_readonly",
      handback: framed,
    })
    assert.match(chat, /编程接力/)
    assert.match(chat, /finding one/)
    assert.match(chat, /### 路径/)
    assert.match(chat, /### 摘要/)
    assert.match(chat, /### 建议验收/)
  })

  it("shapeHandbackBody always emits section headers even with empty paths", async () => {
    const { shapeHandbackBody } = await import("../src/acp/handback-format")
    const empty = shapeHandbackBody({ body: "", paths: [] })
    assert.match(empty, /### 路径/)
    assert.match(empty, /（无）/)
    assert.match(empty, /### 摘要/)
    assert.match(empty, /### 建议验收/)
    const withPaths = shapeHandbackBody({ body: "done", paths: ["src/a.ts", "b.ts"] })
    assert.match(withPaths, /- src\/a\.ts/)
    assert.match(withPaths, /### 摘要\ndone/)
  })
})

describe("launch presets", () => {
  it("injects claude -p prompt arg", () => {
    const args = resolveLaunchArgs("claude", undefined, {
      prompt: "review me",
      promptFile: "/tmp/p.md",
    })
    assert.ok(args.includes("-p"))
    assert.ok(args.includes("review me"))
  })

  it("uses grok --prompt-file for CLI bridge", () => {
    const args = resolveLaunchArgs("grok", undefined, {
      prompt: "review me",
      promptFile: "/tmp/p.md",
    })
    assert.deepEqual(args, ["--prompt-file", "/tmp/p.md", "--output-format", "plain"])
    assert.deepEqual(resolveProtocolArgs("grok", undefined), [])
    assert.deepEqual(resolveProtocolArgs("grok", ["agent", "stdio"]), ["agent", "stdio"])
  })

  it("injects kimi -p prompt and uses acp protocol args", () => {
    const args = resolveLaunchArgs("kimi", undefined, {
      prompt: "review me",
      promptFile: "/tmp/p.md",
    })
    assert.equal(args[0], "-p")
    assert.equal(args[1], "review me")
    assert.ok(args.includes("--output-format"))
    assert.ok(!args.includes("-y") && !args.includes("--auto"))
    assert.deepEqual(resolveProtocolArgs("kimi", undefined), ["acp"])
    assert.deepEqual(resolveProtocolArgs("kimi", []), ["acp"])
    assert.deepEqual(resolveProtocolArgs("kimi", ["--login"]), ["--login"])
  })

  it("appends opencode run prompt and uses acp protocol args", () => {
    const args = resolveLaunchArgs("opencode", undefined, {
      prompt: "fix the bug",
      promptFile: "/tmp/p.md",
    })
    assert.deepEqual(args, ["run", "fix the bug"])
    assert.deepEqual(resolveProtocolArgs("opencode", undefined), ["acp"])
  })
})
