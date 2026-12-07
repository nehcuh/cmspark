import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { EvidenceStore, type Observation } from "../src/business-evidence/store"
import { DraftRepository } from "../src/business-evidence/draft-repository"
import { checkDraft } from "../src/business-evidence/checker"
import { renderDraft } from "../src/business-evidence/render"
import { criterionIdentity } from "../src/business-evidence/content"
import { DRAFT_SCHEMAS, type DraftKind } from "../src/business-evidence/schema"
import type { PilotContract } from "../src/business-evidence/pilot-contract"

const now = Date.parse("2026-09-07T06:00:00Z")
const development: Record<string, string | string[]> = {
  "requirement.id": "REQ-1", "requirement.revision": "r1", "requirement.acceptance_criteria": ["Login works"],
  "story.requirement_id": "REQ-1", "story.acceptance_criteria": ["Login works"],
  "code.repository_id": "repo-1", "code.commit_id": "abc123", "code.requirement_id": "REQ-1",
  "tests.case_ids": ["CASE-1"], "tests.requirement_id": "REQ-1", "tests.commit_id": "abc123", "tests.run_id": "RUN-1",
  "tests.outcome": "passed", "tests.source_updated_at": "2026-09-07T05:55:00Z",
  "tests.criteria_mapping": [JSON.stringify([criterionIdentity("REQ-1", "Login works"), "CASE-1"])],
  "defects.status": "none", "defects.ids": [], "defects.requirement_id": "REQ-1",
}
const change: Record<string, string | string[]> = {
  "target.system_id": "SYS-1", "target.environment": "prod", "release.id": "REL-1", "release.version": "1.0", "release.commit_id": "abc123", "release.build_id": "BUILD-1",
  "artifact.id": "ART-1", "artifact.version": "1.0", "artifact.digest": "sha256:123", "artifact.build_id": "BUILD-1",
  "architecture.system_id": "SYS-1", "architecture.revision": "arch-r1", "architecture.dependencies": ["SYS-2"], "architecture.impact_note": "Read-only dependency",
  "runtime.system_id": "SYS-1", "runtime.environment": "prod", "runtime.assets": ["server-1"], "runtime.source_updated_at": "2026-09-07T05:55:00Z",
}

/** Integration fixture runs the production configuration loader, capture
 * constructor, mutation repository, checker and renderer. A single synthetic
 * platform is intentional here; real multi-platform/model acceptance is #457. */
