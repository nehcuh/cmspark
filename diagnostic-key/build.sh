#!/bin/bash
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$1" && pwd -P)
root=$2
pin=e09243e2f8130d890016af91b96d50e487f59b6b
test "$(git -C "$repo" rev-parse HEAD)" = "$pin"
test "$(git -C "$repo" rev-parse 'HEAD^{tree}')" = 7df68847e02192715553c3ff4148b0ba7384179d
app="$root/ReviewKey1075.app"
mkdir -p "$app/Contents/MacOS"
cp "$kit/Info.plist" "$app/Contents/Info.plist"
src="$repo/companion/src/tray"
for file in src/tray/{Tray,MiniActionFan,MiniMeetingVideo,SummonerOverlay}.swift src/tray/swift-tray-bridge.ts src/mini/{actions,desktop-mini}.ts src/menu-bar-agent.ts src/summoner-web.ts tests/fixtures/mini-detach-driver.swift; do
  oid=$(git -C "$repo" rev-parse "$pin:companion/$file")
  test "$(git hash-object "$repo/companion/$file")" = "$oid"
  echo "$oid  companion/$file"
done
test "$(grep -c '^@main$' "$src/Tray.swift")" = 1
sed '/^@main$/s/^@main$/\/\/ @main supplied by the isolated test driver/' "$src/Tray.swift" > "$root/Tray.swift"
# Keep precisely the gesture from the earlier independent six-instance run.
gestureSource="$kit/../companion/tests/fixtures/mini-detach-driver.swift"
test "$(git hash-object "$gestureSource")" = 2e8dd466f2f9a69685ee6ad3c080e14ed1e2495b
echo "control gesture 2e8dd466f2f9a69685ee6ad3c080e14ed1e2495b"
awk '/^    func mouse\(_ type: NSEvent.EventType\)/ {copy=1} /^    guard let finder =/ {copy=0} copy {print}' "$gestureSource" |
  sed -e 's/Refusal(description: /Failure(/g' -e 's/try await until(/try await wait(/g' > "$root/gesture.swift"
grep -q 'func press(hold:' "$root/gesture.swift"
awk -v gesture="$root/gesture.swift" '/\/\/ INSERT_PRODUCT_PRESS/ { while ((getline line < gesture) > 0) print line; close(gesture); next } {print}' "$kit/Review.swift.in" > "$root/Review.swift"
swiftc -g -Onone -profile-generate -profile-coverage-mapping "$root/Tray.swift" "$src"/{MiniActionFan,MiniMeetingVideo,SummonerOverlay}.swift "$root/Review.swift" -o "$app/Contents/MacOS/ReviewKey1075" -framework AppKit -framework WebKit -framework Carbon -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify "$app"
shasum -a 256 "$app/Contents/MacOS/ReviewKey1075" "$root/Review.swift" "$root/Tray.swift"
