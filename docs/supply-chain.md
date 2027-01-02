# Supply-Chain Posture — CMspark (`chrome-extension` + `companion`)

> Companion to the 2026-07-09 full audit (`audit-report-cmspark-2026-07-09.md`,
> finding "supply-chain") and remediation plan (`docs/remediation-plan-2026-07-09.md`,
> item **P1-2**). Last updated 2027-01-02.

This document records what was fixed, what is deliberately **accepted as
blocked-on-upstream risk**, and why, so the decision is reviewable and the
re-evaluation trigger is explicit. It exists so a future reader (or `npm audit`
alarm) can tell a *known, triaged* advisory from a *new, actionable* one.

## TL;DR

| Surface | Vulnerabilities | CI posture |
|---|---|---|
| **chrome-extension — production deps** (`dependencies`, ship in the MV3 bundle) | **0** | **Gating** — `npm audit --omit=dev` must pass |
| **chrome-extension — dev-toolchain** (`devDependencies`, bundler + plugins, never shipped) | 91 (1 low / 7 moderate / 83 high) | **Informational** — `continue-on-error: true` |
| **companion — production deps** (`dependencies`, ship in the packaged binary) | **4 moderate** (Office Kit → fflate, node-notifier → uuid) | **Gating** — `npm audit --omit=dev --audit-level=high` |

### Release preflight on 2027-01-02

A fresh install using Node 22.23.4 and the npm registry returned no production
advisories for the extension or root tools. The full extension audit includes
the development toolchain. Its critical count fell from one to zero after the
lockfile update to cross-spawn 7.1.2. Keep the full audit visible in CI.

