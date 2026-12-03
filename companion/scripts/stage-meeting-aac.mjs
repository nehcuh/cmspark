import { copyFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

const target = process.argv[2]
if (!target) throw new Error("Meeting codec asset destination required")
const source = new URL("../node_modules/@mediabunny/aac-encoder/dist/bundles/", import.meta.url)
await mkdir(target, { recursive: true })
for (const name of ["mediabunny-aac-encoder.min.js", "mediabunny-aac-encoder.worker.js"]) {
  await copyFile(new URL(name, source), join(target, name))
}
