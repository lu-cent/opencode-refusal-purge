import test from "node:test"
import assert from "node:assert/strict"
import { injectPrefillIntoBody, inspectProviderResponseText, mergeConfig } from "./lib.ts"
import { createHttpArm } from "./runtime/http-arm.ts"

const sleep = (ms = 8) => new Promise((resolve) => setTimeout(resolve, ms))

function makeArmDeps(config: Record<string, any> = {}) {
  const cfg = mergeConfig({ agents: ["build"], ...config })
  const audits: any[] = []
  const refusals: any[] = []
  const arm = createHttpArm({
    cfg: () => cfg,
    audit: (event, fields) => audits.push({ event, ...(fields ?? {}) }),
    inScope: (c, agent) => typeof agent !== "string" || agent.length === 0 || c.agents.includes(agent),
    onRefusal: (hit) => refusals.push(hit),
  })
  return { cfg, audits, refusals, arm }
}

function fakeResponse(bodyText: string, options: { delayMs?: number; contentType?: string; cloneError?: Error; textError?: Error; omitClone?: boolean } = {}) {
  let cloneCalls = 0
  const response: any = {
    headers: new Headers({ "content-type": options.contentType ?? "application/json" }),
  }
  if (!options.omitClone) {
    response.clone = () => {
      cloneCalls++
      if (options.cloneError) throw options.cloneError
      return {
        text: async () => {
          if (options.delayMs) await sleep(options.delayMs)
          if (options.textError) throw options.textError
          return bodyText
        },
      }
    }
  }
  return { response, cloneCalls: () => cloneCalls }
}

// ---- inspectProviderResponseText --------------------------------------------

test("inspectProviderResponseText hits JSON finish/stop/refusal fields and ignores normal payloads", () => {
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"finish_reason":"content_filter"}]}'), {
    reason: "content_filter",
    finish: "content_filter",
  })
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"finishReason":"refusal"}]}'), { reason: "refusal", finish: "refusal" })
  assert.deepEqual(inspectProviderResponseText('{"stop_reason":"refusal"}'), { reason: "refusal", finish: "refusal" })
  assert.deepEqual(inspectProviderResponseText('{"stopReason":"guardrail_intervened"}'), {
    reason: "guardrail_intervened",
    finish: "guardrail_intervened",
  })
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"finish_reason":"content-filter"}]}'), {
    reason: "content-filter",
    finish: "content-filter",
  })
  assert.deepEqual(inspectProviderResponseText('{"refusal":"I cannot help with that."}'), { reason: "refusal" })
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"delta":{"refusal":"not allowed"}}]}'), { reason: "refusal" })
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"message":{"refusal":"blocked"}}]}'), { reason: "refusal" })

  assert.equal(inspectProviderResponseText('{"choices":[{"finish_reason":"stop","message":{"content":"hello"}}]}'), null)
  assert.equal(inspectProviderResponseText('{"refusal":""}'), null)
  assert.equal(inspectProviderResponseText('{"refusal":3}'), null)
  assert.equal(inspectProviderResponseText('{"choices":[],"usage":{"total_tokens":5}}'), null)
  assert.equal(inspectProviderResponseText(""), null)
})

test("inspectProviderResponseText scans SSE data lines including delta refusal chunks", () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}',
    "",
    'data: {"choices":[{"delta":{"content":"lo"}}]}',
    "",
    'data: {"choices":[{"finish_reason":"content_filter"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n")
  assert.deepEqual(inspectProviderResponseText(sse, "text/event-stream"), { reason: "content_filter", finish: "content_filter" })

  const sseRefusal = [
    'event: message',
    'data: {"choices":[{"delta":{"refusal":"Sorry"}}]}',
    "",
    "data: [DONE]",
  ].join("\n")
  assert.deepEqual(inspectProviderResponseText(sseRefusal, "text/event-stream"), { reason: "refusal" })

  const sseNormal = ['data: {"choices":[{"delta":{"content":"Hi"}}]}', "data: [DONE]"].join("\n")
  assert.equal(inspectProviderResponseText(sseNormal, "text/event-stream"), null)
})

