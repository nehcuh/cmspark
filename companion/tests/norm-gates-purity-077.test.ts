import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { pathsEqual, pathInside } from "../src/capability/project-dir-paths"
import { applyTemplate } from "../src/obsidian/template-apply"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 077: project-dir-paths shared helpers work consistently", () => {
  assert.equal(pathsEqual("/tmp/a/../a/b", "/tmp/a/b"), true)
  assert.equal(pathsEqual("/tmp/a/b", "/tmp/a/c"), false)
  assert.equal(pathInside("/tmp/root", "/tmp/root/sub/file.txt"), true)
  assert.equal(pathInside("/tmp/root", "/tmp/other/file.txt"), false)
})

test("Batch 077: pure template-apply substitutes placeholders without IO", () => {
  const out = applyTemplate(
    { name: "daily", frontmatterRaw: "title: {{title}}\ndate: {{date}}\ntags: [a, b]", body: "# {{title}}\n\n{{content}}" },
    { title: "Demo", date: "2026-12-04", time: "1800", content: "Body text" },
  )
  assert.deepEqual(out.frontmatter, { title: "Demo", date: "2026-12-04", tags: ["a", "b"] })
  assert.equal(out.body, "# Demo\n\nBody text")
})

function validatePureMarkdownExport(markdownExportSrc: string, templateApplySrc: string): string[] {
  const errs: string[] = []
  for (const [name, src] of [["markdown-export.ts", markdownExportSrc], ["template-apply.ts", templateApplySrc]] as const) {
    if (/from\s+["'](?:node:)?fs["']/.test(src)) errs.push(`${name} must not import fs`)
    if (/from\s+["']\.\.\/config["']/.test(src)) errs.push(`${name} must not import ../config`)
    if (/from\s+["']\.\.\/obsidian\/vault-templates["']/.test(src)) errs.push(`${name} must import ../obsidian/template-apply, not vault-templates`)
  }
  return errs
}

function validateProjectDirPathDedup(files: Array<[string, string]>): string[] {
  const errs: string[] = []
  for (const [name, src] of files) {
    if (/function\s+(?:normalizedEqual|pathsEqual|same|inside|pathInside)\s*\(/.test(src)) {
      errs.push(`${name} must import path helpers from capability/project-dir-paths instead of duplicating`)
    }
  }
  return errs
}

test("Batch 077 Architecture Guard + Deletion Test negative checks", () => {
  const mdSrc = fs.readFileSync(repoPath("companion/src/threads/markdown-export.ts"), "utf8")
  const tplSrc = fs.readFileSync(repoPath("companion/src/obsidian/template-apply.ts"), "utf8")
  assert.deepEqual(validatePureMarkdownExport(mdSrc, tplSrc), [])

  // Negative checks: importing vault-templates or fs in markdown-export/template-apply must fail
  assert.ok(validatePureMarkdownExport(mdSrc.replace("template-apply", "vault-templates"), tplSrc).length > 0)
  assert.ok(validatePureMarkdownExport(mdSrc, 'import * as fs from "node:fs"\n' + tplSrc).length > 0)

  const dirFiles: Array<[string, string]> = [
    ["project-dir-migration.ts", fs.readFileSync(repoPath("companion/src/capability/project-dir-migration.ts"), "utf8")],
    ["project-directory-service.ts", fs.readFileSync(repoPath("companion/src/capability/project-directory-service.ts"), "utf8")],
    ["project-directory-activity.ts", fs.readFileSync(repoPath("companion/src/capability/project-directory-activity.ts"), "utf8")],
    ["handlers/project-directory.ts", fs.readFileSync(repoPath("companion/src/message-router/handlers/project-directory.ts"), "utf8")],
  ]
  assert.deepEqual(validateProjectDirPathDedup(dirFiles), [])
  assert.ok(validateProjectDirPathDedup([[dirFiles[0][0], dirFiles[0][1] + "\nfunction pathsEqual(a:string,b:string){return a===b}\n"]]).length > 0)

  // Generated client contract check for conversation-font.ts
  const extFont = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/utils/conversation-font.ts"), "utf8")
  assert.match(extFont, /from "\.\.\/\.\.\/shared\/conversation-font"/)
  assert.doesNotMatch(extFont, /export function conversationFontSizeFromConfig/)
})