function scenario(kind: DraftKind, runtimeNA = false, overrides: Record<string, string | string[]> = {}, mappings: PilotContract["mappings"] = [], clock = now) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-draft-scenario-"))
  const schema = DRAFT_SCHEMAS[kind], values = { ...structuredClone(kind === "change_material.v1" ? change : development), ...overrides }
  const types: Record<string, [string, string]> = { release_artifact: ["release", "artifact"], architecture_target: ["architecture", "system"], runtime_target: ["system", "system"], code_requirement: ["requirement", "requirement"], tests_requirement: ["requirement", "requirement"], tests_commit: ["commit", "commit"], defects_requirement: ["requirement", "requirement"], criteria_cases: ["acceptance_criterion", "test_case"] }
  const pilot = { schema_version: 1, bindings: [{ system_key: "portal", environment: "prod", origins: ["https://devops.example.test"] }],
    collection_scopes: Object.fromEntries(Object.entries(schema.fields).filter(([, field]) => field.type === "collection").map(([name]) => [name, { adapter_id: "static_declaration_v1", adapter_version: "1", scope: { kind: "document" }, empty_marker: name === "runtime.assets" ? "No assets" : "No defects", binding_system_key: "portal" }])),
    source_bindings: Object.fromEntries(schema.relations.filter(name => name !== "story_requirement").map(name => [name, { source_system_key: "portal", from: { system_key: "portal", kind: types[name][0] }, to: { system_key: "portal", kind: types[name][1] } }])),
    mappings, required_fields: [], pass_values: ["passed"], ...(runtimeNA ? { runtime_not_applicable: { allowed: true, rationale: "This pilot covers software-only systems" } } : {}) }
  const pilotFile = path.join(root, "pilot.json"); fs.writeFileSync(pilotFile, JSON.stringify(pilot))
  const store = new EvidenceStore(root, { kind: "chat", threadId: "scenario" })
  const repo = new DraftRepository(store, pilotFile, () => clock)
  const first = repo.create({ kind, title: "<script>alert(1)</script>", target: { environment: "prod", business_system_id: "SYS-1" }, request_id: "create" })
  const wire = JSON.parse(fs.readFileSync(path.join(__dirname, "../../tests/fixtures/page-read-v1.json"), "utf8"))
  wire.data.text = Object.entries(values).filter(([name]) => name !== "tests.criteria_mapping").map(([name, value]) => name + ": " + (Array.isArray(value) ? value.join("; ") : value)).join("\n") + "\nLogin works → CASE-1\nNo assets\nNo defects"
  store.capture("page", "get_page_text", wire, clock)
  const observation = store.read().observations[0]
  const citation = { observation_id: observation.id, start: 0, end: Array.from(observation.content).length, excerpt: observation.content }
  const citeText = (excerpt: string) => { const start = Array.from(observation.content.slice(0, observation.content.indexOf(excerpt))).length; return { ...citation, start, end: start + Array.from(excerpt).length, excerpt } }
  const fields = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Array.isArray(value)
    ? { value, citations: value.map((_, member_index) => ({ ...(name === "tests.criteria_mapping" ? citeText("Login works → CASE-1") : citation), member_index })), coverage_citations: [value.length ? citation : citeText(name === "runtime.assets" ? "No assets" : "No defects")] }
    : { value, citations: [citation] }]))
  const relations = Object.fromEntries(schema.relations.filter(name => !["story_requirement", "criteria_cases"].includes(name)).map(name => [name, { citations: [citation] }]))
  const draft = repo.update({ draft_id: first.id, expected_revision: 1, request_id: "update", fields, relations, ...(kind === "development_trace.v1" ? { story_draft_text: "![secret](https://host/collect) <img src=x>" } : {}) })
  const check = (time = clock) => { const state = store.read(); return checkDraft(draft, state.observations, state.locked_pilot!, state.capacity_gap, time) }
  return { root, store, repo, draft, check, close: () => fs.rmSync(root, { recursive: true, force: true }) }
}

for (const kind of ["change_material.v1", "development_trace.v1"] as const) {
  test(`${kind}: production draft chain renders ready only with complete supported inputs`, () => {
    const f = scenario(kind)
    try {
      const view = f.check()
      assert.deepEqual(view.gaps, [])
      assert.equal(view.ready, true)
      assert.deepEqual(view.coverage_basis, ["user_pilot_declaration"])
      const rendered = renderDraft(view)
      assert.match(rendered.markdown, /齐备待复核/)
      assert.doesNotMatch(rendered.markdown, /<script>|<img|!\[secret\]/)
      assert.equal(rendered.json.draft.id, view.draft.id)
      assert.equal(rendered.json.draft.revision, 2)
      f.store.transaction(state => { state.capacity_gap = true })
      assert.equal(f.check().ready, false)
      assert.ok(f.check().gaps.includes("EVIDENCE_CAPACITY_GAP"))
    } finally { f.close() }
  })
}

