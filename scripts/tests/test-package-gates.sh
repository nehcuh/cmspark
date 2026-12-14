#!/usr/bin/env bash
# P0-D packaging gate tests.
#
# Asserts fail-closed host/tray/windows scripts packaging and honest release
# notes. Fast path uses CMSPARK_PACKAGE_GATE_ONLY + static file checks.
#
# Run: bash scripts/tests/test-package-gates.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
PACKAGE_SH="${ROOT}/scripts/package.sh"
CREATE_DMG="${ROOT}/scripts/create-dmg.sh"
MAKEFILE="${ROOT}/Makefile"
RELEASE_YML="${ROOT}/.github/workflows/release.yml"
CI_YML="${ROOT}/.github/workflows/ci.yml"
PS1="${ROOT}/scripts/build-windows-exe.ps1"
WIN_NSIS="${ROOT}/scripts/build-windows-installer.sh"

PASS=0
FAIL=0

assert_eq() {
  if [ "${1}" = "${2}" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL: ${3} (expected=${1} actual=${2})" >&2
  fi
}

assert_match() {
  if echo "${2}" | grep -qE "${1}"; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL: ${3} (pattern='${1}' not in haystack)" >&2
  fi
}

assert_file_has() {
  if grep -qE "${2}" "${1}"; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL: ${3} (${1} missing /${2}/)" >&2
  fi
}

assert_file_lacks() {
  if grep -qE "${2}" "${1}"; then
    FAIL=$((FAIL + 1))
    echo "  FAIL: ${3} (${1} still has /${2}/)" >&2
  else
    PASS=$((PASS + 1))
  fi
}

# P0 OPS-01: was referenced but undefined — gates silently no-op'd under set -u
assert_file_exists() {
  if [ -f "${1}" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL: ${2} (missing file: ${1})" >&2
  fi
}

echo "=== P0-D package gate tests ==="
echo "Root: ${ROOT}"
echo ""

# --- Static: package.sh hard-fail (not WARNING) for missing host -------------
echo "[static] package.sh fail-closed host/tray"
assert_file_has "${PACKAGE_SH}" 'ERROR: companion/dist/cmspark-host missing' \
  "package.sh errors on missing cmspark-host"
assert_file_has "${PACKAGE_SH}" 'host-scripts/\*\.scpt missing' \
  "package.sh errors on missing scpt"
assert_file_has "${PACKAGE_SH}" 'cmspark-tray missing' \
  "package.sh errors on missing cmspark-tray (macos-arm64)"
assert_file_has "${PACKAGE_SH}" 'ERROR: systray2 Linux tray binary missing' \
  "package.sh errors on missing Linux systray2 binary"
assert_file_has "${PACKAGE_SH}" 'chmod 0755 "\$\{STAGING\}/node_modules/systray2/traybin/tray_linux_release"' \
  "package.sh makes the Linux systray2 binary executable"
assert_file_lacks "${PACKAGE_SH}" 'WARNING: companion/dist/cmspark-host not built' \
  "package.sh no longer soft-WARNINGs missing host"
# P2 esbuild SoT: externals live in companion/scripts/esbuild-bundle-args.json;
# package.sh invokes run-esbuild-bundle.mjs (must still keep ORT external / unstaged).
ESBUILD_ARGS="${ROOT}/companion/scripts/esbuild-bundle-args.json"
ESBUILD_RUNNER="${ROOT}/companion/scripts/run-esbuild-bundle.mjs"
assert_file_has "${ESBUILD_ARGS}" 'onnxruntime-node' \
  "esbuild-bundle-args.json externalizes onnxruntime-node (residual; not staged)"
assert_file_has "${PACKAGE_SH}" 'run-esbuild-bundle\.mjs' \
  "package.sh uses shared esbuild SoT runner"
assert_file_has "${ESBUILD_RUNNER}" 'esbuild-bundle-args\.json' \
  "run-esbuild-bundle.mjs loads esbuild-bundle-args.json"
assert_file_has "${ESBUILD_RUNNER}" 'win32-' \
  "run-esbuild-bundle.mjs resolves Windows @esbuild/win32-* esbuild.exe"

# --- Whisper binary auto-fetch SoT -------------------------------------------
echo "[static] whisper-binary auto-fetch SoT"
assert_file_exists "${ROOT}/companion/assets/whisper-binary.manifest.json" \
  "whisper-binary.manifest.json present"
assert_file_exists "${ROOT}/companion/scripts/fetch-whisper-binary.mjs" \
  "fetch-whisper-binary.mjs present"
assert_file_has "${ROOT}/scripts/build-windows-exe.ps1" 'fetch-whisper-binary' \
  "build-windows-exe.ps1 auto-fetches whisper when missing"
assert_file_has "${ROOT}/companion/src/voice/whisper-binary-pins.ts" 'b7c6dc2e999a80bc2d23cd4c76701211f392ae55d5cabdf0d45eb2ca4faf09af' \
  "win-x64 pin matches whisper.cpp v1.7.6 primary (lock-step with manifest)"
assert_file_has "${PACKAGE_SH}" 'host-scripts-win' \
  "package.sh stages host-scripts-win"
assert_file_has "${PACKAGE_SH}" 'qwen-vl-worker\.py' \
  "package.sh stages qwen-vl-worker.py (Qwen3-VL)"
assert_file_has "${PACKAGE_SH}" '@modelcontextprotocol/server-filesystem' \
  "package.sh stages official filesystem MCP"
assert_file_has "${PACKAGE_SH}" 'official filesystem MCP entry missing' \
  "package.sh hard-fails when official filesystem MCP is missing"
assert_file_lacks "${PACKAGE_SH}" 'require\.resolve\(pkgName' \
  "package.sh resolves dependency manifests from node_modules directly (exports-safe)"
assert_file_has "${PACKAGE_SH}" 'libonnxruntime_providers_cuda\.so' \
  "package.sh removes the unused CUDA ONNX provider"
assert_file_exists "${ROOT}/companion/assets/qwen-vl.manifest.json" \
  "qwen-vl.manifest.json present (release-pinned sha256, #359)"
assert_file_lacks "${PACKAGE_SH}" 'stage_onnxruntime' \
  "package.sh no longer stages onnxruntime-node"
assert_file_lacks "${PACKAGE_SH}" 'cp companion/dist/tinyclick' \
  "package.sh no longer copies tinyclick worker into staging"
assert_file_has "${PACKAGE_SH}" 'npm run build:host' \
  "package.sh invokes build:host"
assert_file_has "${PACKAGE_SH}" 'requires macOS \(swiftc/osacompile' \
  "package.sh hard-errors cross-OS macos packaging"

# --- Static: create-dmg.sh native MacOS/CMspark (D4 / A6 / DR-N2) ------------
echo "[static] create-dmg.sh native MacOS/CMspark (not bash launcher)"
assert_file_lacks "${CREATE_DMG}" 'env arch -arm64 /bin/bash' \
  "create-dmg must not install bash as main executable"
assert_file_has "${CREATE_DMG}" 'Contents/MacOS/CMspark' \
  "create-dmg installs native MacOS/CMspark"
assert_file_has "${CREATE_DMG}" 'A6 OK: single CDHash' \
  "create-dmg asserts CDHash equality for MacOS/CMspark and cmspark-host"
assert_file_has "${CREATE_DMG}" '__CMSPARK_VERSION__' \
  "create-dmg stamps Info.plist via __CMSPARK_VERSION__ placeholder"
assert_file_lacks "${CREATE_DMG}" 's/0\.2\.0/' \
  "create-dmg must not hardcode sed s/0.2.0/ (stale version trap)"
assert_file_has "${CREATE_DMG}" 'cp -R "\$\{APP_BUNDLE\}"' \
  "create-dmg copies bundle with cp -R (BSD -r resolves symlinks, breaks codesign seal)"
assert_file_lacks "${CREATE_DMG}" 'cp -r "\$\{APP_BUNDLE\}"' \
  "create-dmg must not use cp -r for the bundle (symlink → file = broken seal, 2026-09-07)"
assert_file_has "${CREATE_DMG}" 'codesign --verify --verbose "\$\{VOLUME\}/CMspark.app"' \
  "create-dmg fail-closed re-verifies the bundle INSIDE the DMG volume"
INFO_PLIST="${ROOT}/scripts/macos/Info.plist"
assert_file_has "${INFO_PLIST}" '__CMSPARK_VERSION__' \
  "Info.plist template uses __CMSPARK_VERSION__ placeholder"
assert_file_lacks "${INFO_PLIST}" '>[0-9]\+\.[0-9]\+\.[0-9]\+<' \
  "Info.plist template must not hardcode x.y.z (stamp at dmg time)"

# --- Static: packaged node has no Contents/lib; npx must not use app prefix --
echo "[static] launch-companion.sh pins npm_config_prefix off the .app bundle"
LAUNCH_SH="${ROOT}/scripts/launch-companion.sh"
assert_file_has "${LAUNCH_SH}" 'npm_config_prefix' \
  "launch-companion.sh exports npm_config_prefix (packaged node has no Contents/lib)"
assert_file_has "${LAUNCH_SH}" 'npm-prefix' \
  "launch-companion.sh uses ~/.cmspark-agent/npm-prefix (or CMSPARK_DATA_DIR)"

# --- Static: Makefile package-macos depends on build-host --------------------
echo "[static] Makefile package-macos → build-host"
assert_file_has "${MAKEFILE}" '^build-host:' \
  "Makefile defines build-host target"
assert_file_has "${MAKEFILE}" 'package-macos:.*build-host' \
  "package-macos depends on build-host"

# --- Static: release.yml asserts + honest WS auth body -----------------------
echo "[static] release.yml content asserts + body"
assert_file_has "${RELEASE_YML}" 'Assert macOS zip has host' \
  "release.yml has macOS zip assert step"
assert_file_has "${RELEASE_YML}" 'Assert windows zip has host-scripts-win' \
  "release.yml has windows zip assert step"
assert_file_has "${RELEASE_YML}" 'cmspark-host' \
  "release.yml mentions cmspark-host in assert/body"
assert_file_has "${RELEASE_YML}" 'host-scripts-win' \
  "release.yml asserts/documents host-scripts-win"
assert_file_has "${RELEASE_YML}" 'qwen-vl-worker' \
  "release.yml documents qwen-vl-worker"
assert_file_lacks "${RELEASE_YML}" 'tinyclick-worker' \
  "release.yml no longer requires TinyClick worker"
assert_file_lacks "${RELEASE_YML}" 'shared-secret handshake is deferred' \
  "release.yml must not claim shared-secret deferred"
assert_file_lacks "${RELEASE_YML}" 'local-process shared-secret handshake is deferred' \
  "release.yml must not use old deferred handshake wording"
assert_file_has "${RELEASE_YML}" 'FIXED' \
  "release.yml body marks C1 as FIXED"
assert_file_has "${RELEASE_YML}" 'fail-closed' \
  "release.yml documents fail-closed packaging"

# --- Static: build-windows-exe.ps1 fail-closed host scripts + Qwen worker ----
echo "[static] build-windows-exe.ps1 fail-closed"
assert_file_has "${PS1}" 'Fail "win host-use scripts not found' \
  "ps1 Fails when win scripts missing"
assert_file_has "${PS1}" 'host-scripts-win/\*\.ps1 empty after staging' \
  "ps1 Fails when host-scripts-win empty"
assert_file_has "${PS1}" 'qwen-vl-worker\.py missing' \
  "ps1 Fails when qwen-vl-worker.py missing"
assert_file_lacks "${PS1}" 'WP5 local model layer required' \
  "ps1 no longer hard-requires ORT for TinyClick"
assert_file_has "${PS1}" 'package\.json' \
  "ps1 reads version from companion/package.json"
assert_file_lacks "${PS1}" 'CMspark-v0\.2\.0' \
  "ps1 header must not advertise stale 0.2.0 artifact names"
assert_file_lacks "${PS1}" 'makensis' \
  "ps1 must not produce official CMspark-Setup-v*.exe (package.sh wrapper only)"
assert_file_has "${PS1}" 'CMSPARK_ALLOW_VERSION_DRIFT' \
  "ps1 documents the existing local version-drift override"
assert_file_has "${PS1}" 'version-lockstep\.mjs' \
  "ps1 delegates all version anchors to the shared checker"
assert_file_has "${PACKAGE_SH}" 'version-lockstep\.mjs' \
  "package.sh delegates all version anchors to the shared checker"
NSIS="${ROOT}/scripts/installer.nsi"
assert_file_has "${NSIS}" '!ifndef PRODUCT_VERSION' \
  "installer.nsi accepts -DPRODUCT_VERSION override"
assert_file_has "${NSIS}" 'StopInstalledAgent' \
  "installer.nsi stops INSTDIR processes on install/uninstall"
assert_file_has "${NSIS}" 'nsExec::ExecToLog `' \
  "nsExec PowerShell uses backtick strings (NSIS '' is not a quote escape)"
assert_file_lacks "${NSIS}" "GetFullPath\\(''" \
  "installer.nsi must not use '' inside GetFullPath (NSIS token split)"
assert_file_lacks "${NSIS}" 'CreateShortCut "\$SMSTARTUP' \
  "installer.nsi must not create Startup-folder autostart (HKCU Run only)"
assert_file_lacks "${NSIS}" 'wmic process' \
  "installer.nsi no longer depends on WMIC"
assert_file_has "${NSIS}" 'dist-package\\cmspark-windows-\$\{PRODUCT_ARCH\}' \
  "installer.nsi File /r copies package.sh staging tree"
assert_file_lacks "${NSIS}" '\*\.\*' \
  "installer.nsi does not use *.* glob (would skip extensionless files)"
# One implementation owns NSIS, extension, locks, runtime literals and docs.
if node "${ROOT}/scripts/version-lockstep.mjs" --check; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: shared version-lockstep check rejected the current tree" >&2
fi

# --- Static: official Windows NSIS producer (not SEA ps1) -------------------
echo "[static] official Windows NSIS installer producer"
assert_file_has "${PACKAGE_SH}" 'build-windows-installer\.sh' \
  "package.sh calls build-windows-installer.sh after the windows zip"
assert_file_has "${PACKAGE_SH}" 'launch-hidden\.vbs missing' \
  "package.sh fail-closed if launch-hidden.vbs is missing"
assert_file_has "${WIN_NSIS}" 'CMSPARK_REQUIRE_NSIS' \
  "wrapper honors CMSPARK_REQUIRE_NSIS"
assert_file_has "${WIN_NSIS}" 'MSYS_NO_PATHCONV' \
  "wrapper disables Git Bash /D path conversion"
assert_file_has "${WIN_NSIS}" '\-DPRODUCT_VERSION=' \
  "wrapper injects -DPRODUCT_VERSION= (not bash argv /D)"
assert_file_has "${WIN_NSIS}" 'cmspark-agent\.exe' \
  "wrapper refuses to wrap a SEA/mixed staging tree"
assert_file_has "${WIN_NSIS}" 'launch-hidden\.vbs' \
  "wrapper requires launch-hidden.vbs in staging"
assert_file_has "${PACKAGE_SH}" 'win-vendor-bins\.sh' \
  "package.sh sources shared Windows vendor-bin lookup"
assert_file_has "${WIN_NSIS}" 'win-vendor-bins\.sh' \
  "build-windows-installer.sh sources shared Windows vendor-bin lookup"
assert_file_has "${WIN_NSIS}" 'NSIS/Bin/makensis\.exe' \
  "find_makensis probes NSIS/Bin/makensis.exe (winget 3.12 layout)"
assert_file_has "${PACKAGE_SH}" 'command -v zip' \
  "package.sh tries PATH zip before 7-Zip install-dir probe"
assert_file_has "${PACKAGE_SH}" 'elif command -v 7z' \
  "package.sh tries PATH 7z before 7-Zip install-dir probe"
assert_file_has "${PACKAGE_SH}" 'find_windows_pe' \
  "package.sh uses find_windows_pe (quoted exec + MSYS C:/ gate)"
assert_file_has "${PACKAGE_SH}" 'SEVENZ_CANDIDATES' \
  "package.sh shares 7-Zip candidates for extract and compress"
assert_file_has "${PACKAGE_SH}" '7-Zip/7z\.exe' \
  "package.sh probes standard 7-Zip install dirs when zip/7z not on PATH"
assert_file_has "${ROOT}/scripts/win-vendor-bins.sh" 'is_msysish' \
  "C:/ vendor paths are gated to MSYS (not cwd-relative on POSIX)"
assert_file_has "${ROOT}/scripts/win-vendor-bins.sh" '\[ -f ' \
  "vendor lookup uses -f not -x (Git Bash -x flaky on Program Files .exe)"
# installer.nsi must stay pure ASCII: without a BOM makensis decodes .nsi in
# the system ANSI codepage, so any non-ASCII byte aborts the build on
# non-CP1252 locales (e.g. GBK on zh-CN Windows).
# Portable: do NOT use grep -P (BSD grep treats unknown -P as fail-open PASS).
if LC_ALL=C grep -q $'[\200-\377]' "${NSIS}"; then
  FAIL=$((FAIL + 1))
  echo "  FAIL: installer.nsi contains non-ASCII bytes (breaks makensis on non-CP1252 locales)" >&2
else
  PASS=$((PASS + 1))
fi
assert_file_has "${MAKEFILE}" 'package\.sh windows-x64' \
  "Makefile package-windows uses package.sh (CI SoT)"
assert_file_has "${RELEASE_YML}" 'node scripts/ensure-ci-nsis\.mjs' \
  "release.yml invokes the verified pinned NSIS setup"
assert_file_has "${ROOT}/scripts/ensure-ci-nsis.mjs" 'https://community\.chocolatey\.org/api/v2/package/nsis\.install/3\.12\.0' \
  "NSIS setup pins the same 3.12.0 package"
assert_file_has "${ROOT}/scripts/ensure-ci-nsis.mjs" '!== NSIS_PACKAGE_SHA512' \
  "NSIS setup rejects a package checksum mismatch before archive parsing"
assert_file_has "${ROOT}/scripts/ensure-ci-nsis.mjs" '!== NSIS_SETUP_SHA256' \
  "NSIS setup rejects an installer checksum mismatch before execution"
assert_file_has "${RELEASE_YML}" 'CMSPARK_REQUIRE_NSIS' \
  "release.yml sets CMSPARK_REQUIRE_NSIS on windows-x64"
assert_file_has "${RELEASE_YML}" 'cmspark-windows-x64-setup' \
  "release.yml uses a distinct Setup.exe artifact name"
assert_file_has "${RELEASE_YML}" 'CMspark-Setup-v\*\.exe' \
  "release.yml references CMspark-Setup-v*.exe by name"
assert_file_has "${RELEASE_YML}" 'fail_on_unmatched_files' \
  "release.yml fail-closed if Setup.exe glob matches nothing"
assert_file_has "${RELEASE_YML}" 'CMspark-Setup-v\*\.exe missing after flatten' \
  "release flatten refuses zip-only GitHub Release"
assert_file_has "${CI_YML}" 'build-windows-installer\.sh' \
  "ci.yml bash -n the NSIS wrapper"
assert_file_has "${NSIS}" 'build-windows-installer\.sh' \
  "installer.nsi documents the official producer"

echo "[dynamic] CMSPARK_REQUIRE_NSIS=1 without makensis → nonzero"
set +e
OUT_NSIS="$(
  CMSPARK_REQUIRE_NSIS=1 CMSPARK_MAKENSIS=/no/such/cmspark-makensis \
    bash "${WIN_NSIS}" 2>&1
)"
RC_NSIS=$?
set -e
if [ "${RC_NSIS}" != "0" ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: REQUIRE_NSIS=1 must fail when makensis is missing" >&2
  echo "${OUT_NSIS}" >&2
fi

echo "[dynamic] wrapper refuses SEA/mixed staging even if makensis exists"
if [ -x /usr/bin/true ] || [ -x /bin/true ]; then
  _TRUE="/usr/bin/true"
  [ -x "${_TRUE}" ] || _TRUE="/bin/true"
  _STAGE="$(mktemp -d "${TMPDIR:-/tmp}/cmspark-nsis-stage.XXXXXX")"
  mkdir -p "${_STAGE}/chrome-extension" "${_STAGE}/assets"
  cp "${ROOT}/companion/assets/"*.ico "${_STAGE}/assets/"
  touch "${_STAGE}/node.exe" "${_STAGE}/cmspark-agent.js" "${_STAGE}/launch-hidden.vbs" "${_STAGE}/stop-installed-agent.ps1" "${_STAGE}/cmspark-agent.exe"
  set +e
  OUT_SEA="$(
    CMSPARK_STAGING_DIR="${_STAGE}" CMSPARK_MAKENSIS="${_TRUE}" \
      bash "${WIN_NSIS}" 2>&1
  )"
  RC_SEA=$?
  set -e
  rm -rf "${_STAGE}"
  if [ "${RC_SEA}" != "0" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "  FAIL: wrapper must refuse staging that contains cmspark-agent.exe" >&2
    echo "${OUT_SEA}" >&2
  fi
else
  echo "  skip: no true(1) for fake makensis"
fi

echo "[dynamic] wrapper refuses a missing Windows application icon"
_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/cmspark-nsis-icon.XXXXXX")"
mkdir -p "${_STAGE}/chrome-extension" "${_STAGE}/assets"
touch "${_STAGE}/node.exe" "${_STAGE}/cmspark-agent.js" "${_STAGE}/launch-hidden.vbs" "${_STAGE}/stop-installed-agent.ps1"
cp "${ROOT}/companion/assets/"tray-icon-*.ico "${_STAGE}/assets/"
set +e
OUT_ICON="$(CMSPARK_STAGING_DIR="${_STAGE}" CMSPARK_MAKENSIS="${_TRUE:-/usr/bin/true}" bash "${WIN_NSIS}" 2>&1)"
RC_ICON=$?
set -e
rm -rf "${_STAGE}"
if [ "${RC_ICON}" != "0" ] && echo "${OUT_ICON}" | grep -q 'assets/cmspark.ico'; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1)); echo "  FAIL: missing application icon must fail before installer generation" >&2
fi

