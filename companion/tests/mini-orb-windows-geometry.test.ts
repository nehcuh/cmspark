import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"

const source = readFileSync(path.resolve("src/host-use/win/scripts/mini-orb.ps1"), "utf8")

const OrbSize = 46
const Radius = OrbSize / 2
const MenuWidth = 332
const MenuHeight = 253
const MenuMargin = 24
const epsilon = 1e-9

type Point = { x: number, y: number }
type WorkArea = { left: number, top: number, right: number, bottom: number }
type Mode = "idle" | "menu" | "chat"
type Quadrant = "top-left" | "top-right" | "bottom-left" | "bottom-right"

// This is the executable cross-platform oracle for the C# LayoutHost formulas.
// C# Math.Round(double) defaults to midpoint-to-even, unlike JavaScript Math.round.
function px(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor
  if (fraction < 0.5) return floor
  if (fraction > 0.5) return floor + 1
  return floor % 2 === 0 ? floor : floor + 1
}

function limit(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high))
}

function physicalHostSize(dipSize: number, scale: number): number {
  return Math.max(px(dipSize * scale), Math.ceil(OrbSize * scale))
}

function hostOrigin(anchor: number, workStart: number, workEnd: number, hostSize: number,
                    anchorMargin: number, direction: number): number {
  const desired = anchor - (direction > 0 ? anchorMargin : hostSize - anchorMargin)
  return px(limit(desired, workStart, workEnd - hostSize))
}

function orbCenterDip(anchor: number, origin: number, hostSize: number, scale: number): number {
  const radius = Radius * scale
  return limit(anchor - origin, radius, hostSize - radius) / scale
}

function layoutHost(work: WorkArea, inputAnchor: Point, dpi: number, mode: Mode) {
  const scale = dpi / 96
  const border = px(Radius * scale)
  const anchor = {
    x: px(limit(inputAnchor.x, work.left + border, work.right - border)),
    y: px(limit(inputAnchor.y, work.top + border, work.bottom - border)),
  }
  const availableW = (work.right - work.left) / scale
  const availableH = (work.bottom - work.top) / scale
  const w = mode === "chat" ? Math.min(366, availableW)
    : mode === "menu" ? Math.min(MenuWidth, availableW) : 2 * Radius
  const h = mode === "chat" ? Math.min(363, availableH)
    : mode === "menu" ? Math.min(MenuHeight, availableH) : 2 * Radius
  const sx = anchor.x - work.left < work.right - anchor.x ? 1 : -1
  const sy = anchor.y - work.top < work.bottom - anchor.y ? 1 : -1
  const anchorMargin = (mode === "menu" ? MenuMargin : Radius) * scale
  const hostW = physicalHostSize(w, scale)
  const hostH = physicalHostSize(h, scale)
  const left = hostOrigin(anchor.x, work.left, work.right, hostW, anchorMargin, sx)
  const top = hostOrigin(anchor.y, work.top, work.bottom, hostH, anchorMargin, sy)
  const center = {
    x: left + orbCenterDip(anchor.x, left, hostW, scale) * scale,
    y: top + orbCenterDip(anchor.y, top, hostH, scale) * scale,
  }
  const host = { left, top, right: left + hostW, bottom: top + hostH }
  const orb = {
    left: center.x - Radius * scale,
    top: center.y - Radius * scale,
    right: center.x + Radius * scale,
    bottom: center.y + Radius * scale,
  }
  return { scale, anchor, host, orb, widthDip: hostW / scale, heightDip: hostH / scale, sx, sy }
}

function defaultAnchor(work: WorkArea, scale: number): Point {
  return {
    x: work.right - px(64 * scale),
    // C# integer division truncates toward zero, including on negative monitors.
    y: Math.trunc((work.top + work.bottom) / 2),
  }
}

function quadrantAnchor(work: WorkArea, scale: number, quadrant: Quadrant): Point {
  const border = px(Radius * scale)
  return {
    x: quadrant.endsWith("left") ? work.left + border : work.right - border,
    y: quadrant.startsWith("top") ? work.top + border : work.bottom - border,
  }
}

