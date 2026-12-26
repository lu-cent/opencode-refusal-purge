// refusal-purge / shared plugin tree copy helper
//
// Copies the plugin files (entry modules, manifests, and the core/ + runtime/
// module trees) from the repo root into a target plugin directory so scripts
// that build temporary plugins (refusal-matrix.mjs) stay in
// sync with the module layout.

import fs from "node:fs"
import path from "node:path"

export const PLUGIN_ENTRIES = ["index.ts", "engine.ts", "lib.ts", "package.json", "core", "runtime"]

export function findMissingPluginEntries(repoRoot, entries = PLUGIN_ENTRIES) {
  const root = path.resolve(repoRoot)
  return entries.filter((entry) => !fs.existsSync(path.join(root, entry)))
}

export function copyPluginTree(repoRoot, pluginDir) {
  const root = path.resolve(repoRoot)
  const destRoot = path.resolve(pluginDir)
  if (root === destRoot) {
    throw new Error(`copyPluginTree: pluginDir must differ from repoRoot (${root})`)
  }
  // Validate the whole required entry set before touching the destination so a
  // partial copy never leaves a broken temp plugin behind.
  const missing = findMissingPluginEntries(root)
  if (missing.length > 0) {
    throw new Error(`copyPluginTree: missing plugin entries under ${root}: ${missing.join(", ")}`)
  }
  fs.mkdirSync(destRoot, { recursive: true })
  for (const entry of PLUGIN_ENTRIES) {
    const src = path.join(root, entry)
    const dest = path.join(destRoot, entry)
    // Replace owned entries wholesale so removed/renamed modules do not linger
    // in a reused plugin directory. Files outside PLUGIN_ENTRIES are untouched.
    fs.rmSync(dest, { recursive: true, force: true })
    if (fs.statSync(src).isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, force: true })
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(src, dest)
    }
  }
  return { repoRoot: root, pluginDir: destRoot, entries: [...PLUGIN_ENTRIES] }
}
