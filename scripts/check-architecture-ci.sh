#!/usr/bin/env bash
set -euo pipefail

node scripts/version-lockstep.mjs --check
node --test scripts/tests/architecture-dependencies.test.mjs
node scripts/architecture-dependencies.mjs
