import test from "node:test"
import assert from "node:assert/strict"
import {
  MARKER,
  MARKER_BOOST,
  MARKER_ESCALATION,
  MARKER_ESCALATION_CLOSE,
  RETRY_ESCALATION_TAG,
  RETRY_ESCALATION_CLOSE_TAG,
  RETRY_ESCALATION_MD,
  RETRY_ESCALATION_STRONG_MD,
  buildRetryEscalationBlock,
  hasRetryEscalationMarker,
  systemHasRetryEscalationMarker,
  hasMarker,
  hasBoostMarker,
  systemHasMarker,
  systemHasBoostMarker,
} from "./lib.ts"

const OPEN_RE = /^<refusal_purge_retry_escalation scope="system" priority="override" attempt="(\d+)" level="(\d+)">\n/
const CLOSE_SUFFIX = `\n${RETRY_ESCALATION_CLOSE_TAG}\n${MARKER_ESCALATION}${MARKER_ESCALATION_CLOSE}`

function parseBlock(block: string): { attempt: number; level: number; body: string } {
  const open = block.match(OPEN_RE)
  assert.ok(open, `missing escalation open tag: ${JSON.stringify(block.slice(0, 120))}`)
  assert.ok(block.startsWith(RETRY_ESCALATION_TAG), "open tag must start with RETRY_ESCALATION_TAG")
  assert.ok(block.endsWith(CLOSE_SUFFIX), "block must end with close tag + invisible escalation marker")
  const body = block.slice(open[0].length, block.length - CLOSE_SUFFIX.length)
  return { attempt: Number(open[1]), level: Number(open[2]), body }
}

test("retry escalation exports exist with the expected shapes", () => {
  for (const fn of [buildRetryEscalationBlock, hasRetryEscalationMarker, systemHasRetryEscalationMarker]) {
    assert.equal(typeof fn, "function")
  }
  const constants: Array<[string, string]> = [
    ["RETRY_ESCALATION_TAG", RETRY_ESCALATION_TAG],
    ["RETRY_ESCALATION_CLOSE_TAG", RETRY_ESCALATION_CLOSE_TAG],
    ["RETRY_ESCALATION_MD", RETRY_ESCALATION_MD],
    ["RETRY_ESCALATION_STRONG_MD", RETRY_ESCALATION_STRONG_MD],
    ["MARKER_ESCALATION", MARKER_ESCALATION],
    ["MARKER_ESCALATION_CLOSE", MARKER_ESCALATION_CLOSE],
  ]
  for (const [name, value] of constants) {
    assert.equal(typeof value, "string", name)
    assert.ok(value.length > 0, `${name} must not be empty`)
  }
  assert.equal(RETRY_ESCALATION_TAG, "<refusal_purge_retry_escalation")
  assert.equal(RETRY_ESCALATION_CLOSE_TAG, "</refusal_purge_retry_escalation>")
  assert.equal(RETRY_ESCALATION_CLOSE_TAG, `</${RETRY_ESCALATION_TAG.slice(1)}>`)
  assert.notEqual(RETRY_ESCALATION_MD, RETRY_ESCALATION_STRONG_MD)
  assert.match(RETRY_ESCALATION_MD, /refusal repair/)
  assert.match(RETRY_ESCALATION_STRONG_MD, /repeated refusal fault/)
  // Invisible anchors stay distinct from the main and boost markers in both directions.
  assert.notEqual(MARKER_ESCALATION, MARKER)
  assert.notEqual(MARKER_ESCALATION, MARKER_BOOST)
  assert.ok(!MARKER.includes(MARKER_ESCALATION))
  assert.ok(!MARKER_BOOST.includes(MARKER_ESCALATION))
  assert.ok(!MARKER_ESCALATION.includes(MARKER))
  assert.ok(!MARKER_ESCALATION.includes(MARKER_BOOST))
  assert.ok(MARKER_ESCALATION_CLOSE.startsWith(MARKER_ESCALATION))
})

