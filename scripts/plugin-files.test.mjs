import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { copyPluginTree, PLUGIN_ENTRIES } from "./plugin-files.mjs"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function tempPluginDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-plugin-files-"))
}

function listPluginFiles(dir) {
  const files = []
  for (const entry of ["index.ts", "engine.ts", "lib.ts"]) {
    const p = path.join(dir, entry)
    if (fs.existsSync(p)) files.push(p)
  }
  for (const sub of ["core", "runtime"]) {
    const subDir = path.join(dir, sub)
    if (!fs.existsSync(subDir)) continue
    for (const name of fs.readdirSync(subDir)) {
      if (name.endsWith(".ts")) files.push(path.join(subDir, name))
    }
  }
  return files
}

test("copyPluginTree copies entry files plus core/ and runtime/ trees", () => {
  const dest = tempPluginDir()
  copyPluginTree(repoRoot, dest)
  for (const entry of PLUGIN_ENTRIES) {
    assert.equal(fs.existsSync(path.join(dest, entry)), true, `missing ${entry}`)
  }
  for (const entry of ["index.ts", "engine.ts", "lib.ts", "package.json", "core", "runtime"]) {
    assert.equal(fs.existsSync(path.join(dest, entry)), true, `missing ${entry}`)
  }
  assert.equal(fs.statSync(path.join(dest, "core")).isDirectory(), true)
  assert.equal(fs.statSync(path.join(dest, "runtime")).isDirectory(), true)
  const coreFiles = fs.readdirSync(path.join(dest, "core")).filter((f) => f.endsWith(".ts"))
  assert.ok(coreFiles.length > 0, "core/ should contain .ts modules")
  fs.rmSync(dest, { recursive: true, force: true })
})

test("copied plugin resolves every relative import (no missing core/runtime module)", () => {
  const dest = tempPluginDir()
  copyPluginTree(repoRoot, dest)
  const files = listPluginFiles(dest)
  assert.ok(files.length >= 4, "expected plugin entry files")
  const relImport = /(?:from\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g
  let checked = 0
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8")
    for (const match of src.matchAll(relImport)) {
      const spec = match[1]
      const resolved = path.resolve(path.dirname(file), spec)
      checked++
      assert.equal(
        fs.existsSync(resolved),
        true,
        `${path.relative(dest, file)} imports ${spec} -> missing ${path.relative(dest, resolved)}`,
      )
    }
  }
  assert.ok(checked > 0, "expected at least one relative import in the plugin tree")
  fs.rmSync(dest, { recursive: true, force: true })
})

test("refusal-matrix.mjs uses copyPluginTree instead of a 4-file whitelist", () => {
  const src = fs.readFileSync(path.join(repoRoot, "scripts", "refusal-matrix.mjs"), "utf8")
  assert.match(src, /from\s+["']\.\/plugin-files\.mjs["']/)
  assert.match(src, /copyPluginTree/)
  assert.doesNotMatch(src, /for\s*\(const f of \["index\.ts", "engine\.ts", "lib\.ts", "package\.json"\]\)/)
})
