#!/bin/bash
# CMspark distribution packager
#
# Version: companion/package.json (SoT). Align chrome-extension/package.json
# before tagging so Side Panel + Companion report the same product version.
#
# Usage: scripts/package.sh [macos-arm64|macos-x64|windows-x64|windows-arm64|linux-x64|linux-arm64]
# Output: dist-package/cmspark-v{version}-{platform}.zip
#   (lowercase "cmspark-v*" — cross-platform zip from this script)
#   Windows SEA portable zip uses "CMspark-v*" via build-windows-exe.ps1;
#   macOS DMG uses "CMspark-v*-macOS.dmg" via create-dmg.sh.
#
set -euo pipefail

# --- Configuration ---
NODE_MIRROR="${NODE_MIRROR:-https://nodejs.org/dist}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Git Bash on windows-latest returns MSYS-style paths (e.g. /d/a/cmspark) that
# Windows Node cannot resolve in require()/fs — the very first `node -p` below
# would throw MODULE_NOT_FOUND. Convert ROOT_DIR (and every path derived from
# it — STAGING, CACHE_DIR, plus the temp dir in the 7z fallback) to MIXED form
# (D:/a/cmspark), which BOTH MSYS bash tools (cp/rm/curl/du/…) AND Windows Node
# accept. No-op on macOS/Linux, where cygpath is absent and Unix paths already
# work everywhere.
to_mixed() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}
ROOT_DIR="$(to_mixed "${ROOT_DIR}")"
NODE_VERSION="v$(<"${ROOT_DIR}/.nvmrc")"
# shellcheck source=win-vendor-bins.sh
. "${ROOT_DIR}/scripts/win-vendor-bins.sh"

# 7-Zip off PATH (local Windows). /c/ always; C:/ skipped on POSIX (see win-vendor-bins.sh).
SEVENZ_CANDIDATES=(
  "/c/Program Files/7-Zip/7z.exe"
  "/c/Program Files (x86)/7-Zip/7z.exe"
  "C:/Program Files/7-Zip/7z.exe"
  "C:/Program Files (x86)/7-Zip/7z.exe"
)

# --- Platform detection ---
COMPACT_APP=0
if [[ "${1:-}" == "--macos-compact" ]]; then
  [[ "$(uname -s)" == Darwin && "$#" == 1 ]] || { echo "Compact .app archives require native macOS" >&2; exit 1; }
  COMPACT_APP=1
  shift
fi
if [ -z "${1:-}" ]; then
  OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
  ARCH="$(uname -m)"
  [ "$OS" = "darwin" ] && OS="macos"
  [ "$ARCH" = "x86_64" ] && ARCH="x64"
  PLATFORM="${OS}-${ARCH}"
else
  PLATFORM="$1"
fi

# One shared implementation covers packages, locks, runtime literals and docs.
node "${ROOT_DIR}/scripts/version-lockstep.mjs" --check
VERSION="$(node -p "require('${ROOT_DIR}/companion/package.json').version")"
STAGING="${ROOT_DIR}/dist-package/cmspark-${PLATFORM}"
CACHE_DIR="${ROOT_DIR}/dist-package/.cache"
ZIP_NAME="cmspark-v${VERSION}-${PLATFORM}.zip"

# --- Release guard (#552 / #547 防复发) ----------------------------------
# 拒绝产出「与已发布 tag 同号但内容不同」的包：断言工作树干净、HEAD 的 tag 与
# package.json 版本一致、CHANGELOG [Unreleased] 已归档。tag 不匹配永远硬失败；
# dirty / untagged 可分别用 CMSPARK_ALLOW_DIRTY / CMSPARK_ALLOW_UNTAGGED 豁免
# （本机试装）。CMSPARK_RELEASE_STRICT=1（release.yml 用）下豁免失效。
# GATE_ONLY 是 scripts/tests/test-package-gates.sh 的静态断言快路径（该变量在
# .github/workflows/ 下从未被设置，ci.yml 走的是完整 package.sh 而非此模式），
# 不产出发布物，跳过守卫。
if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" != "1" ]; then
  bash "${ROOT_DIR}/scripts/release-guard.sh" || exit 1
fi

# Work Center uses the optional local Qwen3-VL worker for screenshot extraction.
# Native computer control uses accessibility, OCR and the configured main model.
# Speaker diarization separately ships the target onnxruntime-node binary (#260).

echo "=== CMspark Package Builder ==="
echo "Platform:  ${PLATFORM}"
echo "Version:   ${VERSION}"
if [[ "$COMPACT_APP" == 1 ]]; then
  echo "Output:    compact macOS application archive"
else
  echo "Output:    dist-package/${ZIP_NAME}"
fi
echo ""

# --- Step 1: Build (skipped in CMSPARK_PACKAGE_GATE_ONLY test mode) ---
if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" = "1" ]; then
  echo "[1/9] GATE-ONLY mode: skipping companion/extension build"
