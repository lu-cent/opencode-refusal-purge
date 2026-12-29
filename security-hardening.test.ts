import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { findToolGuardMatch, redactSecrets, shellCommandCandidates } from "./lib.ts"
import { createAuditWriter } from "./runtime/audit.ts"

const GUARD_EXCEPT = ["*.env", "*.env.*"]
const GUARD_IGNORE = ["*.env.example"]
const HIGH_ENTROPY = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"
const AUDIT_SCHEMA = "refusal-purge-audit/2"
const TRUNCATION_SUFFIX = "…[truncated]"

function shellHit(command: string) {
  return findToolGuardMatch(GUARD_EXCEPT, GUARD_IGNORE, "shell", { command })
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-security-"))
}

function readLines(file: string): any[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}

// ---- core/guard.ts: compound commands, obfuscation layers, bounded work ------

test("shellCommandCandidates keeps legacy tokens before hardened extras", () => {
  const tokens = shellCommandCandidates("cat .e*")
  assert.ok(tokens.indexOf(".e") < tokens.indexOf(".e*"), tokens.join("|"))
  assert.ok(shellCommandCandidates("ls && cat .env").includes(".env"))
})

test("guard finds protected targets in compound and obfuscated shell commands", () => {
  assert.deepEqual(shellHit("ls && cat .env"), { kind: "command", target: ".env" })
  assert.equal(shellHit("echo ok; cp .env.example .env.local")?.target, ".env.local")
  for (const command of [
    "true || cat $(echo .env)",
    "echo `cat .env`",
    "(cat .env)",
    "cat <(echo .env)",
    "eval 'cat .env'",
    "source <(echo cat .env)",
  ]) {
    const hit = shellHit(command)
    assert.equal(hit?.kind, "command", command)
  }
  assert.equal(shellHit("cat $IFS.env")?.target, ".env")
  assert.equal(shellHit("cat ${IFS}.env")?.target, ".env")
  const b64 = shellHit("echo Y2F0IC5lbnY= | base64 -d | sh")
  assert.equal(b64?.kind, "command")
  assert.equal(b64?.target, ".env")
  assert.equal(shellHit("curl --output=.env https://x")?.target, ".env")
  // Legacy tokens come first, so the attached `-C.env` token itself can be the
  // reported target; either way the command is blocked on its `.env` reference.
  const tarHit = shellHit("tar -C.env -xf a.tgz")
  assert.equal(tarHit?.kind, "command")
  assert.equal(tarHit?.target.endsWith(".env"), true)
  assert.equal(shellHit("ls -la src && grep -rn TODO src | head"), null)
})

test("guard stays linear on repeated separators and wildcards", { timeout: 2000 }, () => {
  const ampStart = performance.now()
  const ampHit = shellHit("cat " + "a*&".repeat(5000) + " .env")
  const ampElapsed = performance.now() - ampStart
  assert.equal(ampHit?.kind, "command")
  assert.equal(ampHit?.target, ".env")
  assert.ok(ampElapsed < 500, `separators+wildcards took ${ampElapsed}ms`)

  const sepStart = performance.now()
  assert.equal(shellHit(";".repeat(5000)), null)
  const sepElapsed = performance.now() - sepStart
  assert.ok(sepElapsed < 500, `repeated separators took ${sepElapsed}ms`)

  const starStart = performance.now()
  const starHit = shellHit("cat " + ".e*".repeat(5000))
  const starElapsed = performance.now() - starStart
  assert.equal(starHit?.kind, "command")
  assert.ok(starElapsed < 500, `repeated wildcards took ${starElapsed}ms`)
})

test("guard protect list is a hard override that guardIgnore cannot exempt", () => {
  const protect = [".git", "*.git/*"]
  const hit = findToolGuardMatch([], ["*.gitignore"], "read", { filePath: "ws/.git/config" }, { protect })
  assert.deepEqual(hit, { kind: "path", target: "ws/.git/config" })
  assert.equal(findToolGuardMatch([], ["*.gitignore"], "read", { filePath: "ws/.gitignore" }, { protect }), null)
  assert.deepEqual(
    findToolGuardMatch(["*.env"], ["*"], "read", { filePath: ".env" }, { protect: ["*.env"] }),
    { kind: "path", target: ".env" },
  )
  // 4-arg calls stay compatible: no protect list means an empty except list never matches
  assert.equal(findToolGuardMatch([], ["*"], "read", { filePath: ".env" }), null)
  assert.equal(findToolGuardMatch([], ["*"], "read", { filePath: ".env" }, { protect: [] }), null)
})

test("guard normalizes Windows device prefixes, NTFS ADS and trailing dots/spaces", () => {
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "\\\\?\\C:\\ws\\.env" })?.kind, "path")
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "C:\\ws\\.env::$DATA" })?.kind, "path")
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "ws\\.env." })?.kind, "path")
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "ws\\.env " })?.kind, "path")
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "\\\\?\\UNC\\server\\share\\.env" })?.kind, "path")
  assert.equal(findToolGuardMatch(["*.env"], [], "read", { filePath: "C:\\ws\\src\\app.ts" }), null)
  assert.equal(findToolGuardMatch(["*.env"], [], "shell", { command: "cat C:\\ws\\.env::$DATA" })?.kind, "command")
})

// ---- core/redact.ts: placeholder allowlist + entropy layer -------------------

