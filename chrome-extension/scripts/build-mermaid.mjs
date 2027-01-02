import { build } from "esbuild"
import { fileURLToPath } from "node:url"

// Plasmo disables shared chunks. Otherwise Parcel copies common dependencies
// into every Mermaid diagram. Keep the panel's dynamic import, but give Parcel
// one local, self-contained ESM entry for the entire renderer.
const { metafile } = await build({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["mermaid"],
  outfile: ".generated/mermaid.mjs",
  format: "esm",
  platform: "browser",
  target: "chrome110",
  bundle: true,
  splitting: false,
  minify: true,
  legalComments: "external",
  metafile: true,
})
const modules = Object.keys(metafile.outputs).filter(file => /\.m?js$/.test(file))
const renderer = metafile.outputs[modules[0]]
if (modules.length !== 1 || renderer.imports.length || !renderer.exports.includes("default")) {
  throw new Error("Expected a single local Mermaid module with a default export")
}
console.log(`Mermaid module: ${renderer.bytes.toLocaleString("en-US")} bytes`)
