import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createConcatenatedArgumentsHandler } from '../lib/concatenated-arguments.js'

const root = process.env.DSH_CHECKOUT
const adapterFile = root && path.join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js')
const parserFile = root && path.join(root, 'node_modules/@earendil-works/pi-ai/dist/utils/json-parse.js')
const available = adapterFile && parserFile && fs.existsSync(adapterFile) && fs.existsSync(parserFile)
// Derive the expectation from the adapter version, not the implementation under test.
const adapterVersion = available && JSON.parse(fs.readFileSync(path.join(path.dirname(adapterFile), '../package.json'), 'utf8')).version
const expectedCode = adapterVersion && /^0\.3\./.test(adapterVersion)
  ? 'INVALID_TOOL_ARGUMENTS'
  : 'MALFORMED_RESPONSE'

test('installed pi-ai parser and adapter reject concatenation before a bounded retry (synthetic provider events)', { skip: !available }, async () => {
  const { PiAiAdapter } = await import(pathToFileURL(adapterFile).href)
  const { parseToolCallArguments } = await import(pathToFileURL(parserFile).href)
  const cfg = { enabled: true, providers: ['open-design-go'] }
  const handler = createConcatenatedArgumentsHandler({ getConfig: () => cfg })
  const signal = new AbortController().signal
  const provider = 'open-design-go'
  const model = { id: 'fixture-model', name: 'Fixture', provider, api: 'openai-completions', baseUrl: 'https://fixture.invalid', input: ['text'], reasoning: false, contextWindow: 8192, maxTokens: 1024 }
  const profile = { modelErrors: new Map(), piProvider: {}, streamIdleTimeoutMs: 1000 }
  const zeroUsage = { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0 }
  let argumentsText = '{"file_path":"one.txt"}{"file_path":"two.txt"}'
  const snapshot = {
    profiles: new Map([[provider, profile]]),
    models: {
      getModel() { return model },
      async *streamSimple() {
        const call = { type: 'toolCall', id: 'fixture-call', name: 'read', ...parseToolCallArguments(argumentsText) }
        yield { type: 'toolcall_end', contentIndex: 0, toolCall: call }
        yield { type: 'done', message: { model: model.id, api: model.api, provider, content: [call], stopReason: 'toolUse', usage: zeroUsage } }
      },
    },
  }
  const adapter = new PiAiAdapter({ resolveApiKey: async () => 'isolated-fixture-not-a-credential' })
  const options = { provider, model: model.id, messages: [], signal }
  const run = async () => {
    const chunks = []
    try {
      for await (const chunk of adapter.streamWithSnapshot(options, snapshot)) chunks.push(chunk)
      return { chunks }
    } catch (error) { return { chunks, failure: { code: error.code, message: error.message } } }
  }
  const failed = await run()
  assert.equal(failed.failure.code, expectedCode)
  assert.match(failed.failure.message, /Received arguments:/)
  assert.equal(failed.chunks.some((x) => x.type === 'finish'), false)
  assert.equal(failed.chunks.some((x) => x.type === 'block-end'), false, 'invalid tool call never becomes a finished block')
  const payload = { signal, turn: 1, step: 1, provider, failure: failed.failure }
  // Exercise ownership with the code the installed adapter actually emits.
  // The default 0.2.2 policy does not include MALFORMED_RESPONSE.
  const hostPolicy = { mode: 'normal', maxRetries: 5, retryableCodes: [expectedCode] }
  assert.equal(await handler({ ...payload, retryPolicy: hostPolicy }, async () => undefined), undefined, 'host retry policy owns the code')
  assert.deepEqual(await handler(payload, async () => undefined), { kind: 'retry' }, 'hosts without a policy still get the one-shot fallback')
  const failedAgain = await run()
  assert.equal(await handler({ ...payload, failure: failedAgain.failure }, async () => undefined), undefined)
  argumentsText = '{"file_path":"one.txt"}'
  const valid = await run()
  assert.equal(valid.failure, undefined)
  assert.equal(valid.chunks.find((x) => x.type === 'block-end').block.arguments, argumentsText)
  assert.equal(valid.chunks.at(-1).reason.kind, 'tool-calls')
})