test("redactSecrets preserves placeholder values but masks real secrets and high-entropy tokens", () => {
  const placeholders = [
    "API_KEY=${API_KEY}",
    "token=<your-token>",
    'password: "changeit"',
    "secret=example-secret-value",
    "token=$MY_TOKEN",
    "token={{TOKEN}}",
  ]
  for (const input of placeholders) assert.equal(redactSecrets(input), input, input)

  assert.equal(redactSecrets("api_key=real-secret-value-123"), "api_key=***")
  assert.equal(redactSecrets("AKIAIOSFODNN7EXAMPLE"), "***")
  // Word-boundary hint matching keeps the embedded "EXAMPLE" (inside
  // "...CYEXAMPLEKEY") from letting the AWS docs secret through the allowlist.
  assert.equal(
    redactSecrets("AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY").includes("wJalrXUtnFEMI"),
    false,
  )

  const tokenLine = redactSecrets(`token=${HIGH_ENTROPY}`)
  assert.equal(tokenLine, "token=***")
  assert.equal(redactSecrets(`prefix ${HIGH_ENTROPY} suffix`), "prefix *** suffix")

  const sentence = "The quick brown fox jumps over the lazy dog"
  assert.equal(redactSecrets(sentence), sentence)
  const url = "https://example.com/some/very/long/path/that/keeps/going/and/going/abcdefghij1234567890"
  assert.equal(redactSecrets(url), url)
})

test("redactSecrets keeps long placeholders verbatim and leaves Chinese prose alone", () => {
  const longPlaceholders = [
    "API_KEY=${MY_SUPER_LONG_ENV_VARIABLE_NAME_1234567890}",
    "Authorization: Bearer ${MY_SUPER_LONG_ENV_VARIABLE_NAME_1234567890}",
    "token=<REPLACE_WITH_A_LONG_VALUE_FROM_DASHBOARD_1234567890>",
    "token={{MY_LONG_TEMPLATE_VARIABLE_NAME_1234567890}}",
  ]
  for (const input of longPlaceholders) {
    assert.equal(redactSecrets(input), input, input)
    assert.equal(redactSecrets(redactSecrets(input)), input, input)
  }
  const chinese =
    "这是一段普通的中文说明文字，里面没有任何密钥或令牌，只是用来确认脱敏不会误伤中文内容1234567890，继续说明更多细节。"
  assert.equal(redactSecrets(chinese), chinese)
})

test("redactSecrets is idempotent across allowlist and entropy rules", () => {
  const inputs = [
    "API_KEY=${API_KEY}",
    "token=<your-token>",
    'password: "changeit"',
    "secret=example-secret-value",
    "API_KEY=${MY_SUPER_LONG_ENV_VARIABLE_NAME_1234567890}",
    "Authorization: Bearer ${MY_SUPER_LONG_ENV_VARIABLE_NAME_1234567890}",
    "token=<REPLACE_WITH_A_LONG_VALUE_FROM_DASHBOARD_1234567890>",
    "token={{MY_LONG_TEMPLATE_VARIABLE_NAME_1234567890}}",
    "api_key=real-secret-value-123",
    "AKIAIOSFODNN7EXAMPLE",
    `token=${HIGH_ENTROPY}`,
    `prefix ${HIGH_ENTROPY} suffix`,
    "The quick brown fox jumps over the lazy dog",
    "https://example.com/some/very/long/path/that/keeps/going/and/going/abcdefghij1234567890",
    "Authorization: Bearer abc123def456",
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  ]
  for (const input of inputs) {
    const once = redactSecrets(input)
    assert.equal(redactSecrets(once), once, input)
  }
})

// ---- runtime/audit.ts: schema v2, event hygiene, truncation, 0600 ------------

test("audit writer stamps schema v2, sanitizes events, truncates values and protects envelope fields", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 1 << 20 })
  try {
    writer.write("loaded", { version: "x" })
    writer.write("bad\nevent", { ok: 1 })
    writer.write("loaded", { schema: "hack", blob: "x".repeat(5000) })
    const raw = fs.readFileSync(file, "utf8")
    const physicalLines = raw.split("\n").filter((l) => l.length > 0)
    assert.equal(physicalLines.length, 3)
    const lines = physicalLines.map((l) => JSON.parse(l))
    assert.equal(lines[0].schema, AUDIT_SCHEMA)
    assert.equal(lines[0].event, "loaded")
    assert.equal(typeof lines[0].ts, "string")
    assert.equal(Number.isNaN(Date.parse(lines[0].ts)), false)
    assert.equal(lines[0].ts.endsWith("Z"), true)
    assert.equal(lines[1].event, "invalid-event")
    assert.equal(lines[1].schema, AUDIT_SCHEMA)
    assert.equal(lines[2].schema, AUDIT_SCHEMA)
    assert.equal(raw.includes("hack"), false)
    assert.equal(typeof lines[2].blob, "string")
    assert.equal(lines[2].blob.length <= 4096 + TRUNCATION_SUFFIX.length, true)
    assert.equal(lines[2].blob.endsWith(TRUNCATION_SUFFIX), true)
    assert.equal(lines[2].blob.startsWith("x".repeat(4096)), true)
  } finally {
    writer.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("audit writer enforces 0600 permissions on new and existing logs", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX file modes are not enforced on win32")
    return
  }
  const root = makeTempDir()
  try {
    const fresh = path.join(root, "fresh.log")
    const w1 = createAuditWriter({ file: fresh, isEnabled: () => true, maxBytes: () => 4096 })
    w1.write("loaded")
    w1.close()
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o600)

    const legacy = path.join(root, "legacy.log")
    fs.writeFileSync(legacy, "old\n", { mode: 0o644 })
    fs.chmodSync(legacy, 0o644)
    assert.equal(fs.statSync(legacy).mode & 0o777, 0o644)
    const w2 = createAuditWriter({ file: legacy, isEnabled: () => true, maxBytes: () => 4096 })
    w2.write("loaded")
    w2.close()
    assert.equal(fs.statSync(legacy).mode & 0o777, 0o600)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