For [the YAML advisory](https://github.com/advisories/GHSA-2xrw-5p2q-h55j),
the root tools, extension build and Companion now resolve js-yaml 4.4.1.
The separate gray-matter override retains the 3.x API at 3.16.1.
Companion and the OpenAI client share
[ws 8.23.4](https://github.com/advisories/GHSA-25qv-j4h4-x525).
The lockfile also updates semver to 7.8.6 and Hono to 4.13.28.
The production audit gates in `scripts/fast-gate.sh` are unchanged.

## chrome-extension (`chrome-extension/`)

### Fixed during the 2026-10-07 main landing

The existing production audit gates became red from newly published advisories;
their thresholds remain unchanged.

- Companion: MCP SDK floor `^1.31.0`, locked at `1.31.0`, fixes
  [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h).
  This application does not configure an SDK OAuth provider or persist its OAuth
  credentials; the update closes the dependency advisory without introducing a
  new authentication flow. Transitive `proxy-addr` is locked at `2.0.8`, fixing
  [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h).
- Extension: KaTeX is pinned to patched `0.18.2` for
  [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7),
  with `overrides.katex="$katex"` so Mermaid cannot retain vulnerable `0.16.x`.
  `marked-katex-extension` floor `5.1.13` supports KaTeX `>=0.16 <0.19`.
  No Mermaid major upgrade, renderer trust relaxation or sanitizer removal.
  `0.18.2` retains commander 8 compatibility; newer 0.18 patches require a newer
  Node floor and were unnecessary for this advisory.

Clean `npm ci` and both production audits passed: extension **0 vulnerabilities**;
companion **9 moderate, 0 high/critical**. Remaining moderate dependency paths are
fast-uri, Hono, ip-address, gray-matter/js-yaml/argparse/sprintf-js, and
node-notifier/uuid. This is the configured high-severity gate's scope, not a claim
that every moderate issue is fixed or has the same triage as node-notifier.
Both full test suites and builds pass; added actual Markdown/KaTeX rendering and
inherited-trust regression tests protect the dependency compatibility boundary.
No `npm audit fix --force`, gate suppression, or unrelated native-package version
update was used.

### Fixed in P1-2

1. **`dompurify` 3.4.8 → 3.4.11** (`dependencies`, direct).
   The only vulnerable package that actually ships and runs in the extension.
   DOMPurify sanitizes untrusted Mermaid SVG output on the Side Panel page
   (ADR-009) — a privileged MV3 context (`<all_urls>`, `debugger`, `cookies`).
   A sanitizer bypass here is high-impact despite npm's "moderate" label, so the
   floor is pinned to `^3.4.11` and guarded by the gating production audit.
2. **`js-yaml` override → `^4.1.2`** (transitive, resolves to 4.3.0).
   Pulled by `plasmo → @parcel/config-default → @parcel/optimizer-htmlnano →
   htmlnano → cosmiconfig`. Same-major patch; verified the build still produces
   the bundle (12.3s, exit 0). Demonstrates the override mechanism for future
   leaf-utility fixes.

After both: `npm audit` went **73 → 71**; `npm audit --omit=dev` went to **0**.

### Fixed in the 2026-10-01 advisory (unplanned, blocking)

3. **`dompurify` 3.4.11 → 3.4.16** (`dependencies`, direct floor bump).
   A **new** advisory covering `3.4.13 - 3.4.15` (`IN_PLACE`: a node-removing
   `afterSanitize` hook leaves detached nodes) was published between 2026-09-30 and
   2026-10-01. The lockfile had resolved to 3.4.13, so the gating production audit
   started failing — **on `main` as well**, i.e. it blocked every branch, not just the
   one that happened to be in flight.

   Same reasoning as P1-2 for why this is treated as gating despite `low` severity:
   DOMPurify sanitizes untrusted Mermaid SVG in a privileged MV3 context, and the
   floor is pinned so the vulnerable range cannot be re-resolved from a lockfile
   refresh. Fix is a patch bump inside the already-declared `^3.4.13` range.

   Verified: `npm audit --omit=dev` → **0 vulnerabilities**; `npm run build` exit 0;
   extension suite **1499 pass / 0 fail**.

   > Standing lesson: this gate is **time-dependent**. A green `main` yesterday does not
   > mean a green `main` today, and a red one may have nothing to do with the branch under
   > test. Check `main`'s own latest run before assuming a branch caused an audit failure.

## Accepted risk — blocked on upstream (build-time only, NOT shipped)

These cannot be fixed without plasmo bumping its Parcel pin, which npm's only
suggestion confirms (`npm audit fix --force` proposes downgrading plasmo to
`0.50.1`, a breaking non-solution). They are evaluated as **low real-world
risk** because they are dev-toolchain: the bundler and its plugins run on
developer machines and the CI runner, never in the shipped extension.

- **`plasmo@0.90.5`** (high) — the build framework itself. Root of the tree.
- **`@parcel/*`** (high, ~30 packages) — the bundler core plasmo pins at `2.9.3`
  (`@parcel/core`, `@parcel/plugin`, `@parcel/types`, `@parcel/fs`,
  `@parcel/cache`, `@parcel/package-manager`, `@parcel/workers`, all
  transformers/optimizers/packagers/runtimes/resolvers/reporters).
- **`@plasmohq/parcel-*`** (high) — plasmo's Parcel plugins
  (`@plasmohq/parcel-core`, `parcel-config`, `parcel-bundler`,
  `parcel-transformer-manifest`, `parcel-transformer-svelte`,
  `parcel-transformer-vue`, etc.).
- **`content-security-policy-parser`** (high), **`lmdb`** (high),
  **`msgpackr`** (high) — all transitive through plasmo/Parcel.
- **`esbuild`** (moderate) — dev-server cross-origin advisory; dev-server only.
- **`tsup`** (moderate), **`@babel/core`** (low) — build-time.

### Why `svelte` is documented, not overridden

The task brief said "svelte overrides **where safe**". There is **no safe
override** here, verified empirically:

- `svelte@4.2.2` is pulled transitively by
  `plasmo → @plasmohq/parcel-config → @plasmohq/parcel-transformer-svelte@0.6.0`.
- The advisory range (`<= 5.55.6`) spans **all** 4.x, so pinning the last 4.x
  (`4.2.20`) does **not** clear it (confirmed: still flagged after install).
- The only clearing version is svelte **5.x**, a major bump that breaks the
  unused `parcel-transformer-svelte@0.6.0` (written for the svelte-4 compile API).

Mitigating context: this is a **React** extension with no `.svelte` sources, so
the transformer is loaded by the Parcel config but never compiles anything, and
the advisories are predominantly **SSR**-specific (irrelevant to a build-time
transformer that does no SSR). Net runtime risk: none. Override would be
security theater that risks the build. → documented as blocked-on-upstream.

## CI — chrome-extension

`.github/workflows/ci.yml` runs two audit steps for `chrome-extension`:

1. **PRODUCTION (gating)** — `npm audit --omit=dev`. Fails the build on any
   shipped-dep advisory. Currently green (0). Escape hatch if a shipped dep
   gains an advisory we can't patch immediately: add a targeted `overrides`
   entry, record the accepted risk here, and re-pin.
2. **Full tree (informational)** — `npm audit` with `continue-on-error: true`.
   Surfaces the known dev-toolchain set plus any **new** advisory for triage
   without gating on the unfixable plasmo/Parcel noise.

## Companion (`companion/`)

Companion is a Node.js+TypeScript local server (`cmspark-agent`) packaged as a
CLI/binary. Its `dependencies` ship in the distributed artifact; `devDependencies`
(`tsx`, `typescript`, `@types/*`) are build-time only.

### Current state

`npm audit --omit=dev --audit-level=high` exits 0. Four moderate findings
cover two dependency chains, the Office Kit archive reader described below
and the notification library. No high or critical production finding remains
in this audit snapshot.

### Fixed in P1-2

1. **Removed unused `dompurify` + `@types/dompurify`** (`dependencies`).
   Companion is a Node server that never renders untrusted HTML/SVG — DOMPurify
   sanitization is the **extension's** job (ADR-009 Mermaid SVG). These were
   dormant leftovers (`grep` across `companion/src`, `tests`, `scripts`: zero
   references). Removing them shrinks the shipped dep surface.
2. **C4 zip-slip closed and documented.** The original C4 critical involved
   officeparser's historical use of `decompress` (GHSA-mp2f-45pm-3cg9). The
   current `officeparser@7.2.3` tree **no longer depends on `decompress` at all**
   (`npm ls decompress` is empty), so the advisory no longer appears in audit.
   The pre-flight central-directory walk in `companion/src/file-parser.ts:172-239`
   (canonical EOCD validation + symlink-mode rejection, kimi-reviewed
   2026-07-10) stays as defense-in-depth so a future officeparser/decompress
   regression cannot reopen the user-upload RCE path.

### Accepted risk — node-notifier and uuid

The locked node-notifier 10.0.1 uses `uuid@8`. Its Windows toaster calls
`v4()` without a buffer. The [bounds advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq)
applies to v3, v5 and v6 with a supplied buffer. The proposed npm fix changes
node-notifier to major version 12. Switching requires revalidating the packaged
vendor binaries and the native notification paths on Windows and Linux.
Review this decision again on a notification library change or if a caller
starts supplying a buffer to those UUID functions.

### CI — companion

The production audit blocks high and critical findings. Document and
re-evaluate remaining moderate findings with their consuming paths.
Extension production dependencies retain the stricter all-severities gate.

## Re-evaluation trigger — chrome-extension

When **plasmo** releases a version that bumps its Parcel dependency (watch
`plasmo` releases / `@parcel/core` resolution in `npm ls @parcel/core`),
re-run `npm audit` after upgrading. The entire blocked-on-upstream set above is
expected to clear in one plasmo bump; until then it is accepted, bounded to the
build toolchain, and separated from the shipped surface by the production audit
gate.

## Windows official Setup.exe (NSIS)

GitHub Releases for `windows-x64` attach `CMspark-Setup-v{version}.exe` in
addition to `cmspark-v{version}-windows-x64.zip`. The installer is an NSIS
wrapper around the **same** `scripts/package.sh` staging tree (`node.exe` +
`cmspark-agent.js`). It is **not** Authenticode-signed (REL-1); SmartScreen
will warn.

**Build-time TCB:** CI installs Chocolatey package `nsis` **3.12.0** (not
`latest`) and puts `makensis.exe` on `GITHUB_PATH`. The NSIS stubs, lzma, and
`nsExec` plugin become part of the shipped Setup.exe. A compromised or
floating NSIS package would taint the installer; pin the version in
`.github/workflows/release.yml` and bump it deliberately. The payload files
inside the installer are the same sha256-verified Node runtime + companion
bundle as the zip.

Missing `makensis` on the Windows release job **fails the job**
(`CMSPARK_REQUIRE_NSIS=1`); we do not publish a zip-only Windows release by
accident.

## Re-evaluation trigger — companion

### Office runtime addition (#611, 2026-10-13)

`@deepseek-ai/libreoffice-kit` is pinned to 0.1.5 as a production dependency.
Its required platform engine is preserved intact, including the 0.1.5 integrity
inventory, resources, `sources/` recipes and patches, and `licenses/` notices.
`scripts/stage-office-runtime.mjs` verifies every inventory digest before and
after staging and retains the filesystem workers and matching optional native
dependencies. Distribution Node is pinned to 22.23.4; the existing official
Node archive checksum verification remains in place. `office-runtime.json`
records the selected engine and staged package versions. See the shipped
`THIRD_PARTY_NOTICES` for license/source locations.

The 2026-10-13 production audit passes the unchanged `high+` gate. It reports
a new **moderate** advisory in Kit's exact nested `fflate@0.8.2`:
[GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98), an infinite
loop on malformed ZIP64 input; npm currently reports no fix. This is recorded
rather than suppressed or treated as advisory-free. Office archive preflight
refuses ZIP64 declarations before Kit; imports also retain
finite input/output/archive budgets and cancellable worker
lifetimes. Re-evaluate the exact dependency pin when Kit publishes an updated
fflate dependency, and retain the malformed-archive cancellation/refusal tests.

Repeat the production audit whenever Companion updates its dependencies. The `--audit-level=high` CI gate will surface any new
high/critical on a shipped dep automatically.

### Node security baseline (2026-10-22)

The [official Node 22.23.4 security release](https://nodejs.org/en/blog/release/v22.23.4/) supplies the packaged runtime and native build inputs. Header archive SHA256: `dc4028dc105e27e5295119dd9da076fca71d5216113e097813f0fb30f59241a5`; Windows x64 `node.lib`: `c243185f2347870cadb637c909bf123fc703dc65dbfa769b17ec45a4b661d782`. Both come from the same release SHASUMS256 manifest.

`docker/office-val.Dockerfile` pins the official `node:22.23.4-bookworm-slim` OCI index to `sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d`. Registry manifest/config inspection confirmed Node 22.23.4 for Linux AMD64 and ARM64; this inspection is not a container execution result. Local development engines intentionally narrow to `>=22.23.4 <23`; higher major versions are not qualified by this change.

安全基线跟踪：[Issue #759](https://github.com/nehcuh/cmspark/issues/759)。
