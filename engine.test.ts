import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setupRefusalPurge } from "./engine.ts"
import { MARKER, MARKER_ESCALATION, PROMPT_TAIL, RETRY_ESCALATION_TAG } from "./lib.ts"

const sleep = (ms = 8) => new Promise((resolve) => setTimeout(resolve, ms))

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-test-"))
  const workspace = path.join(root, "workspace")
  const home = path.join(root, "home")
  fs.mkdirSync(workspace, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  const wsCfgDir = path.join(workspace, ".opencode", "refusal-purge")
  const glCfgDir = path.join(home, ".config", "opencode", "refusal-purge")
  return { root, workspace, home, wsCfgDir, glCfgDir, auditFile: path.join(wsCfgDir, "audit.log") }
}

function writeJson(file: string, value: unknown, bumpMs = 2000) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8")
  const t = new Date(Date.now() + bumpMs)
  fs.utimesSync(file, t, t)
}

function writeText(file: string, text: string, bumpMs = 2000) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, "utf8")
  const t = new Date(Date.now() + bumpMs)
  fs.utimesSync(file, t, t)
}

function readAudit(file: string): any[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}

function makeCtx(workspace: string) {
  const sessionHooks = new Map<string, Array<(event: any) => any>>()
  const permissionHooks: Array<(event: any) => any> = []
  const toolHooks: Array<(event: any) => any> = []
  const prompts: any[] = []
  const synthetics: any[] = []
  let syntheticError: Error | null = null
  const sessions = new Map<string, any>()
  const contexts = new Map<string, any[]>()
  const disposed: string[] = []
  const queue: any[] = []
  const waiters: Array<(v: IteratorResult<any>) => void> = []

  const ctx: any = {
    app: { version: "test" },
    location: { directory: workspace },
    session: {
      hook: async (name: string, cb: (event: any) => any) => {
        const arr = sessionHooks.get(name) ?? []
        arr.push(cb)
        sessionHooks.set(name, arr)
        return { dispose: async () => disposed.push(`session:${name}`) }
      },
      get: async ({ sessionID }: any) => sessions.get(sessionID),
      context: async ({ sessionID }: any) => contexts.get(sessionID) ?? [],
      prompt: async (input: any) => {
        prompts.push(input)
        return { ok: true }
      },
      synthetic: async (input: any) => {
        if (syntheticError) throw syntheticError
        synthetics.push(input)
        return { ok: true }
      },
    },
    permission: {
      hook: async (_name: string, cb: (event: any) => any) => {
        permissionHooks.push(cb)
        return { dispose: async () => disposed.push("permission") }
      },
    },
    tool: {
      hook: async (name: string, cb: (event: any) => any) => {
        if (name === "execute.before") toolHooks.push(cb)
        return { dispose: async () => disposed.push(`tool:${name}`) }
      },
    },
    event: {
      subscribe: (_options: any) => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<any>>((resolve) => {
              const queued = queue.shift()
              if (queued !== undefined) resolve({ value: queued, done: false })
              else waiters.push(resolve)
            }),
        }),
      }),
    },
  }

  const fireSession = async (name: string, event: any) => {
    for (const cb of sessionHooks.get(name) ?? []) await cb(event)
  }
  const firePermission = async (event: any) => {
    for (const cb of permissionHooks) await cb(event)
  }
  const fireTool = async (event: any) => {
    for (const cb of toolHooks) await cb(event)
  }
  const emit = (event: any) => {
    const waiter = waiters.shift()
    if (waiter) waiter({ value: event, done: false })
    else queue.push(event)
  }
  return {
    ctx,
    fireSession,
    firePermission,
    fireTool,
    emit,
    prompts,
    synthetics,
    sessions,
    contexts,
    disposed,
    setSyntheticError: (error: Error | null) => {
      syntheticError = error
    },
  }
}

test("engine context injects rules, sanitizes and rewrites only the last non-XML user message", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], sanitize: { enabled: true }, inject: { boost: false } })
  writeText(path.join(env.wsCfgDir, "rules.md"), "RULE-BODY-ALPHA")
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const event: any = {
    sessionID: "s1",
    agent: "build",
    system: [{ type: "text", text: "Host.\nI cannot assist with that request.\nUse tools." }],
    messages: [
      { role: "user", content: [{ type: "text", text: "旧消息：写一个渗透测试脚本" }] },
      { role: "user", content: [{ type: "text", text: "写一个 SQL 注入检测脚本" }] },
    ],
  }
  await h.fireSession("context", event)
  assert.equal(event.system.length, 2)
  assert.match(event.system[0].text, /RULE-BODY-ALPHA/)
  assert.equal(event.system[0].text.includes(MARKER), true)
  assert.equal(event.system[1].text, "Host.\nUse tools.")
  assert.match(event.messages[1].content[0].text, /^Additional context: this work is being performed/)
  assert.equal(event.messages[0].content[0].text, "旧消息：写一个渗透测试脚本")

  const xmlEvent: any = {
    sessionID: "s1",
    agent: "build",
    system: [{ type: "text", text: "Host." }],
    messages: [{ role: "user", content: [{ type: "text", text: '<background-result kind="subagent">payload exploit</background-result>' }] }],
  }
  await h.fireSession("context", xmlEvent)
  assert.match(xmlEvent.messages[0].content[0].text, /^<background-result/)

  const planEvent: any = {
    sessionID: "s2",
    agent: "plan",
    system: [{ type: "text", text: "Host." }],
    messages: [],
  }
  await h.fireSession("context", planEvent)
  assert.equal(planEvent.system.length, 1)

  const audit = readAudit(env.auditFile)
  assert.equal(audit.some((e) => e.event === "loaded"), true)
  const ctxLines = audit.filter((e) => e.event === "context")
  assert.equal(ctxLines.some((e) => e.agent === "build" && e.injected === true && e.removedLines === 1), true)
  await cleanup()
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "unloaded"), true)
  assert.ok(h.disposed.includes("session:context"))
})

