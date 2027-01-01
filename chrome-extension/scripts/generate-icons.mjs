// Static product icons. Tray connection indicators are generated separately.
import { mkdirSync, writeFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { miniArtwork } from "../src/shared/brand-mark.ts"
import { encodeICO } from "../../scripts/lib/brand-icon.mjs"

const assets = join(dirname(fileURLToPath(import.meta.url)), "../assets")
const desktop = join(assets, "../../companion/assets")
const iconset = join(assets, "CMspark.iconset")
mkdirSync(desktop, { recursive: true })
mkdirSync(iconset, { recursive: true })
const cache = new Map()
async function png(size) {
  if (!cache.has(size)) {
    const density = Math.max(72, Math.ceil(size * 2 * 72 / 256))
    const image = await sharp(Buffer.from(miniArtwork), { density })
      .resize(size, size).png({ compressionLevel: 9 }).toBuffer()
    cache.set(size, image)
  }
  return cache.get(size)
}

writeFileSync(join(assets, "brand-mark.svg"), miniArtwork + "\n")
for (const size of [16, 32, 48, 64, 128]) writeFileSync(join(assets, `icon${size}.png`), await png(size))
writeFileSync(join(assets, "icon.png"), await png(128))
for (const size of [16, 32, 128, 256, 512]) {
  const name = `icon_${size}x${size}`
  writeFileSync(join(iconset, name + ".png"), await png(size))
  writeFileSync(join(iconset, name + "@2x.png"), await png(size * 2))
}
const frames = []
for (const size of [16, 24, 32, 48, 64, 128, 256]) frames.push({ size, png: await png(size) })
writeFileSync(join(desktop, "cmspark.ico"), encodeICO(frames))
writeFileSync(join(desktop, "cmspark.png"), await png(256))