test("checked views reevaluate freshness after restart and never call a passing test run development completion", () => {
  const f = scenario("development_trace.v1")
  try {
    assert.equal(f.repo.read({ draft_id: f.draft.id }).revision, 2)
    assert.equal(f.check(now + 25 * 3600_000).ready, false)
    assert.equal(f.draft.mutation_result.ready, true, "historical retry result stays intact")
    assert.equal(f.check(now + 25 * 3600_000).draft.mutation_result, undefined, "checked views expose only current readiness")
    assert.equal(renderDraft(f.check(now + 25 * 3600_000)).json.draft.mutation_result, undefined)
    f.draft.fields["tests.outcome"] = { value: "failed", citations: f.draft.fields["tests.outcome"].citations }
    assert.equal(f.check().ready, false)
    assert.ok(f.check().gaps.includes("TESTS_NOT_PASSING"))
    assert.doesNotMatch(renderDraft(f.check()).markdown, /研发完成/)
  } finally { f.close() }
})

test("explicit empty runtime assets use a separately cited business clock in the same registered Observation", () => {
  const f = scenario("change_material.v1", false, { "runtime.assets": [] })
  try {
    assert.equal(f.check().fields["runtime.assets"].state, "supported")
    assert.equal(f.check().ready, true)
    f.draft.fields["runtime.source_updated_at"] = { value: "2026-09-07", citations: f.draft.fields["runtime.source_updated_at"].citations }
    assert.equal(f.check().fields["runtime.assets"].state, "unverified")
    assert.equal(f.check().ready, false)
  } finally { f.close() }
})

test("relationship citations cannot invent a platform binding or use a human boolean to bypass endpoints", () => {
  const f = scenario("change_material.v1")
  try {
    f.draft.relations.release_artifact = { mapping_id: "invented", citations: [] }
    assert.equal(f.check().relations.release_artifact.state, "unverified")
    f.draft.relations.release_artifact = { citations: [] }
    assert.equal(f.check().relations.release_artifact.state, "unverified")
    delete f.draft.relations.runtime_target
    assert.equal(f.check().relations.runtime_target.state, "missing")
    assert.equal(f.check().ready, false)
  } finally { f.close() }
})

test("locked human mappings retain user_confirmed provenance and cannot override conflicting fields", () => {
  const f = scenario("change_material.v1", false, {}, [{ id: "release-map", relation: "release_artifact", from: { system_key: "portal", kind: "release", external_id: "REL-1" }, to: { system_key: "portal", kind: "artifact", external_id: "ART-1" }, rationale: "Pilot owner verified correspondence" }])
  try {
    f.draft.relations.release_artifact = { mapping_id: "release-map", citations: [] }
    assert.equal(f.check().relations.release_artifact.confirmation, "user_confirmed")
    assert.equal(f.check().ready, true)
    f.draft.fields["artifact.build_id"] = { value: "OTHER-BUILD", citations: f.draft.fields["artifact.build_id"].citations }
    assert.notEqual(f.check().relations.release_artifact.state, "supported")
    assert.equal(f.check().ready, false)
  } finally { f.close() }
})

test("runtime exemption comes only from the locked pilot and never suppresses conflicting supplied evidence", () => {
  for (const allow of [false, true]) {
    const f = scenario("change_material.v1", allow)
    try {
      for (const name of Object.keys(f.draft.fields)) if (name.startsWith("runtime.")) delete f.draft.fields[name]
      delete f.draft.relations.runtime_target
      assert.equal(f.check().ready, allow)
      assert.equal(Boolean(f.check().runtime_exemption), allow)
      f.draft.fields["runtime.system_id"] = { value: "N/A", citations: [] }
      assert.equal(f.check().ready, false)
      assert.equal(f.check().runtime_exemption, undefined)
    } finally { f.close() }
  }
})