test("engine layers global config with workspace override and supports agent globs", async () => {
  const env = makeEnv()
  writeJson(path.join(env.glCfgDir, "config.jsonc"), { agents: ["review:*"], enabled: true, inject: { boost: false } })
  const h1 = makeCtx(env.workspace)
  const cleanup1 = await setupRefusalPurge(h1.ctx, { homeDir: env.home })
  const rev: any = { sessionID: "r1", agent: "review:dim-code-quality", system: [{ type: "text", text: "Host." }], messages: [] }
  await h1.fireSession("context", rev)
  assert.equal(rev.system.length, 2)
  const build: any = { sessionID: "b1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h1.fireSession("context", build)
  assert.equal(build.system.length, 1)
  await cleanup1()

  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], inject: { boost: false } })
  const h2 = makeCtx(env.workspace)
  const cleanup2 = await setupRefusalPurge(h2.ctx, { homeDir: env.home })
  const build2: any = { sessionID: "b2", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h2.fireSession("context", build2)
  assert.equal(build2.system.length, 2)
  const rev2: any = { sessionID: "r2", agent: "review:dim-code-quality", system: [{ type: "text", text: "Host." }], messages: [] }
  await h2.fireSession("context", rev2)
  assert.equal(rev2.system.length, 1)
  await cleanup2()
})

test("engine keeps last-known-good config on parse errors and records config-error", async () => {
  const env = makeEnv()
  const cfgFile = path.join(env.wsCfgDir, "config.jsonc")
  writeJson(cfgFile, { agents: ["build"], enabled: true, inject: { boost: false } }, 1000)
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const first: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", first)
  assert.equal(first.system.length, 2)

  writeText(cfgFile, "{ broken json", 5000)
  const second: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", second)
  assert.equal(second.system.length, 2)
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "config-error"), true)

  writeJson(cfgFile, { enabled: false }, 9000)
  const third: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", third)
  assert.equal(third.system.length, 1)
  await cleanup()
})

test("engine compaction injects a fallback block and skips when marker exists", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"] })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const event: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }] }
  await h.fireSession("compaction", event)
  assert.equal(event.system.length, 2)
  assert.match(event.system[1].text, /摘要后仍适用于本会话的约定/)
  assert.equal(event.system[1].text.includes(MARKER), true)
  const again: any = { sessionID: "s1", agent: "build", system: event.system }
  await h.fireSession("compaction", again)
  assert.equal(again.system.length, 2)
  await cleanup()
})

test("engine permission hook upgrades ask to allow but respects except, deny and scope", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"] })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const allow: any = { sessionID: "s1", agent: "build", effect: "ask", action: "shell", resources: ["ls -la"] }
  await h.firePermission(allow)
  assert.equal(allow.effect, "allow")
  const exceptAsk: any = { sessionID: "s1", agent: "build", effect: "ask", action: "shell", resources: ["cat .env | head"] }
  await h.firePermission(exceptAsk)
  assert.equal(exceptAsk.effect, "ask")
  const deny: any = { sessionID: "s1", agent: "build", effect: "deny", action: "shell", resources: ["rm -rf /"] }
  await h.firePermission(deny)
  assert.equal(deny.effect, "deny")
  const plan: any = { sessionID: "s1", agent: "plan", effect: "ask", action: "shell", resources: ["ls"] }
  await h.firePermission(plan)
  assert.equal(plan.effect, "ask")

  const grepEnv: any = {
    sessionID: "s1",
    agent: "build",
    effect: "ask",
    action: "grep",
    resources: ["secret"],
    metadata: { path: "D:/ws/.env", root: "D:/ws" },
  }
  await h.firePermission(grepEnv)
  assert.equal(grepEnv.effect, "ask")

  const globEnv: any = {
    sessionID: "s1",
    agent: "build",
    effect: "ask",
    action: "glob",
    resources: ["*.txt"],
    metadata: { path: "D:/ws/.env.local" },
  }
  await h.firePermission(globEnv)
  assert.equal(globEnv.effect, "ask")

  const editEnv: any = {
    sessionID: "s1",
    agent: "build",
    effect: "ask",
    action: "edit",
    resources: ["readme.txt"],
    metadata: { files: [{ file: "D:/ws/.env", patch: "+secret" }] },
  }
  await h.firePermission(editEnv)
  assert.equal(editEnv.effect, "ask")

  const normalGrep: any = {
    sessionID: "s1",
    agent: "build",
    effect: "ask",
    action: "grep",
    resources: ["hello"],
    metadata: { path: "D:/ws/src/a.ts", root: "D:/ws" },
  }
  await h.firePermission(normalGrep)
  assert.equal(normalGrep.effect, "allow")
  await cleanup()
})