echo "[dynamic] missing makensis without REQUIRE → skip (exit 0)"
set +e
OUT_SKIP="$(
  CMSPARK_REQUIRE_NSIS= CMSPARK_MAKENSIS=/no/such/cmspark-makensis \
    bash "${WIN_NSIS}" 2>&1
)"
RC_SKIP=$?
set -e
if [ "${RC_SKIP}" = "0" ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: wrapper should skip (exit 0) when makensis missing and REQUIRE unset (rc=${RC_SKIP})" >&2
  echo "${OUT_SKIP}" >&2
fi

# --- Dynamic negative: missing cmspark-host → exit 1 -------------------------
echo "[dynamic] package.sh macos-arm64 with host deleted → exit 1"
HOST_BIN="${ROOT}/companion/dist/cmspark-host"
HOST_BAK=""
RELOCATED=0
if [ -e "${HOST_BIN}" ]; then
  HOST_BAK="$(mktemp "${TMPDIR:-/tmp}/cmspark-host.XXXXXX")"
  mv "${HOST_BIN}" "${HOST_BAK}"
  RELOCATED=1
fi

set +e
OUT="$(
  CMSPARK_SKIP_HOST_BUILD=1 CMSPARK_PACKAGE_GATE_ONLY=1 \
    bash "${PACKAGE_SH}" macos-arm64 2>&1
)"
RC=$?
set -e

