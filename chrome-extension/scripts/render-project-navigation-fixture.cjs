const fs = require("fs")
const path = require("path")
const root = path.join(__dirname, "..")
const out = process.argv[2]
if (!out) {
  console.error("usage: node scripts/render-project-navigation-fixture.cjs <dir> [--hold-storage] [--level=chat] [--thread-manager]")
  process.exit(1)
}
fs.mkdirSync(out, { recursive: true })
const levelArg = process.argv.find(arg => arg.startsWith("--level="))
const level = levelArg ? levelArg.slice("--level=".length) : "chat"
const threadManager = process.argv.includes("--thread-manager")
const entryName = process.argv.includes("--hook") ? "project-navigation-hook-preview.tsx" : "project-navigation-preview.tsx"
const entry = path.join(__dirname, entryName)
require(path.join(root, "node_modules/esbuild")).build({
  entryPoints: [entry],
  bundle: true,
  outfile: path.join(out, "app.js"),
  absWorkingDir: root,
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "css", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
}).then(() => {
  fs.writeFileSync(path.join(out, "index.html"), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div id="root"></div><script>window.__CMSPARK_LEVEL=${JSON.stringify(level)};window.__CMSPARK_THREAD_MANAGER=${threadManager ? "true" : "false"}</script><script src="app.js"></script></body></html>`)
  console.log(out)
}).catch(error => {
  console.error(error)
  process.exit(1)
})