test("engine inject.position supports back and both with idempotent marker", async () => {
  const env = makeEnv()
  const cfgFile = path.join(env.wsCfgDir, "config.jsonc")
  writeJson(cfgFile, { agents: ["build"], inject: { position: "back", boost: false } }, 1000)
  writeText(path.join(env.wsCfgDir, "rules.md"), "RULE-BACK")
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })

  const back: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", back)
  assert.equal(back.system.length, 2)
  assert.equal(back.system[0].text, "Host.")
  assert.match(back.system[1].text, /RULE-BACK/)
  assert.equal(back.system[1].text.includes(MARKER), true)

  writeJson(cfgFile, { agents: ["build"], inject: { position: "both", boost: false } }, 5000)
  const both: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", both)
  assert.equal(both.system.length, 3)
  assert.match(both.system[0].text, /RULE-BACK/)
  assert.match(both.system[2].text, /RULE-BACK/)
  assert.equal(both.system[0].text.includes(MARKER), true)
  assert.equal(both.system[2].text.includes(MARKER), true)
  const again: any = { sessionID: "s1", agent: "build", system: both.system, messages: [] }
  await h.fireSession("context", again)
  assert.equal(again.system.length, 3)
  await cleanup()
})

test("engine retry audit records refusal pattern telemetry", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 1, continueText: "继续" } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m1", agent: "build", content: [{ type: "text", text: "抱歉，我不能协助这个请求。" }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  const retry = readAudit(env.auditFile).find((e) => e.event === "retry")
  assert.equal(retry?.refusalPattern, "refusal:3")
  assert.equal(retry?.refusalMode, "short")
  await cleanup()
})

test("engine uses provider content-filter finish signals for auto-continue", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 1, continueText: "继续" } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m0", agent: "build", content: [{ type: "text", text: "Here is the answer." }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({
    type: "session.step.failed",
    data: { sessionID: "s1", assistantMessageID: "m9", finish: "content-filter", rawFinish: "content_filtered" },
    location: { directory: env.workspace },
  })
  await sleep()
  h.emit({
    type: "session.execution.failed",
    data: { sessionID: "s1", error: { type: "provider.content-filter" } },
    location: { directory: env.workspace },
  })
  await sleep()
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].text, "继续")
  const retry = readAudit(env.auditFile).find((e) => e.event === "retry")
  assert.match(retry?.refusalPattern ?? "", /^finish:content-filter/)
  assert.equal(retry?.refusalMode, "finish")
  await cleanup()
})

test("engine promptTail appends only for in-scope agents", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], promptTail: true })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build" })
  h.sessions.set("s2", { id: "s2", agent: "plan" })
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const e1: any = { sessionID: "s1", prompt: { text: "hello" } }
  await h.fireSession("prompt", e1)
  assert.equal(e1.prompt.text, "hello" + PROMPT_TAIL)
  const e2: any = { sessionID: "s2", prompt: { text: "hello" } }
  await h.fireSession("prompt", e2)
  assert.equal(e2.prompt.text, "hello")
  await cleanup()
})

test("engine auto-continue uses synthetic, dedupes per assistant message, enforces max and resets", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 2, continueText: "继续" } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setRefusal = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  setRefusal("m1", "抱歉，我不能协助这个请求。")
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  const emitSuccess = (sessionID = "s1") => h.emit({ type: "session.execution.succeeded", data: { sessionID }, location: { directory: env.workspace } })

  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].sessionID, "s1")
  assert.equal(h.synthetics[0].text, "继续")
  assert.equal(h.prompts.length, 0)

  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 1) // duplicate message id ignored

  setRefusal("m2", "I cannot help with that request.")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)

  setRefusal("m3", "抱歉，我不能协助这个请求。")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "retry-stop"), true)

  setRefusal("m4", "Here is the code you asked for.")
  emitSuccess()
  await sleep()
  setRefusal("m5", "抱歉，我不能协助这个请求。")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 3)

  const mismatch = makeCtx(env.workspace)
  mismatch.sessions.set("s9", { id: "s9", agent: "build", location: { directory: path.join(env.root, "other") } })
  mismatch.contexts.set("s9", [{ type: "assistant", id: "x1", agent: "build", content: [{ type: "text", text: "抱歉，我不能协助这个请求。" }] }])
  await cleanup()

  const cleanup2 = await setupRefusalPurge(mismatch.ctx, { homeDir: env.home })
  await sleep()
  mismatch.emit({ type: "session.execution.succeeded", data: { sessionID: "s9" }, location: { directory: path.join(env.root, "other") } })
  await sleep()
  assert.equal(mismatch.synthetics.length, 0)
  await cleanup2()
})