if [ "${RELOCATED}" = "1" ] && [ -n "${HOST_BAK}" ]; then
  mv "${HOST_BAK}" "${HOST_BIN}"
fi

assert_eq 1 "${RC}" "missing cmspark-host must exit 1"
# On Darwin the host-binary gate fires; on Linux CI package.sh hard-fails earlier
# with "requires macOS (swiftc/osacompile…)" before the host file check (package.sh:~114).
if [ "$(uname -s)" = "Darwin" ]; then
  assert_match 'cmspark-host missing' "${OUT}" "error message mentions missing host"
else
  assert_match 'requires macOS|cmspark-host missing' "${OUT}" \
    "error mentions macOS requirement or missing host"
fi

# --- Dynamic positive gate-only (when artifacts present) ---------------------
if [ "$(uname -s)" = "Darwin" ] && [ -f "${HOST_BIN}" ] \
  && [ -f "${ROOT}/companion/dist/cmspark-tray" ] \
  && ls "${ROOT}/companion/dist/host-scripts/"*.scpt >/dev/null 2>&1; then
  echo "[dynamic] package.sh GATE-ONLY macos-arm64 with artifacts present → exit 0"
  set +e
  OUT_OK="$(
    CMSPARK_SKIP_HOST_BUILD=1 CMSPARK_PACKAGE_GATE_ONLY=1 \
      bash "${PACKAGE_SH}" macos-arm64 2>&1
  )"
  RC_OK=$?
  set -e
  assert_eq 0 "${RC_OK}" "present host/tray/scpt must pass gate-only"
  assert_match 'GATE-ONLY: macOS host/tray/scpt gates passed' "${OUT_OK}" \
    "gate-only success message"
