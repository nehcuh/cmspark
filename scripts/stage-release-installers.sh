#!/usr/bin/env bash
# Stage only the installers absent from the independently built release set.
set -euo pipefail
export LC_ALL=C
shopt -s dotglob nullglob
fail() { echo "Installer release rejected: $*" >&2; exit 1; }

[[ $# == 2 && "$1" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$2" =~ ^[0-9a-fA-F]{40}$ ]] || fail "invalid tag or FFmpeg revision"
tag=$1
version=${tag#v}
[[ -d artifacts && ! -L artifacts ]] || fail "missing artifact root"
roots=(artifacts/cmspark-installers-* artifacts/cmspark-chrome-extension*)
[[ ${#roots[@]} == 7 ]] || fail "unexpected installer artifact set"

digest() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

require_files() {
  local dir=$1 file
  shift
  [[ -d "$dir" && ! -L "$dir" ]] || fail "missing $dir"
  local files=("$dir"/*)
  [[ ${#files[@]} == $# ]] || fail "unexpected files in $dir"
  for file in "${files[@]}"; do
    [[ -f "$file" && -s "$file" && ! -L "$file" ]] || fail "invalid $file"
  done
  [[ $(printf '%s\n' "${files[@]##*/}" | sort) == "$(printf '%s\n' "$@" | sort)" ]] || fail "wrong names in $dir"
}

setup="CMspark-Setup-$tag-windows-x64.exe"
base=("cmspark-$tag-"{linux-x64,macos-arm64,windows-x64}.zip
      "CMspark-Native-$tag-"{arm64,linux-x64,windows-x64}.zip "$setup" "ffmpeg-$2.tar.gz")
require_files dist-release "${base[@]}" SHA256SUMS SHA256SUMS.txt
scratch=$(mktemp -d .stage-release.XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT
(cd dist-release && digest "${base[@]}") | sort > "$scratch/base"
sort dist-release/SHA256SUMS | cmp -s - "$scratch/base" || fail "SHA256SUMS mismatch"
sed '/^#/d; /^$/d' dist-release/SHA256SUMS.txt | sort | cmp -s - "$scratch/base" || fail "SHA256SUMS.txt mismatch"

# The three original ZIPs and x64 Setup can differ across builds. Keep the
# bytes verified above and never replace them with the matrix copies.
sources=()
collect() {
  local platform=$1 dir="artifacts/cmspark-installers-$1" zip="cmspark-$tag-$1.zip" name
  shift
  require_files "$dir" "$zip" "$@"
  case "$platform" in
    macos-x64|linux-arm64|windows-arm64) sources+=("$dir/$zip") ;;
  esac
  for name in "$@"; do
    if [[ "$name" != "$setup" ]]; then sources+=("$dir/$name"); fi
  done
}
collect macos-arm64 "CMspark-$tag-macOS-arm64.dmg"
collect macos-x64 "CMspark-$tag-macOS-x64.dmg"
collect linux-x64 "cmspark_${version}-1_amd64.deb" "cmspark-$version-1.x86_64.rpm"
collect linux-arm64 "cmspark_${version}-1_arm64.deb" "cmspark-$version-1.aarch64.rpm"
collect windows-x64 "$setup"
collect windows-arm64 "CMspark-Setup-$tag-windows-arm64.exe"

chrome=artifacts/cmspark-chrome-extension
extension="CMspark-Chrome-Extension-$tag.zip"
require_files "$chrome" "$extension" "$extension.sha256" README.txt
(cd "$chrome" && digest "$extension" | cmp -s - "$extension.sha256") || fail "extension digest mismatch"
unzip -tqq "$chrome/$extension" || fail "invalid extension ZIP"
unzip -Z1 "$chrome/$extension" | awk '
  /^\/|(^|\/)\.\.(\/|$)|\\/ || seen[$0]++ { bad=1 }
  END { exit (bad || seen["manifest.json"] != 1) }
' || fail "invalid extension entries"
unzip -p "$chrome/$extension" manifest.json | jq -e -s --arg version "$version" '
  length == 1 and (.[0] | type == "object" and .name == "CMspark Browser Agent"
    and .manifest_version == 3 and .version == $version)
' >/dev/null || fail "wrong extension identity"
sources+=("$chrome/$extension" "$chrome/$extension.sha256")
[[ ${#sources[@]} == 12 ]] || fail "incomplete installer set"

set -C
for file in "${sources[@]}"; do
  cat "$file" > "dist-release/${file##*/}"
done
# Keep partial output outside the publication directory until hashing succeeds.
(cd dist-release && digest *) | sort -k2 > "$scratch/total"
[[ $(wc -l < "$scratch/total") -eq 22 ]] || fail "incomplete installer checksums"
ln "$scratch/total" dist-release/SHA256SUMS-INSTALLERS.txt