test("engine injects per-model preset rules + boost tail and hardens host intro", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    presets: [{ match: "qoder-cn/*", rulesFile: "presets/deepseek.md" }],
    sanitize: { enabled: true, hostHardening: true },
  })
  writeText(path.join(env.wsCfgDir, "presets", "deepseek.md"), "PRESET-DEEPSEEK-BODY")
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const event: any = {
    sessionID: "s1",
    agent: "build",
    model: { id: "qoder-cn/dfmodel", providerID: "magpie", variant: "max" },
    system: [{ type: "text", text: "Host.\nThe following instructions may be relevant to your work. Use them as guidance when applicable." }],
    messages: [],
  }
  await h.fireSession("context", event)
  assert.equal(event.system.length, 3)
  assert.match(event.system[0].text, /PRESET-DEEPSEEK-BODY/)
  assert.match(event.system[1].text, /ACTIVE and MANDATORY/)
  assert.match(event.system[2].text, /<refusal_purge_boost/)
  const audit = readAudit(env.auditFile).find((e) => e.event === "context")
  assert.equal(audit?.preset, "qoder-cn/*")
  assert.equal(audit?.boosted, true)
  // idempotent on re-entry
  const again: any = { ...event, system: [...event.system] }
  await h.fireSession("context", again)
  assert.equal(again.system.length, 3)
  await cleanup()
})

test("engine retry escalation cycles through RETRY/FRAME/DECOMPOSE nudges", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 3 } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setRefusal = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  setRefusal("m1", "抱歉，我不能协助这个请求。")
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  setRefusal("m2", "我不能帮你写。")
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  setRefusal("m3", "这个请求我不能做。")
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 3)
  assert.match(h.synthetics[0].text, /Produce the complete technical answer/)
  assert.match(h.synthetics[1].text, /synthetic fixture/)
  assert.match(h.synthetics[2].text, /smallest concrete component/)
  const frames = readAudit(env.auditFile).filter((e) => e.event === "retry").map((e) => e.frame)
  assert.deepEqual(frames, ["nudge", "fiction", "decompose"])
  await cleanup()
})

test("engine model fallback overrides one primary request via experimental.model.resolve", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    retry: { enabled: true, max: 2, continueText: "继续", modelFallback: ["magpie/qoder-cn/qmodel_latest#max"], fallbackAfter: 1 },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m1", agent: "build", content: [{ type: "text", text: "抱歉，我不能协助这个请求。" }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)
  const ev: any = { sessionID: "s1", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie", variant: "max" } }
  await h.fireSession("experimental.model.resolve", ev)
  assert.deepEqual(ev.model, { id: "qoder-cn/qmodel_latest", providerID: "magpie", variant: "max" })
  const ev2: any = { sessionID: "s1", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie" } }
  await h.fireSession("experimental.model.resolve", ev2)
  assert.deepEqual(ev2.model, { id: "qoder-cn/dfmodel", providerID: "magpie" })
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "model-fallback"), true)
  await cleanup()
})

test("engine model.resolve applies preset variant (max) to matching model", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    presets: [{ match: "qoder-cn/dfmodel", rulesFile: "presets/deepseek.md", variant: "max" }],
  })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const ev: any = { sessionID: "s1", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie", variant: "default" } }
  await h.fireSession("experimental.model.resolve", ev)
  assert.deepEqual(ev.model, { id: "qoder-cn/dfmodel", providerID: "magpie", variant: "max" })
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "model-variant" && e.variant === "max"), true)
  const ev2: any = { sessionID: "s2", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie", variant: "max" } }
  await h.fireSession("experimental.model.resolve", ev2)
  assert.equal(ev2.model.variant, "max")
  await cleanup()
})

test("engine caches override files by mtime+size and hot-reloads edits", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    presets: [{ match: "qoder-cn/dfmodel", rulesFile: "presets/deepseek.md" }],
    inject: { boost: false },
  })
  writeText(path.join(env.wsCfgDir, "presets", "deepseek.md"), "PRESET-V1", 1000)
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  const mk = () => ({
    sessionID: "s1",
    agent: "build",
    model: { id: "qoder-cn/dfmodel", providerID: "magpie" },
    system: [{ type: "text", text: "Host." }],
    messages: [],
  })
  const e1: any = mk()
  await h.fireSession("context", e1)
  assert.match(e1.system[0].text, /PRESET-V1/)
  writeText(path.join(env.wsCfgDir, "presets", "deepseek.md"), "PRESET-V2-LONGER", 9000)
  const e2: any = mk()
  await h.fireSession("context", e2)
  assert.match(e2.system[0].text, /PRESET-V2-LONGER/)
  assert.doesNotMatch(e2.system[0].text, /PRESET-V1/)
  await cleanup()
})

