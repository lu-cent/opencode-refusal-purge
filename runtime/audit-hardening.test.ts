import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createAuditWriter } from "./audit.ts"
import { redactSecrets } from "../lib.ts"

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-audit-hardening-"))
}

function readLines(file: string): any[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}

const PAD = "x".repeat(120)

test("audit writer bounds log size and keeps writing when rotation rename fails", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const blocker = file + ".1"
  // A directory at audit.log.1 makes renameSync(file, file + ".1") fail on every
  // platform (EISDIR/ENOTDIR/EPERM), reproducing a permanently blocked rotation.
  fs.mkdirSync(blocker)
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 260 })
  for (let i = 1; i <= 12; i++) {
    assert.doesNotThrow(() => writer.write(`e${i}`, { pad: PAD }))
  }
  assert.equal(fs.statSync(blocker).isDirectory(), true)
  assert.equal(fs.statSync(file).size <= 260, true, `audit log grew past maxBytes: ${fs.statSync(file).size}`)
  // Each failed rotation degrades to truncating in place instead of appending forever.
  assert.deepEqual(readLines(file).map((l) => l.event), ["e12"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer skips the rename during rotation cooldown and retries after it", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const blocker = file + ".1"
  fs.mkdirSync(blocker)
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 260, rotateRetryMs: 60_000 })
  writer.write("e1", { pad: PAD })
  writer.write("e2", { pad: PAD }) // rename fails -> cooldown starts, truncate fallback
  assert.equal(fs.statSync(blocker).isDirectory(), true)
  assert.deepEqual(readLines(file).map((l) => l.event), ["e2"])

  // Removing the blocker does not make the next write retry the rename while
  // the cooldown is still active: it truncates in place instead.
  fs.rmdirSync(blocker)
  writer.write("e3", { pad: PAD })
  assert.equal(fs.existsSync(blocker), false)
  assert.deepEqual(readLines(file).map((l) => l.event), ["e3"])
  assert.equal(fs.statSync(file).size <= 260, true)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer retries rotation once the cooldown allows it (rotateRetryMs=0)", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const blocker = file + ".1"
  fs.mkdirSync(blocker)
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 260, rotateRetryMs: 0 })
  writer.write("e1", { pad: PAD })
  writer.write("e2", { pad: PAD }) // blocked rename -> in-place fallback keeps e2
  assert.equal(fs.statSync(blocker).isDirectory(), true)
  assert.deepEqual(readLines(file).map((l) => l.event), ["e2"])

  fs.rmdirSync(blocker)
  writer.write("e3", { pad: PAD }) // rename retried and succeeds
  assert.equal(fs.statSync(blocker).isFile(), true)
  assert.deepEqual(readLines(blocker).map((l) => l.event), ["e2"])
  assert.deepEqual(readLines(file).map((l) => l.event), ["e3"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer redacts secrets recursively in fields while keeping envelope and primitives intact", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 8192 })
  writer.write("probe", {
    sessionID: "s1",
    header: "Authorization: Bearer abc123def456",
    nested: { cmd: "curl -u admin:hunter2 https://example.test", items: ["token=supersecret1234", 42, true, null] },
    aws: "AKIAIOSFODNN7EXAMPLE",
    hex: "0123456789abcdef0123456789abcdef",
  })
  writer.write("envelope", { event: "spoofed", ts: "1999-01-01T00:00:00.000Z", note: "keep" })
  const lines = readLines(file)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].event, "probe")
  assert.equal(typeof lines[0].ts, "string")
  assert.equal(lines[0].sessionID, "s1")
  assert.equal(lines[0].header, "Authorization: Bearer ***")
  assert.equal(lines[0].nested.cmd, "curl -u *** https://example.test")
  assert.deepEqual(lines[0].nested.items, ["token=***", 42, true, null])
  assert.equal(lines[0].aws, "***")
  assert.equal(lines[0].hex, "***")

  const raw = fs.readFileSync(file, "utf8")
  for (const secret of ["abc123def456", "hunter2", "supersecret1234", "AKIAIOSFODNN7EXAMPLE", "0123456789abcdef0123456789abcdef"]) {
    assert.equal(raw.includes(secret), false, secret)
  }
  assert.equal(lines[1].event, "envelope")
  assert.equal(lines[1].note, "keep")
  assert.notEqual(lines[1].ts, "1999-01-01T00:00:00.000Z")
  assert.equal(raw.includes("spoofed"), false)
  assert.equal(raw.includes("1999-01-01"), false)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer drops redaction/serialization failures without throwing or breaking later writes", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1")

  const cyclic: Record<string, unknown> = { a: 1 }
  cyclic.self = cyclic
  const throwingGetter: Record<string, unknown> = {}
  Object.defineProperty(throwingGetter, "boom", {
    enumerable: true,
    get() {
      throw new Error("getter boom")
    },
  })
  const throwingToJSON = {
    toJSON() {
      throw new Error("tojson boom")
    },
  }
  const deepCyclic: Record<string, unknown> = { arr: [] }
  ;(deepCyclic.arr as unknown[]).push(deepCyclic)

  assert.doesNotThrow(() => writer.write("cyclic", cyclic))
  assert.doesNotThrow(() => writer.write("deep-cyclic", deepCyclic))
  assert.doesNotThrow(() => writer.write("getter", throwingGetter))
  assert.doesNotThrow(() => writer.write("tojson", throwingToJSON))
  assert.doesNotThrow(() => writer.write("bigint", { n: 10n }))
  assert.doesNotThrow(() => writer.write("nested-bigint", { nested: { n: 10n } }))
  writer.write("e2")
  assert.deepEqual(readLines(file).map((l) => l.event), ["e1", "e2"])
  assert.equal(fs.existsSync(file + ".1"), false)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer swallows isEnabled/maxBytes callback failures and recovers", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  let throwEnabled = true
  let throwMax = true
  const writer = createAuditWriter({
    file,
    isEnabled: () => {
      if (throwEnabled) throw new Error("enabled boom")
      return true
    },
    maxBytes: () => {
      if (throwMax) throw new Error("max boom")
      return 4096
    },
  })
  assert.doesNotThrow(() => writer.write("e0")) // isEnabled throws -> skipped
  throwEnabled = false
  assert.doesNotThrow(() => writer.write("e1")) // maxBytes throws -> line dropped, fd closed
  throwMax = false
  assert.doesNotThrow(() => writer.write("e2"))
  assert.deepEqual(readLines(file).map((l) => l.event), ["e2"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer refuses to follow a symlinked audit.log", (t) => {
  const root = makeTempDir()
  const victim = path.join(root, "victim.txt")
  const file = path.join(root, "audit.log")
  fs.writeFileSync(victim, "original\n", "utf8")
  let linked = true
  try {
    fs.symlinkSync(victim, file, "file")
  } catch {
    linked = false
  }
  if (!linked) {
    t.skip("symlinks are not available on this platform")
    fs.rmSync(root, { recursive: true, force: true })
    return
  }
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  assert.doesNotThrow(() => writer.write("loaded", { version: "x", note: "Authorization: Bearer abc123def456" }))
  assert.doesNotThrow(() => writer.write("again"))
  writer.close()
  assert.equal(fs.readFileSync(victim, "utf8"), "original\n")
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true)
  fs.rmSync(root, { recursive: true, force: true })
})

