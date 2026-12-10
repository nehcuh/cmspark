#!/bin/bash
set -euo pipefail
root=$1
out=$2
binary="$root/ReviewKey1075.app/Contents/MacOS/ReviewKey1075"
expected=0
bad=0
for phase in control original detached; do
  if ! test -f "$out/$phase.profraw"; then echo "$phase not reached"; bad=1; continue; fi
  xcrun llvm-profdata merge -sparse "$out/$phase.profraw" -o "$root/$phase.profdata"
  xcrun llvm-cov show -use-color=false -instr-profile="$root/$phase.profdata" "$binary" "$root/Tray.swift" > "$root/$phase.cov"
  row=$(grep -F 'case "w": performClose(nil); return true' "$root/$phase.cov")
  count=$(echo "$row" | awk -F'|' '{gsub(/ /,"",$2); print $2}')
  echo "$phase coverage $row"
  grep -F 'override func performKeyEquivalent(with event:' "$root/$phase.cov" | head -5
  grep -F 'requestClose(sender)' "$root/$phase.cov"
  if ! test "$count" = "$expected"; then bad=1; fi
  expected=$((expected + 1))
done
exit "$bad"