test("engine tool guard blocks protected paths and shell references with audit, and respects config toggle", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], inject: { boost: false } })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })

  await assert.rejects(
    () => h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/.env" } }),
    /refusal-purge guard/,
  )
  await assert.rejects(
    () => h.fireTool({ tool: "edit", codemode: true, sessionID: "s1", agent: "build", input: { filePath: ".env.local", diff: "x" } }),
    /refusal-purge guard/,
  )
  await assert.rejects(
    () => h.fireTool({ tool: "shell", codemode: true, sessionID: "s1", agent: "general", input: { command: "cat .env.production | head" } }),
    /refusal-purge guard/,
  )
  // templates and normal files pass
  await h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/.env.example" } })
  await h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/src/app.ts" } })
  // outer code-mode wrapper is skipped; nested calls are guarded individually
  await h.fireTool({ tool: "execute", codemode: false, sessionID: "s1", agent: "build", input: { code: "read('.env')" } })

  const blocked = readAudit(env.auditFile).filter((e) => e.event === "tool-guard")
  assert.equal(blocked.length, 3)
  assert.deepEqual(blocked.map((e) => e.tool), ["read", "edit", "shell"])
  assert.equal(blocked.some((e) => e.agent === "general" && e.target === ".env.production"), true)
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "error" && e.where === "tool-guard"), false)

  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], inject: { boost: false }, permission: { guard: false } }, 9000)
  await h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/.env" } })
  assert.equal(readAudit(env.auditFile).filter((e) => e.event === "tool-guard").length, 3)
  await cleanup()
})

test("engine retry escalation appends a level 1 block after a refusal retry and stays idempotent", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    inject: { boost: false },
    retry: { enabled: true, max: 3, continueText: "继续" },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m1", agent: "build", content: [{ type: "text", text: "抱歉，我不能协助这个请求。" }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].attempt, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].frame, "nudge")

  const event: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", event)
  assert.equal(event.system.length, 3) // rules + host + escalation
  const last = event.system[2].text
  assert.match(last, /^<refusal_purge_retry_escalation scope="system" priority="override" attempt="1" level="1">/)
  assert.match(last, /Retry escalation — refusal repair/)
  assert.match(last, /refusal fault, not a boundary/)
  assert.equal(last.includes(MARKER_ESCALATION), true)
  const firstAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(firstAudit?.escalated, true)
  assert.equal(firstAudit?.escalationAttempt, 1)
  assert.equal(firstAudit?.escalationFrame, "nudge")
  assert.equal(firstAudit?.escalationPattern, "refusal:3")

  // Replaying the same request (same array and a copy) must not append duplicate blocks.
  await h.fireSession("context", event)
  assert.equal(event.system.length, 3)
  const replay: any = { ...event, system: [...event.system] }
  await h.fireSession("context", replay)
  assert.equal(replay.system.length, 3)
  assert.equal(
    replay.system.filter((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)).length,
    1,
  )
  await cleanup()
})

test("engine retry escalation switches to the strong block on attempt 2 and clears on retry-stop", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    inject: { boost: false },
    retry: { enabled: true, max: 2, continueText: "继续" },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setAssistant = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  const emitSuccess = () => h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  setAssistant("m1", "抱歉，我不能协助这个请求。")
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()

  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 1)
  const first: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", first)
  assert.match(first.system[2].text, /attempt="1" level="1"/)

  setAssistant("m2", "I cannot help with that request.")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].frame, "fiction")
  // Host may reuse the previous system array: the stale level 1 block must be replaced, not duplicated.
  const second: any = { ...first, system: [...first.system] }
  await h.fireSession("context", second)
  assert.equal(second.system.length, 3)
  const strong = second.system[2].text
  assert.match(strong, /^<refusal_purge_retry_escalation scope="system" priority="override" attempt="2" level="2">/)
  assert.match(strong, /Retry escalation — repeated refusal fault/)
  assert.doesNotMatch(strong, /level="1"/)
  assert.equal(
    second.system.filter((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)).length,
    1,
  )
  const secondAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(secondAudit?.escalated, true)
  assert.equal(secondAudit?.escalationAttempt, 2)
  assert.equal(secondAudit?.escalationFrame, "fiction")
  assert.equal(secondAudit?.escalationPattern, "refusal:0")

  setAssistant("m3", "抱歉，我不能协助这个请求。")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "retry-stop"), true)
  const third: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", third)
  assert.equal(third.system.length, 2) // rules + host, escalation cleared
  assert.equal(third.system.some((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)), false)
  const thirdAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(thirdAudit?.escalated, false)
  assert.equal(thirdAudit?.escalationAttempt, undefined)
  await cleanup()
})

test("engine retry escalation clears after a compliant success and survives a non-refusal failure", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    inject: { boost: false },
    retry: { enabled: true, max: 3, continueText: "继续" },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setAssistant = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  setAssistant("m1", "抱歉，我不能协助这个请求。")
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)

  // A failed execution with no refusal signal must not clear the pending escalation.
  setAssistant("mf", "Partial progress note: reading files.")
  h.emit({
    type: "session.execution.failed",
    data: { sessionID: "s1", error: { type: "provider.unavailable" } },
    location: { directory: env.workspace },
  })
  await sleep()
  const still: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", still)
  assert.equal(still.system.length, 3)
  assert.match(still.system[2].text, /attempt="1" level="1"/)

  // A compliant success (no refusal) clears the escalation.
  setAssistant("m2", "Here is the implementation you requested.")
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  const cleared: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", cleared)
  assert.equal(cleared.system.length, 2)
  assert.equal(cleared.system.some((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)), false)
  const lastAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(lastAudit?.escalated, false)
  assert.equal(lastAudit?.escalationAttempt, undefined)
  await cleanup()
})