test("two audit writers append valid interleaved lines", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const w1 = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 1 << 20 })
  const w2 = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 1 << 20 })
  for (let i = 0; i < 8; i++) {
    w1.write("w1", { i })
    w2.write("w2", { i })
  }
  w1.close()
  w2.close()
  const lines = readLines(file)
  assert.equal(lines.length, 16)
  assert.deepEqual(
    lines.filter((l) => l.event === "w1").map((l) => l.i),
    [0, 1, 2, 3, 4, 5, 6, 7],
  )
  assert.deepEqual(
    lines.filter((l) => l.event === "w2").map((l) => l.i),
    [0, 1, 2, 3, 4, 5, 6, 7],
  )
  fs.rmSync(root, { recursive: true, force: true })
})

test("redactSecrets covers AWS key ids, bare Authorization, x-api-key, Digest, quoted values and mysql -p", () => {
  const samples: Array<[string, string]> = [
    ["aws access key AKIAIOSFODNN7EXAMPLE in log", "AKIAIOSFODNN7EXAMPLE"],
    ["Authorization: abc123tokenvalue", "abc123tokenvalue"],
    ["authorization: lowercase-bare-token", "lowercase-bare-token"],
    ["token: plain-secret-value", "plain-secret-value"],
    ["x-api-key: header-secret-123", "header-secret-123"],
    ["curl --user=admin:hunter2 https://example.test", "hunter2"],
    ["mysql -u root -p'hunter2' app", "hunter2"],
    ["mysql -uroot -pshortpw app", "shortpw"],
    ['password: "hunter2"', "hunter2"],
    ['{"token": "abc-def-123"}', "abc-def-123"],
    ['MY_SECRET="quoted secret value"', "quoted secret value"],
  ]
  for (const [input, secret] of samples) {
    const out = redactSecrets(input)
    assert.equal(out.includes(secret), false, `${input} -> ${out}`)
  }
  const digest =
    'Authorization: Digest username="Mufasa", realm="realm@host", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", response="6629fae49393a05397450978507c4ef1"'
  const digestOut = redactSecrets(digest)
  for (const secret of ["Mufasa", "realm@host", "dcd98b7102dd2f0e8b11d0f600bfb0c093", "6629fae49393a05397450978507c4ef1"]) {
    assert.equal(digestOut.includes(secret), false, secret)
  }
  // Idempotent: re-redacting masked output changes nothing.
  for (const input of [...samples.map(([s]) => s), digest]) {
    const once = redactSecrets(input)
    assert.equal(redactSecrets(once), once, input)
  }
})

test("redactSecrets leaves ordinary words and non-secret flags alone", () => {
  const unchanged = [
    "authorization 流程已确认",
    "The authorization flow works.",
    "Bearer authentication is required",
    "the bearer of bad news",
    "tokenize the input string",
    "The secret is out",
    "password prompt shown",
    "mkdir -p out/docs",
    "mysql -p -u root",
    "ssh -p 22 host",
  ]
  for (const input of unchanged) assert.equal(redactSecrets(input), input, input)
})
