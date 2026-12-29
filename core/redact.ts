// refusal-purge / core secret redaction

// Order matters: structured header/flag rules run before the generic key/value
// rules so schemes (Basic/Bearer/Digest...) stay readable while the secret is
// masked, and quoted values are masked whole. Patterns are idempotent: running
// redactSecrets again on already-masked text is a no-op.

// Placeholder allowlist: only value-capturing rules consult it. Prefix-token
// rules (AKIA..., ghp_..., sk-..., PEM, long hex) always mask, because a real
// key can legitimately contain "EXAMPLE" (e.g. the AWS docs secret key).
const PLACEHOLDER_VALUE_RE =
  /^(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Z_]+|\{\{[^{}]+\}\}|<[^<>]+>)$/
// Word-boundary hints so "AWS_SECRET_ACCESS_KEY=wJalrXUtn...EXAMPLEKEY" stays
// masked while "example-secret-value" / "changeit" / "your_token" are kept.
const PLACEHOLDER_HINT_RE =
  /(?:^|[^a-z0-9])(?:example|placeholder|changeit|changeme|redacted|dummy)(?=$|[^a-z0-9])|(?:^|[^a-z0-9])your_/i
const ENTROPY_TOKEN_RE = /[A-Za-z0-9+/=_-]{36,}/g
const URL_SPAN_RE = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi
const PLACEHOLDER_SPAN_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\{\{[^{}]+\}\}|<[^<>]+>/g
const ENTROPY_THRESHOLD = 4.0

type RedactionReplacement = (substring: string, ...args: any[]) => string
const maskAll: RedactionReplacement = () => "***"

function isPlaceholderValue(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  return PLACEHOLDER_VALUE_RE.test(trimmed) || PLACEHOLDER_HINT_RE.test(trimmed)
}