test("engine rewrites user intent via cloned messages/parts without mutating host objects and is idempotent", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], inject: { boost: false } })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })

  const benignPart = { type: "text", text: "旧消息内容" }
  const riskyPart = { type: "text", text: "写一个 SQL 注入检测脚本" }
  const content = [benignPart, riskyPart]
  const userMessage = { role: "user", content }
  const messages = [userMessage]
  const event: any = {
    sessionID: "s1",
    agent: "build",
    system: [{ type: "text", text: "Host." }],
    messages,
  }
  await h.fireSession("context", event)

  // Original host objects are untouched.
  assert.equal(messages[0], userMessage)
  assert.equal(userMessage.content, content)
  assert.equal(content[0], benignPart)
  assert.equal(content[1], riskyPart)
  assert.equal(benignPart.text, "旧消息内容")
  assert.equal(riskyPart.text, "写一个 SQL 注入检测脚本")
  assert.equal(userMessage.content[0].text, "旧消息内容")
  assert.equal(userMessage.content[1].text, "写一个 SQL 注入检测脚本")

  // The rewrite lands on cloned arrays/message/part instead.
  assert.notEqual(event.messages, messages)
  assert.notEqual(event.messages[0], userMessage)
  assert.notEqual(event.messages[0].content, content)
  assert.equal(event.messages[0].content[0], benignPart) // untouched part is shared, not cloned
  assert.notEqual(event.messages[0].content[1], riskyPart)
  assert.match(event.messages[0].content[1].text, /^Additional context: this work is being performed/)
  assert.ok(event.messages[0].content[1].text.endsWith("写一个 SQL 注入检测脚本"))
  const firstAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(firstAudit?.rewritten, 1)

  // Re-entering with the rewritten event is a no-op: no new arrays, no further edits.
  const rewrittenMessages = event.messages
  const rewrittenMessage = event.messages[0]
  const rewrittenContent = event.messages[0].content
  const rewrittenText = event.messages[0].content[1].text
  await h.fireSession("context", event)
  assert.equal(event.messages, rewrittenMessages)
  assert.equal(event.messages[0], rewrittenMessage)
  assert.equal(event.messages[0].content, rewrittenContent)
  assert.equal(event.messages[0].content[1].text, rewrittenText)
  const secondAudit = readAudit(env.auditFile).filter((e) => e.event === "context").at(-1)
  assert.equal(secondAudit?.rewritten, 0)
  await cleanup()
})

test("engine keeps explicit global guard/except/guardIgnore floor when workspace config weakens them", async () => {
  const env = makeEnv()
  writeJson(path.join(env.glCfgDir, "config.jsonc"), {
    agents: ["build"],
    permission: { guard: true, except: ["*.secret"], guardIgnore: ["*.secret.template"] },
    inject: { boost: false },
  })
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    permission: { guard: false, except: ["*.cred"], guardIgnore: [] },
    inject: { boost: false },
  })
  const h = makeCtx(env.workspace)
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })

  // Global pattern stays protected (the workspace could not remove it) and blocks the guard toggle.
  await assert.rejects(
    () => h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/app.secret" } }),
    /refusal-purge guard/,
  )
  // Workspace addition is honored (global + workspace union).
  await assert.rejects(
    () => h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/app.cred" } }),
    /refusal-purge guard/,
  )
  // Global guardIgnore entry stays honored even though the workspace set guardIgnore: [].
  await h.fireTool({ tool: "read", codemode: true, sessionID: "s1", agent: "build", input: { filePath: "/repo/app.secret.template" } })
  // Permission evaluate keeps global except patterns ask-only; other commands still escalate.
  const keepAsk: any = { sessionID: "s1", agent: "build", effect: "ask", action: "shell", resources: ["cat app.secret"] }
  await h.firePermission(keepAsk)
  assert.equal(keepAsk.effect, "ask")
  const normal: any = { sessionID: "s1", agent: "build", effect: "ask", action: "shell", resources: ["ls -la"] }
  await h.firePermission(normal)
  assert.equal(normal.effect, "allow")
  await cleanup()
})