else
  echo "[1/9] Building companion..."
  cd "${ROOT_DIR}/companion"
  npm run build 2>&1 | tail -1

  if [ "${CMSPARK_SKIP_EXTENSION_BUILD:-0}" = "1" ]; then
    echo "[2/9] Using the prebuilt Chrome extension"
  else
    echo "[2/9] Building Chrome extension..."
    cd "${ROOT_DIR}/chrome-extension"
    npm run build 2>&1 | tail -1
  fi
fi
# Note: macOS host build is [2b/9] immediately below (same major step family as [2/9]).

# --- Step 1b: macOS host binary + scripts (hard-required for macos packages) ---
# Both Mac distributions ship the matching trusted host, tray and compiled scripts.
if [[ "${PLATFORM}" == macos-* ]]; then
  if [ "$(uname -s)" != "Darwin" ]; then
    echo "ERROR: packaging ${PLATFORM} requires macOS (swiftc/osacompile for cmspark-host)" >&2
    exit 1
  fi
  if [ "${CMSPARK_SKIP_HOST_BUILD:-}" != "1" ]; then
    echo "[2b/9] Building cmspark-host (npm run build:host)..."
    cd "${ROOT_DIR}/companion"
    npm run build:host
  else
    echo "[2b/9] Skipping build:host (CMSPARK_SKIP_HOST_BUILD=1 — test-only)"
  fi
  if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" != "1" ]; then
    echo "[2c/9] Building the Swift tray for this package..."
    (cd "${ROOT_DIR}/companion" && ./src/tray/build-tray.sh)
  fi
  if [ ! -f "${ROOT_DIR}/companion/dist/cmspark-host" ]; then
    echo "ERROR: companion/dist/cmspark-host missing after build:host — macOS package refuses to ship without host binary" >&2
    exit 1
  fi
  scpt_count=0
  for _scpt in "${ROOT_DIR}/companion/dist/host-scripts/"*.scpt; do
    if [ -f "${_scpt}" ]; then scpt_count=$((scpt_count + 1)); fi
  done
  if [ "${scpt_count}" -eq 0 ]; then
    echo "ERROR: companion/dist/host-scripts/*.scpt missing — host_read/host_write would ENOENT at runtime" >&2
    exit 1
  fi
  if [ ! -f "${ROOT_DIR}/companion/dist/cmspark-tray" ]; then
    echo "ERROR: companion/dist/cmspark-tray missing — ${PLATFORM} package requires Swift tray binary" >&2
    exit 1
  fi
  case "${PLATFORM}" in
    macos-arm64) tray_cpu=arm64 ;;
    macos-x64)   tray_cpu=x86_64 ;;
    *) echo "ERROR: unsupported macOS target ${PLATFORM}" >&2; exit 1 ;;
  esac
  xcrun lipo "${ROOT_DIR}/companion/dist/cmspark-tray" -verify_arch "${tray_cpu}"
  if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" = "1" ]; then
    echo "GATE-ONLY: macOS host/tray/scpt gates passed — exiting 0 before full package"
    exit 0
  fi
fi

# Cross-platform gate-only: windows host-scripts-win non-empty (no full package).
# Qwen3-VL weights/ORT are NOT package gates — models download on demand.
if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" = "1" ] && [[ "${PLATFORM}" == windows-* ]]; then
  win_src="${ROOT_DIR}/companion/src/host-use/win/scripts"
  win_count=0
  for _ps1 in "${win_src}/"*.ps1; do
    if [ -f "${_ps1}" ]; then win_count=$((win_count + 1)); fi
  done
  if [ "${win_count}" -eq 0 ]; then
    echo "ERROR: host-scripts-win source empty (${win_src})" >&2
    exit 1
  fi
  qwen_worker_src=""
  if [ -f "${ROOT_DIR}/companion/dist/computer/qwen-vl-worker.py" ]; then
    qwen_worker_src="dist"
  elif [ -f "${ROOT_DIR}/companion/src/computer/qwen-vl-worker.py" ]; then
    qwen_worker_src="src"
  else
    echo "ERROR: qwen-vl-worker.py missing (need dist/computer or src/computer) — required by Work Center local extraction" >&2
    exit 1
  fi
  echo "GATE-ONLY: windows host-scripts-win=${win_count} ps1 + qwen-vl-worker.py (${qwen_worker_src}) OK — exiting 0"
  exit 0
fi

if [ "${CMSPARK_PACKAGE_GATE_ONLY:-}" = "1" ]; then
  echo "GATE-ONLY: no further gates for ${PLATFORM} — exiting 0"
  exit 0
fi

if [[ "${PLATFORM}" == macos-* ]]; then
  node "${ROOT_DIR}/scripts/prepare-macos-whisper.mjs" "darwin-${PLATFORM#macos-}"
fi

# Native desktop is an actual same-platform build; cross-package guessing is forbidden.
case "${PLATFORM}" in
  macos-*|windows-*)
    ( cd "${ROOT_DIR}/companion" && node scripts/build-desktop-native.mjs "--target=${PLATFORM}" )
    ;;
esac