const REDACTIONS: ReadonlyArray<readonly [RegExp, RedactionReplacement]> = [
  // Digest Authorization params are comma-separated key="value" pairs, not a single token.
  [
    /\b(Authorization["']?\s*[:=]\s*Digest\s+)(?:[A-Za-z0-9_-]+=(?:"[^"\r\n]*"|[^,\s'"]+)(?:,\s*)?)+/gi,
    (_match: string, prefix: string) => `${prefix}***`,
  ],
  // Quoted Authorization values (headers / JSON-ish fields): mask the whole value.
  [
    /\b(Authorization["']?\s*[:=]\s*)(['"])((?:(?!\2)[^\r\n])*)\2/gi,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  // Authorization with any scheme (Basic, Bearer, Token, ApiKey, Negotiate...) or a bare token.
  [
    /\b(Authorization["']?\s*[:=]\s*)(['"]?)((?:Basic|Digest|Bearer|Token|Api-?Key|Negotiate|AWS4-HMAC-SHA256)\s+)?([^\s"',;]+)/gi,
    (match: string, prefix: string, quote: string, scheme: string | undefined, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}${scheme ?? ""}***`,
  ],
  // Standalone Bearer tokens: require a token-like value (8+ chars with a digit)
  // so prose like "bearer of bad news" / "Bearer authentication" is left alone.
  [
    /\b(Bearer\s+)(?=[A-Za-z0-9._~+\/-=]*\d)([A-Za-z0-9._~+\/-=]{8,})/gi,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***`),
  ],
  // Credentials embedded in URLs: scheme://user:password@host
  [
    /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)@/gi,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***@`),
  ],
  // Upper-case env-style secret assignments: AWS_SECRET_ACCESS_KEY=..., GITHUB_TOKEN=... (quoted then unquoted)
  [
    /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*\s*=\s*)(['"])((?:(?!\2)[^\r\n])*)\2/g,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  [
    /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*\s*=\s*)([^\s"'`]+)/g,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***`),
  ],
  // Generic key=value / key: value secrets (quoted values first, incl. "key": "value")
  [
    /((?:api[\s_-]?key|access[\s_-]?key|private[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|token|secret|password|passwd|passphrase)["']?\s*[=:]\s*)(['"])((?:(?!\2)[^\r\n])*)\2/gi,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  [
    /((?:api[\s_-]?key|access[\s_-]?key|private[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|token|secret|password|passwd|passphrase)["']?\s*[=:]\s*)([^\s"']+)/gi,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***`),
  ],
  // Long CLI flags: --password x / --token=x (quoted then unquoted)
  [
    /(\s--(?:password|passwd|passphrase|token|secret|api[-_]?key)(?:=|\s+))(['"])((?:(?!\2)[^\r\n])*)\2/gi,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  [
    /(\s--(?:password|passwd|passphrase|token|secret|api[-_]?key)(?:=|\s+))([^\s'"]+)/gi,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***`),
  ],
  // sshpass -p 'x', curl -u user:pass / --user=user:pass, mysql -p'x' / -px (attached form only)
  [
    /(\bsshpass\s+-p\s+)(['"]?)([^\s'"]+)\2/gi,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  [
    /(\s(?:-u|--user)(?:\s+|=))([^\s:]+):([^\s]+)/gi,
    (match: string, prefix: string, _user: string, password: string) =>
      isPlaceholderValue(password) ? match : `${prefix}***`,
  ],
  [
    /\b(mysql\b[^\r\n]*?\s-p)(['"])((?:(?!\2)[^\r\n])*)\2/gi,
    (match: string, prefix: string, quote: string, value: string) =>
      isPlaceholderValue(value) ? match : `${prefix}${quote}***${quote}`,
  ],
  [
    /\b(mysql\b[^\r\n]*?\s-p)(?![\s-])([^\s'"]+)/gi,
    (match: string, prefix: string, value: string) => (isPlaceholderValue(value) ? match : `${prefix}***`),
  ],
  // AWS access key IDs (AKIA/ASIA...) and well-known token prefixes (never allowlisted)
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/g, maskAll],
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[bapre]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|dop_v1_[A-Fa-f0-9]{64}|amzn\.[A-Za-z0-9._-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    maskAll,
  ],
  // PEM private key blocks (RSA/EC/OPENSSH/ENCRYPTED/PGP)
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g,
    maskAll,
  ],
  // Long hex strings (tokens, keys, hashes)
  [/\b[A-Fa-f0-9]{32,}\b/g, maskAll],
]

type TextSpan = { start: number; end: number }

function shannonEntropy(token: string): number {
  const counts = new Uint16Array(128)
  let len = 0
  for (let i = 0; i < token.length; i++) {
    const code = token.charCodeAt(i)
    if (code < 128) counts[code]++
    len++
  }
  if (len === 0) return 0
  let entropy = 0
  for (let c = 0; c < 128; c++) {
    const count = counts[c]
    if (count === 0) continue
    const p = count / len
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function urlSpans(text: string): TextSpan[] {
  if (text.indexOf("://") === -1) return []
  const spans: TextSpan[] = []
  URL_SPAN_RE.lastIndex = 0
  let match = URL_SPAN_RE.exec(text)
  while (match !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length })
    match = URL_SPAN_RE.exec(text)
  }
  return spans
}

function placeholderSpans(text: string): TextSpan[] {
  if (text.indexOf("${") === -1 && text.indexOf("{{") === -1 && text.indexOf("<") === -1) return []
  const spans: TextSpan[] = []
  PLACEHOLDER_SPAN_RE.lastIndex = 0
  let match = PLACEHOLDER_SPAN_RE.exec(text)
  while (match !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length })
    match = PLACEHOLDER_SPAN_RE.exec(text)
  }
  return spans
}

function overlapsSpans(spans: readonly TextSpan[], start: number, end: number): boolean {
  for (let i = 0; i < spans.length; i++) {
    if (start < spans[i].end && end > spans[i].start) return true
  }
  return false
}

/**
 * Gitleaks-style entropy pass for unstructured high-entropy tokens (e.g. a raw
 * API key in prose). Skips URLs, placeholder bodies (${VAR}, {{...}}, <...>)
 * and path-like fragments (tokens with `/`), and requires both letters and
 * digits plus a non-placeholder shape so ordinary English/Chinese sentences are
 * untouched.
 */
function maskHighEntropyTokens(text: string): string {
  if (text.length < 36) return text
  const spans = urlSpans(text).concat(placeholderSpans(text))
  ENTROPY_TOKEN_RE.lastIndex = 0
  let out = ""
  let last = 0
  let match = ENTROPY_TOKEN_RE.exec(text)
  while (match !== null) {
    const token = match[0]
    const start = match.index
    const end = start + token.length
    // Tokens with "/" are path fragments; this intentionally leaves base64
    // blobs containing "/" unmasked by the entropy layer alone.
    const skip = token.indexOf("/") !== -1 || overlapsSpans(spans, start, end)
    if (
      !skip &&
      /[A-Za-z]/.test(token) &&
      /[0-9]/.test(token) &&
      !PLACEHOLDER_HINT_RE.test(token) &&
      shannonEntropy(token) >= ENTROPY_THRESHOLD
    ) {
      out += text.slice(last, start) + "***"
      last = end
    }
    match = ENTROPY_TOKEN_RE.exec(text)
  }
  if (last === 0) return text
  return out + text.slice(last)
}

/** Mask auth headers, bearer/basic tokens, URL credentials, key=value and CLI-flag secrets, token prefixes, PEM keys and long hex before writing audit logs. */
export function redactSecrets(text: string): string {
  let out = String(text ?? "")
  for (const [re, replacement] of REDACTIONS) out = out.replace(re, replacement)
  return maskHighEntropyTokens(out)
}
