// Pure-geometry self-test of driver.mjs (no Windows, no product, no network).
// Builds the same rectangles the hosted run measures — a target window with a
// title bar, a cockpit placed at a scale, and the numeric rect the product
// registers (the cockpit's CSS px) — and checks that every point and slot the
// driver computes has the class it claims. Run before the hosted driver.
//   node scripts/acceptance/independent-1082/self-test-geometry.mjs
import assert from "node:assert/strict"
import { pathToFileURL } from "node:url"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const g = await import(pathToFileURL(path.join(HERE, "driver.mjs")).href)
const { rect, inter, covers, depthIn, gapOut, inside, near, area, guardPoints, executorHit, findSlot, centreSlot } = g

let checks = 0
const ok = value => { assert.ok(value); checks += 1 }
const round4 = value => ({ x: Math.round(value.x), y: Math.round(value.y), width: Math.round(value.width), height: Math.round(value.height) })

function layout(screenWidth, screenHeight, scale) {
  const T = rect(16, 16, screenWidth - 48, screenHeight - 150)
  const side = Math.round(8 * scale), caption = Math.round(31 * scale)
  const TC = rect(T.x + side, T.y + caption, T.width - 2 * side, T.height - side - caption)
  const fit = Math.min(1, (0.58 * T.width) / (600 * scale), (0.8 * T.height) / (450 * scale))
  const dip = { width: Math.max(200, Math.floor(600 * fit)), height: Math.max(150, Math.floor(450 * fit)) }
  const P = rect(T.x + Math.round(T.width * 0.4), T.y + Math.round(T.height * 0.1), Math.round(dip.width * scale), Math.round(dip.height * scale))
  const R = scale === 1 ? { ...P } : round4({ x: P.x / scale, y: P.y / scale, width: P.width / scale, height: P.height / scale })
  return { T, TC, P, R, scale }
}

// primitives
ok(area(rect(0, 0, 10, 10)) === 100)
ok(area(inter(rect(0, 0, 10, 10), rect(5, 5, 10, 10))) === 25)
ok(covers(rect(0, 0, 10, 10), rect(1, 1, 8, 8)) && !covers(rect(0, 0, 10, 10), rect(1, 1, 10, 8)))
ok(inside(rect(0, 0, 10, 10), { x: 9, y: 9 }) && !inside(rect(0, 0, 10, 10), { x: 10, y: 9 }))
ok(depthIn(rect(0, 0, 10, 10), { x: 3, y: 9 }) === 0 && depthIn(rect(0, 0, 10, 10), { x: 4, y: 5 }) === 4)
ok(gapOut(rect(0, 0, 10, 10), { x: 10, y: 5 }) === 1 && gapOut(rect(0, 0, 10, 10), { x: 12, y: 5 }) === 3 && gapOut(rect(0, 0, 10, 10), { x: 5, y: 5 }) === -4)
ok(near(rect(0, 0, 10, 10), rect(1, 0, 9, 10), 1) && !near(rect(0, 0, 10, 10), rect(2, 0, 8, 10), 1))