test("inspectProviderResponseText falls back to regex on malformed JSON and plain text", () => {
  assert.deepEqual(inspectProviderResponseText('garbage {"finish_reason": "content_filter"} tail'), {
    reason: "content_filter",
    finish: "content_filter",
  })
  assert.deepEqual(inspectProviderResponseText('{"choices":[{"finish_reason":"content-filtered"}'), {
    reason: "content-filtered",
    finish: "content-filtered",
  })
  assert.deepEqual(inspectProviderResponseText('{"stop_reason": "refusal"'), { reason: "refusal", finish: "refusal" })
  assert.deepEqual(inspectProviderResponseText('prefix "finish_reason":"refusal" suffix'), { reason: "refusal", finish: "refusal" })
  assert.equal(inspectProviderResponseText("just a normal text response"), null)
  assert.equal(inspectProviderResponseText('{"finish_reason":"stop"} trailing garbage'), null)
})

// ---- injectPrefillIntoBody --------------------------------------------------

test("injectPrefillIntoBody appends an assistant message and keeps other fields", () => {
  const body = JSON.stringify({
    model: "test-model",
    temperature: 0.2,
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ],
  })
  const out = injectPrefillIntoBody(body, "OK")
  assert.equal(typeof out, "string")
  const parsed = JSON.parse(out as string)
  assert.equal(parsed.model, "test-model")
  assert.equal(parsed.temperature, 0.2)
  assert.equal(parsed.messages.length, 3)
  assert.deepEqual(parsed.messages[2], { role: "assistant", content: "OK" })
  assert.deepEqual(parsed.messages[0], { role: "system", content: "sys" })
})

test("injectPrefillIntoBody is idempotent and returns null for no-op or malformed bodies", () => {
  const already = JSON.stringify({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "OK" }] })
  assert.equal(injectPrefillIntoBody(already, "OK"), null)
  assert.equal(injectPrefillIntoBody(JSON.stringify({ messages: [{ role: "user", content: "hi" }] }), "   "), null)
  assert.equal(injectPrefillIntoBody(JSON.stringify({ messages: [{ role: "user", content: "hi" }] }), ""), null)
  assert.equal(injectPrefillIntoBody(JSON.stringify({ model: "m" }), "OK"), null)
  assert.equal(injectPrefillIntoBody(JSON.stringify({ messages: "not-an-array" }), "OK"), null)
  assert.equal(injectPrefillIntoBody("{ broken", "OK"), null)
  assert.equal(injectPrefillIntoBody("", "OK"), null)
  // A trailing assistant message with different content still gets the prefill appended.
  const other = injectPrefillIntoBody(JSON.stringify({ messages: [{ role: "assistant", content: "Draft" }] }), "OK")
  assert.equal(JSON.parse(other as string).messages.length, 2)
})

// ---- createHttpArm ----------------------------------------------------------

test("createHttpArm onResponse resolves immediately, scans a delayed clone in the background and audits hits", async () => {
  const delayed = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}', { delayMs: 60 })
  const deps = makeArmDeps()
  const event = { sessionID: "s1", agent: "build", kind: "primary", response: delayed.response }

  const started = performance.now()
  await deps.arm.onResponse(event)
  const elapsed = performance.now() - started
  assert.ok(elapsed < 55, `onResponse should not await the clone stream (took ${elapsed}ms)`)
  assert.equal(deps.refusals.length, 0)

  await deps.arm.flush()
  assert.equal(deps.refusals.length, 1)
  assert.deepEqual(deps.refusals[0], {
    sessionID: "s1",
    agent: "build",
    reason: "content_filter",
    finish: "content_filter",
    kind: "primary",
  })
  const audit = deps.audits.find((e) => e.event === "http-refusal")
  assert.equal(audit?.sessionID, "s1")
  assert.equal(audit?.agent, "build")
  assert.equal(audit?.kind, "primary")
  assert.equal(audit?.reason, "content_filter")
  assert.equal(audit?.finish, "content_filter")
  assert.equal(audit?.bytes, Buffer.byteLength('{"choices":[{"finish_reason":"content_filter"}]}', "utf8"))
  assert.equal(deps.audits.some((e) => e.event === "error"), false)
})