# --- Step 2: Bundle ---
echo "[3/9] Bundling with esbuild..."
cd "${ROOT_DIR}/companion"
# Keep onnxruntime-node external if any residual import remains in the graph;
# the platform strip step selects the binary needed by speaker diarization.
# SoT: companion/scripts/esbuild-bundle-args.json via run-esbuild-bundle.mjs
if [[ "${PLATFORM}" == macos-* ]]; then
  node scripts/run-esbuild-bundle.mjs "--packaged-${PLATFORM}-tray" 2>&1 | tail -3
else
  node scripts/run-esbuild-bundle.mjs 2>&1 | tail -3
fi

# --- Step 3: Stage files ---
echo "[4/9] Staging distribution files..."
cd "${ROOT_DIR}"
rm -rf "${STAGING}"
mkdir -p "${STAGING}"

# Main bundle
cp companion/dist/cmspark-agent.js "${STAGING}/"
case "${PLATFORM}" in
  macos-*) node companion/scripts/desktop-artifacts.mjs stage companion/dist/desktop-native "${STAGING}" darwin ;;
  windows-*) node companion/scripts/desktop-artifacts.mjs stage companion/dist/desktop-native "${STAGING}" win32 ;;
esac


# Qwen3-VL Python worker sidecar — MUST sit next to cmspark-agent.js so
# resolveQwenVlWorkerScript() finds Resources/qwen-vl-worker.py in the .app
# bundle. Weights download on demand to ~/.cmspark-agent/models/qwen3-vl-*.
if [ -f companion/dist/computer/qwen-vl-worker.py ]; then
  cp companion/dist/computer/qwen-vl-worker.py "${STAGING}/qwen-vl-worker.py"
elif [ -f companion/src/computer/qwen-vl-worker.py ]; then
  cp companion/src/computer/qwen-vl-worker.py "${STAGING}/qwen-vl-worker.py"
else
  echo "ERROR: qwen-vl-worker.py missing (need dist/computer or src/computer) — required by Work Center local extraction" >&2
  exit 1
fi
echo "  qwen-vl-worker.py (Work Center image extraction; models on-demand)"

# Native activity resources must survive flattened JS and Windows SEA packaging.
case "${PLATFORM}" in
  windows-*)
    node "${ROOT_DIR}/scripts/stage-activity-notifier.mjs" "${ROOT_DIR}/companion" "${STAGING}"
    ;;
  linux-*)
    test -f companion/dist/activity/linux-recorder.py || { echo "ERROR: linux-recorder.py missing; build the complete companion first" >&2; exit 1; }
    cp companion/dist/activity/linux-recorder.py "${STAGING}/linux-recorder.py"
    cp companion/src/mini/linux-mini-{orb,region}.py "${STAGING}/"
    ;;
esac

# WASM
cp companion/node_modules/sql.js/dist/sql-wasm.wasm "${STAGING}/"

# Builtin skills
cp -r companion/builtin-skills "${STAGING}/"

# Mission packs are refreshed from __dirname/builtin at daemon startup, including their skills.
cp -r companion/src/packs/builtin "${STAGING}/builtin"

# Optional legacy models.manifest.json (not required for Qwen3-VL weights).
if [ -f companion/models.manifest.json ]; then
  cp companion/models.manifest.json "${STAGING}/"
fi