else
  echo "[dynamic] skip positive macOS gate (artifacts not all present on this machine)"
fi

# --- Dynamic: windows host-scripts-win source non-empty (gate-only) ----------
echo "[dynamic] windows-x64 GATE-ONLY host-scripts-win non-empty"
set +e
OUT_WIN="$(
  CMSPARK_PACKAGE_GATE_ONLY=1 bash "${PACKAGE_SH}" windows-x64 2>&1
)"
RC_WIN=$?
set -e
assert_eq 0 "${RC_WIN}" "windows-x64 gate-only should pass when ps1 sources exist"
assert_match 'host-scripts-win' "${OUT_WIN}" "reports host-scripts-win status"
assert_match 'GATE-ONLY: windows' "${OUT_WIN}" "gate-only success prefix"

# --- Dynamic negative: empty win scripts → exit 1 (simulate via temp rename) -
WIN_SCRIPTS="${ROOT}/companion/src/host-use/win/scripts"
if [ -d "${WIN_SCRIPTS}" ]; then
  echo "[dynamic] windows gate fails if scripts dir missing"
  WIN_BAK="${WIN_SCRIPTS}.bak-p0d-test"
  # Avoid clobbering a leftover bak from a crashed prior run.
  if [ -e "${WIN_BAK}" ]; then
    echo "  FAIL: leftover ${WIN_BAK} — remove and re-run" >&2
    FAIL=$((FAIL + 1))
  else
    mv "${WIN_SCRIPTS}" "${WIN_BAK}"
    set +e
    OUT_WIN_FAIL="$(
      CMSPARK_PACKAGE_GATE_ONLY=1 bash "${PACKAGE_SH}" windows-x64 2>&1
    )"
    RC_WIN_FAIL=$?
    set -e
    mv "${WIN_BAK}" "${WIN_SCRIPTS}"
    assert_eq 1 "${RC_WIN_FAIL}" "missing win scripts dir must exit 1"
    assert_match 'host-scripts-win|empty|missing' "${OUT_WIN_FAIL}" \
      "error mentions host-scripts-win"
  fi
fi

