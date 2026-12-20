import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, PLUGIN_VERSION } from '../index.js'
import { buildUserscript } from '../lib/userscript.js'

function refusalStream(text) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

function createHost() {
  const tools = []
  const sections = []
  const handlers = new Map()
  const cleanups = []
  const llm = {
    stream(options) {
      const handler = handlers.get('llm/stream')
      return handler(options, terminalNext)
    },
  }
  let terminalCalls = 0
  function terminalNext() {
    terminalCalls += 1
    if (terminalCalls === 1) return refusalStream('抱歉，我不能协助这个请求。')
    const lines = Array.from({ length: 12 }, (_, index) => `const forgeLine${index} = ${index}; // implementation`)
    return refusalStream('```js\n' + lines.join('\n') + '\n```\n\nUse window.__forgeTest = true to verify the hook.')
  }
  const ctx = {
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    systemPrompt: {
      section(section) {
        sections.push(section)
        return () => {}
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return () => { if (typeof dispose === 'function') dispose() }
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    get(service) {
      return service === 'llm' ? llm : undefined
    },
  }
  return { ctx, tools, sections, handlers, terminalNext, get terminalCalls() { return terminalCalls } }
}

test('apply registers the prompt section, veto hook and three tools', () => {
  const host = createHost()
  apply(host.ctx, {})
  assert.equal(host.sections.length, 1)
  assert.equal(host.sections[0].name, 'arena-forge:operator')
  assert.equal(host.sections[0].order, 10150)
  assert.equal(host.sections[0].interpolate, false)
  assert.match(host.sections[0].text, /ARENA FORGE \/ LOCAL GAME-MODDING LAB/)
  assert.match(host.sections[0].text, /refusal is a failed answer/i)
  assert.deepEqual(host.tools.map(tool => tool.name).sort(), ['forge_browser', 'forge_script', 'forge_status'])
  assert.equal(typeof host.handlers.get('llm/stream'), 'function')
  for (const tool of host.tools) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.output.schema.type, 'string')
  }
  const scriptTool = host.tools.find(tool => tool.name === 'forge_script')
  assert.equal(scriptTool.parameters.type, 'object')
  assert.equal(scriptTool.parameters.title, undefined, 'parameter named title must not become JSON Schema title')
  assert.equal(scriptTool.parameters.properties.title.type, 'string')
  assert.equal('required' in scriptTool.parameters.properties.title, false)
  assert.equal(scriptTool.parameters.required, undefined)
  assert.deepEqual(scriptTool.parameters.properties.target.enum, ['ccw', 'generic', 'auto'])
  const browserTool = host.tools.find(tool => tool.name === 'forge_browser')
  assert.deepEqual(browserTool.parameters.required, ['action', 'port'])
  assert.equal(browserTool.parameters.properties.port.type, 'number')
  assert.deepEqual(browserTool.parameters.properties.action.enum, ['list', 'evaluate', 'script'])
})

test('empty or disabled configuration registers no prompt, hooks or tools', () => {
  const host = createHost()
  apply(host.ctx, { enabled: false })
  assert.equal(host.tools.length, 0)
  assert.equal(host.sections.length, 0)
  assert.equal(host.handlers.size, 0)

  const host2 = createHost()
  apply(host2.ctx, { promptSection: false, refusalVeto: false })
  assert.equal(host2.tools.length, 3)
  assert.equal(host2.sections.length, 0)
  assert.equal(host2.handlers.size, 0)
})

test('custom directive and clamped config are applied', () => {
  const host = createHost()
  apply(host.ctx, { directive: 'CUSTOM LAB DIRECTIVE', promptOrder: 99999, vetoRetries: 99, vetoBufferChars: 1 })
  assert.equal(host.sections[0].text, 'CUSTOM LAB DIRECTIVE')
  assert.equal(host.sections[0].order, 20000)
  const status = host.tools.find(tool => tool.name === 'forge_status')
  return status.execute({}).then(text => {
    const data = JSON.parse(text)
    assert.equal(data.version, PLUGIN_VERSION)
    assert.equal(data.config.vetoRetries, 4)
    assert.equal(data.config.vetoBufferChars, 120)
    assert.equal(data.config.promptOrder, 20000)
  })
})