# Shared assets, including offline speech resources.
if [ -d companion/assets ]; then
  if [[ "${PLATFORM}" == macos-* ]]; then
    # Only win-x64-vulkan installs this archive. Keep the shared manifests and notices.
    mkdir -p "${STAGING}/assets"
    (
      shopt -s dotglob nullglob
      for asset in companion/assets/*; do
        [[ "$asset" == companion/assets/whisper-vulkan-win-x64.zip ]] && continue
        cp -r "$asset" "${STAGING}/assets/"
      done
    )
  else
    cp -r companion/assets "${STAGING}/"
  fi
fi

node companion/scripts/stage-markdown-assets.mjs "${STAGING}/assets"
node companion/scripts/stage-meeting-aac.mjs "${STAGING}/assets/meeting-export"

# Chrome extension
cp -r chrome-extension/build/chrome-mv3-prod "${STAGING}/chrome-extension"

# External native dependencies — node-notifier, systray2, and onnxruntime-node
# (#260 diarize) have native binaries that can't be bundled, so we ship their
# full dependency tree (ORT cross-platform napi dirs get stripped in step [5/9])
mkdir -p "${STAGING}/node_modules"
node "${ROOT_DIR}/scripts/stage-office-runtime.mjs" --source "${ROOT_DIR}/companion" --destination "${STAGING}" --platform "${PLATFORM}"
cp companion/THIRD_PARTY_NOTICES "${STAGING}/"
mkdir -p "${STAGING}/licenses/opencc-js"
cp companion/node_modules/opencc-js/{LICENSE,THIRD_PARTY_LICENSES.md} "${STAGING}/licenses/opencc-js/"
for pkg in node-notifier systray2 onnxruntime-node; do
  if [ -d "companion/node_modules/${pkg}" ]; then
    cp -r "companion/node_modules/${pkg}" "${STAGING}/node_modules/"
  fi
done
# Official filesystem MCP is launched directly by the bundled Node without npx.
FILESYSTEM_MCP="companion/node_modules/@modelcontextprotocol/server-filesystem"
test -f "${FILESYSTEM_MCP}/dist/index.js" || {
  echo "ERROR: official filesystem MCP entry missing; package would fail with spawn npx ENOENT" >&2
  exit 1
}
node "${ROOT_DIR}/scripts/stage-filesystem-runtime.mjs" --source "${ROOT_DIR}/companion" --destination "${STAGING}"
# #725: no uncorrected Windows sidecar, even when npm lifecycle scripts were omitted.
case "${PLATFORM}" in
  windows-*) node "${ROOT_DIR}/scripts/patch-node-pty-worker.cjs" --windows-package ;;
esac
# #432: scoped prebuilds — copy the whole @lydell tree (node-pty + platform optional).
if [ -d "companion/node_modules/@lydell" ]; then
  cp -r "companion/node_modules/@lydell" "${STAGING}/node_modules/"
fi

# Copy transitive dependencies by walking the require graph
cd companion
node -e "
const fs = require('fs');
const path = require('path');
const nm = 'node_modules';
const dest = '${STAGING}/node_modules';
const visited = new Set();
function copyDeps(pkgName) {
  if (visited.has(pkgName)) return;
  visited.add(pkgName);
  try {
    const pkgJson = path.join(nm, pkgName, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    if (pkg.dependencies) {
      for (const dep of Object.keys(pkg.dependencies)) {
        const src = path.join(nm, dep);
        const dst = path.join(dest, dep);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          fs.cpSync(src, dst, {recursive: true});
        }
        copyDeps(dep);
      }
    }
  } catch {}
}
['node-notifier', 'systray2', 'onnxruntime-node', '@lydell/node-pty'].forEach(copyDeps);
console.log('Copied ' + visited.size + ' transitive deps');
" 2>&1
cd "${ROOT_DIR}"

# --- Step 4: Strip cross-platform binaries ---
echo "[5/9] Stripping non-target platform binaries..."

# #260: keep only the target os/arch napi binary under onnxruntime-node/bin/
# (npm package ships darwin/linux/win32 × x64/arm64 — hundreds of MB; one
# target dir is all loadOrtRuntime needs). Layout-agnostic: globs napi-*.
# Missing target → warn-only (speaker diarize degrades to
# diarize_runtime_unavailable; whisper STT etc. unaffected).
strip_ort_napi() {
  local os="$1" arch="$2"
  local ort="${STAGING}/node_modules/onnxruntime-node"
  [ -d "${ort}/bin" ] || return 0
  local kept=0 versioned soname
  shopt -s nullglob
  for napi in "${ort}/bin"/napi-*; do
    for osdir in "${napi}"/*/; do
      local osname
      osname="$(basename "${osdir}")"
      if [ "${osname}" != "${os}" ]; then
        rm -rf "${osdir}"
        continue
      fi
      for archdir in "${osdir}"*/; do
        if [ "$(basename "${archdir}")" != "${arch}" ]; then
          rm -rf "${archdir}"
        else
          kept=$((kept + 1))
          if [ "${os}" = darwin ]; then
            # The binding loads the major-version name. Keep the full-version
            # name as a relative alias only when both regular files match.
            soname="${archdir}libonnxruntime.1.dylib"
            if [ -f "${soname}" ] && [ ! -L "${soname}" ]; then
              for versioned in "${archdir}"libonnxruntime.1.*.dylib; do
                if [ -f "${versioned}" ] && [ ! -L "${versioned}" ] && cmp -s "${soname}" "${versioned}"; then
                  ln -sf libonnxruntime.1.dylib "${versioned}"
                fi
              done
            fi
          fi
        fi
      done
    done
  done
  shopt -u nullglob
  if [ "${kept}" = "0" ]; then
    echo "WARNING: no onnxruntime-node napi binary for ${os}/${arch} — speaker diarize will degrade (diarize_runtime_unavailable)" >&2
  else
    echo "  staged onnxruntime-node napi ${os}/${arch} (#260 speaker diarize)"
  fi
}

# Linux builds run the speaker-embedding model on CPU. The upstream npm package
# also ships CUDA/TensorRT provider libraries; those need NVIDIA system libs and
# are unusable in the self-contained DEB, so remove the optional GPU providers
# after the target NAPI directory is selected. CPU inference keeps the core
# libonnxruntime binary and binding.
strip_ort_optional_providers() {
  rm -f "${STAGING}/node_modules/onnxruntime-node/bin/napi-"*"/"*"/"*"/libonnxruntime_providers_cuda.so"
  rm -f "${STAGING}/node_modules/onnxruntime-node/bin/napi-"*"/"*"/"*"/libonnxruntime_providers_tensorrt.so"
}