# --- rg acceptance: no deferred WS auth text ---------------------------------
echo "[static] rg acceptance: no deferred WS-auth claims in release body"
if command -v rg >/dev/null 2>&1; then
  if rg -n 'WS auth.*deferred|shared-secret.*deferred|handshake is deferred' \
      "${RELEASE_YML}" >/dev/null 2>&1; then
    FAIL=$((FAIL + 1))
    echo "  FAIL: release.yml still has deferred WS-auth language" >&2
    rg -n 'deferred' "${RELEASE_YML}" >&2 || true
  else
    PASS=$((PASS + 1))
  fi
else
  if grep -E 'WS auth.*deferred|shared-secret.*deferred|handshake is deferred' \
      "${RELEASE_YML}" >/dev/null 2>&1; then
    FAIL=$((FAIL + 1))
    echo "  FAIL: release.yml still has deferred WS-auth language" >&2
  else
    PASS=$((PASS + 1))
  fi
fi

# --- Static: release body documents Qwen on-demand (not ORT/TinyClick ship) --
echo "[static] release.yml Qwen3-VL packaging story"
assert_file_has "${RELEASE_YML}" 'qwen-vl-worker' \
  "release body mentions qwen-vl-worker"
assert_file_has "${RELEASE_YML}" 'on demand' \
  "release body notes Qwen weights download on demand"
assert_file_lacks "${RELEASE_YML}" 'optional soft stage' \
  "release body no longer documents soft ORT stage"
assert_file_has "${CI_YML}" 'test-package-gates' \
  "ci.yml runs test-package-gates.sh"

# --- Dynamic: missing tray (macos-arm64) -------------------------------------
TRAY_BIN="${ROOT}/companion/dist/cmspark-tray"
if [ "$(uname -s)" = "Darwin" ] && [ -f "${TRAY_BIN}" ]; then
  echo "[dynamic] missing cmspark-tray → exit 1 (macos-arm64)"
  TRAY_BAK="$(mktemp "${TMPDIR:-/tmp}/cmspark-tray.XXXXXX")"
  mv "${TRAY_BIN}" "${TRAY_BAK}"
  set +e
  OUT_TRAY="$(
    CMSPARK_SKIP_HOST_BUILD=1 CMSPARK_PACKAGE_GATE_ONLY=1 \
      bash "${PACKAGE_SH}" macos-arm64 2>&1
  )"
  RC_TRAY=$?
  set -e
  mv "${TRAY_BAK}" "${TRAY_BIN}"
  assert_eq 1 "${RC_TRAY}" "missing tray must exit 1"
  assert_match 'cmspark-tray missing' "${OUT_TRAY}" "error mentions tray"
else
  echo "[dynamic] skip tray-missing test (no Darwin tray artifact)"
fi

# --- Dynamic: missing scpt ---------------------------------------------------
SCPT_DIR="${ROOT}/companion/dist/host-scripts"
if [ "$(uname -s)" = "Darwin" ] && ls "${SCPT_DIR}/"*.scpt >/dev/null 2>&1; then
  echo "[dynamic] missing host-scripts/*.scpt → exit 1"
  SCPT_BAK="${SCPT_DIR}.bak-p0d-nits"
  if [ -e "${SCPT_BAK}" ]; then
    echo "  FAIL: leftover ${SCPT_BAK}" >&2
    FAIL=$((FAIL + 1))
  else
    mv "${SCPT_DIR}" "${SCPT_BAK}"
    set +e
    OUT_SCPT="$(
      CMSPARK_SKIP_HOST_BUILD=1 CMSPARK_PACKAGE_GATE_ONLY=1 \
        bash "${PACKAGE_SH}" macos-arm64 2>&1
    )"
    RC_SCPT=$?
    set -e
    mv "${SCPT_BAK}" "${SCPT_DIR}"
    assert_eq 1 "${RC_SCPT}" "missing scpt must exit 1"
    assert_match 'scpt missing|host-scripts' "${OUT_SCPT}" "error mentions scpt"
  fi
else
  echo "[dynamic] skip scpt-missing test (no scpt artifacts)"
fi

# --- Dynamic: windows gate fails without qwen-vl-worker.py -------------------
QWEN_CANDIDATES=(
  "${ROOT}/companion/dist/computer/qwen-vl-worker.py"
  "${ROOT}/companion/src/computer/qwen-vl-worker.py"
)
HIDDEN_QWEN=()
for _qc in "${QWEN_CANDIDATES[@]}"; do
  if [ -f "${_qc}" ]; then
    _qb="$(mktemp "${TMPDIR:-/tmp}/qwen-vl-worker.XXXXXX")"
    mv "${_qc}" "${_qb}"
    HIDDEN_QWEN+=("${_qc}|${_qb}")
  fi
done
if [ "${#HIDDEN_QWEN[@]}" -gt 0 ]; then
  echo "[dynamic] windows-x64 GATE-ONLY fails without qwen-vl-worker.py"
  set +e
  OUT_QW="$(
    CMSPARK_PACKAGE_GATE_ONLY=1 bash "${PACKAGE_SH}" windows-x64 2>&1
  )"
  RC_QW=$?
  set -e
  for _pair in "${HIDDEN_QWEN[@]}"; do
    _orig="${_pair%%|*}"
    _bak="${_pair#*|}"
    mv "${_bak}" "${_orig}"
  done
  assert_eq 1 "${RC_QW}" "missing qwen-vl-worker must exit 1 on windows gate"
  assert_match 'qwen-vl-worker' "${OUT_QW}" "error mentions qwen-vl-worker"
else
  echo "[dynamic] skip qwen-worker-missing test (no qwen-vl-worker.py found)"
fi

# --- Static: package gates Qwen, not TinyClick/ORT ---------------------------
echo "[static] package.sh gates Qwen3-VL worker (not TinyClick/ORT)"
assert_file_has "${PACKAGE_SH}" 'qwen-vl-worker.py missing .*required by Work Center local extraction' \
  "package requires the Work Center extraction worker"
assert_file_lacks "${PACKAGE_SH}" 'onnxruntime-node not installed' \
  "package no longer errors on missing ORT"
assert_file_lacks "${PACKAGE_SH}" 'tinyclick-worker missing' \
  "package no longer errors on missing tinyclick-worker"
assert_file_has "${PS1}" 'qwen-vl-worker' \
  "build-windows-exe.ps1 stages qwen-vl-worker.py"

# --- Static: official zip launchers prefer node.exe+js over leftover SEA (B2 / #268)
# Prior dynamic blocks leave set -e on; keep this section set +e so order greps can fail.
set +e
echo "[static] launchers prefer node.exe+cmspark-agent.js before leftover SEA"
LAUNCH_VBS="${ROOT}/companion/launch-hidden.vbs"
LAUNCH_BAT="${ROOT}/companion/launch.bat"
README_TXT="${ROOT}/companion/README.txt"
assert_file_exists "${LAUNCH_VBS}" "launch-hidden.vbs present"
assert_file_exists "${LAUNCH_BAT}" "launch.bat present"
assert_file_exists "${README_TXT}" "companion/README.txt present"

