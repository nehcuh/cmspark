// Obsidian vault templates (P2, lightweight).
//
// Detects the user's template folder (`.obsidian/templates.json` → core Templates plugin,
// or a `templates/`/`Templates/` fallback), stores template files (raw frontmatter text +
// body), and applies one at export time via STATIC placeholder substitution. No Templater
// JS execution — only common `{{...}}` and a few `<% tp.* %>` patterns are substituted;
// unknown `<% %>` are left as-is. Cached to ~/.cmspark-agent/obsidian/templates.json.
//
// Template frontmatter is stored RAW and parsed with a SIMPLE line parser (not yaml.load):
// `{{placeholders}}` aren't valid YAML scalars (would be parsed as flow maps), and a
// substituted title containing a colon/URL would break YAML + get silently dropped. The
// line parser keeps every value as a plain string (or string[] for `[a, b]`), so placeholders
// and arbitrary substituted content survive intact.

import * as fs from "fs"
import * as path from "path"
import matter from "../passive-frontmatter"
import { getConfigDir } from "../config"
import {
  applyTemplate,
  parseTemplateFrontmatter,
  substituteTemplateText,
  substituteTemplateValue,
  type AppliedTemplate,
  type TemplateVars,
  type VaultTemplate,
} from "./template-apply"

export {
  applyTemplate,
  parseTemplateFrontmatter,
  substituteTemplateText,
  substituteTemplateValue,
  type AppliedTemplate,
  type TemplateVars,
  type VaultTemplate,
}

export interface VaultTemplates {
  vault_path: string
  generated_at: string
  templates: VaultTemplate[]
}

export function getVaultTemplatesPath(): string {
  return path.join(getConfigDir(), "obsidian", "templates.json")
}
const MAX_TEMPLATES = 10

/** Detect + collect templates from the vault. Empty list if no (contained) template folder. */
export function detectTemplates(vaultPath: string): VaultTemplates {
  const templates: VaultTemplate[] = []
  const dir = resolveTemplatesDir(vaultPath) // absolute, containment-checked
  const root = path.resolve(vaultPath)
  const realRoot = realpathSafe(root)
  if (dir && realRoot) {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (templates.length >= MAX_TEMPLATES) break
        if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
          try {
            const filePath = path.join(dir, entry.name)
            // Defense-in-depth: ensure the file we are about to read is still inside the vault
            // (mitigates TOCTOU where a file inside the template dir is swapped for a symlink
            // that escapes the vault between readdir and readFile).
            const realFile = realpathSafe(filePath)
            if (!realFile || !isStrictlyInside(realFile, realRoot)) continue
            const raw = fs.readFileSync(filePath, "utf-8")
            const parsed = matter(raw)
            // Extract the raw frontmatter text DETERMINISTICALLY rather than via
            // `parsed.matter`: that property is unreliable (undefined for some template
            // contents / gray-matter versions), which would silently drop the frontmatter
            // skeleton. The regex keeps {{placeholders}} intact (yaml-parsing would mangle
            // them) and matches only a leading `---\n…\n---` block.
            const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
            templates.push({
              name: entry.name.replace(/\.md$/i, ""),
              frontmatterRaw: fm ? fm[1] : "",
              body: parsed.content || "",
            })
          } catch {
            /* skip unreadable/malformed template */
          }
        }
      }
    } catch {
      /* unreadable folder */
    }
  }
  return { vault_path: root, generated_at: new Date().toISOString(), templates }
}

/**
 * Resolve the templates folder to an ABSOLUTE directory path contained within the vault.
 * Tries `.obsidian/templates.json` `{folder}` first, then `templates/`/`Templates/` fallbacks.
 *
 * Containment is enforced on REAL paths (fs.realpathSync), not lexical ones: path.resolve does
 * NOT resolve symlinks, so a `templates.json` pointing at a symlink that escapes the vault would
 * otherwise let detectTemplates read files outside the vault. Realpath comparison blocks
 * `..` traversal, absolute outside paths, the vault root itself, AND symlinked escapes.
 */
function resolveTemplatesDir(vaultPath: string): string | null {
  const root = path.resolve(vaultPath)
  const realRoot = realpathSafe(root)
  if (!realRoot) return null
  const candidates: string[] = []
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, ".obsidian", "templates.json"), "utf-8"))
    if (cfg && typeof cfg.folder === "string" && cfg.folder.trim()) candidates.push(cfg.folder.trim())
  } catch {
    /* no/invalid templates.json */
  }
  candidates.push("templates", "Templates")
  for (const folder of candidates) {
    const resolved = path.resolve(root, folder)
    // Containment: the REAL path of the candidate must be STRICTLY inside the vault
    // (rejects outside traversal, the vault root itself, and symlinks escaping the vault).
    const realResolved = realpathSafe(resolved)
    if (!realResolved || !isStrictlyInside(realResolved, realRoot)) continue
    try {
      // Use lstat + !isSymbolicLink to avoid a TOCTOU race where the candidate is a real
      // directory during the realpath check but is swapped to a symlink before stat follows it.
      const st = fs.lstatSync(resolved)
      if (st.isDirectory() && !st.isSymbolicLink()) return resolved
    } catch {
      /* not present */
    }
  }
  return null
}

/** realpathSync that returns null instead of throwing for missing/broken paths. */
function realpathSafe(p: string): string | null {
  try {
    return fs.realpathSync(p)
  } catch {
    return null
  }
}

/** True iff `target` (real, absolute) is strictly below `root` (real, absolute) — not root itself. */
export function isStrictlyInside(target: string, root: string): boolean {
  if (target === root) return false
  // When root is the filesystem root ("/"), root + path.sep becomes "//", which would
  // incorrectly reject every legitimate child path. Normalize the trailing separator.
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return target.startsWith(prefix)
}

/** Pick the template to apply: prefer one named default/默认/Default, else the first, else null. */
export function pickTemplate(t: VaultTemplates | null): VaultTemplate | null {
  if (!t || t.templates.length === 0) return null
  const def = t.templates.find(x => /^(default|默认)$/i.test(x.name))
  return def || t.templates[0]
}

export function saveTemplates(t: VaultTemplates, filePath: string = getVaultTemplatesPath()): void {
  fs.writeFileSync(filePath, JSON.stringify(t, null, 2), { mode: 0o600 })
}

export function loadCachedTemplates(
  vaultPath: string | null | undefined,
  filePath: string = getVaultTemplatesPath(),
): VaultTemplates | null {
  if (!vaultPath) return null
  try {
    const raw = fs.readFileSync(filePath, "utf-8")
    const t = JSON.parse(raw) as VaultTemplates
    if (!t || !t.vault_path) return null
    if (t.vault_path !== path.resolve(vaultPath)) return null
    return t
  } catch {
    return null
  }
}