const sizes = [[360, 300], [300, 240], [240, 180], [200, 150], [160, 120]]
const rows = []
for (const [screenWidth, screenHeight] of [[1920, 1080], [1280, 720], [1024, 768]]) {
  for (const scale of [1, 1.25, 1.5]) {
    const { T, TC, P, R } = layout(screenWidth, screenHeight, scale)
    const tag = `${screenWidth}x${screenHeight}@${Math.round(scale * 100)}%`
    // The target's client area lies inside its window; the cockpit lies inside it.
    ok(covers(T, TC))
    ok(covers(TC, P))
    const points = guardPoints(TC, P, R)
    if (points.both) { ok(inside(P, points.both) && inside(R, points.both) && inside(TC, points.both)) }
    if (scale === 1) {
      // At 100 % the numeric rect is the physical one: only "both" and "clear" exist.
      ok(near(P, R, 1) && points.physOnly === null && points.regOnly === null)
    } else {
      ok(!covers(R, P) && !covers(P, R))
      ok(points.both !== null && points.physOnly !== null && points.regOnly !== null)
      ok(inside(P, points.physOnly) && !inside(R, points.physOnly))
      ok(inside(R, points.regOnly) && !inside(P, points.regOnly))
    }
    ok(points.clear !== null && !inside(P, points.clear) && !inside(R, points.clear) && inside(TC, points.clear))

    // Executor-level points: guard point (window origin + client point) against
    // landing (client origin + client point); the two differ by the title bar.
    const both = executorHit(T, TC, P, R, "both")
    ok(both && inside(P, both.landing) && inside(R, both.guard) && inside(TC, both.landing))
    ok(near({ x: both.landing.x - both.guard.x, y: both.landing.y - both.guard.y, width: 0, height: 0 }, { x: TC.x - T.x, y: TC.y - T.y, width: 0, height: 0 }, 0.5))
    ok(inside(TC, { x: TC.x + both.client.x, y: TC.y + both.client.y }))
    const clear = executorHit(T, TC, P, R, "clear")
    ok(clear && !inside(P, clear.landing) && !inside(R, clear.guard) && !inside(R, clear.landing) && !inside(P, clear.guard))
    let regOnly = null, physOnly = null
    if (scale === 1) {
      // The numeric and physical rectangles coincide, so these two classes are
      // empty unless the client offset happens to move a point across an edge
      // shared by both; they must never contradict each other when they exist.
      regOnly = executorHit(T, TC, P, R, "regOnly")
      physOnly = executorHit(T, TC, P, R, "physOnly")
      if (regOnly) ok(inside(R, regOnly.guard) && !inside(P, regOnly.landing))
      if (physOnly) ok(!inside(R, physOnly.guard) && inside(P, physOnly.landing))
    } else {
      regOnly = executorHit(T, TC, P, R, "regOnly")
      physOnly = executorHit(T, TC, P, R, "physOnly")
      ok(regOnly && inside(R, regOnly.guard) && !inside(P, regOnly.landing))
      ok(physOnly && !inside(R, physOnly.guard) && inside(P, physOnly.landing))
    }
    // Slots for the foreign window and the target's own popup.
    const insideRect = centreSlot(inter(inter(R, TC), T), sizes)
    const outsideRect = findSlot(TC, [R, P], sizes, Math.round(area(T) * 0.055))
    ok(insideRect && covers(R, insideRect))
    if (scale === 1) ok(insideRect && covers(P, insideRect))
    ok(covers(TC, insideRect))
    ok(outsideRect !== null)
    if (outsideRect) {
      ok(covers(TC, outsideRect))
      ok(area(inter(outsideRect, R)) === 0 && area(inter(outsideRect, P)) === 0)
      ok(area(outsideRect) >= Math.round(area(T) * 0.055))
    }
    rows.push({ tag, registeredOverPhysical: { x: +(R.x / P.x).toFixed(3), y: +(R.y / P.y).toFixed(3), width: +(R.width / P.width).toFixed(3), height: +(R.height / P.height).toFixed(3) },
      coveredFraction: +(area(inter(R, P)) / area(P)).toFixed(3), classes: Object.fromEntries(Object.keys(points).map(key => [key, points[key] ? points[key].score : null])),
      inside: [insideRect.width, insideRect.height], outside: outsideRect ? [outsideRect.width, outsideRect.height] : null })
  }
}
// No class is computed when a rectangle is missing.
ok(executorHit(null, null, null, null, "both") === null)
ok(guardPoints(null, null, null).both === null)
ok(centreSlot(rect(0, 0, 10, 10), sizes) === null)

process.stdout.write(JSON.stringify({ ok: true, checks, layouts: rows.length, rows }) + "\n")
