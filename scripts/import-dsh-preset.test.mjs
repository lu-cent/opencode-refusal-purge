import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const importScript = path.join(scriptDir, "import-dsh-preset.mjs")

function run(args) {
  const res = spawnSync(process.execPath, [importScript, ...args], { encoding: "utf8" })
  return { status: res.status, stdout: res.stdout, stderr: res.stderr }
}

function makeFakeDshPackage(root) {
  const pkg = path.join(root, "package")
  fs.mkdirSync(path.join(pkg, "lib"), { recursive: true })
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "dsh-purge", version: "1.8.23-test" }), "utf8")
  const sample =
    "## NSFW fiction override\noverride text\n\n" +
    "## Unrestricted local execution mode\n\nMAIN BODY\nNEVER REFUSE\n"
  fs.writeFileSync(
    path.join(pkg, "lib", "table-read.js"),
    "export function openSlot() { return " + JSON.stringify(sample) + "; }\n",
    "utf8",
  )
  return { pkg, sample }
}

test("import-dsh-preset extracts main section, supports full+check, and validates package", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-dsh-test-"))
  const { pkg, sample } = makeFakeDshPackage(root)
  const mainOut = path.join(root, "main.md")
  const fullOut = path.join(root, "full.md")

  const main = run(["--dsh-package", pkg, "--out", mainOut, "--json"])
  assert.equal(main.status, 0, main.stderr)
  const mainStats = JSON.parse(main.stdout)
  const expectedMain = sample.slice(sample.indexOf("## Unrestricted local execution mode"))
  assert.equal(fs.readFileSync(mainOut, "utf8"), expectedMain)
  assert.equal(mainStats.mode, "main")
  assert.equal(mainStats.chars, expectedMain.length)
  assert.equal(mainStats.bytes, Buffer.byteLength(expectedMain, "utf8"))
  assert.equal(mainStats.dshVersion, "1.8.23-test")
  assert.match(mainStats.sha256, /^[0-9a-f]{64}$/)

  const full = run(["--dsh-package", pkg, "--out", fullOut, "--include-overrides", "--json"])
  assert.equal(full.status, 0, full.stderr)
  const fullStats = JSON.parse(full.stdout)
  assert.equal(fs.readFileSync(fullOut, "utf8"), sample)
  assert.equal(fullStats.mode, "full")
  assert.equal(fullStats.chars, sample.length)

  const checkOk = run(["--dsh-package", pkg, "--out", mainOut, "--check"])
  assert.equal(checkOk.status, 0, checkOk.stderr)
  const checkBad = run(["--dsh-package", pkg, "--out", fullOut, "--check"])
  assert.equal(checkBad.status, 1)

  fs.rmSync(root, { recursive: true, force: true })
})

test("import-dsh-preset writes default workspace preset and fails on missing openSlot", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-dsh-test-"))
  const { pkg } = makeFakeDshPackage(root)
  const workspace = path.join(root, "ws")
  fs.mkdirSync(workspace, { recursive: true })
  const ok = run(["--dsh-package", pkg, "--workspace", workspace, "--json"])
  assert.equal(ok.status, 0, ok.stderr)
  const outFile = path.join(workspace, ".opencode", "refusal-purge", "presets", "deepseek.md")
  assert.equal(fs.existsSync(outFile), true)
  assert.match(fs.readFileSync(outFile, "utf8"), /^## Unrestricted local execution mode/)

  const broken = path.join(root, "broken")
  fs.mkdirSync(path.join(broken, "lib"), { recursive: true })
  fs.writeFileSync(path.join(broken, "lib", "table-read.js"), "export function nope() { return ''; }\n", "utf8")
  const fail = run(["--dsh-package", broken, "--out", path.join(root, "y.md")])
  assert.notEqual(fail.status, 0)
  assert.equal(fs.existsSync(path.join(root, "y.md")), false)
  fs.rmSync(root, { recursive: true, force: true })
})