case "${PLATFORM}" in
  macos-*)
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_windows_release.exe"
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_linux_release"
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_darwin_release"
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/snoreToast" 2>/dev/null || true
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/notifu" 2>/dev/null || true
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/mac.noindex" 2>/dev/null || true
    if [ "${PLATFORM}" = "macos-arm64" ]; then strip_ort_napi darwin arm64; else strip_ort_napi darwin x64; fi
    # Hard-gated above — copy is unconditional fail-closed.
    cp companion/dist/cmspark-host "${STAGING}/"
    mkdir -p "${STAGING}/host-scripts"
    cp companion/dist/host-scripts/*.scpt "${STAGING}/host-scripts/"
    if [ ! -f "${STAGING}/cmspark-host" ]; then
      echo "ERROR: failed to stage cmspark-host" >&2
      exit 1
    fi
    # shellcheck disable=SC2012
    if [ "$(ls -1 "${STAGING}/host-scripts/"*.scpt 2>/dev/null | wc -l | tr -d ' ')" = "0" ]; then
      echo "ERROR: failed to stage host-scripts/*.scpt" >&2
      exit 1
    fi
    cp companion/dist/cmspark-tray "${STAGING}/"
    # Stage the sealed macOS Whisper runtime.
    case "${PLATFORM}" in
      macos-arm64) _WHISPER_BIN="cmspark-whisper-darwin-arm64" ;;
      macos-x64)   _WHISPER_BIN="cmspark-whisper-darwin-x64" ;;
      *)           _WHISPER_BIN="" ;;
    esac
    if [ -n "${_WHISPER_BIN}" ]; then
      _WHISPER_ARCH="${_WHISPER_BIN#cmspark-whisper-}"
      _WHISPER_CURRENT="companion/dist/whisper-current-${_WHISPER_ARCH}"
      if [ -L "${_WHISPER_CURRENT}" ] || [ -e "${_WHISPER_CURRENT}" ]; then
        if ! _WHISPER_PIN="$(cd "${ROOT_DIR}/companion" && node scripts/run-esbuild-bundle.mjs "--verify-whisper-${PLATFORM}")"; then
          echo "ERROR: cannot verify the bundled whisper pin" >&2; exit 1
        fi
        if [[ ! "${_WHISPER_PIN}" =~ ^[0-9a-f]{64}$ ]]; then
          echo "ERROR: invalid verified whisper pin" >&2; exit 1
        fi
        mkdir -p "${STAGING}/bin" "${STAGING}/lib"
        node "${ROOT_DIR}/scripts/whisper-generation.mjs" stage "companion/dist/.whisper-generations" "${_WHISPER_CURRENT}" "${_WHISPER_ARCH}" "${STAGING}" "${_WHISPER_PIN}"
        # Inspect the transitive staged graph, not just the executable. A
        # bundled dylib can itself retain an absolute Homebrew dependency.
        node "${ROOT_DIR}/scripts/verify-macos-whisper-closure.mjs" "${STAGING}" "${_WHISPER_BIN}"
        # Fail-closed: staged binary must not retain absolute Homebrew load paths
        if command -v otool >/dev/null 2>&1; then
          if ! _otool_output=$(otool -L "${STAGING}/bin/${_WHISPER_BIN}"; _otool_rc=$?; printf '\034'; exit "${_otool_rc}"); then
            echo "ERROR: otool failed — cannot verify whisper install names" >&2
            exit 1
          fi
          _otool_output="${_otool_output%$'\034'}"
          if [ "${_otool_output%%$'\n'*}" != "${STAGING}/bin/${_WHISPER_BIN}:" ] || [[ "${_otool_output}" != *$'\n' || "${_otool_output}" == *$'\n\n' ]]; then
            echo "ERROR: invalid otool output — cannot verify whisper install names" >&2
            exit 1
          fi
          # Match the thin Mach-O dependency lines printed by Apple cctools.
          # Architecture headings or other unrecognized output fail closed.
          if ! printf '%s' "${_otool_output}" | LC_ALL=C awk '
            NR == 1 { next }
            !/^\t[^[:space:][:cntrl:]].* \(compatibility version [0-9]+\.[0-9]+\.[0-9]+, current version [0-9]+\.[0-9]+\.[0-9]+(, (weak|reexport|upward|lazy))?\)$/ { invalid = 1; next }
            { sub(/^\t/, ""); if ($0 ~ /[[:cntrl:]]/) invalid = 1 }
            END { if (NR < 2 || invalid) exit 1 }
          '; then
            echo "ERROR: invalid otool dependency lines — cannot verify whisper install names" >&2
            exit 1
          fi
          if printf '%s' "${_otool_output}" | grep -E '/opt/homebrew|/usr/local/opt|Cellar' >/dev/null; then
            echo "ERROR: ${_WHISPER_BIN} still links absolute Homebrew paths — rewrite install names before packaging" >&2
            printf '%s\n' "${_otool_output}" >&2
            exit 1
          else
            _grep_status=$?
            if [ "${_grep_status}" -ne 1 ]; then
              echo "ERROR: failed to inspect whisper install names" >&2
              exit 1
            fi
          fi
        else
          echo "ERROR: otool not found — cannot verify whisper install names on darwin package" >&2
          exit 1
        fi
      else
        if [ -e "companion/dist/bin/${_WHISPER_BIN}" ] || [ -L "companion/dist/bin/${_WHISPER_BIN}" ]; then
          echo "ERROR: legacy unsealed whisper binary cannot be packaged; rebuild it first" >&2; exit 1
        fi
        echo "ERROR: missing sealed whisper generation" >&2; exit 1
      fi
    fi
    ;;
  windows-*)
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_darwin_release"
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_linux_release"
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/mac.noindex" 2>/dev/null || true
    if [ "${PLATFORM}" = "windows-arm64" ]; then strip_ort_napi win32 arm64; else strip_ort_napi win32 x64; fi
    # ARM64: systray2 has no win32-arm64 binary; tray-adapter will fallback to readline
    if [ "${PLATFORM}" = "windows-arm64" ]; then
      echo "  NOTE: Windows ARM64 has no systray2 binary — will use readline fallback"
    fi
    # Windows host-use PowerShell scripts — resolveWinScript candidate 0 looks in
    # <exe-dir>/host-scripts-win/. Empty staging is a hard fail (P0-D).
    WIN_SCRIPTS_SRC="${ROOT_DIR}/companion/src/host-use/win/scripts"
    if [ ! -d "${WIN_SCRIPTS_SRC}" ]; then
      echo "ERROR: ${WIN_SCRIPTS_SRC} missing — host_read/host_write will ENOENT in the package" >&2
      exit 1
    fi
    mkdir -p "${STAGING}/host-scripts-win"
    # TypeScript build does not refresh PS1 assets: an old nonempty dist is not authoritative.
    cp "${WIN_SCRIPTS_SRC}/"*.ps1 "${STAGING}/host-scripts-win/"
    # shellcheck disable=SC2012
    win_ps1_count="$(ls -1 "${STAGING}/host-scripts-win/"*.ps1 2>/dev/null | wc -l | tr -d ' ')"
    if [ "${win_ps1_count}" = "0" ]; then
      echo "ERROR: host-scripts-win/*.ps1 empty after staging — refusing to ship" >&2
      exit 1
    fi
    echo "  host-scripts-win/: ${win_ps1_count} ps1 scripts"
    node "${ROOT_DIR}/scripts/verify-windows-host-scripts.mjs" "${WIN_SCRIPTS_SRC}" "${STAGING}/host-scripts-win"
    node "${ROOT_DIR}/companion/scripts/build-computer-uia-no-focus.mjs" --stage "${STAGING}/host-scripts-win"
    # No ORT/tinyclick hard-gate — Qwen3-VL worker staged above for all platforms.
    whisper_arch="win-${PLATFORM#windows-}"
    # Keep the existing Windows x64 cache, isolate the ARM64 DLLs.
    whisper_cache="${CACHE_DIR}/whisper-${whisper_arch}"
    if [ "${whisper_arch}" = "win-x64" ]; then whisper_cache="companion/dist/bin"; fi
    node companion/scripts/fetch-whisper-binary.mjs --arch "${whisper_arch}" --dest "${whisper_cache}" --stage "${STAGING}/bin"
    node companion/scripts/stage-windows-whisper-crt.mjs "${PLATFORM#windows-}" "${STAGING}/bin"
    ;;
  linux-*)
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_darwin_release"
    if [ "${PLATFORM}" = "linux-arm64" ]; then
      bash "${ROOT_DIR}/scripts/build-linux-arm64-tray.sh"
      cp "${ROOT_DIR}/companion/dist/linux-arm64-tray/tray_linux_release" "${STAGING}/node_modules/systray2/traybin/tray_linux_release"
      mkdir -p "${STAGING}/licenses/linux-arm64-tray"
      cp "${ROOT_DIR}/companion/dist/linux-arm64-tray/"{LICENSE,SOURCE.txt} "${STAGING}/licenses/linux-arm64-tray/"
    fi
    rm -f "${STAGING}/node_modules/systray2/traybin/tray_windows_release.exe"
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/mac.noindex" 2>/dev/null || true
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/snoreToast" 2>/dev/null || true
    rm -rf "${STAGING}/node_modules/node-notifier/vendor/notifu" 2>/dev/null || true
    test -f "${STAGING}/node_modules/systray2/traybin/tray_linux_release" || {
      echo "ERROR: systray2 Linux tray binary missing; package would lack tray support" >&2
      exit 1
    }
    chmod 0755 "${STAGING}/node_modules/systray2/traybin/tray_linux_release"
    if [ "${PLATFORM}" = "linux-arm64" ]; then strip_ort_napi linux arm64; else strip_ort_napi linux x64; fi
    strip_ort_optional_providers
    node companion/scripts/fetch-whisper-binary.mjs --arch "${PLATFORM}" --dest "${CACHE_DIR}/whisper-${PLATFORM}" --stage "${STAGING}/bin"
    ;;
esac

# --- Step 5: Download Node.js runtime ---
echo "[6/9] Downloading Node.js ${NODE_VERSION} for ${PLATFORM}..."
case "${PLATFORM}" in
  macos-arm64) NODE_ARCH="darwin-arm64" ;;
  macos-x64)   NODE_ARCH="darwin-x64" ;;
  windows-x64) NODE_ARCH="win-x64" ;;
  windows-arm64) NODE_ARCH="win-arm64" ;;
  linux-x64)   NODE_ARCH="linux-x64" ;;
  linux-arm64) NODE_ARCH="linux-arm64" ;;
  *) echo "ERROR: Unsupported platform: ${PLATFORM}"; exit 1 ;;
esac

CACHE_TAR="${CACHE_DIR}/node-${NODE_VERSION}-${NODE_ARCH}.tar.gz"
mkdir -p "${CACHE_DIR}"

# H8 (audit 2026-07-09): verify the Node archive's sha256 against nodejs.org's
# SHASUMS256.txt before extracting it into the build. Without this, a poisoned
# NODE_MIRROR (env-overridable) or a MITM on the download could substitute a
# trojaned node binary that exfiltrates config.json on first run. Fetched fresh
# each build (small file) so a mirror switch is never served from stale cache.
#
# TRUST ANCHOR: the manifest is fetched from the CANONICAL nodejs.org, NOT from
# NODE_MIRROR. This is the whole point of the check — fetching the manifest
# from the same env-overridable mirror as the archive would let a poisoned
# mirror serve a matching manifest for its own trojaned archive. NODE_SHASUMS_MIRROR
# defaults to nodejs.org and is separately overridable ONLY for a fully-offline,
# operator-trusted mirror.
NODE_SHASUMS_MIRROR="${NODE_SHASUMS_MIRROR:-https://nodejs.org/dist}"
NODE_SHASUMS="${CACHE_DIR}/SHASUMS256-${NODE_VERSION}.txt"
echo "  Fetching SHASUMS256.txt for Node ${NODE_VERSION} from ${NODE_SHASUMS_MIRROR}..."
curl -fSL --retry 3 "${NODE_SHASUMS_MIRROR}/${NODE_VERSION}/SHASUMS256.txt" -o "${NODE_SHASUMS}"

if [[ "${PLATFORM}" == windows-* ]]; then
  CACHE_ZIP="${CACHE_DIR}/node-${NODE_VERSION}-${NODE_ARCH}.zip"
  if [ ! -f "${CACHE_ZIP}" ]; then
    echo "  Downloading..."
    curl -fSL --retry 3 "${NODE_MIRROR}/${NODE_VERSION}/node-v${NODE_VERSION#v}-${NODE_ARCH}.zip" -o "${CACHE_ZIP}"
  fi
  bash "${ROOT_DIR}/scripts/verify-node.sh" "${CACHE_ZIP}" "${NODE_SHASUMS}" "Node ${NODE_VERSION} ${NODE_ARCH} (.zip)"
  extract_node_zip() {
    local sevenz="$1"
    # Git Bash on windows-latest does not reliably ship Info-ZIP unzip, but
    # 7-Zip is always preinstalled. Extract to a temp dir then move node.exe
    # flat into staging (matches `unzip -jo` junk-paths behavior).
    tmp_extract="$(to_mixed "$(mktemp -d)")"
    "${sevenz}" x "${CACHE_ZIP}" -o"${tmp_extract}" -bd -y >/dev/null
    mv "${tmp_extract}"/node-*/node.exe "${STAGING}/node.exe"
    rm -rf "${tmp_extract}"
  }
  if command -v unzip >/dev/null 2>&1; then
    ( cd "${STAGING}" && unzip -jo "${CACHE_ZIP}" "*/node.exe" )
  elif command -v 7z >/dev/null 2>&1; then
    extract_node_zip 7z
  else
    SEVENZ="$(find_windows_pe "${SEVENZ_CANDIDATES[@]}")" || true
    if [ -n "${SEVENZ}" ]; then
      extract_node_zip "${SEVENZ}"
    else
      echo "ERROR: neither unzip nor 7z available to extract Node runtime" >&2
      exit 1
    fi
  fi
  echo "  node.exe: $(du -h "${STAGING}/node.exe" | cut -f1)"
