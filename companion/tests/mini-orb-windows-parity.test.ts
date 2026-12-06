import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"

const swift = readFileSync(path.resolve("src/tray/MiniActionFan.swift"), "utf8")
const source = readFileSync(path.resolve("src/host-use/win/scripts/mini-orb.ps1"), "utf8")

function block(start: string, end: string): string {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `missing C# block ${start} … ${end}`)
  return source.slice(from, to)
}

test("#934 Windows idle orb and brand mark use the exact macOS DIP geometry", () => {
  const orb = block("void MakeOrb()", "void MakeAction(int i)")
  const brand = block("static Viewbox BrandMark()", "void MakeOrb()")
  const layout = block("void LayoutHost()", "void SetCenter(string k")

  assert.match(source, /const double OrbSize = 46, Radius = OrbSize \/ 2;/)
  assert.match(source, /const double MenuWidth = 332, MenuHeight = 253, MenuMargin = 24;/)
  assert.match(source, /Width = Height = Radius \* 2;/)
  assert.match(orb, /orb\.Width = orb\.Height = OrbSize;\s*orb\.Template = Pill\(new CornerRadius\(16, 22, 17, 22\)\);/)
  assert.match(orb, /orb\.Background = Accent;/)
  assert.match(orb, /orb\.Content = BrandMark\(\);/)
  assert.equal(layout.match(/: 2 \* Radius/g)?.length, 2, "idle host width and height must both be 46 DIP")

  assert.match(brand, /new Canvas \{ Width = 24, Height = 24 \}/)
  assert.match(brand, /BrandMark\(\) \{ return BrandMark\(OnAccent\); \}/)
  assert.match(brand, /new Point\(5, 5\), new Point\(5, 19\), new Point\(20, 12\)/)
  assert.match(brand, /X2 = 12, Y2 = 12,[\s\S]*?StrokeThickness = 2\.3,/)
  assert.match(brand, /Oval\(4\.6, 4\.6, tint\), point\.X - 2\.3, point\.Y - 2\.3/)
  assert.match(brand, /new Point\(12, 7\.5\), new Point\(16\.5, 12\),\s*new Point\(12, 16\.5\), new Point\(7\.5, 12\)/)
  assert.match(brand, /new Viewbox \{ Width = 26, Height = 26, Child = face,\s*Stretch = Stretch\.Uniform, IsHitTestVisible = false \}/)
  assert.doesNotMatch(source, /(?:scene|orb)\.(?:LayoutTransform|RenderTransform)/, "do not scale the whole host or orb")
})

test("#934 Windows action chips, labels and colors match MiniActionFan exactly", () => {
  const action = block("void MakeAction(int i)", "static void Accessible")
  const highlight = block("void Highlight(string k)", "void OpenMenu(bool focus)")

  assert.match(action, /Width = widths\[i\],\s*Height = 35,/)
  assert.match(action, /caption\.FontSize = 13;/)
  assert.match(action, /Geometry\.Parse\(glyphs\[i\]\)/)
  assert.match(source, /Theme\("#4C3AC0", SystemColors\.HighlightBrush\)/)
  assert.match(highlight, /new Thickness\(active \? 2 : 1\)/)
  assert.match(highlight, /slices\[item\]\.Fill = Brushes\.Transparent;/)
  assert.match(swift, /srgbRed: 76\/255, green: 58\/255, blue: 192\/255/)
})

test("#934 Windows fan offsets, clamping and sector angles match MiniActionFan exactly", () => {
  const layout = block("void LayoutHost()", "static Point Polar")
  const setCenter = block("void SetCenter(string k", "static Point Polar")
  const slice = block("static StreamGeometry Slice", "void Highlight(string k)")
  const centers = [...layout.matchAll(/SetCenter\("(\w+)", (\d+), (\d+), sx, sy\);/g)]
    .map(match => [match[1], Number(match[2]), Number(match[3])] as const)

  assert.deepEqual(centers, [
    ["chat", 113, 7],
    ["shot", 108, 64],
    ["search", 72, 125],
    ["translate", 58, 164],
    ["meeting", 44, 203],
    ["todo", 244, 203],
    ["ask", 244, 164],
    ["translate_image", 244, 125],
    ["ocr", 244, 86],
    ["capture", 244, 47],
    ["delay", 244, 8],
  ])
  // At each screen corner both translation chips must remain individually clickable.
  const chipWidths: Record<string, number> = { chat: 105, shot: 99, search: 113, meeting: 116 }
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const rects = centers.map(([key, x, y]) => {
      const width = chipWidths[key] ?? 108
      return { key, width, x: clamp((sx > 0 ? 23 : 309) + sx * x, width / 2 + 2, 332 - width / 2 - 2),
        y: clamp((sy > 0 ? 23 : 230) + sy * y, 19.5, 233.5) }
    })
    for (const item of rects.filter(row => row.key === "translate" || row.key === "translate_image")) {
      for (const other of rects.filter(row => row !== item)) {
        assert.ok(Math.abs(item.x - other.x) >= (item.width + other.width) / 2 || Math.abs(item.y - other.y) >= 35,
          `${item.key} and ${other.key} overlap in quadrant ${sx},${sy}`)
      }
    }
  }
  for (const [, x, y] of centers) assert.ok(swift.includes(`point(${x}, ${y}`), `Swift fan missing ${x}, ${y}`)
  assert.match(layout, /Math\.Min\(MenuWidth, availableW\)/)
  assert.match(layout, /Math\.Min\(MenuHeight, availableH\)/)
  assert.match(layout, /double anchorMargin = \(menu \? MenuMargin : Radius\) \* scale;/)
  assert.match(setCenter, /Limit\(orbCenter\.X \+ x \* sx, halfWidth, Width - halfWidth\)/)
  assert.match(setCenter, /Limit\(orbCenter\.Y \+ y \* sy, halfHeight, Height - halfHeight\)/)
  assert.match(layout, /Slice\(root \? orbCenter : centers\["shot"\], c, root \? 26 : 35,\s*\(root \? 9 : 10\) \* Math\.PI \/ 180\)/)
  assert.match(slice, /outer = Dist\(origin, center\) \+ 12;/)
  assert.doesNotMatch(layout, /\bfx\b|\bfy\b/, "fan coordinates must not be compressed by a separate scale factor")
})

test("#934 Windows gesture, transparency and physical-DPI paths remain intact", () => {
  assert.match(source, /hold\.Interval = TimeSpan\.FromMilliseconds\(450\);/)
  assert.match(source, /orb\.PreviewMouseLeftButtonDown \+= BeginGesture;/)
  assert.match(source, /orb\.MouseRightButtonUp \+= delegate/)
  assert.match(source, /PreviewMouseMove \+= OnMove;/)
  assert.match(source, /Math\.Max\(Math\.Abs\(dx\), Math\.Abs\(dy\)\) < 6 \* scale/)
  assert.match(block("void OnRelease(", "void OnKey("), /MoveAnchor\(AtScreen\(e, LeftUpMessage\)\);\s*bool drag = moving;\s*ResetGesture\(\);\s*if \(drag\) SavePosition\(\);/)
  assert.match(source, /SetThreadDpiAwarenessContext\(new IntPtr\(-4\)\)/)
  assert.match(source, /GetDpiForMonitor\(m, 0, out dx, out dy\).*dx \/ 96\.0/)
  assert.match(source, /SetWindowPos\(handle, IntPtr\.Zero, left, top, hostW, hostH, 0x0014\)/)
  assert.match(source, /AllowsTransparency = true;/)
  assert.match(source, /Background = null;/)
})
