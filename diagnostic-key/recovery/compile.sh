#!/bin/bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
for kind do
  src="$root/$kind/companion/src/tray"
  sed '/^@main$/d' "$src/Tray.swift" > "$root/testsrc/$kind/Tray.swift"
  swiftc "$root/testsrc/$kind/Tray.swift" "$src"/{MiniActionFan,MiniMeetingVideo,SummonerOverlay}.swift "$root/testsrc/Review.swift" -o "$root/bin/$kind" -framework AppKit -framework WebKit -framework Carbon -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$root/head/companion/tests/fixtures/mini-quick-chat-native-Info.plist" > "$root/compile-$kind.log" 2>&1 || { tail -45 "$root/compile-$kind.log"; exit 1; }
done