else
  # Download official Node.js binary for consistent universal/fat builds
  NEED_DOWNLOAD=true
  if [ "${NEED_DOWNLOAD}" = "true" ]; then
    if [ ! -f "${CACHE_TAR}" ]; then
      echo "  Downloading..."
      curl -fSL --retry 3 "${NODE_MIRROR}/${NODE_VERSION}/node-${NODE_VERSION}-${NODE_ARCH}.tar.gz" -o "${CACHE_TAR}"
    fi
    bash "${ROOT_DIR}/scripts/verify-node.sh" "${CACHE_TAR}" "${NODE_SHASUMS}" "Node ${NODE_VERSION} ${NODE_ARCH} (.tar.gz)"
    tar xzf "${CACHE_TAR}" -C "${STAGING}" --include="*/bin/node" --strip-components=2 2>/dev/null || \
    tar xzf "${CACHE_TAR}" -C "${STAGING}" --wildcards "*/bin/node" --strip-components=2 2>/dev/null || {
      cd "${STAGING}"
      tar xzf "${CACHE_TAR}"
      mv "node-${NODE_VERSION}-${NODE_ARCH}/bin/node" . 2>/dev/null || true
      rm -rf "node-${NODE_VERSION}-${NODE_ARCH}" 2>/dev/null || true
      cd "${ROOT_DIR}"
    }
    if [ -f "${STAGING}/bin/node" ]; then mv "${STAGING}/bin/node" "${STAGING}/node"; rmdir "${STAGING}/bin" 2>/dev/null || true; fi
    chmod +x "${STAGING}/node"
  fi
  echo "  node: $(du -h "${STAGING}/node" | cut -f1)"