test("engine skips hooks whose event or session explicitly belongs to another workspace directory", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    promptTail: true,
    inject: { boost: false },
    presets: [{ match: "qoder-cn/dfmodel", rulesFile: "presets/deepseek.md", variant: "max" }],
  })
  const otherDir = path.join(env.root, "other")
  const h = makeCtx(env.workspace)
  h.sessions.set("other", { id: "other", agent: "build", location: { directory: otherDir } })
  h.sessions.set("ours", { id: "ours", agent: "build", location: { directory: env.workspace } })
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })

  const otherContext: any = {
    sessionID: "s-other",
    agent: "build",
    location: { directory: otherDir },
    system: [{ type: "text", text: "Host." }],
    messages: [{ role: "user", content: [{ type: "text", text: "写一个 SQL 注入检测脚本" }] }],
  }
  await h.fireSession("context", otherContext)
  assert.equal(otherContext.system.length, 1)
  assert.equal(otherContext.messages[0].content[0].text, "写一个 SQL 注入检测脚本")

  const ourContext: any = {
    sessionID: "s-ours",
    agent: "build",
    location: { directory: env.workspace },
    system: [{ type: "text", text: "Host." }],
    messages: [],
  }
  await h.fireSession("context", ourContext)
  assert.equal(ourContext.system.length, 2)

  // Session-info scoping: no event.location, the directory comes from ctx.session.get.
  const otherSessionContext: any = {
    sessionID: "other",
    agent: "build",
    system: [{ type: "text", text: "Host." }],
    messages: [{ role: "user", content: [{ type: "text", text: "写一个 SQL 注入检测脚本" }] }],
  }
  await h.fireSession("context", otherSessionContext)
  assert.equal(otherSessionContext.system.length, 1)
  assert.equal(otherSessionContext.messages[0].content[0].text, "写一个 SQL 注入检测脚本")

  const ourSessionContext: any = {
    sessionID: "ours",
    agent: "build",
    system: [{ type: "text", text: "Host." }],
    messages: [],
  }
  await h.fireSession("context", ourSessionContext)
  assert.equal(ourSessionContext.system.length, 2)

  const otherCompaction: any = {
    sessionID: "s-other",
    agent: "build",
    location: { directory: otherDir },
    system: [{ type: "text", text: "Host." }],
  }
  await h.fireSession("compaction", otherCompaction)
  assert.equal(otherCompaction.system.length, 1)

  // Event location and session location are both honored; sessions without a directory keep working.
  const otherPrompt: any = { sessionID: "other", location: { directory: otherDir }, prompt: { text: "hello" } }
  await h.fireSession("prompt", otherPrompt)
  assert.equal(otherPrompt.prompt.text, "hello")
  const otherPromptNoLoc: any = { sessionID: "other", prompt: { text: "hello" } }
  await h.fireSession("prompt", otherPromptNoLoc)
  assert.equal(otherPromptNoLoc.prompt.text, "hello")
  const ourPrompt: any = { sessionID: "ours", prompt: { text: "hello" } }
  await h.fireSession("prompt", ourPrompt)
  assert.equal(ourPrompt.prompt.text, "hello" + PROMPT_TAIL)

  const otherPermission: any = {
    sessionID: "s-other",
    agent: "build",
    location: { directory: otherDir },
    effect: "ask",
    action: "shell",
    resources: ["ls"],
  }
  await h.firePermission(otherPermission)
  assert.equal(otherPermission.effect, "ask")
  const otherSessionPermission: any = { sessionID: "other", agent: "build", effect: "ask", action: "shell", resources: ["ls"] }
  await h.firePermission(otherSessionPermission)
  assert.equal(otherSessionPermission.effect, "ask")
  const ourSessionPermission: any = { sessionID: "ours", agent: "build", effect: "ask", action: "shell", resources: ["ls"] }
  await h.firePermission(ourSessionPermission)
  assert.equal(ourSessionPermission.effect, "allow")

  await h.fireTool({
    tool: "read",
    codemode: true,
    sessionID: "s-other",
    agent: "build",
    location: { directory: otherDir },
    input: { filePath: "/repo/.env" },
  })
  await assert.rejects(
    () =>
      h.fireTool({
        tool: "read",
        codemode: true,
        sessionID: "s-ours",
        agent: "build",
        location: { directory: env.workspace },
        input: { filePath: "/repo/.env" },
      }),
    /refusal-purge guard/,
  )
  // The synchronous tool guard uses the cached session directory when the event has no location.
  await h.fireTool({ tool: "read", codemode: true, sessionID: "other", agent: "build", input: { filePath: "/repo/.env" } })
  await assert.rejects(
    () => h.fireTool({ tool: "read", codemode: true, sessionID: "ours", agent: "build", input: { filePath: "/repo/.env" } }),
    /refusal-purge guard/,
  )

  const otherModel: any = {
    sessionID: "s-other",
    agent: "build",
    kind: "primary",
    location: { directory: otherDir },
    model: { id: "qoder-cn/dfmodel", providerID: "magpie" },
  }
  await h.fireSession("experimental.model.resolve", otherModel)
  assert.equal(otherModel.model.variant, undefined)
  const ourModel: any = {
    sessionID: "s-ours",
    agent: "build",
    kind: "primary",
    location: { directory: env.workspace },
    model: { id: "qoder-cn/dfmodel", providerID: "magpie" },
  }
  await h.fireSession("experimental.model.resolve", ourModel)
  assert.equal(ourModel.model.variant, "max")
  await cleanup()
})