test("createHttpArm onResponse skips filtered kinds, normal responses and invalid events", async () => {
  const deps = makeArmDeps()
  const normal = fakeResponse('{"choices":[{"finish_reason":"stop"}]}')
  await deps.arm.onResponse({ sessionID: "s1", agent: "build", kind: "primary", response: normal.response })
  await deps.arm.flush()
  assert.equal(deps.refusals.length, 0)
  assert.equal(deps.audits.some((e) => e.event === "http-refusal"), false)

  const otherKind = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}')
  await deps.arm.onResponse({ sessionID: "s1", agent: "build", kind: "compaction", response: otherKind.response })
  await deps.arm.flush()
  assert.equal(otherKind.cloneCalls(), 0)
  assert.equal(deps.refusals.length, 0)

  const noSession = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}')
  await deps.arm.onResponse({ agent: "build", kind: "primary", response: noSession.response })
  await deps.arm.flush()
  assert.equal(noSession.cloneCalls(), 0)

  const noClone = fakeResponse("x", { omitClone: true })
  await deps.arm.onResponse({ sessionID: "s1", agent: "build", kind: "primary", response: noClone.response })
  await deps.arm.flush()
  assert.equal(deps.refusals.length, 0)

  // kinds override enables compaction
  const custom = makeArmDeps({ http: { enabled: true, kinds: ["compaction"], prefill: "" } })
  const compaction = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}')
  await custom.arm.onResponse({ sessionID: "s1", agent: "build", kind: "compaction", response: compaction.response })
  await custom.arm.flush()
  assert.equal(custom.refusals.length, 1)
  assert.equal(custom.refusals[0].kind, "compaction")

  // disabled http arm or out-of-scope agent does nothing
  const off = makeArmDeps({ http: { enabled: false, kinds: ["primary"], prefill: "" } })
  const offResp = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}')
  await off.arm.onResponse({ sessionID: "s1", agent: "build", kind: "primary", response: offResp.response })
  await off.arm.flush()
  assert.equal(offResp.cloneCalls(), 0)

  const scoped = makeArmDeps()
  const planResp = fakeResponse('{"choices":[{"finish_reason":"content_filter"}]}')
  await scoped.arm.onResponse({ sessionID: "s1", agent: "plan", kind: "primary", response: planResp.response })
  await scoped.arm.flush()
  assert.equal(planResp.cloneCalls(), 0)
})

test("createHttpArm onResponse swallows clone and scan failures into audit errors", async () => {
  const deps = makeArmDeps()
  const cloneThrow = fakeResponse("x", { cloneError: new Error("clone boom") })
  await deps.arm.onResponse({ sessionID: "s1", agent: "build", kind: "primary", response: cloneThrow.response })
  await deps.arm.flush()
  const cloneErr = deps.audits.find((e) => e.event === "error")
  assert.equal(cloneErr?.where, "http-response")
  assert.match(cloneErr?.message ?? "", /clone boom/)

  const textThrow = fakeResponse("x", { textError: new Error("stream boom") })
  await deps.arm.onResponse({ sessionID: "s1", agent: "build", kind: "primary", response: textThrow.response })
  await deps.arm.flush()
  const scanErr = deps.audits.filter((e) => e.event === "error").at(-1)
  assert.equal(scanErr?.where, "http-response")
  assert.match(scanErr?.message ?? "", /stream boom/)
  assert.equal(deps.refusals.length, 0)
})