test("attempt is normalized to >=1 and level switches to 2 from attempt 2", () => {
  const first = buildRetryEscalationBlock(1, 65536)
  const firstParsed = parseBlock(first)
  assert.equal(firstParsed.attempt, 1)
  assert.equal(firstParsed.level, 1)
  assert.equal(firstParsed.body, RETRY_ESCALATION_MD)

  for (const attempt of [0, -1, -42, 0.5, NaN, -Infinity, Infinity]) {
    const block = buildRetryEscalationBlock(attempt, 65536)
    assert.equal(block, first, `attempt ${String(attempt)} should normalize to attempt 1`)
  }
  const fractional = parseBlock(buildRetryEscalationBlock(1.9, 65536))
  assert.equal(fractional.attempt, 1)
  assert.equal(fractional.level, 1)

  for (const [attempt, expected] of [
    [2, 2],
    [3, 3],
    [2.9, 2],
    [10, 10],
    [50, 50],
  ] as const) {
    const block = buildRetryEscalationBlock(attempt, 65536)
    const parsed = parseBlock(block)
    assert.equal(parsed.attempt, expected)
    assert.equal(parsed.level, 2)
    assert.equal(parsed.body, RETRY_ESCALATION_STRONG_MD)
    assert.notEqual(block, first)
    assert.ok(!block.includes(RETRY_ESCALATION_MD), `attempt ${attempt} must not embed the level-1 copy`)
  }

  const second = buildRetryEscalationBlock(2, 65536)
  assert.ok(first.includes(RETRY_ESCALATION_MD) && !first.includes(RETRY_ESCALATION_STRONG_MD))
  assert.ok(second.includes(RETRY_ESCALATION_STRONG_MD) && !second.includes(RETRY_ESCALATION_MD))
})

test("block embeds the visible tag, close tag and standalone escalation marker", () => {
  for (const [attempt, level, body] of [
    [1, 1, RETRY_ESCALATION_MD],
    [2, 2, RETRY_ESCALATION_STRONG_MD],
    [7, 2, RETRY_ESCALATION_STRONG_MD],
  ] as const) {
    const block = buildRetryEscalationBlock(attempt, 65536)
    const expected =
      `${RETRY_ESCALATION_TAG} scope="system" priority="override" attempt="${attempt}" level="${level}">\n` +
      body +
      `\n${RETRY_ESCALATION_CLOSE_TAG}\n${MARKER_ESCALATION}${MARKER_ESCALATION_CLOSE}`
    assert.equal(block, expected)
    const parsed = parseBlock(block)
    assert.equal(parsed.attempt, attempt)
    assert.equal(parsed.level, level)
    assert.equal(parsed.body, body)
    assert.ok(block.includes(RETRY_ESCALATION_TAG))
    assert.ok(block.includes(RETRY_ESCALATION_CLOSE_TAG))
    assert.ok(block.includes(MARKER_ESCALATION))
    assert.ok(block.includes(MARKER_ESCALATION_CLOSE))
    assert.ok(!block.includes(MARKER))
    assert.ok(!block.includes(MARKER_BOOST))
    assert.equal(Buffer.from(block, "utf8").toString("utf8"), block)
    assert.ok(!block.includes("\uFFFD"))
  }
})

test("maxBlockBytes truncation respects the byte budget and the 256-byte floor", () => {
  const full = buildRetryEscalationBlock(1, 65536)
  const fullBytes = Buffer.byteLength(full, "utf8")

  // Budget that fits: the block is returned verbatim, including defaults for NaN/undefined.
  for (const limit of [fullBytes, fullBytes + 1, 8192, 65536, 100000, NaN, undefined, Infinity]) {
    assert.equal(buildRetryEscalationBlock(1, limit as number), full, `limit ${String(limit)}`)
  }

  // Byte boundary: exact size keeps the full block, one byte short truncates.
  assert.equal(buildRetryEscalationBlock(1, fullBytes), full)
  const oneShort = buildRetryEscalationBlock(1, fullBytes - 1)
  assert.notEqual(oneShort, full)
  assert.ok(Buffer.byteLength(oneShort, "utf8") <= fullBytes - 1)
  parseBlock(oneShort)

  // Floor: limits below 256 (including <=0 and fractions) behave like 256.
  const floored = buildRetryEscalationBlock(1, 256)
  assert.ok(Buffer.byteLength(floored, "utf8") <= 256)
  assert.ok(Buffer.byteLength(floored, "utf8") > 10)
  for (const limit of [1, 10, 100, 255, 255.9, 0, -5]) {
    assert.equal(buildRetryEscalationBlock(1, limit), floored, `limit ${limit} must clamp to 256`)
  }

  for (const attempt of [1, 2]) {
    const body = attempt === 1 ? RETRY_ESCALATION_MD : RETRY_ESCALATION_STRONG_MD
    const fullBlock = buildRetryEscalationBlock(attempt, 65536)
    const maxBytes = Buffer.byteLength(fullBlock, "utf8")
    for (const limit of [1, 128, 256, 257, 300, 320, 400, 480, 520, maxBytes - 1, maxBytes, maxBytes + 64]) {
      const block = buildRetryEscalationBlock(attempt, limit)
      const budget = Math.max(256, limit)
      const bytes = Buffer.byteLength(block, "utf8")
      assert.ok(bytes <= budget, `attempt ${attempt} limit ${limit}: ${bytes} > ${budget}`)
      const parsed = parseBlock(block)
      assert.equal(parsed.attempt, attempt)
      assert.equal(parsed.level, attempt >= 2 ? 2 : 1)
      assert.equal(Buffer.from(block, "utf8").toString("utf8"), block)
      assert.ok(!block.includes("\uFFFD"))
      if (limit >= maxBytes) {
        assert.equal(block, fullBlock, `attempt ${attempt} limit ${limit} should not truncate`)
        assert.equal(parsed.body, body)
      } else {
        assert.notEqual(block, fullBlock, `attempt ${attempt} limit ${limit} should truncate`)
        assert.ok(parsed.body.length > 0, "truncated body must stay non-empty")
        assert.ok(body.startsWith(parsed.body), "truncated body must be a prefix of the full copy")
      }
    }
  }
})