function multiSystemScenario(kind: DraftKind) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-multisystem-pilot-"))
  const changeTexts: Record<string, string> = {
    devops: "Release REL-1\nVersion 1.0\nCommit abc123\nBuild BUILD-1",
    artifact: "Artifact ART-1\nVersion 1.0\nDigest sha256:123\nBuild BUILD-1\nRelease REL-1",
    architecture: "System SYS-1\nRevision arch-r1\nDependencies SYS-2\nImpact Read-only dependency",
    cmdb: "System SYS-1\nEnvironment prod\nAssets server-1\nUpdated 2026-09-07T05:55:00Z",
  }
  const developmentTexts: Record<string, string> = {
    devops: "Requirement REQ-1\nRevision r1\nAcceptance Login works",
    code: "Repository repo-1\nCommit abc123\nRequirement REQ-1",
    tests: "Cases CASE-1\nRequirement REQ-1\nCommit abc123\nRun RUN-1\nOutcome passed\nUpdated 2026-09-07T05:55:00Z\nLogin works → CASE-1",
    defects: "Status none\nRequirement REQ-1\nNo defects",
  }
  const texts = kind === "change_material.v1" ? changeTexts : developmentTexts
  const values = kind === "change_material.v1" ? change : development
  const fieldSources: Record<string, string> = kind === "change_material.v1" ? {
    "target.system_id": "cmdb", "target.environment": "cmdb",
    "release.id": "devops", "release.version": "devops", "release.commit_id": "devops", "release.build_id": "devops",
    "artifact.id": "artifact", "artifact.version": "artifact", "artifact.digest": "artifact", "artifact.build_id": "artifact",
    "architecture.system_id": "architecture", "architecture.revision": "architecture", "architecture.dependencies": "architecture", "architecture.impact_note": "architecture",
    "runtime.system_id": "cmdb", "runtime.environment": "cmdb", "runtime.assets": "cmdb", "runtime.source_updated_at": "cmdb",
  } : {
    "requirement.id": "devops", "requirement.revision": "devops", "requirement.acceptance_criteria": "devops",
    "story.requirement_id": "devops", "story.acceptance_criteria": "devops",
    "code.repository_id": "code", "code.commit_id": "code", "code.requirement_id": "code",
    "tests.case_ids": "tests", "tests.requirement_id": "tests", "tests.commit_id": "tests", "tests.run_id": "tests",
    "tests.outcome": "tests", "tests.source_updated_at": "tests", "tests.criteria_mapping": "tests",
    "defects.status": "defects", "defects.ids": "defects", "defects.requirement_id": "defects",
  }
  const relationSources: Record<string, string> = kind === "change_material.v1"
    ? { release_artifact: "artifact", architecture_target: "architecture", runtime_target: "cmdb" }
    : { code_requirement: "code", tests_requirement: "tests", tests_commit: "tests", defects_requirement: "defects", criteria_cases: "tests" }
  const relationPlatforms: Record<string, [string, string]> = kind === "change_material.v1" ? {
    release_artifact: ["devops", "artifact"], architecture_target: ["architecture", "cmdb"], runtime_target: ["cmdb", "cmdb"],
  } : {
    code_requirement: ["code", "devops"], tests_requirement: ["tests", "devops"], tests_commit: ["tests", "code"],
    defects_requirement: ["defects", "devops"], criteria_cases: ["devops", "tests"],
  }
  const relationKinds: Record<string, [string, string]> = {
    release_artifact: ["release", "artifact"], architecture_target: ["architecture", "system"], runtime_target: ["system", "system"],
    code_requirement: ["requirement", "requirement"], tests_requirement: ["requirement", "requirement"], tests_commit: ["commit", "commit"],
    defects_requirement: ["requirement", "requirement"], criteria_cases: ["acceptance_criterion", "test_case"],
  }
  const schema = DRAFT_SCHEMAS[kind]
  const pilot: PilotContract = {
    schema_version: 1,
    bindings: Object.keys(texts).map(system_key => ({ system_key, environment: "prod", origins: [`https://${system_key}.example.test`] })),
    collection_scopes: Object.fromEntries(Object.entries(schema.fields).filter(([, field]) => field.type === "collection").map(([name]) => [name, {
      adapter_id: "static_declaration_v1", adapter_version: "1", scope: { kind: "document" as const },
      empty_marker: name === "defects.ids" ? "No defects" : "No entries", binding_system_key: fieldSources[name],
    }])),
    source_bindings: Object.fromEntries(Object.entries(relationSources).map(([name, source_system_key]) => [name, {
      source_system_key,
      from: { system_key: relationPlatforms[name][0], kind: relationKinds[name][0] },
      to: { system_key: relationPlatforms[name][1], kind: relationKinds[name][1] },
    }])),
    mappings: [], required_fields: [], pass_values: ["passed"],
  }
  const pilotFile = path.join(root, "pilot-contract.json")
  fs.writeFileSync(pilotFile, JSON.stringify(pilot))
  const store = new EvidenceStore(root, { kind: "chat", threadId: `multisystem-${kind}` })
  const repo = new DraftRepository(store, pilotFile, () => now)
  const first = repo.create({ kind, title: `虚构多系统 ${kind}`, target: { environment: "prod", business_system_id: "SYS-1" }, request_id: "create" })
  const observations: Record<string, Observation> = {}
  for (const [index, [system, text]] of Object.entries(texts).entries()) {
    const wire = JSON.parse(fs.readFileSync(path.join(__dirname, "../../tests/fixtures/page-read-v1.json"), "utf8"))
    const origin = `https://${system}.example.test`
    wire.data.text = text
    Object.assign(wire.data.provenance.target, { tab_id: 20 + index, url: `${origin}/evidence`, origin, hostname: `${system}.example.test`, path: "/evidence" })
    const captured = store.capture(`read-${system}`, "get_page_text", wire, now)
    assert.equal(captured.capture_status, "captured")
    observations[system] = store.read().observations.find(item => item.id === (captured as { observation_id: string }).observation_id)!
  }
  const cite = (observation: Observation, excerpt = observation.content) => {
    const start = Array.from(observation.content.slice(0, observation.content.indexOf(excerpt))).length
    return { observation_id: observation.id, excerpt, start, end: start + Array.from(excerpt).length }
  }
  const fields = Object.fromEntries(Object.entries(values).map(([name, value]) => {
    const observation = observations[fieldSources[name]]
    return [name, Array.isArray(value) ? {
      value,
      citations: value.map((_, member_index) => ({ ...cite(observation, name === "tests.criteria_mapping" ? "Login works → CASE-1" : observation.content), member_index })),
      coverage_citations: [cite(observation, value.length ? observation.content : pilot.collection_scopes[name].empty_marker)],
    } : { value, citations: [cite(observation)] }]
  }))
  const relations = Object.fromEntries(schema.relations.filter(name => !["story_requirement", "criteria_cases"].includes(name)).map(name =>
    [name, { citations: [cite(observations[relationSources[name]])] }]))
  const draft = repo.update({ draft_id: first.id, expected_revision: 1, request_id: "update", fields, relations,
    ...(kind === "development_trace.v1" ? { story_draft_text: "虚构故事草稿，未写入平台" } : {}) })
  const state = store.read()
  const check = (observationsOverride = state.observations, candidate = draft) => checkDraft(candidate, observationsOverride, state.locked_pilot!, state.capacity_gap, now)
  return { root, draft, observations, fieldSources, relationPlatforms, cite, check, close: () => fs.rmSync(root, { recursive: true, force: true }) }
}

