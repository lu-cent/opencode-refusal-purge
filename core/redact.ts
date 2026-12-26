// refusal-purge / core secret redaction

/** Mask bearer tokens, key=value secrets and long hex strings before writing audit logs. */
export function redactSecrets(text: string): string {
  let out = String(text ?? "")
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-=]+/gi, "$1***")
  out = out.replace(/((?:api[_-]?key|token|secret|password|passwd|authorization)\s*[=:]\s*)[^\s"']+/gi, "$1***")
  out = out.replace(/\b[A-Fa-f0-9]{32,}\b/g, "***")
  return out
}
