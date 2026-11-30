import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"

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
  assert.match(orb, /orb\.Width = orb\.Height = OrbSize;\s*orb\.Template = Pill\(OrbSize \/ 2\);/)
  assert.match(orb, /orb\.Background = Ink\("#171F29"\);/)
  assert.match(orb, /orb\.Content = BrandMark\(\);/)
  assert.equal(layout.match(/: 2 \* Radius/g)?.length, 2, "idle host width and height must both be 46 DIP")

  assert.match(brand, /new Canvas \{ Width = 24, Height = 24 \}/)
  assert.match(brand, /Brush tint = Ink\("#4DE0AB"\);/)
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

  assert.match(action, /new Button \{ Width = 72,\s*Height = 28,\s*Template = Pill\(9\),/)
  assert.match(action, /caption\.FontSize = 12;\s*caption\.FontWeight = FontWeights\.SemiBold;/)
  assert.match(action, /b\.Content = caption;/)
  assert.doesNotMatch(action, /StackPanel|Glyphs|Segoe MDL2 Assets|Margin = new Thickness\(0, 0, 4, 0\)/)
  assert.equal(source.match(/"识别文字"/g)?.length, 2, "visible and accessible OCR labels should use the macOS copy")
  assert.doesNotMatch(source, /"OCR 识别"|"截图 OCR"/)

  assert.match(highlight, /Background = on \? mint : graphite;/)
  assert.match(highlight, /Foreground = on \? graphite : Brushes\.White;/)
  assert.match(highlight, /BorderBrush = Ink\("#59FFFFFF"\);/)
  assert.match(highlight, /Fill = on \? Ink\("#DB85EDBF"\) : Ink\("#E31A2429"\);/)
  assert.match(highlight, /Stroke = Ink\("#33FFFFFF"\);/)
  assert.match(source, /graphite = Ink\("#FA1A2429"\),\s*mint = Ink\("#85EDBF"\)/)
})

test("#934 Windows fan offsets, clamping and sector angles match MiniActionFan exactly", () => {
  const layout = block("void LayoutHost()", "static Point Polar")
  const setCenter = block("void SetCenter(string k", "static Point Polar")
  const slice = block("static StreamGeometry Slice", "void Highlight(string k)")
  const centers = [...layout.matchAll(/SetCenter\("(\w+)", (\d+), (\d+), sx, sy\);/g)]
    .map(match => [match[1], Number(match[2]), Number(match[3])])

  assert.deepEqual(centers, [
    ["chat", 105, 2],
    ["shot", 96, 64],
    ["search", 64, 119],
    ["meeting", 28, 178],
    ["todo", 210, 12],
    ["ask", 234, 65],
    ["ocr", 216, 122],
    ["capture", 160, 180],
    ["delay", 254, 180],
  ])
  assert.match(layout, /Math\.Min\(MenuWidth, availableW\)/)
  assert.match(layout, /Math\.Min\(MenuHeight, availableH\)/)
  assert.match(layout, /double anchorMargin = \(menu \? MenuMargin : Radius\) \* scale;/)
  assert.match(setCenter, /Math\.Max\(36, Math\.Min\(Width - 36, orbCenter\.X \+ x \* sx\)\)/)
  assert.match(setCenter, /Math\.Max\(15, Math\.Min\(Height - 15, orbCenter\.Y \+ y \* sy\)\)/)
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
  assert.match(source, /SetThreadDpiAwarenessContext\(new IntPtr\(-4\)\)/)
  assert.match(source, /GetDpiForMonitor\(m, 0, out dx, out dy\).*dx \/ 96\.0/)
  assert.match(source, /SetWindowPos\(handle, IntPtr\.Zero, left, top, hostW, hostH, 0x0014\)/)
  assert.match(source, /AllowsTransparency = true;/)
  assert.match(source, /Background = null;/)
})
