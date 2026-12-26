// refusal-purge / shared plugin tree copy helper
//
// Copies the plugin files (entry modules, manifests, and the core/ + runtime/
// module trees) from the repo root into a target plugin directory so scripts
// that build temporary plugins (refusal-matrix.mjs) stay in
// sync with the module layout.

import fs from "node:fs"
import path from "node:path"

export const PLUGIN_ENTRIES = ["index.ts", "engine.ts", "lib.ts", "package.json", "core", "runtime"]

export function copyPluginTree(repoRoot, pluginDir) {
  fs.mkdirSync(pluginDir, { recursive: true })
  for (const entry of PLUGIN_ENTRIES) {
    const src = path.join(repoRoot, entry)
    if (!fs.existsSync(src)) continue
    const dest = path.join(pluginDir, entry)
    if (fs.statSync(src).isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, force: true })
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(src, dest)
    }
  }
}
