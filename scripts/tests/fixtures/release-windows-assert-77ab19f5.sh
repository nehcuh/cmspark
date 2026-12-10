set -euo pipefail
ZIP="$(ls dist-package/cmspark-*-windows-x64.zip | head -1)"
echo "Checking ${ZIP}..."
# 7z or unzip — windows-latest may lack unzip; package.sh already
# produced the zip with 7z. Prefer unzip, fall back to 7z l.
list_zip() {
  if command -v unzip >/dev/null 2>&1; then unzip -l "$1"
  else 7z l "$1"
  fi
}
list_zip "${ZIP}" | grep -E 'host-scripts-win/.*\.ps1'
list_zip "${ZIP}" | grep -E 'qwen-vl-worker\.py'
echo "windows-x64 zip content assert OK"
