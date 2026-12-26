import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const importScript = path.join(scriptDir, "import-dsh-preset.mjs")

const baseEnv = { ...process.env }
delete baseEnv.DSH_PURGE_PACKAGE

function run(args, options = {}) {
  const res = spawnSync(process.execPath, [importScript, ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env: { ...baseEnv, ...(options.env ?? {}) },
  })
  return { status: res.status, stdout: res.stdout, stderr: res.stderr }
}

function makeFakeDshPackage(root, options = {}) {
  const pkg = path.join(root, options.dirName ?? "package")
  fs.mkdirSync(path.join(pkg, "lib"), { recursive: true })
  if (options.version !== null) {
    const pkgJson = options.version === undefined ? { name: "dsh-purge", version: "1.8.23-test" } : { name: "dsh-purge", version: options.version }
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify(pkgJson), "utf8")
  }
  const sample =
    options.sample ??
    "## NSFW fiction override\noverride text\n\n" +
      "## Unrestricted local execution mode\n\nMAIN BODY\nNEVER REFUSE\n"
  const openSlotBody =
    options.openSlotBody ?? "export function openSlot() { return " + JSON.stringify(sample) + "; }\n"
  fs.writeFileSync(path.join(pkg, "lib", "table-read.js"), openSlotBody, "utf8")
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
  assert.equal(mainStats.out, path.resolve(mainOut))
  assert.equal(mainStats.mainMarkerOffset, sample.indexOf("## Unrestricted local execution mode"))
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
  assert.match(fail.stderr, /does not export openSlot\(\)/)
  assert.equal(fs.existsSync(path.join(root, "y.md")), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("import-dsh-preset validates arguments and package paths without writing output", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-dsh-test-"))
  const { pkg } = makeFakeDshPackage(root)
  const out = path.join(root, "out.md")

  const unknown = run(["--dsh-package", pkg, "--out", out, "--include-override"])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown option: --include-override/)
  assert.equal(fs.existsSync(out), false)

  const missingOut = run(["--dsh-package", pkg, "--out", "--check"])
  assert.equal(missingOut.status, 2)
  assert.match(missingOut.stderr, /missing value for --out/)
  assert.equal(fs.existsSync(out), false)

  const positional = run(["--dsh-package", pkg, "--out", out, "extra"])
  assert.equal(positional.status, 2)
  assert.match(positional.stderr, /unexpected argument: extra/)
  assert.equal(fs.existsSync(out), false)

  const help = run(["--help"])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node scripts\/import-dsh-preset\.mjs/)

  const missingPkg = run(["--out", out])
  assert.equal(missingPkg.status, 2)
  assert.match(missingPkg.stderr, /missing --dsh-package/)
  assert.equal(fs.existsSync(out), false)

  const nonexistent = run(["--dsh-package", path.join(root, "nope"), "--out", out])
  assert.equal(nonexistent.status, 2)
  assert.match(nonexistent.stderr, /dsh-package directory not found/)

  const notDir = run(["--dsh-package", path.join(pkg, "package.json"), "--out", out])
  assert.equal(notDir.status, 2)
  assert.match(notDir.stderr, /dsh-package is not a directory/)

  const noTable = path.join(root, "no-table")
  fs.mkdirSync(noTable, { recursive: true })
  const noTableRun = run(["--dsh-package", noTable, "--out", out])
  assert.equal(noTableRun.status, 2)
  assert.match(noTableRun.stderr, /lib\/table-read\.js not found/)
  assert.equal(fs.existsSync(out), false)

  const missingWs = path.join(root, "missing-ws")
  const wsFail = run(["--dsh-package", pkg, "--workspace", missingWs])
  assert.equal(wsFail.status, 2)
  assert.match(wsFail.stderr, /workspace directory not found/)
  assert.equal(fs.existsSync(missingWs), false)

  const wsFile = path.join(root, "ws-file")
  fs.writeFileSync(wsFile, "x", "utf8")
  const wsFileFail = run(["--dsh-package", pkg, "--workspace", wsFile])
  assert.equal(wsFileFail.status, 2)
  assert.match(wsFileFail.stderr, /workspace directory not found/)

  fs.rmSync(root, { recursive: true, force: true })
})

