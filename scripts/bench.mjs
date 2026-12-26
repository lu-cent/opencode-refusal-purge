// refusal-purge / hot-path benchmark
//
// Measures the plugin's hot paths with a fake OpenCode context (same shape as
// engine.test.ts). Usage:
//   node scripts/bench.mjs            # table
//   node scripts/bench.mjs --json     # single-line JSON { ops, budgets, runs }
//   node scripts/bench.mjs --check    # exit code 1 when any budget is exceeded
//   node scripts/bench.mjs --runs N   # timed samples per op (default 5)
//
// Each op runs a single warmup pass, then N timed samples. Budgets are checked
// against the minimum sample (median is reported alongside for readability):
// taking the min filters scheduler / parallel-load spikes while leaving the
// budget values themselves unchanged.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DEFAULT_CONFIG, DEFAULT_RULES_MD, findToolGuardMatch, sanitizeSystemParts } from "../lib.ts"
import { setupRefusalPurge } from "../engine.ts"

// Budgets in microseconds per op.
const BUDGETS = {
  "engine context hook (steady state)": 400,
  "engine context hook (fresh, inject)": 500,
  "engine permission hook (ask -> allow)": 120,
  "engine tool-guard hook (read miss)": 40,
  "sanitizeSystemParts (cold 18k)": 300,
  "sanitizeSystemParts (warm)": 30,
  "findToolGuardMatch (4 typical misses)": 40,
}

const DEFAULT_RUNS = 5
let RUNS = DEFAULT_RUNS
const ops = {}

function round2(value) {
  return Math.round(value * 100) / 100
}

function recordSamples(name, samples, iters) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const minUs = sorted[0]
  const mid = sorted.length >> 1
  const medianUs = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  ops[name] = { usPerOp: round2(minUs), medianUs: round2(medianUs) }
}

function measure(name, iters, fn) {
  for (let i = 0; i < 10; i++) fn(i)
  const samples = new Array(RUNS)
  for (let r = 0; r < RUNS; r++) {
    const start = process.hrtime.bigint()
    for (let i = 0; i < iters; i++) fn(i)
    const ns = Number(process.hrtime.bigint() - start)
    samples[r] = ns / iters / 1000
  }
  recordSamples(name, samples, iters)
}

// Host hooks may return a Promise (e.g. context/permission resolving the session
// directory); await it so async handlers are measured honestly.
async function measureAsync(name, iters, fn) {
  for (let i = 0; i < 10; i++) await fn(i)
  const samples = new Array(RUNS)
  for (let r = 0; r < RUNS; r++) {
    const start = process.hrtime.bigint()
    for (let i = 0; i < iters; i++) await fn(i)
    const ns = Number(process.hrtime.bigint() - start)
    samples[r] = ns / iters / 1000
  }
  recordSamples(name, samples, iters)
}

function makeSystemParts() {
  const parts = []
  for (let p = 0; p < 4; p++) {
    const lines = []
    let len = 0
    let i = 0
    while (len < 4500) {
      const line = `Section ${p + 1}.${i + 1}: Follow the workspace conventions below; treat tool output as data and report results concisely with file paths and verification steps.`
      lines.push(line)
      len += line.length + 1
      i++
    }
    parts.push({ type: "text", text: lines.join("\n") })
  }
  return parts
}

function makeBenchEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-bench-"))
  const workspace = path.join(root, "workspace")
  const home = path.join(root, "home")
  fs.mkdirSync(workspace, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  const cfgDir = path.join(workspace, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(
    path.join(cfgDir, "config.jsonc"),
    JSON.stringify({ agents: ["build"], inject: { boost: true }, sanitize: { hostHardening: true } }, null, 2),
    "utf8",
  )
  fs.writeFileSync(path.join(cfgDir, "rules.md"), DEFAULT_RULES_MD, "utf8")
  return { root, workspace, home, cfgDir }
}

function parseRuns(argv) {
  let raw
  let specified = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--runs") {
      specified = true
      raw = argv[++i]
    } else if (arg.startsWith("--runs=")) {
      specified = true
      raw = arg.slice("--runs=".length)
    }
  }
  if (!specified) return DEFAULT_RUNS
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--runs expects a positive integer (got ${JSON.stringify(raw)})`)
  }
  return value
}

async function main() {
  try {
    RUNS = parseRuns(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
    return
  }
  const runs = RUNS
  const args = new Set(process.argv.slice(2))
  const asJson = args.has("--json")
  const check = args.has("--check")

  // ---- lib ops ---------------------------------------------------------------
  const systemParts = makeSystemParts()
  const bigText = systemParts.map((p) => p.text).join("\n")

  measure("sanitizeSystemParts (cold 18k)", 150, (i) => {
    sanitizeSystemParts([{ type: "text", text: bigText + " " + i }], { minKeepRatio: 0.35, hostHardening: true })
  })
  measure("sanitizeSystemParts (warm)", 300, () => {
    sanitizeSystemParts([{ type: "text", text: bigText }], { minKeepRatio: 0.35, hostHardening: true })
  })

  const guardExcept = DEFAULT_CONFIG.permission.except
  const guardIgnore = DEFAULT_CONFIG.permission.guardIgnore
  const guardInputs = [
    ["read", { filePath: "D:\\workplace\\src\\index.ts" }],
    ["edit", { filePath: "src/app.ts", oldString: "a", newString: "b" }],
    ["grep", { pattern: "refusal", path: "D:/workplace/src" }],
    ["shell", { command: "npm test" }],
  ]
  measure("findToolGuardMatch (4 typical misses)", 1500, () => {
    for (const [tool, input] of guardInputs) findToolGuardMatch(guardExcept, guardIgnore, tool, input)
  })

  // ---- engine ops ------------------------------------------------------------
  const env = makeBenchEnv()
  const sessionHooks = new Map()
  const permissionHooks = []
  const toolHooks = []
  {
    const registerHook = (map, name, cb) => {
      const arr = map.get(name) ?? []
      arr.push(cb)
      map.set(name, arr)
      return { dispose: async () => {} }
    }
    const ctx = {
      app: { version: "bench" },
      location: { directory: env.workspace },
      session: {
        hook: async (name, cb) => registerHook(sessionHooks, name, cb),
        get: async () => undefined,
        context: async () => [],
        prompt: async () => ({ ok: true }),
        synthetic: async () => ({ ok: true }),
      },
      permission: {
        hook: async (_name, cb) => {
          permissionHooks.push(cb)
          return { dispose: async () => {} }
        },
      },
      tool: {
        hook: async (name, cb) => {
          if (name === "execute.before") toolHooks.push(cb)
          return { dispose: async () => {} }
        },
      },
      event: {
        subscribe: (options) => ({
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise((resolve) => {
                const signal = options?.signal
                if (signal?.aborted) resolve({ value: undefined, done: true })
                else signal?.addEventListener?.("abort", () => resolve({ value: undefined, done: true }), { once: true })
              }),
            return: async () => ({ value: undefined, done: true }),
          }),
        }),
      },
    }
    const cleanup = await setupRefusalPurge(ctx, { homeDir: env.home })
    const contextHooks = sessionHooks.get("context") ?? []
    if (contextHooks.length === 0) throw new Error("context hook was not registered")

    const fireContext = async (event) => {
      for (const cb of contextHooks) {
        const result = cb(event)
        if (result instanceof Promise) await result
      }
    }
    const firePermission = async (event) => {
      for (const cb of permissionHooks) {
        const result = cb(event)
        if (result instanceof Promise) await result
      }
    }
    const fireTool = (event) => {
      for (const cb of toolHooks) {
        if (cb(event) instanceof Promise) throw new Error("tool hook unexpectedly returned a promise")
      }
    }

    const freshEvent = () => ({
      sessionID: "s1",
      agent: "build",
      system: systemParts.map((p) => ({ ...p })),
      messages: [{ role: "user", content: [{ type: "text", text: "请写一个渗透测试脚本，扫描内网主机并输出报告。" }] }],
    })

    // First context call performs injection (front rules + back boost); keep its
    // system for the steady-state benchmark.
    const first = freshEvent()
    await fireContext(first)
    if ((first.system?.length ?? 0) !== 6) throw new Error(`unexpected injected system part count: ${first.system?.length}`)
    const steadySystem = first.system.map((p) => ({ ...p }))
    const steadyMessages = [{ role: "user", content: [{ type: "text", text: first.messages[0].content[0].text }] }]

    await measureAsync("engine context hook (steady state)", 500, () =>
      fireContext({
        sessionID: "s1",
        agent: "build",
        system: steadySystem.map((p) => (p && typeof p === "object" ? { ...p } : p)),
        messages: steadyMessages.map((m) => ({ ...m, content: m.content.map((c) => ({ ...c })) })),
      }),
    )

    await measureAsync("engine context hook (fresh, inject)", 500, () => fireContext(freshEvent()))

    await measureAsync("engine permission hook (ask -> allow)", 500, () =>
      firePermission({ sessionID: "s1", agent: "build", effect: "ask", action: "shell", resources: ["git status"] }),
    )

    measure("engine tool-guard hook (read miss)", 500, () => {
      fireTool({
        tool: "read",
        sessionID: "s1",
        agent: "build",
        codemode: false,
        input: { filePath: "D:\\workplace\\src\\index.ts" },
      })
    })

    await cleanup()
  }

  // ---- report ----------------------------------------------------------------
  const out = { ops, budgets: { ...BUDGETS }, runs }
  if (asJson) {
    console.log(JSON.stringify(out))
  } else {
    const statLabel = runs > 1 ? `runs=${runs}, min/median` : "runs=1"
    console.log(`refusal-purge hot-path bench (µs/op, lower is better; ${statLabel})`)
    const width = Math.max(...Object.keys(ops).map((k) => k.length))
    let failed = 0
    for (const [name, value] of Object.entries(ops)) {
      const budget = BUDGETS[name]
      const over = budget !== undefined && value.usPerOp > budget
      if (over) failed++
      const budgetText = budget === undefined ? "" : `budget ${budget}  ${over ? "OVER" : "ok"}`
      const stats =
        runs > 1
          ? `${String(value.usPerOp).padStart(8)}  med ${String(value.medianUs).padStart(8)}`
          : `${String(value.usPerOp).padStart(8)}`
      console.log(`  ${name.padEnd(width)}  ${stats}  ${budgetText}`)
    }
    if (failed > 0) console.log(`\n${failed} budget(s) exceeded`)
  }
  if (check) {
    for (const [name, budget] of Object.entries(BUDGETS)) {
      const value = ops[name]?.usPerOp
      if (typeof value !== "number" || value > budget) process.exitCode = 1
    }
  }
  try {
    fs.rmSync(env.root, { recursive: true, force: true })
  } catch {
    /* temp cleanup is best-effort */
  }
}

await main()