function assertContained(work: WorkArea, result: ReturnType<typeof layoutHost>, label: string): void {
  const { host, orb, scale } = result
  for (const edge of [host.left, host.top, host.right, host.bottom]) {
    assert.ok(Number.isInteger(edge), `${label}: HWND edge ${edge} is not a physical integer`)
  }
  assert.ok(host.left >= work.left && host.top >= work.top &&
    host.right <= work.right && host.bottom <= work.bottom,
  `${label}: HWND ${JSON.stringify(host)} escaped work area ${JSON.stringify(work)}`)
  assert.ok(orb.left >= host.left - epsilon && orb.top >= host.top - epsilon &&
    orb.right <= host.right + epsilon && orb.bottom <= host.bottom + epsilon,
  `${label}: orb ${JSON.stringify(orb)} escaped HWND ${JSON.stringify(host)}`)
  assert.ok(Math.abs((orb.right - orb.left) / scale - OrbSize) < epsilon &&
    Math.abs((orb.bottom - orb.top) / scale - OrbSize) < epsilon,
  `${label}: orb no longer has its 46 DIP visual size`)
  assert.ok(Math.abs(result.widthDip * scale - (host.right - host.left)) < epsilon &&
    Math.abs(result.heightDip * scale - (host.bottom - host.top)) < epsilon,
  `${label}: DIP dimensions were not derived from the physical HWND`)
}

// The old formula rounded origin and size independently, then reconstructed the
// orb center from the rounded origin. In global physical coordinates that made
// the orb center exactly the integer anchor again.
function legacyAxis(anchor: number, workStart: number, workEnd: number, dipSize: number,
                    marginDip: number, scale: number, direction: number) {
  const origin = px(limit(anchor - (direction > 0 ? marginDip : dipSize - marginDip) * scale,
    workStart, workEnd - dipSize * scale))
  const hostSize = px(dipSize * scale)
  return {
    origin,
    hostSize,
    orbStart: anchor - Radius * scale,
    orbEnd: anchor + Radius * scale,
  }
}

test("#934 the legacy production formula reproduces both independent-rounding failures", () => {
  const topLeft = legacyAxis(34, 0, 1920, OrbSize, Radius, 1.5, 1)
  assert.equal(topLeft.origin, 0)
  assert.equal(topLeft.hostSize, 69)
  assert.equal(topLeft.orbStart, -0.5)

  const bottomRight = legacyAxis(1886, 0, 1920, OrbSize, Radius, 1.5, -1)
  assert.equal(bottomRight.origin, 1851)
  assert.equal(bottomRight.orbEnd, 1920.5)
  assert.equal(bottomRight.orbEnd - (bottomRight.origin + bottomRight.hostSize), 0.5)

  const menu = legacyAxis(1045, 0, 1079, MenuHeight, MenuMargin, 1.5, -1)
  assert.equal(menu.hostSize, 380)
  assert.equal(menu.origin, 700)
  assert.equal(menu.origin + menu.hostSize - 1079, 1)
})

test("#934 physical-first layout closes the 150% DPI counterexamples", () => {
  const work = { left: 0, top: 0, right: 1920, bottom: 1079 }
  const topLeft = layoutHost(work, { x: 34, y: 34 }, 150 * 96 / 100, "idle")
  assert.deepEqual(topLeft.orb, { left: 0, top: 0, right: 69, bottom: 69 })
  assertContained(work, topLeft, "150% top-left idle")

  const bottomRight = layoutHost(work, { x: 1886, y: 1045 }, 150 * 96 / 100, "menu")
  assert.equal(bottomRight.host.bottom, work.bottom)
  assert.equal(bottomRight.orb.right, work.right)
  assert.equal(bottomRight.orb.bottom, work.bottom)
  assertContained(work, bottomRight, "150% bottom-right menu")
})

