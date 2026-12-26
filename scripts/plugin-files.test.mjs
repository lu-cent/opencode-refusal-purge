import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { copyPluginTree, findMissingPluginEntries, PLUGIN_ENTRIES } from "./plugin-files.mjs"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function tempPluginDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-plugin-files-"))
}

function collectFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full, base))
    else out.push(path.relative(base, full).replace(/\\/g, "/"))
  }
  return out.sort()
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
    for (const rel of collectFiles(subDir)) files.push(path.join(subDir, rel))
  }
  return files
}

function findMissingRelativeImports(dir) {
  const missing = []
  const relImport = /(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g
  let checked = 0
  for (const file of listPluginFiles(dir)) {
    const src = fs.readFileSync(file, "utf8")
    for (const match of src.matchAll(relImport)) {
      const spec = match[1]
      const resolved = path.resolve(path.dirname(file), spec)
      checked++
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        missing.push(`${path.relative(dir, file)} imports ${spec} -> missing ${path.relative(dir, resolved)}`)
      }
    }
  }
  return { missing, checked }
}

test("copyPluginTree copies entry files plus core/ and runtime/ trees", () => {
  const dest = tempPluginDir()
  assert.deepEqual(PLUGIN_ENTRIES, ["index.ts", "engine.ts", "lib.ts", "package.json", "core", "runtime"])
  const result = copyPluginTree(repoRoot, dest)
  assert.deepEqual(result, { repoRoot, pluginDir: dest, entries: PLUGIN_ENTRIES })
  for (const entry of PLUGIN_ENTRIES) {
    assert.equal(fs.existsSync(path.join(dest, entry)), true, `missing ${entry}`)
  }
  assert.equal(fs.statSync(path.join(dest, "core")).isDirectory(), true)
  assert.equal(fs.statSync(path.join(dest, "runtime")).isDirectory(), true)
  assert.deepEqual(collectFiles(path.join(dest, "core")), collectFiles(path.join(repoRoot, "core")))
  assert.deepEqual(collectFiles(path.join(dest, "runtime")), collectFiles(path.join(repoRoot, "runtime")))
  for (const entry of ["index.ts", "engine.ts", "lib.ts", "package.json"]) {
    assert.deepEqual(
      fs.readFileSync(path.join(dest, entry)),
      fs.readFileSync(path.join(repoRoot, entry)),
      `${entry} should be byte-identical after copy`,
    )
  }
  assert.deepEqual(findMissingPluginEntries(repoRoot), [])
  fs.rmSync(dest, { recursive: true, force: true })
})

test("copyPluginTree replaces stale owned files and leaves unrelated files alone", () => {
  const dest = tempPluginDir()
  fs.mkdirSync(path.join(dest, "core", "nested"), { recursive: true })
  fs.mkdirSync(path.join(dest, "runtime"), { recursive: true })
  fs.writeFileSync(path.join(dest, "core", "stale.ts"), "export const stale = 1\n", "utf8")
  fs.writeFileSync(path.join(dest, "core", "nested", "old.ts"), "export const old = 1\n", "utf8")
  fs.writeFileSync(path.join(dest, "runtime", "stale.ts"), "export const stale = 1\n", "utf8")
  fs.writeFileSync(path.join(dest, "engine.ts"), "OLD-ENGINE\n", "utf8")
  fs.writeFileSync(path.join(dest, "index.ts"), "OLD-INDEX\n", "utf8")
  fs.writeFileSync(path.join(dest, "README-extra.md"), "KEEP\n", "utf8")

  copyPluginTree(repoRoot, dest)
  assert.equal(fs.existsSync(path.join(dest, "core", "stale.ts")), false)
  assert.equal(fs.existsSync(path.join(dest, "core", "nested", "old.ts")), false)
  assert.equal(fs.existsSync(path.join(dest, "runtime", "stale.ts")), false)
  assert.deepEqual(
    fs.readFileSync(path.join(dest, "engine.ts")),
    fs.readFileSync(path.join(repoRoot, "engine.ts")),
  )
  assert.deepEqual(
    fs.readFileSync(path.join(dest, "index.ts")),
    fs.readFileSync(path.join(repoRoot, "index.ts")),
  )
  assert.equal(fs.readFileSync(path.join(dest, "README-extra.md"), "utf8"), "KEEP\n")
  assert.deepEqual(collectFiles(path.join(dest, "core")), collectFiles(path.join(repoRoot, "core")))
  fs.rmSync(dest, { recursive: true, force: true })
})

test("copyPluginTree reports missing entries and never partially copies", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-fake-repo-"))
  fs.writeFileSync(path.join(root, "index.ts"), "export {}\n", "utf8")
  fs.writeFileSync(path.join(root, "engine.ts"), "export {}\n", "utf8")
  fs.writeFileSync(path.join(root, "lib.ts"), "export {}\n", "utf8")
  fs.writeFileSync(path.join(root, "package.json"), "{}\n", "utf8")
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true })

  assert.deepEqual(findMissingPluginEntries(root), ["core"])
  const dest = path.join(root, "out-plugin")
  assert.throws(
    () => copyPluginTree(root, dest),
    (error) => /missing plugin entries/.test(error.message) && /\bcore\b/.test(error.message),
  )
  assert.equal(fs.existsSync(dest), false, "destination must not be created when entries are missing")

  // Existing destination stays untouched when validation fails.
  const existing = path.join(root, "existing-plugin")
  fs.mkdirSync(existing, { recursive: true })
  fs.writeFileSync(path.join(existing, "sentinel.txt"), "keep", "utf8")
  assert.throws(() => copyPluginTree(root, existing), /missing plugin entries/)
  assert.equal(fs.readFileSync(path.join(existing, "sentinel.txt"), "utf8"), "keep")
  assert.equal(fs.existsSync(path.join(existing, "index.ts")), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("copyPluginTree refuses pluginDir === repoRoot (would delete the source tree)", () => {
  assert.throws(() => copyPluginTree(repoRoot, repoRoot), /must differ from repoRoot/)
  assert.equal(fs.existsSync(path.join(repoRoot, "engine.ts")), true)
  assert.equal(fs.existsSync(path.join(repoRoot, "core", "defaults.ts")), true)
})

test("copied plugin resolves every relative import (no missing core/runtime module)", () => {
  const dest = tempPluginDir()
  copyPluginTree(repoRoot, dest)
  const files = listPluginFiles(dest)
  assert.ok(files.length >= 4, "expected plugin entry files")
  const { missing, checked } = findMissingRelativeImports(dest)
  assert.deepEqual(missing, [])
  assert.ok(checked > 0, "expected at least one relative import in the plugin tree")

  // Missing-file detection itself: deleting a copied module must be reported.
  fs.rmSync(path.join(dest, "core", "presets.ts"))
  const after = findMissingRelativeImports(dest)
  assert.ok(after.checked > 0)
  assert.ok(
    after.missing.some((line) => line.includes("lib.ts") && line.includes("core/presets.ts")),
    after.missing.join("\n"),
  )
  fs.rmSync(dest, { recursive: true, force: true })
})

test("refusal-matrix.mjs uses copyPluginTree instead of a 4-file whitelist", () => {
  const src = fs.readFileSync(path.join(repoRoot, "scripts", "refusal-matrix.mjs"), "utf8")
  assert.match(src, /from\s+["']\.\/plugin-files\.mjs["']/)
  assert.match(src, /copyPluginTree/)
  assert.doesNotMatch(src, /for\s*\(const f of \["index\.ts", "engine\.ts", "lib\.ts", "package\.json"\]\)/)
})
