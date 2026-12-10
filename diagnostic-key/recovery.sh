#!/bin/bash
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd -P)
repo=$1
root="$2/recovery"
out="$2/out/recovery"
test "$(git -C "$repo" rev-parse HEAD)" = 5f042243dde73719cf24f9061a67f7a6e6c2d684
mkdir -p "$root"/{bin,testsrc/head} "$out"
ln -s "$repo" "$root/head"
cp "$kit"/recovery/{runner.cjs,Review.swift,compile.sh} "$root/testsrc/"
shasum -a 256 "$root"/testsrc/{runner.cjs,Review.swift,compile.sh}
bash "$root/testsrc/compile.sh" head
rc=0
for phase in first-load healthy-and-rotation; do
  scenario=$phase
  if test "$phase" = healthy-and-rotation; then scenario=""; fi
  profile="$root/$phase"
  mkdir -p "$profile"/{home,data,cache,config,tmp}
  (cd "$root/head/companion" && env HOME="$profile/home" CFFIXED_USER_HOME="$profile/home" CMSPARK_DATA_DIR="$profile/data" XDG_DATA_HOME="$profile/data" XDG_CACHE_HOME="$profile/cache" XDG_CONFIG_HOME="$profile/config" TMPDIR="$profile/tmp" REVIEW_ROTATED="$profile/rotated" REVIEW_SCENARIO="$scenario" REVIEW_KIND=head node --import tsx "$root/testsrc/runner.cjs") 2>&1 | tee "$out/$phase.log" || rc=1
done
exit "$rc"
