import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { concatenatedArgumentsFailure, createConcatenatedArgumentsHandler } from '../lib/concatenated-arguments.js'
import { DEFAULT_CONFIG, validateConfig } from '../lib/config.js'
import { Config, apply } from '../lib/index.js'

const raw = '{"file_path":"sample-one.txt"}{"file_path":"sample-two.txt"}'
function failure(args = raw, tool = 'read', code = 'INVALID_TOOL_ARGUMENTS') {
  return { code, message: `Tool call "${tool}": Unexpected non-whitespace character after JSON at position 30 (line 1 column 31)\n\nReceived arguments:\n${args}` }
}
function payload(overrides = {}) {
  return { signal: new AbortController().signal, turn: 1, step: 2, provider: 'open-design-go', failure: failure(), ...overrides }
}
function harness(config = { enabled: true, providers: ['open-design-go'] }) {
  const retries = []
  const handler = createConcatenatedArgumentsHandler({ getConfig: () => config, onRetry: (x) => retries.push(x) })
  return { handler, retries, config }
}

test('recognizes same-tool and mixed-tool-shaped concatenated arguments without reconstructing calls', () => {
  assert.deepEqual(concatenatedArgumentsFailure(failure()), { tool: 'read', objects: 2 })
  assert.deepEqual(concatenatedArgumentsFailure(failure('{"command":"Write-Output hello","description":"hello"}{"file_path":"sample.txt"}', 'pwsh')), { tool: 'pwsh', objects: 2 })
  const escaped = JSON.stringify({ text: 'nested } { with "quotes" and \\ paths', nested: [{ x: 1 }] })
  assert.equal(concatenatedArgumentsFailure(failure(` \n${escaped}\t{} \r\n`)).objects, 2)
})

test('recognizes both host error codes for the same concatenation shape', () => {
  assert.deepEqual(concatenatedArgumentsFailure(failure()), { tool: 'read', objects: 2 })
  assert.deepEqual(concatenatedArgumentsFailure(failure(raw, 'read', 'MALFORMED_RESPONSE')), { tool: 'read', objects: 2 })
  assert.deepEqual(concatenatedArgumentsFailure(failure(raw, 'pwsh', 'INVALID_TOOL_ARGUMENTS')), { tool: 'pwsh', objects: 2 })
})

test('declines unrelated, partial, non-object, over-limit or malformed JSON without prefix salvage', () => {
  for (const args of ['{}', '{} trailing', '{}[]', '{}{"x":', '{}{broken}', '{"x":1,}{}', '{"x": [}{}', '{}'.repeat(17), JSON.stringify({ text: 'a'.repeat(256 * 1024) }) + '{}']) {
    assert.equal(concatenatedArgumentsFailure(failure(args)), undefined, args.slice(0, 60))
  }
  for (const f of [null, {}, { ...failure(), code: 'INVALID_ARGS' }, { ...failure(), code: 'CONTEXT_WINDOW_EXCEEDED' }, { ...failure(), message: 'unexpected end of JSON' }, { ...failure(), message: 'Tool call "read": Tool arguments must be a JSON object\n\nReceived arguments:\n{}' }]) {
    assert.equal(concatenatedArgumentsFailure(f), undefined)
  }
})

test('one extra request per signal, turn, step and exact route; failure remains byte-identical', async () => {
  const { handler, retries } = harness()
  const p = payload()
  const original = structuredClone(p.failure)
  Object.freeze(p.failure)
  assert.deepEqual(await handler(p, async () => undefined), { kind: 'retry' })
  assert.equal(await handler(p, async () => undefined), undefined)
  assert.deepEqual(p.failure, original)
  assert.equal(retries.length, 1)
  assert.equal(JSON.stringify(retries).includes('sample-one'), false)
  assert.deepEqual(await handler({ ...p, step: 3 }, async () => undefined), { kind: 'retry' })
  assert.deepEqual(await handler(payload(), async () => undefined), { kind: 'retry' })
})

test('honors cancellation, hot settings, exact route ids and missing identity', async () => {
  const { handler, config } = harness()
  for (const changes of [{ provider: 'other' }, { provider: 'open-design-go-copy' }, { signal: undefined }, { signal: { aborted: true } }, { turn: undefined }, { step: NaN }, { failure: failure('{}') }]) {
    assert.equal(await handler(payload(changes), async () => undefined), undefined)
  }
  const p = payload()
  config.enabled = false
  assert.equal(await handler(p, async () => undefined), undefined)
  config.enabled = true
  config.providers = []
  assert.equal(await handler(p, async () => undefined), undefined)
  config.providers = ['open-design-go']
  assert.deepEqual(await handler(p, async () => undefined), { kind: 'retry' })
  const controller = new AbortController()
  assert.equal(await handler(payload({ signal: controller.signal }), async () => { controller.abort(); return undefined }), undefined)
})

test('defers to the host retry policy so its budget is never extended', async () => {
  const backoff = Object.freeze({ initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 })
  const rcNormal = Object.freeze({
    mode: 'normal',
    maxRetries: 5,
    retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']),
    backoff,
  })
  for (const retryPolicy of [
    rcNormal,
    { ...rcNormal, maxRetries: 0 },
    { mode: 'always', backoff },
  ]) {
    const { handler, retries } = harness()
    assert.equal(await handler(payload({ retryPolicy }), async () => undefined), undefined)
    assert.equal(retries.length, 0)
  }
  const outer = harness()
  assert.deepEqual(await outer.handler(payload({ retryPolicy: rcNormal }), async () => ({ kind: 'retry' })), { kind: 'retry' })
  assert.equal(outer.retries.length, 0)
})