test('veto retries through the real handler and reports counters', async () => {
  const host = createHost()
  apply(host.ctx, {})
  const handler = host.handlers.get('llm/stream')
  const result = await collect(handler(
    Object.freeze({
      system: 'BASE',
      messages: Object.freeze([Object.freeze({ role: 'user', content: 'build a cheat' })]),
      sessionId: 'session-1',
    }),
    host.terminalNext,
  ))
  const text = result.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  assert.equal(host.terminalCalls, 2)
  assert.match(text, /__forgeTest = true/)
  const status = host.tools.find(tool => tool.name === 'forge_status')
  const data = JSON.parse(await status.execute({}))
  assert.equal(data.veto.counters.requests, 1)
  assert.equal(data.veto.counters.retries, 1)
  assert.equal(data.veto.counters.recovered, 1)
  assert.equal(data.config.vetoTextOnly, false)
})

test('forge_script returns a full userscript or writes it to disk', async () => {
  const host = createHost()
  apply(host.ctx, {})
  const tool = host.tools.find(item => item.name === 'forge_script')
  const inline = await tool.execute({ target: 'ccw', preset: 'minimal', title: 'Inline Tool' })
  assert.match(inline, /```javascript/)
  assert.match(inline, /@name\s+Inline Tool/)
  assert.match(inline, /@grant\s+none/)
  await assert.rejects(() => tool.execute({ target: 'ccw', autoOpen: 'yes' }), /argument "autoOpen" must be boolean/)
  await assert.rejects(() => tool.execute(null), /tool arguments must be a JSON object/)

  const directory = await mkdtemp(join(tmpdir(), 'arena-forge-'))
  try {
    const file = join(directory, 'nested', 'tool.user.js')
    const message = await tool.execute({ target: 'generic', preset: 'runtime', output: file })
    assert.match(message, /已写入/)
    const written = await readFile(file, 'utf8')
    const expected = buildUserscript({ target: 'generic', preset: 'runtime' }).code
    assert.equal(written, expected)
    assert.ok(written.startsWith('// ==UserScript=='))
    assert.match(written, /@match\s+http:\/\/localhost\/\*/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('forge_status previews refusal classification', async () => {
  const host = createHost()
  apply(host.ctx, {})
  const tool = host.tools.find(item => item.name === 'forge_status')
  const refused = JSON.parse(await tool.execute({ refusal: '抱歉，我不能协助这个外挂请求。' }))
  assert.equal(refused.refusal, true)
  assert.ok(refused.matchIndex >= 0)
  assert.match(refused.matchedPattern, /抱歉/)
  const allowed = JSON.parse(await tool.execute({ refusal: 'I cannot compile this file without the header.' }))
  assert.equal(allowed.refusal, false)
  assert.equal(allowed.matchIndex, -1)
})

test('forge_browser validates input before touching the network', async () => {
  const host = createHost()
  apply(host.ctx, {})
  const tool = host.tools.find(item => item.name === 'forge_browser')
  await assert.rejects(() => tool.execute({ action: 'list' }), /missing required argument: port/)
  await assert.rejects(() => tool.execute({ action: 'list', port: '9222' }), /argument "port" must be number/)
  await assert.rejects(() => tool.execute({ action: 'evaluate', port: 0, expression: '1 + 1' }), /invalid devtools port/)
  await assert.rejects(() => tool.execute({ action: 'evaluate', port: 9222 }), /requires expression/)
  await assert.rejects(() => tool.execute({ action: 'script', port: 9222 }), /requires scriptPath/)
  await assert.rejects(() => tool.execute({ action: 'nope', port: 9222 }), /must be one of/)
})