test("#934 physical host sizes preserve the established DPI rounding at required scales", () => {
  const work = { left: 0, top: 0, right: 1920, bottom: 1080 }
  const expected = new Map([
    [100, { idle: [46, 46], menu: [332, 253] }],
    [125, { idle: [58, 58], menu: [415, 316] }],
    [150, { idle: [69, 69], menu: [498, 380] }],
    [200, { idle: [92, 92], menu: [664, 506] }],
  ])
  for (const [percent, sizes] of expected) {
    const dpi = percent * 96 / 100
    const anchor = defaultAnchor(work, dpi / 96)
    for (const mode of ["idle", "menu"] as const) {
      const result = layoutHost(work, anchor, dpi, mode)
      assert.deepEqual([result.host.right - result.host.left, result.host.bottom - result.host.top],
        sizes[mode], `${percent}% ${mode} physical host size`)
      assertContained(work, result, `${percent}% default ${mode}`)
    }
  }
})

test("#934 orb and HWND stay inside every work area across quadrants, drag and expansion", () => {
  const workAreas = [
    { name: "even", work: { left: 0, top: 0, right: 1920, bottom: 1080 } },
    { name: "odd and negative", work: { left: -1919, top: 8, right: 0, bottom: 1087 } },
  ]
  const quadrants: Quadrant[] = ["top-left", "top-right", "bottom-left", "bottom-right"]
  const modes: Mode[] = ["idle", "menu", "chat"]
  let cases = 0

  for (const { name, work } of workAreas) {
    for (const percent of [100, 125, 150, 200]) {
      const dpi = percent * 96 / 100
      const scale = dpi / 96
      const initial = defaultAnchor(work, scale)
      const dragged = { x: initial.x - 73, y: initial.y + 27 }
      const draggedResult = layoutHost(work, dragged, dpi, "idle")
      assert.deepEqual(draggedResult.anchor, dragged,
        `${name} ${percent}%: default fixture drag (-73,+27) changed the physical anchor`)

      const positions: Array<[string, Point]> = [
        ["default", initial],
        ["default dragged (-73,+27)", dragged],
      ]
      for (const quadrant of quadrants) {
        const anchor = quadrantAnchor(work, scale, quadrant)
        positions.push([quadrant, anchor], [`${quadrant} dragged (-73,+27)`, { x: anchor.x - 73, y: anchor.y + 27 }])
      }
      for (const [position, anchor] of positions) {
        for (const mode of modes) {
          const label = `${name} ${percent}% ${position} ${mode}`
          assertContained(work, layoutHost(work, anchor, dpi, mode), label)
          cases++
        }
      }
    }
  }
  assert.equal(cases, 240)
})

test("#934 production LayoutHost uses the same physical-first formulas as the executable oracle", () => {
  assert.match(source, /int hostW = Math\.Max\(Px\(w \* scale\), \(int\)Math\.Ceiling\(OrbSize \* scale\)\),\s*hostH = Math\.Max\(Px\(h \* scale\), \(int\)Math\.Ceiling\(OrbSize \* scale\)\);/)
  assert.match(source, /int left = HostOrigin\(anchor\.X, work\.Left, work\.Right, hostW, anchorMargin, sx\);\s*int top = HostOrigin\(anchor\.Y, work\.Top, work\.Bottom, hostH, anchorMargin, sy\);/)
  assert.match(source, /Width = hostW \/ scale;\s*Height = hostH \/ scale;/)
  assert.match(source, /orbCenter = new Point\(OrbCenterDip\(anchor\.X, left, hostW, scale\),\s*OrbCenterDip\(anchor\.Y, top, hostH, scale\)\);/)
  assert.match(source, /double desired = anchor - \(direction > 0 \? anchorMargin : hostSize - anchorMargin\);\s*return Px\(Limit\(desired, workStart, workEnd - hostSize\)\);/)
  assert.match(source, /double radius = Radius \* scale;\s*return Limit\(anchor - hostOrigin, radius, hostSize - radius\) \/ scale;/)
})