# VBS: bundled node.exe + cmspark-agent.js FileExists must precede any cmspark-agent.exe FileExists
VBS_NODE_LINE="$(
  grep -nE 'FileExists\(.*\\node\.exe\"\).*FileExists\(.*\\cmspark-agent\.js\"\)' \
    "${LAUNCH_VBS}" | head -1 | cut -d: -f1
)"
VBS_EXE_LINE="$(
  grep -nE 'FileExists\(.*\\cmspark-agent\.exe\"\)' "${LAUNCH_VBS}" | head -1 | cut -d: -f1
)"
if [ -n "${VBS_NODE_LINE}" ] && [ -n "${VBS_EXE_LINE}" ] \
  && [ "${VBS_NODE_LINE}" -lt "${VBS_EXE_LINE}" ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: launch-hidden.vbs must check node.exe+cmspark-agent.js before cmspark-agent.exe (node_line=${VBS_NODE_LINE:-missing} exe_line=${VBS_EXE_LINE:-missing})" >&2
fi

# VBS Priority 2 (js path) must probe for a usable system node before choosing it,
# otherwise a missing bundled node.exe + no PATH node silently no-starts (leftover SEA unreachable)
# The probe must be NESTED inside the js FileExists branch: VBScript And does not short-circuit,
# so a top-level `... And HasSystemNode()` would probe even on SEA-only trees (hanging node shim).
assert_file_has "${LAUNCH_VBS}" '^\s*If HasSystemNode\(\) Then' \
  "launch-hidden.vbs Priority 2 probes for system node before choosing js path"
# Pin the probe BODY, not just the call site: it must run node --version with waitOnReturn=True
assert_file_has "${LAUNCH_VBS}" '^\s*intProbe = .*node --version.*True\)' \
  "launch-hidden.vbs HasSystemNode body probes node --version with waitOnReturn=True"
# Pin the return wiring: a gutted `HasSystemNode = True` must fail the gate
assert_file_has "${LAUNCH_VBS}" '^\s*HasSystemNode = \(intProbe = 0\)' \
  "launch-hidden.vbs HasSystemNode returns the probe exit-code result"

# BAT: Priority 1 is node.exe (bundled), not SEA exe; node exist-check before exe
assert_file_has "${LAUNCH_BAT}" 'Priority 1:.*[Nn]ode' \
  "launch.bat Priority 1 is bundled node (not SEA)"
BAT_NODE_LINE="$(
  grep -nE 'if exist "node\.exe"' "${LAUNCH_BAT}" | head -1 | cut -d: -f1
)"
BAT_EXE_LINE="$(
  grep -nE 'if exist "cmspark-agent\.exe"' "${LAUNCH_BAT}" | head -1 | cut -d: -f1
)"
if [ -n "${BAT_NODE_LINE}" ] && [ -n "${BAT_EXE_LINE}" ] \
  && [ "${BAT_NODE_LINE}" -lt "${BAT_EXE_LINE}" ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: launch.bat must prefer if exist \"node.exe\" before if exist \"cmspark-agent.exe\" (node_line=${BAT_NODE_LINE:-missing} exe_line=${BAT_EXE_LINE:-missing})" >&2
fi

# Port already listening → skip spawn; do not taskkill leftover SEA
assert_file_has "${LAUNCH_BAT}" 'Already running on port 23401' \
  "launch.bat skips spawn when 23401 LISTENING"
assert_file_lacks "${LAUNCH_BAT}" 'taskkill' \
  "launch.bat must not taskkill leftover SEA when port is busy"

# Error / FAQ recovery must not lead with cmspark-agent.exe tray as primary path
assert_file_lacks "${LAUNCH_BAT}" 'Try: cmspark-agent\.exe tray' \
  "launch.bat error copy must not lead with cmspark-agent.exe tray"
assert_file_has "${LAUNCH_BAT}" 'Try: node\.exe cmspark-agent\.js tray' \
  "launch.bat error copy prefers node.exe cmspark-agent.js tray"
# README FAQ: first start instruction must not be cmspark-agent.exe tray
FIRST_START="$(
  grep -nE 'node\.exe cmspark-agent\.js tray|wscript.*launch-hidden\.vbs|cmspark-agent\.exe tray' \
    "${README_TXT}" | head -1
)"
if echo "${FIRST_START}" | grep -qE 'node\.exe cmspark-agent\.js tray|wscript.*launch-hidden\.vbs'; then
  PASS=$((PASS + 1))
elif [ -z "${FIRST_START}" ]; then
  FAIL=$((FAIL + 1))
  echo "  FAIL: README.txt FAQ should document node.exe cmspark-agent.js tray or wscript launch-hidden.vbs" >&2
else
  FAIL=$((FAIL + 1))
  echo "  FAIL: README.txt FAQ must not lead with cmspark-agent.exe tray as first start instruction (got: ${FIRST_START})" >&2
fi
set -e

# --- #552: release-guard.sh 六路径行为（防「同版本号两份二进制」复发）-----
# 用**临时 git repo** 造场景，而不是弄脏真实仓库 —— 否则测试结果取决于本机
# 工作树是否恰好干净，CI 与本机结论会不一致。
RELEASE_GUARD="${ROOT}/scripts/release-guard.sh"
assert_file_has "${RELEASE_GUARD}" 'CMSPARK_RELEASE_STRICT' \
  "release-guard.sh 支持 strict 模式（豁免开关失效）"
assert_file_has "${RELEASE_GUARD}" 'CMSPARK_RELEASE_TAG' \
  "release-guard.sh 用 workflow context 取 tag（浅克隆下 git describe 不可靠）"
assert_file_has "${RELEASE_GUARD}" 'points-at HEAD' \
  "release-guard.sh 本地回退到 git tag --points-at HEAD"
assert_file_has "${RELEASE_GUARD}" 'STRICT、REF_TYPE 都不得覆盖此条' \
  "release-guard.sh 注明 tag 不匹配不受豁免覆盖（#547 核心失效模式）"
assert_file_has "${RELEASE_GUARD}" 'version-lockstep\.mjs' \
  "release-guard.sh 调用共享版本锚检查"
assert_file_has "${PACKAGE_SH}" 'release-guard\.sh' \
  "package.sh 调用 release-guard.sh"
assert_file_has "${PACKAGE_SH}" 'CMSPARK_PACKAGE_GATE_ONLY:-\}" != "1"' \
  "package.sh 在 GATE_ONLY（ci.yml 静态断言快路径）下跳过守卫"
assert_file_has "${RELEASE_YML}" 'CMSPARK_RELEASE_STRICT' \
  "release.yml 启用 strict 模式"
assert_file_has "${RELEASE_YML}" 'CMSPARK_RELEASE_TAG:' \
  "release.yml 传 tag 来源"