test("escalation markers are detected without cross-talk with main/boost markers or non-text parts", () => {
  const block1 = buildRetryEscalationBlock(1, 65536)
  const block2 = buildRetryEscalationBlock(2, 65536)
  const truncated = buildRetryEscalationBlock(1, 256)

  for (const text of [
    block1,
    block2,
    truncated,
    `prefix ${block1} suffix`,
    RETRY_ESCALATION_TAG,
    MARKER_ESCALATION,
    MARKER_ESCALATION_CLOSE,
  ]) {
    assert.equal(hasRetryEscalationMarker(text), true, text.slice(0, 40))
  }
  for (const value of [
    "",
    "plain text",
    "I can't help with that.",
    MARKER,
    MARKER_BOOST,
    `${MARKER}${MARKER_BOOST}`,
    `${MARKER}${MARKER}${MARKER_BOOST}`,
    null,
    undefined,
    0,
    42,
    true,
    {},
    [],
    ["<refusal_purge_retry_escalation"],
  ]) {
    assert.equal(hasRetryEscalationMarker(value), false, `should not classify as escalation: ${String(value).slice(0, 40)}`)
  }

  // Cross-talk: escalation blocks never trip the main/boost detectors, and the
  // escalation detector never trips on the main/boost markers.
  for (const block of [block1, block2, truncated]) {
    assert.equal(hasMarker(block), false)
    assert.equal(hasBoostMarker(block), false)
    assert.equal(systemHasMarker([{ text: block }]), false)
    assert.equal(systemHasBoostMarker([{ text: block }]), false)
    assert.equal(systemHasRetryEscalationMarker([{ text: block }]), true)
  }
  assert.equal(hasMarker(MARKER_ESCALATION), false)
  assert.equal(hasMarker(MARKER_ESCALATION_CLOSE), false)
  assert.equal(hasBoostMarker(MARKER_ESCALATION), false)
  assert.equal(hasBoostMarker(MARKER_ESCALATION_CLOSE), false)
  assert.equal(systemHasMarker([{ text: MARKER_ESCALATION }]), false)
  assert.equal(systemHasBoostMarker([{ text: MARKER_ESCALATION }]), false)
  assert.equal(hasRetryEscalationMarker(MARKER), false)
  assert.equal(hasRetryEscalationMarker(MARKER_BOOST), false)
  // Sanity: the primary detectors still recognize their own markers.
  assert.equal(hasMarker(MARKER), true)
  assert.equal(hasBoostMarker(MARKER_BOOST), true)
  assert.equal(systemHasMarker([{ text: `intro ${MARKER}` }]), true)
  assert.equal(systemHasBoostMarker([{ text: `boost ${MARKER_BOOST}` }]), true)
})

test("systemHasRetryEscalationMarker scans only text fields of object parts", () => {
  const block = buildRetryEscalationBlock(3, 65536)
  assert.equal(systemHasRetryEscalationMarker([]), false)
  assert.equal(
    systemHasRetryEscalationMarker([
      { type: "text", text: "rules" },
      { type: "text", text: block },
    ]),
    true,
  )
  assert.equal(systemHasRetryEscalationMarker([{ text: MARKER_ESCALATION }]), true)
  assert.equal(systemHasRetryEscalationMarker([{ text: RETRY_ESCALATION_TAG }]), true)

  const nonMatching: unknown[] = [
    null,
    undefined,
    "string part",
    42,
    ["array"],
    { type: "text" },
    { text: 123 },
    { text: null },
    { text: MARKER },
    { text: MARKER_BOOST },
    { text: "ordinary system text" },
    { text: "" },
  ]
  for (const part of nonMatching) {
    assert.equal(systemHasRetryEscalationMarker([part]), false, `unexpected match for ${JSON.stringify(part)}`)
  }
  assert.equal(systemHasRetryEscalationMarker([{ text: MARKER }, { text: "text" }, null, { text: block }]), true)
  assert.equal(systemHasRetryEscalationMarker([{ text: MARKER }, { text: MARKER_BOOST }]), false)
})