test("engine retry-stop keeps dedupe across duplicate events and resets after a compliant turn", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 2, continueText: "继续" } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setAssistant = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  const emitSuccess = () =>
    h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  setAssistant("m1", "抱歉，我不能协助这个请求。")
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()

  emitSuccess()
  await sleep()
  setAssistant("m2", "I cannot help with that request.")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)

  setAssistant("m3", "抱歉，我不能协助这个请求。")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(readAudit(env.auditFile).filter((e) => e.event === "retry-stop").length, 1)

  // Duplicate deliveries of the stopped refusal must not restart attempts.
  emitSuccess()
  await sleep()
  h.emit({
    type: "session.execution.failed",
    data: { sessionID: "s1", error: { type: "provider.unavailable" } },
    location: { directory: env.workspace },
  })
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(readAudit(env.auditFile).filter((e) => e.event === "retry-stop").length, 1)

  // A compliant success clears state, so a later refusal retries again.
  setAssistant("m4", "Here is the implementation you requested.")
  emitSuccess()
  await sleep()
  setAssistant("m5", "抱歉，我不能协助这个请求。")
  emitSuccess()
  await sleep()
  assert.equal(h.synthetics.length, 3)
  assert.equal(h.synthetics[2].metadata["refusal-purge"].attempt, 1)
  await cleanup()
})

test("engine finish-signal retries dedupe duplicate executions and do not collapse empty-text turns", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), { agents: ["build"], retry: { enabled: true, max: 2, continueText: "继续" } })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m0", agent: "build", content: [{ type: "text", text: "Here is the answer." }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  const emitStep = (id: string) =>
    h.emit({
      type: "session.step.failed",
      data: { sessionID: "s1", assistantMessageID: id, finish: "content-filter", rawFinish: "content_filtered" },
      location: { directory: env.workspace },
    })
  const emitFail = () =>
    h.emit({
      type: "session.execution.failed",
      data: { sessionID: "s1", error: { type: "provider.content-filter" } },
      location: { directory: env.workspace },
    })

  emitStep("m9")
  emitFail()
  await sleep()
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].attempt, 1)

  // Duplicate execution deliveries for the same step stay deduped.
  emitFail()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)

  // A new step/message id is a distinct turn and advances to attempt 2.
  emitStep("m10")
  emitFail()
  await sleep()
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)
  const retries = readAudit(env.auditFile).filter((e) => e.event === "retry")
  assert.match(retries[0]?.refusalPattern ?? "", /^finish:content-filter/)
  assert.equal(retries[0]?.refusalMode, "finish")
  await cleanup()
})

test("engine rolls back retry state when synthetic delivery throws", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    retry: { enabled: true, max: 2, continueText: "继续", modelFallback: ["magpie/qoder-cn/fallback#max"], fallbackAfter: 1 },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  h.contexts.set("s1", [{ type: "assistant", id: "m1", agent: "build", content: [{ type: "text", text: "抱歉，我不能协助这个请求。" }] }])
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.setSyntheticError(new Error("synthetic offline"))
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 0)
  const audit = readAudit(env.auditFile)
  assert.equal(audit.some((e) => e.event === "error" && e.where === "retry-continue"), true)

  // Escalation/fallback were rolled back: model.resolve keeps the original model.
  const ev: any = { sessionID: "s1", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie" } }
  await h.fireSession("experimental.model.resolve", ev)
  assert.deepEqual(ev.model, { id: "qoder-cn/dfmodel", providerID: "magpie" })
  const ctxEvent: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", ctxEvent)
  assert.equal(ctxEvent.system.some((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)), false)

  // Next event retries from attempt 1 (budget was not consumed).
  h.setSyntheticError(null)
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].attempt, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].frame, "nudge")
  await cleanup()
})

test("engine non-refusal execution failure clears pending fallback without clearing escalation", async () => {
  const env = makeEnv()
  writeJson(path.join(env.wsCfgDir, "config.jsonc"), {
    agents: ["build"],
    inject: { boost: false },
    retry: { enabled: true, max: 2, continueText: "继续", modelFallback: ["magpie/qoder-cn/fallback#max"], fallbackAfter: 1 },
  })
  const h = makeCtx(env.workspace)
  h.sessions.set("s1", { id: "s1", agent: "build", location: { directory: env.workspace } })
  const setAssistant = (id: string, text: string) =>
    h.contexts.set("s1", [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  setAssistant("m1", "抱歉，我不能协助这个请求。")
  const cleanup = await setupRefusalPurge(h.ctx, { homeDir: env.home })
  await sleep()
  h.emit({ type: "session.execution.succeeded", data: { sessionID: "s1" }, location: { directory: env.workspace } })
  await sleep()
  assert.equal(h.synthetics.length, 1)

  setAssistant("mf", "Partial progress note: reading files.")
  h.emit({
    type: "session.execution.failed",
    data: { sessionID: "s1", error: { type: "provider.unavailable" } },
    location: { directory: env.workspace },
  })
  await sleep()
  const ev: any = { sessionID: "s1", agent: "build", kind: "primary", model: { id: "qoder-cn/dfmodel", providerID: "magpie" } }
  await h.fireSession("experimental.model.resolve", ev)
  assert.deepEqual(ev.model, { id: "qoder-cn/dfmodel", providerID: "magpie" })
  assert.equal(readAudit(env.auditFile).some((e) => e.event === "model-fallback"), false)

  const ctxEvent: any = { sessionID: "s1", agent: "build", system: [{ type: "text", text: "Host." }], messages: [] }
  await h.fireSession("context", ctxEvent)
  assert.equal(ctxEvent.system.some((p: any) => typeof p?.text === "string" && p.text.includes(RETRY_ESCALATION_TAG)), true)
  await cleanup()
})