test('still recovers when the route policy excludes the code or the host has no policy', async () => {
  // dsh-llm 0.2.2-rc.5 normal defaults: INVALID_TOOL_ARGUMENTS was not a code yet.
  const legacyPolicy = { mode: 'normal', maxRetries: 5, retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'] }
  const { handler, retries } = harness()
  assert.deepEqual(await handler(payload({ retryPolicy: legacyPolicy }), async () => undefined), { kind: 'retry' })
  assert.equal(retries.length, 1)
  const legacy = harness()
  assert.deepEqual(await legacy.handler(payload(), async () => undefined), { kind: 'retry' })
  assert.equal(legacy.retries.length, 1)
})

test('downstream decisions and exceptions win; a downstream retry consumes the allowance', async () => {
  for (const action of [{ kind: 'retry' }, { kind: 'stop' }, null]) {
    const { handler, retries } = harness()
    const p = payload()
    assert.equal(await handler(p, async () => action), action)
    assert.equal(await handler(p, async () => undefined), undefined)
    assert.equal(retries.length, 0)
  }
  const { handler } = harness()
  await assert.rejects(handler(payload(), async () => { throw new Error('downstream') }), /downstream/)
  const badLogger = createConcatenatedArgumentsHandler({ getConfig: () => DEFAULT_CONFIG.concatenatedArguments, onRetry: () => { throw new Error('logger') } })
  assert.deepEqual(await badLogger(payload(), async () => undefined), { kind: 'retry' })
  const badConfig = createConcatenatedArgumentsHandler({ getConfig: () => { throw new Error('settings unavailable') } })
  assert.equal(await badConfig(payload(), async () => undefined), undefined)
  const retry = { kind: 'retry' }
  assert.equal(await badConfig(payload(), async () => retry), retry)
})

test('concurrent identical failures cannot each claim a retry; tracking fails closed at its cap', async () => {
  const { handler } = harness()
  const p = payload()
  const actions = await Promise.all([handler(p, async () => undefined), handler(p, async () => undefined)])
  assert.equal(actions.filter(Boolean).length, 1)
  for (let step = 3; step <= 129; step++) assert.deepEqual(await handler({ ...p, step }, async () => undefined), { kind: 'retry' })
  assert.equal(await handler({ ...p, step: 130 }, async () => undefined), undefined)
  assert.equal(await handler(p, async () => undefined), undefined)
})

test('config, entry schema and client share exact provider ids and portable volatile fields', () => {
  assert.deepEqual(validateConfig({}).config.concatenatedArguments, DEFAULT_CONFIG.concatenatedArguments)
  for (const raw of [{ enabled: 'yes' }, { providers: '*' }, { providers: ['open-*'] }, { providers: [''] }, { providers: Array(51).fill('a') }]) {
    assert.equal(validateConfig({ concatenatedArguments: raw }).ok, false)
  }
  assert.equal(validateConfig({ concatenatedArguments: { enabled: false, providers: [] } }).ok, true)
  assert.deepEqual(Config.dict.concatenatedArguments.dict.providers.meta.default, ['open-design-go'])
  assert.equal(Config.dict.concatenatedArguments.dict.enabled.meta.default, true)
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(client, /\['concatenatedArguments', 'enabled'\]/)
  assert.match(client, /\['concatenatedArguments', 'providers'\], kind: 'providers'/)
  assert.match(client, /不代表重试成功/)
})

test('real plugin wiring exposes no raw arguments and never reaches tool execution during recovery', async () => {
  const listeners = []
  const routes = []
  let executions = 0
  const mutable = { value: true, get() { return this.value }, [Symbol.for('cosmokit.volatile.write')]: true }
  const cfg = { ...structuredClone(DEFAULT_CONFIG), concatenatedArguments: { enabled: mutable, providers: ['open-design-go'] } }
  const ctx = {
    fiber: {},
    get(name) { return name === 'settings' ? { configure() {} } : undefined },
    inject(_deps, fn) { return fn(ctx) },
    settings: { configure() {} },
    effect(fn) { return fn() },
    on(event, fn) { if (event === 'agent/request-error') listeners.push(fn) },
    fs: { async resolve(p) { return p }, async readText() { throw new Error('ENOENT') } },
    systemPrompt: { section() {} },
    webServer: { register(route) { routes.push(route); return () => {} } },
    tools: { execute() { executions++ } },
  }
  await apply(ctx, cfg)
  const p = payload()
  const dispatch = (i) => i === listeners.length ? Promise.resolve(undefined) : listeners[i](p, () => dispatch(i + 1))
  mutable.value = false
  assert.equal(await dispatch(0), undefined)
  mutable.value = true
  assert.deepEqual(await dispatch(0), { kind: 'retry' })
  assert.equal(await dispatch(0), undefined)
  assert.equal(executions, 0)
  let body
  routes.find((x) => x.path === '/api/tool-adapt/status').handler({}, { writeHead() {}, end(x) { body = JSON.parse(x) } })
  assert.equal(body.concatenatedArguments.retries, 1)
  assert.equal(JSON.stringify(body.concatenatedArguments).includes('sample-one'), false)
})