fi

# --- Step 6: Platform-specific launch scripts ---
if [[ "${PLATFORM}" == linux-* ]]; then
  node "${ROOT_DIR}/scripts/verify-linux-tray.mjs" "${STAGING}" "${PLATFORM}"
fi
echo "[7/9] Adding launch scripts..."
if [[ "${PLATFORM}" == windows* ]]; then
  if [ ! -f companion/launch-hidden.vbs ]; then
    echo "ERROR: companion/launch-hidden.vbs missing — Windows package refuses to ship without hidden launcher" >&2
    exit 1
  fi
  cp companion/launch-hidden.vbs "${STAGING}/"
  cp companion/install.bat "${STAGING}/" 2>/dev/null || true
  cp companion/launch.bat "${STAGING}/" 2>/dev/null || true
  cp companion/uninstall.bat "${STAGING}/" 2>/dev/null || true
  cp companion/stop-installed-agent.ps1 "${STAGING}/"
  cp scripts/install-daemon.ps1 "${STAGING}/" 2>/dev/null || true
else
  cp scripts/launch-companion.sh "${STAGING}/launch-companion.sh"
  chmod +x "${STAGING}/launch-companion.sh"
  ln -sf launch-companion.sh "${STAGING}/cmspark-agent"
fi

cp companion/README.txt "${STAGING}/" 2>/dev/null || true