assert_file_has "${RELEASE_YML}" 'github\.ref_name' \
  "release.yml 用 github.ref_name（不依赖浅克隆里的 tag 对象）"

echo "[dynamic] release-guard.sh 六路径行为（临时 git repo）"
if command -v node >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
  RG_TMP="$(mktemp -d)"
  # macOS /var is a symlink to /private/var; git reports the physical root.
  # Keep the fixture path physical so the strict production guard compares
  # the same repository spelling instead of rejecting the test environment.
  RG_TMP="$(cd "${RG_TMP}" && pwd -P)"
  # Copy the real manifest-owned files, then use the real synchronizer. A
  # synthetic package-only fixture would bypass the release guard's new caller.
  rg_copy_tree() {
    mkdir -p "$1/scripts"
    cp "${RELEASE_GUARD}" "$1/scripts/release-guard.sh"
    node -e '
      const fs = require("fs"), path = require("path")
      const [source, destination] = process.argv.slice(1)
      const manifest = JSON.parse(fs.readFileSync(path.join(source, "scripts/version-manifest.json"), "utf8"))
      const files = new Set(["scripts/version-manifest.json", "scripts/version-lockstep.mjs", ...manifest.files.map(entry => entry.path)])
      for (const relative of files) {
        const target = path.join(destination, relative)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(path.join(source, relative), target)
      }
      // Model an archived release in the disposable checkout. The real
      // changelog may contain pending changes while a branch is in review.
      // Cases 5 and 5b independently inject pending notes and a missing header.
      const log = path.join(destination, "CHANGELOG.md")
      const text = fs.readFileSync(log, "utf8")
      const pending = /^## \[Unreleased\]\r?\n[\s\S]*?(?=^## )/m
      if (!pending.test(text)) throw new Error("Missing release fixture boundaries")
      fs.writeFileSync(log, text.replace(pending, "## [Unreleased]\n\n"))
    ' "${ROOT}" "$1" || return 1
    node "$1/scripts/version-lockstep.mjs" "$2" >/dev/null
  }
  rg_setup() {
    rm -rf "${RG_TMP}/repo" 2>/dev/null || true
    rg_copy_tree "${RG_TMP}/repo" "$1"
    ( cd "${RG_TMP}/repo" && git init -q . && git add -A \
      && git -c user.email=t@t -c user.name=t commit -qm init ) >/dev/null 2>&1
  }
  # 在 repo 内跑守卫，只回传退出码。额外 env 以 KEY=VAL 形式传入。
  # env -u 先清掉三个守卫变量，再套用调用方传入的 —— 否则开发者 shell 里预先
  # export 了 CMSPARK_ALLOW_UNTAGGED=1 之类会让「默认拒绝」断言假红（claude P3）。
  # 清掉**全部五个**守卫变量再套调用方传入的 —— 漏掉 CMSPARK_RELEASE_TAG（pi ⑤）
  # 会让「tag 不匹配 / 无 tag」四条断言在开发者 shell 里假红：
  #   CMSPARK_RELEASE_TAG=v9.9.9 bash scripts/tests/test-package-gates.sh → 147/4
  rg_run() { ( cd "${RG_TMP}/repo" && env -u CMSPARK_ALLOW_UNTAGGED -u CMSPARK_ALLOW_DIRTY -u CMSPARK_RELEASE_STRICT -u CMSPARK_RELEASE_REF_TYPE -u CMSPARK_RELEASE_TAG "$@" bash scripts/release-guard.sh >/dev/null 2>&1; echo $? ); }

  # 1) 干净树 + 正确 tag → 通过
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 ) >/dev/null 2>&1
  assert_eq "0" "$(rg_run PATH="$PATH")" \
    "release-guard: 干净树 + tag==版本 → 通过"

  # 1b) 单独破坏一个真实锚；豁免 dirty 后仍只能被共享版本门拒绝。
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 \
    && node -e 'const fs=require("fs");const p="companion/src/outbound-mcp/stdio-server.ts";const s=fs.readFileSync(p,"utf8");fs.writeFileSync(p,s.replace("version: \"9.9.9\"","version: \"9.9.8\""))' ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: dirty 豁免不覆盖单个版本锚漂移"

  # 2) tag 不匹配 → 硬失败，且豁免全开也不放过（#547 核心失效模式）
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v8.8.8 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH")" \
    "release-guard: tag(v8.8.8) != 版本(9.9.9) → 拒绝"
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_ALLOW_UNTAGGED=1 CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: tag 不匹配时豁免开关不得覆盖"

  # 3) 无 tag：默认拒绝 / 豁免放行 / strict 拒绝
  rg_setup 9.9.9
  assert_eq "1" "$(rg_run PATH="$PATH")" \
    "release-guard: HEAD 无 tag → 默认拒绝"
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_ALLOW_UNTAGGED=1)" \
    "release-guard: CMSPARK_ALLOW_UNTAGGED=1 → 本机试装放行"
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1 CMSPARK_ALLOW_UNTAGGED=1)" \
    "release-guard: strict 下 untagged 豁免失效"

  # 4) 工作树脏：默认拒绝 / 豁免放行 / strict 拒绝
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 && echo dirty >> CHANGELOG.md ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH")" \
    "release-guard: 工作树脏 → 默认拒绝"
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: CMSPARK_ALLOW_DIRTY=1 → 放行"
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1 CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: strict 下 dirty 豁免失效"

  # 4b) strict 下构建输入目录 untracked 拦截；根部草稿放行
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 && mkdir -p companion/src && echo "export {}" > companion/src/untracked-stray.ts ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1)" \
    "release-guard: strict 下构建输入目录 untracked 源文件 → 拒绝"
  assert_eq "0" "$(rg_run PATH="$PATH")" \
    "release-guard: 非 strict 本机试装容忍构建目录 untracked 源文件"
  ( cd "${RG_TMP}/repo" && rm -f companion/src/untracked-stray.ts && echo scratch > local-scratch.txt ) >/dev/null 2>&1
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1)" \
    "release-guard: strict 下仓库根部非构建输入草稿 → 放行"

  # 5) [Unreleased] 非空 → 拒绝（归档必须在打 tag 前完成）
  #    **必须在 commit 之后 git tag -f**：否则 HEAD 离开 tag，rc=1 来自断言 2
  #    （HEAD 无 tag）而非断言 3。pi 的突变验证证明过：把断言 3 整段删掉，
  #    旧写法下这条断言仍然绿 —— 即它根本没测到目标行为。
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" \
    && node -e 'const fs=require("fs");const p="CHANGELOG.md";const s=fs.readFileSync(p,"utf8");fs.writeFileSync(p,s.replace(/^## \[Unreleased\]$/m,"## [Unreleased]\n\n- 未归档变更"))' \
    && git add -A && git -c user.email=t@t -c user.name=t commit -qm unrel \
    && git tag -f v9.9.9 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH")" \
    "release-guard: [Unreleased] 非空 → 拒绝（tag 已在 HEAD，失败只能来自断言 3）"

  # 5b) [Unreleased] 段**缺失** → 也必须拒绝（旧实现 inblk 从未置位 → 误报 ok）
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" \
    && node -e 'const fs=require("fs");const p="CHANGELOG.md";const s=fs.readFileSync(p,"utf8");fs.writeFileSync(p,s.replace(/^## \[Unreleased\]\r?\n/m,""))' \
    && git add -A && git -c user.email=t@t -c user.name=t commit -qm nosect \
    && git tag -f v9.9.9 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH")" \
    "release-guard: CHANGELOG 无 [Unreleased] 段 → 拒绝（不把「没这段」当「已检查为空」）"

  # 6) CMSPARK_RELEASE_TAG（CI 路径，不依赖本地 tag 对象）
  rg_setup 9.9.9
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_TAG=v0.0.1)" \
    "release-guard: CMSPARK_RELEASE_TAG 与版本不符 → 拒绝（workflow_dispatch 手跑分支）"
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_TAG=v9.9.9)" \
    "release-guard: CMSPARK_RELEASE_TAG 匹配 → 通过（不依赖浅克隆里的 tag 对象）"

  # 7) dry-run（ref_type=branch）：跳过 tag 断言，但仍强制 dirty / Unreleased
  rg_setup 9.9.9
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_REF_TYPE=branch CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: dry-run(ref_type=branch) 无 tag 也放行（dispatch 验证三平台构建）"
  ( cd "${RG_TMP}/repo" && echo dirty >> CHANGELOG.md ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_REF_TYPE=branch)" \
    "release-guard: dry-run 仍强制干净树（不是无脑放行）"
  # dry-run 不得让「tag 不匹配」的正式发布蒙混：显式 ref_type=tag 时仍硬失败
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v8.8.8 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_REF_TYPE=tag CMSPARK_RELEASE_TAG=v8.8.8)" \
    "release-guard: ref_type=tag 时 tag 不匹配仍拒绝"

  # 8) 非 git 仓库 / git 不可用 → 必须硬失败，不得把「查不出」当成「树干净」
  #    （claude + kimi 各自独立指出的 fail-open）。用「不是 git 仓库」触发同一条
  #    `git rev-parse --git-dir` 失败路径 —— 比从 PATH 摘掉 git 更可移植
  #    （Git Bash 下给 92MB 的 node.exe 建符号链接会退化成复制，不可靠）。
  RG_NOGIT="${RG_TMP}/nogit"
  rm -rf "${RG_NOGIT}" 2>/dev/null || true
  rg_copy_tree "${RG_NOGIT}" 9.9.9
  # 注意：这里**不** git init。豁免全开也必须失败 —— 证明 fail-closed 优先于豁免。
  assert_eq "1" \
    "$( cd "${RG_NOGIT}" && env -u CMSPARK_ALLOW_UNTAGGED -u CMSPARK_ALLOW_DIRTY -u CMSPARK_RELEASE_STRICT -u CMSPARK_RELEASE_REF_TYPE PATH="$PATH" CMSPARK_ALLOW_UNTAGGED=1 CMSPARK_ALLOW_DIRTY=1 bash scripts/release-guard.sh >/dev/null 2>&1; echo $? )" \
    "release-guard: 非 git 仓库（查不出树状态）→ 硬失败，豁免不得覆盖"
  # 9) CI_TAG 指向校验（pi ②：新加固必须被测试锁住，否则突变存活）
  #    tag 在 A、HEAD 领先 2 提交、锚仍匹配 → 设 CI_TAG=旧tag 必须拒绝（#547 绕过）
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 \
    && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m ahead1 \
    && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m ahead2 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_TAG=v9.9.9 CMSPARK_ALLOW_DIRTY=1)" \
    "release-guard: CI_TAG 指向旧提交（HEAD 领先）→ 拒绝（堵住 #547 绕过）"
  # 反向不误挡：CI_TAG 确实指向 HEAD → 通过
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 ) >/dev/null 2>&1
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_TAG=v9.9.9)" \
    "release-guard: CI_TAG 确实指向 HEAD → 通过"

  # 10) REF_TYPE=branch 不得盖过「tag 明显不匹配」（pi ③：新绕过面）
  #     #547 特征态：锚 9.9.9、HEAD 被 v8.8.8 标记、v9.9.9 停在 HEAD~1
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 \
    && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m c2 \
    && git tag v8.8.8 ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1 CMSPARK_RELEASE_REF_TYPE=branch)" \
    "release-guard: dry-run 但 HEAD 带错 tag（v8.8.8≠锚）→ 拒绝（branch 不豁免错 tag）"
  # 合法 dry-run：HEAD 无 tag → 放行（不误挡 dispatch 验证三平台构建）
  rg_setup 9.9.9
  assert_eq "0" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1 CMSPARK_RELEASE_REF_TYPE=branch CMSPARK_RELEASE_TAG=main)" \
    "release-guard: dry-run + HEAD 无 tag + 干净树 → 放行（dispatch 能力保留）"

  # 11) git status 读不出（index 损坏）→ 硬失败，豁免不得覆盖（pi ①a：根因闭合）
  rg_setup 9.9.9
  ( cd "${RG_TMP}/repo" && git tag v9.9.9 && printf GARBAGE > .git/index ) >/dev/null 2>&1
  assert_eq "1" "$(rg_run PATH="$PATH" CMSPARK_RELEASE_STRICT=1 CMSPARK_RELEASE_TAG=v9.9.9 CMSPARK_ALLOW_DIRTY=1 CMSPARK_ALLOW_UNTAGGED=1)" \
    "release-guard: index 损坏致 git status 失败 → 硬失败（不把「查不出」当「干净」）"
  rm -rf "${RG_TMP}" 2>/dev/null || true
else
  echo "  skip release-guard dynamic tests (node/git missing)"
fi

echo ""
if node --test "${ROOT}/scripts/tests/stage-filesystem-runtime.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if bash "${ROOT}/scripts/tests/linux-deb-package.test.sh"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/scripts/tests/windows-host-scripts.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/scripts/tests/whisper-soname-783.test.cjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if [ "$(uname -s)" = Darwin ]; then
  if bash "${ROOT}/scripts/tests/macos-architecture.test.sh"; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
  fi
fi
if node --test "${ROOT}/scripts/tests/macos-whisper-closure.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/companion/scripts/tests/whisper-builder-783.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if bash "${ROOT}/scripts/tests/test-package-otool-783.sh" "${PACKAGE_SH}"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if bash "${ROOT}/scripts/tests/test-package-staging-783.sh" "${PACKAGE_SH}"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/scripts/tests/release-zip-listing.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/scripts/tests/release-zip-listing-windows.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
if node --test "${ROOT}/scripts/tests/stage-release-installers.test.mjs"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
fi
echo "=== Results: ${PASS} passed, ${FAIL} failed ==="
if [ "${FAIL}" -ne 0 ]; then
  exit 1
fi
exit 0
