// refusal-purge / core secret redaction

// Order matters: structured header/flag rules run before the generic key/value
// rules so schemes (Basic/Bearer/Digest...) stay readable while the secret is
// masked, and quoted values are masked whole. Patterns are idempotent: running
// redactSecrets again on already-masked text is a no-op.
const REDACTIONS: ReadonlyArray<[RegExp, string]> = [
  // Digest Authorization params are comma-separated key="value" pairs, not a single token.
  [
    /\b(Authorization["']?\s*[:=]\s*Digest\s+)(?:[A-Za-z0-9_-]+=(?:"[^"\r\n]*"|[^,\s'"]+)(?:,\s*)?)+/gi,
    "$1***",
  ],
  // Quoted Authorization values (headers / JSON-ish fields): mask the whole value.
  [/\b(Authorization["']?\s*[:=]\s*)(['"])((?:(?!\2)[^\r\n])*)\2/gi, "$1$2***$2"],
  // Authorization with any scheme (Basic, Bearer, Token, ApiKey, Negotiate...) or a bare token.
  [
    /\b(Authorization["']?\s*[:=]\s*)(['"]?)((?:Basic|Digest|Bearer|Token|Api-?Key|Negotiate|AWS4-HMAC-SHA256)\s+)?[^\s"',;]+/gi,
    "$1$2$3***",
  ],
  // Standalone Bearer tokens: require a token-like value (8+ chars with a digit)
  // so prose like "bearer of bad news" / "Bearer authentication" is left alone.
  [/\b(Bearer\s+)(?=[A-Za-z0-9._~+\/-=]*\d)[A-Za-z0-9._~+\/-=]{8,}/gi, "$1***"],
  // Credentials embedded in URLs: scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+@/gi, "$1***@"],
  // Upper-case env-style secret assignments: AWS_SECRET_ACCESS_KEY=..., GITHUB_TOKEN=... (quoted then unquoted)
  [
    /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*\s*=\s*)(['"])((?:(?!\2)[^\r\n])*)\2/g,
    "$1$2***$2",
  ],
  [
    /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*\s*=\s*)([^\s"'`]+)/g,
    "$1***",
  ],
  // Generic key=value / key: value secrets (quoted values first, incl. "key": "value")
  [
    /((?:api[\s_-]?key|access[\s_-]?key|private[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|token|secret|password|passwd|passphrase)["']?\s*[=:]\s*)(['"])((?:(?!\2)[^\r\n])*)\2/gi,
    "$1$2***$2",
  ],
  [
    /((?:api[\s_-]?key|access[\s_-]?key|private[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|token|secret|password|passwd|passphrase)["']?\s*[=:]\s*)([^\s"']+)/gi,
    "$1***",
  ],
  // Long CLI flags: --password x / --token=x (quoted then unquoted)
  [/(\s--(?:password|passwd|passphrase|token|secret|api[-_]?key)(?:=|\s+))(['"])((?:(?!\2)[^\r\n])*)\2/gi, "$1$2***$2"],
  [/(\s--(?:password|passwd|passphrase|token|secret|api[-_]?key)(?:=|\s+))([^\s'"]+)/gi, "$1***"],
  // sshpass -p 'x', curl -u user:pass / --user=user:pass, mysql -p'x' / -px (attached form only)
  [/(\bsshpass\s+-p\s+)(['"]?)[^\s'"]+\2/gi, "$1$2***$2"],
  [/(\s(?:-u|--user)(?:\s+|=))[^\s:]+:[^\s]+/gi, "$1***"],
  [/\b(mysql\b[^\r\n]*?\s-p)(['"])((?:(?!\2)[^\r\n])*)\2/gi, "$1$2***$2"],
  [/\b(mysql\b[^\r\n]*?\s-p)(?![\s-])([^\s'"]+)/gi, "$1***"],
  // AWS access key IDs (AKIA/ASIA...) and well-known token prefixes
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/g, "***"],
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    "***",
  ],
  // PEM private key blocks (RSA/EC/OPENSSH/ENCRYPTED/PGP)
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g,
    "***",
  ],
  // Long hex strings (tokens, keys, hashes)
  [/\b[A-Fa-f0-9]{32,}\b/g, "***"],
]

/** Mask auth headers, bearer/basic tokens, URL credentials, key=value and CLI-flag secrets, token prefixes, PEM keys and long hex before writing audit logs. */
export function redactSecrets(text: string): string {
  let out = String(text ?? "")
  for (const [re, replacement] of REDACTIONS) out = out.replace(re, replacement)
  return out
}
