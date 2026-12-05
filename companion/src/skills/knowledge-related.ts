// Query-time knowledge relatedness (Wave 2) — copy thread related.ts, no persist / no graph DB.
// Spec: docs/superpowers/specs/2026-08-25-daily-assistant-knowledge-honesty-design.md Wave 2

import { tokenize, tokensToVec, cosineSimilarity } from "./semantic-match"

export const KNOWLEDGE_RELATED_W_CO_TAG = 3.0
export const KNOWLEDGE_RELATED_W_TF = 1.5
export const KNOWLEDGE_RELATED_TF_MIN = 0.08
export const KNOWLEDGE_RELATED_LIMIT = 3

export type RelatedKnowledgeInput = {
  id: string
  name?: string
  title?: string
  description?: string
  tags?: string[]
}

export type RelatedKnowledgeHit = {
  id: string
  title: string
  score: number
  shared_tags: string[]
}

function tagSet(d: RelatedKnowledgeInput): Set<string> {
  const tags = d.tags
  if (!Array.isArray(tags)) return new Set()
  return new Set(tags.map((x) => String(x).toLowerCase()).filter(Boolean))
}

function textBlob(d: RelatedKnowledgeInput): string {
  // External frontmatter may contain scalar tags. Strings historically contributed
  // their characters to TF, while numbers and mappings have no iterable features.
  const tags: unknown = d.tags
  const terms = Array.isArray(tags) || typeof tags === "string" ? tags : []
  return [d.title || d.name, d.description, ...terms].filter(Boolean).join(" ")
}

export function prepareRelatedKnowledge(doc: RelatedKnowledgeInput) {
  const text = textBlob(doc)
  return { doc, tags: tagSet(doc), vec: text ? tokensToVec(tokenize(text)) : null }
}

type PreparedKnowledge = ReturnType<typeof prepareRelatedKnowledge>

export function scoreRelatedKnowledge(
  seed: RelatedKnowledgeInput,
  other: RelatedKnowledgeInput,
): RelatedKnowledgeHit {
  return scorePreparedRelatedKnowledge(prepareRelatedKnowledge(seed), prepareRelatedKnowledge(other))
}

export function scorePreparedRelatedKnowledge(
  seed: PreparedKnowledge,
  other: PreparedKnowledge,
): RelatedKnowledgeHit {
  const a = seed.tags
  const b = other.tags
  const shared: string[] = []
  for (const t of a) if (b.has(t)) shared.push(t)
  const unionSize = a.size + b.size - shared.length
  const jaccard = unionSize === 0 ? 0 : shared.length / unionSize
  const coTag = jaccard * KNOWLEDGE_RELATED_W_CO_TAG

  let tf = 0
  if (seed.vec && other.vec) {
    const cos = cosineSimilarity(seed.vec, other.vec)
    if (cos >= KNOWLEDGE_RELATED_TF_MIN) tf = cos * KNOWLEDGE_RELATED_W_TF
  }

  const { doc } = other
  const id = doc.id || doc.name || ""
  return {
    id,
    title: String(doc.title || doc.name || id),
    score: coTag + tf,
    shared_tags: shared.slice(0, 8),
  }
}

// Caps cover an instance's retained key and JSON result (at most two bytes per code unit).
// Oversized collections still receive the complete, freshly calculated result.
export const KNOWLEDGE_SIMILARITY_CACHE_MAX_DOCS = 256
export const KNOWLEDGE_SIMILARITY_CACHE_BYTES = 512 * 1024

type RelatedTitle = Pick<RelatedKnowledgeHit, "id" | "title">

export class KnowledgeSimilarityCache<T> {
  private entry?: { key: string; result: string }

  get(docs: RelatedKnowledgeInput[], compute: () => T): T {
    const key = this.key(docs)
    if (this.entry && this.entry.key === key) return JSON.parse(this.entry.result) as T
    this.entry = undefined
    const value = compute()
    if (key !== undefined) {
      const result = JSON.stringify(value)
      if (2 * (key.length + result.length) <= KNOWLEDGE_SIMILARITY_CACHE_BYTES) {
        this.entry = { key, result }
      }
    }
    return value
  }

  private key(docs: RelatedKnowledgeInput[]): string | undefined {
    if (docs.length > KNOWLEDGE_SIMILARITY_CACHE_MAX_DOCS) return undefined
    const rows: string[] = []
    let length = 0
    for (const { id, name, title, description, tags } of docs) {
      // Imported frontmatter can predate the typed shape. JSON would conflate e.g. NaN
      // and null in tag arrays even though the scorer gives them different strings.
      const fields = [id, name, title, description]
      if (fields.some(value => value !== undefined && typeof value !== "string")) return undefined
      if (tags !== undefined && !Array.isArray(tags)) return undefined
      let rawLength = fields.reduce((size, value) => size + (value?.length || 0), 0)
      for (const tag of tags ?? []) {
        if (typeof tag !== "string") return undefined
        rawLength += tag.length + 1
        if (2 * (length + rawLength) > KNOWLEDGE_SIMILARITY_CACHE_BYTES) return undefined
      }
      if (2 * (length + rawLength) > KNOWLEDGE_SIMILARITY_CACHE_BYTES) return undefined
      const row = JSON.stringify([id, name, title, description, tags])
      length += row.length + 1
      if (2 * length > KNOWLEDGE_SIMILARITY_CACHE_BYTES) return undefined
      rows.push(row)
    }
    return rows.join("\n")
  }
}

export type RelatedTitleCache = KnowledgeSimilarityCache<RelatedTitle[][]>

function relatedTitles(docs: RelatedKnowledgeInput[]): RelatedTitle[][] {
  const prepared = docs.map(prepareRelatedKnowledge)
  return docs.map(d => {
    const id = d.id || d.name || ""
    const hits = id ? rankRelatedKnowledge(id, prepared, KNOWLEDGE_RELATED_LIMIT) : []
    return hits.map(({ id, title }) => ({ id, title }))
  })
}

export function attachRelatedTitles<T extends RelatedKnowledgeInput>(
  docs: T[],
  cache?: RelatedTitleCache,
): Array<T & { related: RelatedTitle[] }> {
  const hits = cache ? cache.get(docs, () => relatedTitles(docs)) : relatedTitles(docs)
  return docs.map((d, index) => ({ ...d, related: hits[index] }))
}

export function findRelatedKnowledge(
  seedId: string,
  docs: RelatedKnowledgeInput[],
  limit = KNOWLEDGE_RELATED_LIMIT,
): RelatedKnowledgeHit[] {
  if (!docs.some(d => d.id === seedId || d.name === seedId)) return []
  return rankRelatedKnowledge(seedId, docs.map(prepareRelatedKnowledge), limit)
}

function rankRelatedKnowledge(
  seedId: string,
  docs: PreparedKnowledge[],
  limit: number,
): RelatedKnowledgeHit[] {
  // Legacy IDs and names may collide. The original lookup selects the first matching row.
  const seed = docs.find(({ doc }) => doc.id === seedId || doc.name === seedId)
  if (!seed) return []
  const hits: RelatedKnowledgeHit[] = []
  for (const other of docs) {
    const id = other.doc.id || other.doc.name || ""
    if (!id || id === (seed.doc.id || seed.doc.name)) continue
    const hit = scorePreparedRelatedKnowledge(seed, other)
    if (hit.score <= 0) continue
    hits.push(hit)
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return hits.slice(0, Math.max(0, Math.min(KNOWLEDGE_RELATED_LIMIT, limit)))
}