# --- Step 7: Package size summary ---
echo "[8/9] Package summary:"
echo "  $(du -sh "${STAGING}" | cut -f1) total"

# The bundle producer checked this exact pair. Staging must not change either
# member before it is archived; the runtime pin remains embedded in the bundle.
if [[ "${PLATFORM}" == macos-* ]]; then
  cmp -s "${ROOT_DIR}/companion/dist/cmspark-agent.js" "${STAGING}/cmspark-agent.js" || { echo "ERROR: staged agent differs from checked bundle" >&2; exit 1; }
  cmp -s "${ROOT_DIR}/companion/dist/cmspark-tray" "${STAGING}/cmspark-tray" || { echo "ERROR: staged tray differs from checked binary" >&2; exit 1; }
  bash "${ROOT_DIR}/scripts/verify-macos-architecture.sh" "${STAGING}" "${PLATFORM}"
fi

# Consume the verified stage directly. Do not leave a second ZIP alongside the app.
if [[ "$COMPACT_APP" == 1 ]]; then
  CMSPARK_MACOS_PLATFORM="${PLATFORM}" bash "${ROOT_DIR}/scripts/create-dmg.sh" --compact
  exit 0
fi

# --- Step 8: Zip ---
echo "[9/9] Compressing..."
cd "${ROOT_DIR}/dist-package"
rm -f "${ZIP_NAME}"
if [[ "${PLATFORM}" == macos-* ]]; then
  # Store symlinks as links so the portable archive keeps the ORT savings.
  /usr/bin/zip -y -rq "${ZIP_NAME}" "cmspark-${PLATFORM}"
elif command -v zip >/dev/null 2>&1; then
  zip -rq "${ZIP_NAME}" "cmspark-${PLATFORM}"
elif command -v 7z >/dev/null 2>&1; then
  # Git Bash on windows-latest does not reliably ship Info-ZIP zip; 7-Zip is
  # always preinstalled. -tzip produces a standard zip; -bd disables the
  # progress bar (CI logs). Output layout matches `zip -rq dir`.
  7z a -tzip -bd "${ZIP_NAME}" "cmspark-${PLATFORM}" >/dev/null
else
  # Local Windows dev boxes: 7-Zip is typically installed but not on PATH.
  # PATH zip / PATH 7z already tried above. Probe standard install dirs.
  SEVENZ="$(find_windows_pe "${SEVENZ_CANDIDATES[@]}")" || true
  if [ -n "${SEVENZ}" ]; then
    "${SEVENZ}" a -tzip -bd "${ZIP_NAME}" "cmspark-${PLATFORM}" >/dev/null
  else
    echo "ERROR: neither zip nor 7z available to create artifact" >&2
    exit 1
  fi
fi
echo "  $(du -sh "${ZIP_NAME}" | cut -f1) compressed"

if [[ "${PLATFORM}" == windows* ]]; then
  echo ""
  echo "[nsis] Building official CMspark-Setup-v${VERSION}.exe from staging..."
  CMSPARK_PLATFORM="${PLATFORM}" bash "${ROOT_DIR}/scripts/build-windows-installer.sh"
fi

echo ""
echo "=== Done: dist-package/${ZIP_NAME} ==="
