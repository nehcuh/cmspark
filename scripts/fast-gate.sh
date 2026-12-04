#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

# Fast, repeatable release hygiene only. Full test suites and production builds
# remain explicit responsibilities of the calling workflow or Make target.
printf '\n[fast-gate] workflow and script contract\n'
node --test scripts/tests/fast-gate-contract.test.mjs

printf '\n[fast-gate] version lockstep and architecture dependencies\n'
bash scripts/check-architecture-ci.sh

printf '\n[fast-gate] generated client contracts\n'
node companion/scripts/generate-client-contracts.mjs --check

printf '\n[fast-gate] generated meeting capture\n'
node companion/scripts/generate-meeting-capture.mjs --check

printf '\n[fast-gate] generated meeting mp4\n'
node companion/scripts/generate-meeting-mp4.mjs --check

printf '\n[fast-gate] extension UI hygiene\n'
npm --prefix chrome-extension run check:ui-hygiene

printf '\n[fast-gate] companion production dependency audit\n'
npm --prefix companion audit --omit=dev --audit-level=high

printf '\n[fast-gate] extension production dependency audit\n'
npm --prefix chrome-extension audit --omit=dev