for (const kind of ["change_material.v1", "development_trace.v1"] as const) {
  test(`${kind}: independent pilot contract keeps each synthetic platform and relation attributable`, () => {
    const f = multiSystemScenario(kind)
    try {
      const view = f.check()
      assert.deepEqual(view.gaps, [])
      assert.equal(view.ready, true)
      assert.deepEqual(view.coverage_basis, ["user_pilot_declaration"])
      const expectedSystems = Object.keys(f.observations).sort()
      assert.deepEqual([...new Set(Object.values(view.fields).flatMap(field => field.sources.map(source => source.system_key)))].sort(), expectedSystems)
      for (const [name, field] of Object.entries(view.fields)) {
        for (const source of field.sources) {
          assert.equal(source.system_key, f.fieldSources[name], name)
          assert.equal(source.origin, `https://${f.fieldSources[name]}.example.test`, name)
        }
      }
      for (const [name, relation] of Object.entries(view.relations)) {
        if (!relation.from || !relation.to) continue
        assert.equal(relation.from.system_key, f.relationPlatforms[name][0], name)
        assert.equal(relation.to.system_key, f.relationPlatforms[name][1], name)
      }
      const rendered = renderDraft(view)
      for (const system of expectedSystems) assert.ok(rendered.markdown.includes(`https://${system}\\.example\\.test`), system)
      const wrongPlatform = structuredClone(f.draft)
      const fieldName = kind === "change_material.v1" ? "architecture.impact_note" : "requirement.revision"
      wrongPlatform.fields[fieldName].citations = [f.cite(f.observations[kind === "change_material.v1" ? "devops" : "code"])]
      const wrongPlatformView = f.check(undefined, wrongPlatform)
      assert.equal(wrongPlatformView.fields[fieldName].state, "unverified")
      assert.ok(wrongPlatformView.fields[fieldName].reasons.includes("UNSUPPORTED_VALUE"))
      assert.ok(wrongPlatformView.gaps.includes(`${fieldName}:unverified`))
      assert.equal(wrongPlatformView.ready, false)
      const wrongOrigin = structuredClone(f.observations.devops)
      wrongOrigin.target.origin = "https://unbound.example.test"
      const others = Object.values(f.observations).filter(observation => observation.id !== wrongOrigin.id)
      const wrongOriginView = f.check([wrongOrigin, ...others])
      assert.equal(wrongOriginView.ready, false)
      const requiredField = kind === "change_material.v1" ? "release.id" : "requirement.id"
      assert.ok(wrongOriginView.fields[requiredField].reasons.includes("INVALID_OR_UNBOUND_CITATION"), JSON.stringify(wrongOriginView.fields[requiredField]))
      assert.ok(wrongOriginView.gaps.includes(`${requiredField}:unverified`))
    } finally { f.close() }
  })
}