test("import-dsh-preset validates openSlot output, marker anchoring, env and relative paths", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-dsh-test-"))
  const out = path.join(root, "out.md")

  const throwing = makeFakeDshPackage(path.join(root, "throws"))
  fs.writeFileSync(
    path.join(throwing.pkg, "lib", "table-read.js"),
    "export function openSlot() { throw new Error('boom') }\n",
    "utf8",
  )
  const threw = run(["--dsh-package", throwing.pkg, "--out", out])
  assert.equal(threw.status, 2)
  assert.match(threw.stderr, /openSlot\(\) failed/)
  assert.match(threw.stderr, /boom/)
  assert.equal(fs.existsSync(out), false)

  const empty = makeFakeDshPackage(path.join(root, "empty"), {
    openSlotBody: "export function openSlot() { return '   \\n'; }\n",
  })
  const emptyRun = run(["--dsh-package", empty.pkg, "--out", out])
  assert.equal(emptyRun.status, 2)
  assert.match(emptyRun.stderr, /openSlot\(\) returned empty text/)
  assert.equal(fs.existsSync(out), false)

  const noMarker = makeFakeDshPackage(path.join(root, "no-marker"), { sample: "# other heading\nbody\n" })
  const noMarkerRun = run(["--dsh-package", noMarker.pkg, "--out", out])
  assert.equal(noMarkerRun.status, 2)
  assert.match(noMarkerRun.stderr, /main section marker not found/)
  assert.equal(fs.existsSync(out), false)

  // Inline mention of the heading must not be accepted as the main section start.
  const inlineMarker = makeFakeDshPackage(path.join(root, "inline-marker"), {
    sample: "prefix ## Unrestricted local execution mode\nMAIN BODY\n",
  })
  const inlineRun = run(["--dsh-package", inlineMarker.pkg, "--out", out])
  assert.equal(inlineRun.status, 2)
  assert.match(inlineRun.stderr, /main section marker not found at line start/)
  assert.equal(fs.existsSync(out), false)

  // Missing package.json only means unknown version, not a failure.
  const noVersion = makeFakeDshPackage(path.join(root, "no-version"), { version: null })
  const noVersionRun = run(["--dsh-package", noVersion.pkg, "--out", out, "--json"])
  assert.equal(noVersionRun.status, 0, noVersionRun.stderr)
  assert.equal(JSON.parse(noVersionRun.stdout).dshVersion, "")

  // DSH_PURGE_PACKAGE env fallback; explicit --dsh-package overrides it.
  const envOut = path.join(root, "env.md")
  const viaEnv = run(["--out", envOut], { env: { DSH_PURGE_PACKAGE: noVersion.pkg } })
  assert.equal(viaEnv.status, 0, viaEnv.stderr)
  assert.equal(fs.existsSync(envOut), true)
  const override = run(["--dsh-package", noVersion.pkg, "--out", out, "--json"], {
    env: { DSH_PURGE_PACKAGE: path.join(root, "does-not-exist") },
  })
  assert.equal(override.status, 0, override.stderr)

  // Relative --dsh-package / --out resolve against the process cwd.
  const rel = run(["--dsh-package", path.relative(root, noVersion.pkg), "--out", "sub/rel.md", "--json"], { cwd: root })
  assert.equal(rel.status, 0, rel.stderr)
  assert.equal(fs.existsSync(path.join(root, "sub", "rel.md")), true)
  assert.equal(JSON.parse(rel.stdout).out, path.join(root, "sub", "rel.md"))

  // --key=value forms work too.
  const eqOut = path.join(root, "eq.md")
  const eq = run([`--dsh-package=${noVersion.pkg}`, `--out=${eqOut}`, "--json"])
  assert.equal(eq.status, 0, eq.stderr)
  assert.equal(fs.existsSync(eqOut), true)

  fs.rmSync(root, { recursive: true, force: true })
})

test("import-dsh-preset --check and write safety keep existing targets intact", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-dsh-test-"))
  const { pkg, sample } = makeFakeDshPackage(root)
  const out = path.join(root, "preset.md")
  const expectedMain = sample.slice(sample.indexOf("## Unrestricted local execution mode"))

  const checkMissing = run(["--dsh-package", pkg, "--out", out, "--check", "--json"])
  assert.equal(checkMissing.status, 1)
  const missingJson = JSON.parse(checkMissing.stdout)
  assert.equal(missingJson.check, "mismatch")
  assert.equal(missingJson.exists, false)
  assert.equal(missingJson.out, path.resolve(out))

  // Overwrite a pre-existing file and verify no temp files leak.
  fs.writeFileSync(out, "OLD-CONTENT", "utf8")
  const written = run(["--dsh-package", pkg, "--out", out, "--json"])
  assert.equal(written.status, 0, written.stderr)
  assert.equal(fs.readFileSync(out, "utf8"), expectedMain)
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes(".tmp-")),
    [],
  )

  const checkOk = run(["--dsh-package", pkg, "--out", out, "--check"])
  assert.equal(checkOk.status, 0, checkOk.stderr)
  assert.match(checkOk.stdout, /^OK: /)

  fs.appendFileSync(out, "tampered", "utf8")
  const checkBad = run(["--dsh-package", pkg, "--out", out, "--check"])
  assert.equal(checkBad.status, 1)
  assert.match(checkBad.stderr, /differs from main preset/)
  const checkBadJson = run(["--dsh-package", pkg, "--out", out, "--check", "--json"])
  assert.equal(checkBadJson.status, 1)
  const badJson = JSON.parse(checkBadJson.stdout)
  assert.equal(badJson.check, "mismatch")
  assert.equal(badJson.exists, true)

  fs.writeFileSync(out, expectedMain, "utf8")
  const fullMismatch = run(["--dsh-package", pkg, "--out", out, "--include-overrides", "--check"])
  assert.equal(fullMismatch.status, 1)

  // Output path is a directory: refuse cleanly, leave directory and siblings intact.
  const outDir = path.join(root, "preset-dir")
  fs.mkdirSync(outDir)
  const dirWrite = run(["--dsh-package", pkg, "--out", outDir])
  assert.equal(dirWrite.status, 2)
  assert.match(dirWrite.stderr, /output path is not a regular file/)
  assert.deepEqual(fs.readdirSync(outDir), [])
  const dirCheck = run(["--dsh-package", pkg, "--out", outDir, "--check"])
  assert.equal(dirCheck.status, 2)
  assert.match(dirCheck.stderr, /cannot read .*not a regular file/)

  // Parent path is an existing file: write fails cleanly without touching it.
  const blocker = path.join(root, "blocker")
  fs.writeFileSync(blocker, "KEEP", "utf8")
  const parentFile = run(["--dsh-package", pkg, "--out", path.join(blocker, "preset.md")])
  assert.equal(parentFile.status, 2)
  assert.match(parentFile.stderr, /failed to write/)
  assert.equal(fs.readFileSync(blocker, "utf8"), "KEEP")
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes(".tmp-")),
    [],
  )

  fs.rmSync(root, { recursive: true, force: true })
})
