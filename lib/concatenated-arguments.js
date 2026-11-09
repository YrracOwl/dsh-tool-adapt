// Narrow recovery for an adapter-rejected response, never argument repair.
// No tool from a MALFORMED_RESPONSE reaches dispatch on the verified host.
const MAX_ARGUMENT_CHARS = 256 * 1024
const MAX_OBJECTS = 16
const MAX_STEPS_PER_SIGNAL = 128

/** Recognize only complete JSON objects concatenated after a JSON parse error. */
export function concatenatedArgumentsFailure(failure) {
  if (failure?.code !== 'MALFORMED_RESPONSE' || typeof failure.message !== 'string') return undefined
  const match = /^Tool call "([^"\r\n]{1,128})": Unexpected non-whitespace character after JSON at position \d+(?: \(line \d+ column \d+\))?\s+Received arguments:\s*/.exec(failure.message)
  if (!match) return undefined
  const raw = failure.message.slice(match[0].length)
  if (raw.length > MAX_ARGUMENT_CHARS) return undefined
  let cursor = 0
  let count = 0
  while (cursor < raw.length) {
    while (/\s/.test(raw[cursor] ?? '') && cursor < raw.length) cursor++
    if (cursor === raw.length) break
    if (raw[cursor] !== '{' || count >= MAX_OBJECTS) return undefined
    const start = cursor
    let depth = 0
    let quoted = false
    let escaped = false
    let ended = false
    for (; cursor < raw.length; cursor++) {
      const char = raw[cursor]
      if (quoted) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') quoted = false
      } else if (char === '"') quoted = true
      else if (char === '{' || char === '[') depth++
      else if (char === '}' || char === ']') {
        depth--
        if (depth === 0) { cursor++; ended = true; break }
      }
    }
    if (!ended) return undefined
    try {
      const value = JSON.parse(raw.slice(start, cursor))
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    } catch { return undefined }
    count++
  }
  return count >= 2 ? { tool: match[1], objects: count } : undefined
}

/**
 * One recovery per signal/turn/step/provider. The host owns the retry and discards
 * the failed assistant attempt before this event. Never retry tool execution,
 * rewrite failure codes, splice messages, infer tool names, or retain arguments.
 * A downstream policy decision wins, including a retry (which consumes our slot).
 */
export function createConcatenatedArgumentsHandler({ getConfig, onRetry = () => {} }) {
  const attempts = new WeakMap()
  return async (payload, next) => {
    const downstream = await next()
    const signal = payload?.signal
    if (!signal || typeof signal !== 'object' || signal.aborted) return downstream
    let cfg
    try { cfg = getConfig() } catch { return downstream }
    if (cfg?.enabled !== true || !Array.isArray(cfg.providers) || !cfg.providers.includes(payload.provider)) return downstream
    if (!Number.isSafeInteger(payload.turn) || !Number.isSafeInteger(payload.step)) return downstream
    const finding = concatenatedArgumentsFailure(payload.failure)
    if (!finding) return downstream
    let keys = attempts.get(signal)
    if (!keys) { keys = new Set(); attempts.set(signal, keys) }
    const key = JSON.stringify([payload.turn, payload.step, payload.provider])
    if (keys.has(key) || keys.size >= MAX_STEPS_PER_SIGNAL) return downstream
    keys.add(key)
    if (downstream !== undefined) return downstream
    try { onRetry({ provider: payload.provider, turn: payload.turn, step: payload.step, ...finding }) } catch {}
    return { kind: 'retry' }
  }
}
