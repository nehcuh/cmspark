/**
 * Pure static Obsidian template substitution & line-based frontmatter parser.
 * Zero IO, zero fs/config imports — safe for pure exporters (`markdown-export.ts`).
 */

export interface VaultTemplate {
  name: string // basename without .md
  frontmatterRaw: string // raw frontmatter text (placeholders preserved)
  body: string // raw body (may contain {{...}} / <% %> / {{content}})
}

export interface TemplateVars {
  title: string
  date: string // YYYY-MM-DD
  time: string // HHmm
  content: string // the exported body (+ footer) to inject
}

export interface AppliedTemplate {
  frontmatter: Record<string, any> // placeholders substituted (values stay strings/arrays)
  body: string // placeholders substituted + content injected
}

/** Substitute placeholders in a string: core `{{...}}` + common Templater `<% tp.* %>` (static, no JS). */
export function substituteTemplateText(text: string, vars: TemplateVars): string {
  return text
    .replace(/\{\{title\}\}/g, vars.title)
    .replace(/\{\{date\}\}/g, vars.date)
    .replace(/\{\{time\}\}/g, vars.time)
    .replace(/<%\s*tp\.file\.title\s*%>/g, vars.title)
    .replace(/<%\s*tp\.date\.now\([^)]*\)\s*%>/g, vars.date)
    .replace(/<%\s*tp\.file\.creation_date\([^)]*\)\s*%>/g, vars.date)
}

/** Recursively substitute placeholders in any parsed value (strings in objects/arrays). */
export function substituteTemplateValue(v: any, vars: TemplateVars): any {
  if (typeof v === "string") return substituteTemplateText(v, vars)
  if (Array.isArray(v)) return v.map(x => substituteTemplateValue(x, vars))
  if (v && typeof v === "object") {
    const out: Record<string, any> = {}
    for (const [k, val] of Object.entries(v)) out[k] = substituteTemplateValue(val, vars)
    return out
  }
  return v
}

/**
 * Parse template frontmatter as a flat key→(string|string[]) map via a simple line parser.
 * Avoids yaml.load so `{{placeholders}}` and substituted values (colons, URLs) aren't mangled.
 */
export function parseTemplateFrontmatter(raw: string): Record<string, any> {
  const out: Record<string, any> = {}
  for (const line of (raw || "").split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/)
    if (!m) continue
    const key = m[1]
    const rawVal = m[2]
    const arr = rawVal.match(/^\[(.*)\]$/)
    out[key] = arr ? arr[1].split(",").map(s => s.trim()).filter(Boolean) : rawVal
  }
  return out
}

/** Apply a template: parse frontmatter (line parser) + substitute, substitute + inject content into body. */
export function applyTemplate(template: VaultTemplate, vars: TemplateVars): AppliedTemplate {
  const frontmatter = substituteTemplateValue(parseTemplateFrontmatter(template.frontmatterRaw), vars)
  let body = substituteTemplateText(template.body, vars)
  if (body.includes("{{content}}")) {
    body = body.replace(/\{\{content\}\}/g, vars.content)
  } else if (body.trim()) {
    body = body.replace(/\s+$/, "") + "\n\n" + vars.content
  } else {
    body = vars.content
  }
  return { frontmatter, body }
}