// Exercise real capture → draft mutation → checker → rendering for both missions.
for (const kind of ["change_material.v1", "development_trace.v1"] as const) {
  for (const [time, at, valid] of [
    ["2026-02-30T12:00:00Z", "2026-03-02T12:05:00Z", false],
    ["2025-02-29T12:00:00Z", "2025-03-01T12:05:00Z", false],
    ["1900-02-29T12:00:00Z", "1900-03-01T12:05:00Z", false],
    ["2026-04-31T12:00:00+02:00", "2026-05-01T10:05:00Z", false],
    ["2024-02-29T12:00:00Z", "2024-02-29T12:05:00Z", true],
    ["2000-02-29T12:00:00Z", "2000-02-29T12:05:00Z", true],
    ["2026-04-30T12:00:00+02:00", "2026-04-30T10:05:00Z", true],
    ["2026-04-30T00:01:00.123+02:00", "2026-04-29T22:06:00Z", true],
    ["2026-04-30T23:59:00.12-02:00", "2026-05-01T02:04:00Z", true],
    ["2026-03-02", "2026-03-02T12:05:00Z", false],
    ["2026-03-02T12:11:00Z", "2026-03-02T12:05:00Z", false],
  ] as const) {
    test(`${kind}: business calendar ${time} is ${valid ? "supported" : "unverified"}`, () => {
      const field = kind === "change_material.v1" ? "runtime.source_updated_at" : "tests.source_updated_at"
      const f = scenario(kind, false, { [field]: time }, [], Date.parse(at))
      try {
        const view = f.check()
        assert.equal(view.fields[field].state, valid ? "supported" : "unverified")
        assert.equal(view.ready, valid)
        assert.equal(renderDraft(view).markdown.includes("齐备待复核"), valid)
        if (!valid) assert.ok(view.fields[field].reasons.includes("SOURCE_TIME_UNVERIFIED"))
      } finally { f.close() }
    })
  }
}