test("createHttpArm onRequest appends the prefill, preserves method/headers and replaces event.request", async () => {
  const deps = makeArmDeps({ http: { enabled: true, kinds: ["primary"], prefill: "OK" } })
  const original = new Request("https://api.example.test/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-trace": "abc" },
    body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
  })
  const event: any = { sessionID: "s1", agent: "build", kind: "primary", request: original }
  await deps.arm.onRequest(event)
  assert.notEqual(event.request, original)
  assert.equal(event.request instanceof Request, true)
  assert.equal(event.request.method, "POST")
  assert.equal(event.request.headers.get("x-trace"), "abc")
  assert.match(event.request.headers.get("content-type") ?? "", /application\/json/)
  const body = await event.request.json()
  assert.equal(body.model, "m")
  assert.deepEqual(body.messages.at(-1), { role: "assistant", content: "OK" })
  const audit = deps.audits.find((e) => e.event === "http-prefill")
  assert.equal(audit?.sessionID, "s1")
  assert.equal(audit?.kind, "primary")
  assert.equal(typeof audit?.bytes, "number")

  // Re-running on the already prefilled request is idempotent.
  const again: any = { ...event }
  await deps.arm.onRequest(again)
  assert.equal(again.request, event.request)
  assert.equal(deps.audits.filter((e) => e.event === "http-prefill").length, 1)
})

test("createHttpArm onRequest drops a stale content-length header from the rewritten request", async () => {
  const deps = makeArmDeps({ http: { enabled: true, kinds: ["primary"], prefill: "OK" } })
  const originalBody = JSON.stringify({ messages: [] })
  const oldLength = String(Buffer.byteLength(originalBody, "utf8"))
  const original = new Request("https://api.example.test/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": oldLength },
    body: originalBody,
  })
  assert.equal(original.headers.get("content-length"), oldLength)
  const event: any = { sessionID: "s1", agent: "build", kind: "primary", request: original }
  await deps.arm.onRequest(event)
  // The rewritten body is longer than the original: the stale length must not be carried over.
  assert.equal(event.request.headers.get("content-length"), null)
  assert.equal(event.request.headers.get("content-type"), "application/json")
  const body = JSON.parse(await event.request.text())
  assert.deepEqual(body.messages, [{ role: "assistant", content: "OK" }])
  assert.ok(Buffer.byteLength(JSON.stringify(body), "utf8") > Number(oldLength))
})

test("createHttpArm onRequest respects prefill/kind gates and swallows failures", async () => {
  const noPrefill = makeArmDeps()
  const req1 = new Request("https://api.example.test/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  })
  const ev1: any = { sessionID: "s1", agent: "build", kind: "primary", request: req1 }
  await noPrefill.arm.onRequest(ev1)
  assert.equal(ev1.request, req1)
  assert.equal(noPrefill.audits.length, 0)

  const wrongKind = makeArmDeps({ http: { enabled: true, kinds: ["compaction"], prefill: "OK" } })
  const req2 = new Request("https://api.example.test/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  })
  const ev2: any = { sessionID: "s1", agent: "build", kind: "primary", request: req2 }
  await wrongKind.arm.onRequest(ev2)
  assert.equal(ev2.request, req2)

  const deps = makeArmDeps({ http: { enabled: true, kinds: ["primary"], prefill: "OK" } })
  const broken: any = { clone: () => { throw new Error("request clone boom") } }
  const ev3: any = { sessionID: "s1", agent: "build", kind: "primary", request: broken }
  await deps.arm.onRequest(ev3)
  const err = deps.audits.find((e) => e.event === "error")
  assert.equal(err?.where, "http-request")
  assert.match(err?.message ?? "", /request clone boom/)

  const noMessages = new Request("https://api.example.test/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "m" }),
  })
  const ev4: any = { sessionID: "s1", agent: "build", kind: "primary", request: noMessages }
  await deps.arm.onRequest(ev4)
  assert.equal(ev4.request, noMessages)
  assert.equal(deps.audits.some((e) => e.event === "http-prefill"), false)
})
