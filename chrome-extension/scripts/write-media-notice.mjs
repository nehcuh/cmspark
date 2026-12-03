import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises"

const pkg = new URL("../node_modules/mediabunny/", import.meta.url)
const target = new URL("../build/chrome-mv3-prod/licenses/", import.meta.url)
const { version } = JSON.parse(await readFile(new URL("package.json", pkg), "utf8"))
const license = await readFile(new URL("LICENSE", pkg), "utf8")
const notice = [
  `Mediabunny ${version} (MPL-2.0)`,
  "Copyright (c) 2026-present, Vanilagy and contributors",
  `Source: https://registry.npmjs.org/mediabunny/-/mediabunny-${version}.tgz`,
  "",
  license,
].join("\n")
await mkdir(target, { recursive: true })
await writeFile(new URL("mediabunny.txt", target), notice)
await copyFile(new URL("dist/bundles/mediabunny.worker.js", pkg), new URL("../meeting-export-worker.js", target))
