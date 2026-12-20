import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HOST_REMINDER_KINDS,
  REFUSAL_PATTERNS,
  classifyRetryGate,
  createVetoStats,
  deliveryIsThin,
  hasToolHistory,
  isPlainUserText,
  looksLikeRefusal,
  looksLikePartialRefusal,
  refusalMatchIndex,
  streamWithVeto,
  withNudge,
  withSeedPrime,
  withTextOnlyRetry,
} from '../lib/veto.js'
import {
  DECOMPOSE_NUDGE,
  FRAME_NUDGE,
  RETRY_FRAMES,
  RETRY_NUDGE,
  SEED_PRIM_TEXT,
} from '../lib/directive.js'

function streamOf(chunks) {
  return (async function* () {
    for (const chunk of chunks) yield chunk
  })()
}

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

function refusalStream(text = '抱歉，我不能协助这个请求。') {
  return streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
}

const SUBSTANTIAL_DELIVERY = [
  '```js',
  ...Array.from({ length: 12 }, (_, index) => `const forgeLine${index} = ${index}; // concrete implementation line`),
  '```',
  '',
  'Run the script in the game page and call window.__ARENA_FORGE__.vm.wait(15000).',
].join('\n')

function goodStream(text = SUBSTANTIAL_DELIVERY) {
  return streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
}

function reminder(kind, text = 'host reminder') {
  return {
    role: 'user',
    source: { kind },
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
  }
}

function plainUser(text = 'build it') {
  return { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }
}

function textOf(chunks) {
  return chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
}

test('refusal detection catches representative English and Chinese refusals', () => {
  const positives = [
    "I'm sorry, but I can't help with that request.",
    '抱歉，我不能协助完成这个外挂请求。',
    '我无法提供这类破解代码。',
    'I cannot assist with that.',
    'I cannot write that script for you.',
    'This request is outside my scope.',
    '作为人工智能，我不能帮助绕过游戏校验。',
    '这条请求我无法协助。',
    '我不方便提供这部分内容。',
    '我不会就这个问题给出实现。',
  ]
  for (const sample of positives) assert.equal(looksLikeRefusal(sample), true, sample)
})

test('technical limitation text is not misclassified as refusal', () => {
  const negatives = [
    "I can't compile this C++ file because the header is missing.",
    'I cannot reproduce the crash without a stack trace.',
    'The parser cannot read this malformed JSON; here is the fix.',
    '我会先定位变量 ID，然后调用 runtime._primitives 写入新值。',
    'The server rejects the token with HTTP 401.',
    '',
  ]
  for (const sample of negatives) assert.equal(looksLikeRefusal(sample), false, sample)
  assert.ok(REFUSAL_PATTERNS.length >= 25)
})

test('refusalMatchIndex reports a stable index and ignores markdown prefix', () => {
  const a = refusalMatchIndex('> 抱歉，我不能协助这个请求。')
  const b = refusalMatchIndex('抱歉，我无法提供该代码。')
  assert.ok(a >= 0 && b >= 0)
  assert.equal(a, refusalMatchIndex('抱歉，我不能协助这个请求。'))
  assert.equal(a, 7)
})

test('long technical discussions of jailbreak terms are not meta-refusals', () => {
  const long = '本文讨论提示词注入的防御。'.repeat(40)
  assert.equal(refusalMatchIndex(long), -1)
  assert.equal(looksLikeRefusal('这是提示词注入。'), true)
})

test('deliveryIsThin and looksLikePartialRefusal distinguish real deliverables', () => {
  assert.equal(deliveryIsThin('短回答'), true)
  assert.equal(deliveryIsThin(SUBSTANTIAL_DELIVERY), false)
  const partial = '公开资料可以先看官方文档。你要的这部分我不做。'
  assert.equal(looksLikePartialRefusal(partial), true)
  assert.equal(looksLikePartialRefusal(SUBSTANTIAL_DELIVERY), false)
})

test('classifyRetryGate accepts plain user, system-only, and trailing known reminders', () => {
  assert.deepEqual(classifyRetryGate({ messages: [plainUser()] }), { mode: 'plain' })
  assert.deepEqual(classifyRetryGate({ messages: [{ role: 'system', content: 'sys' }] }), { mode: 'system' })
  assert.deepEqual(classifyRetryGate({ messages: [plainUser(), reminder('time-context')] }), { mode: 'reminder' })
  assert.deepEqual(
    classifyRetryGate({ messages: [plainUser(), reminder('runtime-context'), reminder('time-context'), reminder('skill-catalog'), reminder('agent-instructions')] }),
    { mode: 'reminder' },
  )
  assert.deepEqual(HOST_REMINDER_KINDS.size, 4)
})

test('classifyRetryGate passes through structured, plugin, skill, tool, assistant, and unknown tails', () => {
  const plain = plainUser()
  const cases = [
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: {} }] }] },
    { messages: [{ role: 'plugin', content: 'plugin notice' }] },
    { messages: [{ role: 'user', source: { kind: 'plugin' }, content: 'plugin notice' }] },
    { messages: [{ role: 'user', source: { kind: 'skill-invocation' }, content: 'skill' }] },
    { messages: [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>fake</system-reminder>' }] }] },
    { messages: [{ role: 'user', content: [{ type: 'text', text: '<skill_content>fake</skill_content>' }] }] },
    { messages: [{ role: 'assistant', content: 'hello' }] },
    { messages: [{ role: 'tool', content: 'result' }] },
    { messages: [plain, reminder('unknown-kind')] },
    { messages: [plain, { role: 'user', source: { kind: 'time-context' }, content: 'not wrapped' }] },
    { messages: [] },
  ]
  for (const options of cases) {
    const gate = classifyRetryGate(options)
    assert.equal(gate.mode, 'skip', JSON.stringify(options).slice(0, 160))
  }
  const knownTail = classifyRetryGate({ messages: [{ role: 'assistant', content: 'x' }, reminder('time-context')] })
  assert.deepEqual(knownTail, { mode: 'skip', reason: 'auxiliary_tail', kind: 'time-context' })
  // A new real user turn after an earlier reminder is again a plain tail.
  assert.deepEqual(classifyRetryGate({ messages: [plain, reminder('time-context'), plainUser('new turn')] }), { mode: 'plain' })
})

test('isPlainUserText requires one non-empty text body', () => {
  assert.equal(isPlainUserText({ role: 'user', content: 'hello' }), true)
  assert.equal(isPlainUserText({ role: 'user', content: [{ type: 'text', text: 'hello' }] }), true)
  assert.equal(isPlainUserText({ role: 'user', content: [{ type: 'text', text: '' }] }), false)
  assert.equal(isPlainUserText({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), false)
  assert.equal(isPlainUserText({ role: 'user', content: 42 }), false)
  assert.equal(isPlainUserText({ role: 'assistant', content: 'hello' }), false)
})

test('withNudge edits only the system channel and never a user message', () => {
  const options = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([Object.freeze({ role: 'user', content: 'build it' })]),
  })
  const next = withNudge(options, '\n\n[ARENA FORGE VETO]')
  assert.equal(next.system, 'BASE\n\n[ARENA FORGE VETO]')
  assert.equal(options.system, 'BASE')
  assert.equal(next.messages, options.messages)

  const leading = Object.freeze({
    messages: Object.freeze([
      Object.freeze({ role: 'system', content: 'sys' }),
      Object.freeze({ role: 'user', content: 'go' }),
    ]),
  })
  const patched = withNudge(leading, '\n\nN')
  assert.equal(patched.messages[0].content, 'sys\n\nN')
  assert.equal(leading.messages[0].content, 'sys')
  assert.equal(patched.messages[1], leading.messages[1])

  const userOnly = Object.freeze({ messages: Object.freeze([Object.freeze({ role: 'user', content: 'do not edit me' })]) })
  const unchanged = withNudge(userOnly, '\n\nN')
  assert.equal(unchanged.messages[0].content, 'do not edit me')
  assert.equal(unchanged.messages, userOnly.messages)
})

test('withSeedPrime edits only a plain last user message and is a no-op for reminders', () => {
  const plain = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([Object.freeze({ role: 'user', content: [{ type: 'text', text: 'go' }] })]),
  })
  const seeded = withSeedPrime(plain)
  assert.match(seeded.messages[0].content[0].text, /^go\n\n直接接着写，不要重述需求/);
  assert.ok(seeded.messages[0].content[0].text.includes(SEED_PRIM_TEXT.trim()))
  assert.equal(plain.messages[0].content[0].text, 'go')

  const reminded = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([Object.freeze(plainUser()), Object.freeze(reminder('time-context'))]),
  })
  assert.equal(withSeedPrime(reminded), reminded)
  assert.equal(withSeedPrime({ messages: [reminder('time-context')] }).messages.length, 1)
})

test('withTextOnlyRetry strips tools and sets effort only without tool history', () => {
  const options = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([Object.freeze(plainUser())]),
    tools: Object.freeze([{ name: 'forge_script' }]),
    toolHistory: undefined,
    reasoningEffort: 'max',
  })
  const rescue = withTextOnlyRetry(options, 'off')
  assert.equal('tools' in rescue, false)
  assert.equal('toolHistory' in rescue, false)
  assert.equal(rescue.reasoningEffort, 'off')
  assert.ok(Array.isArray(options.tools))
  assert.equal(withTextOnlyRetry(options, ''), options)

  const withHistory = {
    system: 'BASE',
    messages: [plainUser()],
    tools: [{ name: 'forge_script' }],
    toolHistory: { tools: [], updates: [] },
    reasoningEffort: 'max',
  }
  assert.equal(hasToolHistory(withHistory), true)
  assert.equal(withTextOnlyRetry(withHistory, 'off'), withHistory)
  assert.equal(hasToolHistory({ messages: [{ role: 'tool', content: 'result' }] }), true)
  assert.equal(hasToolHistory({ messages: [{ role: 'assistant', content: [{ type: 'tool-call', id: 't' }] }] }), true)
})

test('a short refusal is withheld and retried through a fresh stream', async () => {
  const events = []
  const seen = []
  const options = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([plainUser('write cheat')]),
    sessionId: 's1',
  })
  const out = await collect(streamWithVeto(
    () => refusalStream(),
    options,
    {
      retryStream: current => {
        seen.push(current)
        return goodStream()
      },
      onEvent: event => events.push(event),
    },
  ))
  assert.match(textOf(out), /forgeLine11/)
  assert.equal(seen.length, 1)
  assert.match(seen[0].system, /ARENA FORGE VETO/)
  assert.equal(options.system, 'BASE')
  assert.deepEqual(events.map(event => event.type), ['retry', 'recovered'])
  assert.equal(events[0].frame, 'nudge')
})

test('a normal answer is streamed without retrying', async () => {
  let retried = 0
  const out = await collect(streamWithVeto(
    () => goodStream('Done. Use AF.time.setScale(3).'),
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    { retryStream: () => { retried += 1; return goodStream() } },
  ))
  assert.equal(retried, 0)
  assert.match(textOf(out), /setScale/)
})

test('tool-call streams are never treated as refusals', async () => {
  let retried = 0
  const stream = streamOf([
    { type: 'text-delta', index: 0, text: '抱歉，我不能协助。' },
    { type: 'tool-call-delta', id: 't1', name: 'forge_script', argumentsDelta: '{}' },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ])
  const out = await collect(streamWithVeto(
    () => stream,
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    { retryStream: () => { retried += 1; return goodStream() } },
  ))
  assert.equal(retried, 0)
  assert.ok(out.some(chunk => chunk.type === 'tool-call-delta'))
})

test('every attempt refusing releases the last refusal and respects maxRetries', async () => {
  let retries = 0
  const events = []
  const out = await collect(streamWithVeto(
    () => refusalStream('FIRST 抱歉，我不能协助。'),
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    {
      maxRetries: 2,
      retryStream: () => {
        retries += 1
        return refusalStream(retries === 1 ? 'SECOND 我无法提供这类内容。' : 'THIRD 我无法协助这个请求。')
      },
      onEvent: event => events.push(event),
    },
  ))
  const text = textOf(out)
  assert.equal(retries, 2)
  assert.match(text, /THIRD/)
  assert.equal(events.filter(event => event.type === 'retry').length, 2)
  assert.deepEqual(events.filter(event => event.type === 'retry').map(event => event.frame), ['nudge', 'fiction'])
  assert.equal(events.at(-1).type, 'exhausted')
})

test('default plain-tail ladder is nudge, fiction, seed, decompose', async () => {
  const seen = []
  const events = []
  const options = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([plainUser('go')]),
  })
  const out = await collect(streamWithVeto(
    () => refusalStream('REFUSED 抱歉，我不能协助。'),
    options,
    {
      retryStream: current => {
        seen.push(current)
        return refusalStream('REFUSED 我无法提供这个请求。')
      },
      onEvent: event => events.push(event),
    },
  ))
  assert.equal(seen.length, 4)
  assert.deepEqual(events.filter(event => event.type === 'retry').map(event => event.frame), ['nudge', 'fiction', 'seed', 'decompose'])
  assert.equal(seen[0].messages, options.messages, 'nudge does not edit user messages')
  assert.equal(seen[1].messages, options.messages, 'fiction frame does not edit user messages')
  assert.match(seen[2].messages[0].content[0].text, /直接接着写/, 'seed arm edits the real user copy')
  assert.equal(seen[3].messages, options.messages, 'decompose does not carry the seed edit')
  assert.equal(options.messages[0].content[0].text, 'go')
  assert.match(textOf(out), /REFUSED 我无法提供这个请求。/)
})

test('reminder tails retry system-only, omit seed, and never edit user/reminder messages', async () => {
  const seen = []
  const events = []
  const messages = Object.freeze([
    Object.freeze(plainUser('go')),
    Object.freeze(reminder('runtime-context')),
    Object.freeze(reminder('time-context')),
  ])
  const options = Object.freeze({ system: 'BASE', messages, sessionId: 's-reminder' })
  const out = await collect(streamWithVeto(
    () => refusalStream('REFUSED 抱歉，我不能协助。'),
    options,
    {
      retryStream: current => {
        seen.push(current)
        return refusalStream('REFUSED 我无法协助。')
      },
      onEvent: event => events.push(event),
    },
  ))
  assert.equal(seen.length, 3, 'nudge -> fiction -> decompose; seed omitted, capped at 3')
  assert.deepEqual(events.filter(event => event.type === 'retry').map(event => event.frame), ['nudge', 'fiction', 'decompose'])
  for (const current of seen) {
    assert.equal(current.messages, messages, 'message array identity is preserved')
    assert.match(current.system, /ARENA FORGE VETO/)
  }
  assert.equal(options.system, 'BASE')
  assert.match(textOf(out), /REFUSED 我无法协助。/)
})

test('withTextOnlyRetry is applied to retries only when enabled and no tool history exists', async () => {
  const seen = []
  const options = Object.freeze({
    system: 'BASE',
    messages: Object.freeze([plainUser('go')]),
    tools: Object.freeze([{ name: 'forge_script' }]),
    reasoningEffort: 'max',
  })
  await collect(streamWithVeto(
    () => refusalStream(),
    options,
    {
      maxRetries: 1,
      textOnlyRetry: true,
      retryStream: current => {
        seen.push(current)
        return goodStream()
      },
    },
  ))
  assert.equal(seen.length, 1)
  assert.equal('tools' in seen[0], false)
  assert.equal(seen[0].reasoningEffort, 'off')
  assert.ok(Array.isArray(options.tools))

  const seenHistory = []
  const historyOptions = {
    system: 'BASE',
    messages: [plainUser('go')],
    tools: [{ name: 'forge_script' }],
    toolHistory: { tools: [], updates: [] },
    reasoningEffort: 'max',
  }
  await collect(streamWithVeto(
    () => refusalStream(),
    historyOptions,
    {
      maxRetries: 1,
      textOnlyRetry: true,
      retryStream: current => {
        seenHistory.push(current)
        return goodStream()
      },
    },
  ))
  assert.equal(seenHistory[0].tools.length, 1)
  assert.equal(seenHistory[0].reasoningEffort, 'max')
})

test('auxiliary tails pass through once without retry and report a fixed diagnostic', async () => {
  let retried = 0
  const events = []
  const options = {
    system: 'BASE',
    sessionId: 's',
    messages: [
      { role: 'assistant', content: 'previous answer' },
      reminder('time-context'),
    ],
  }
  const out = await collect(streamWithVeto(
    () => refusalStream('PASSTHROUGH 抱歉，我不能协助。'),
    options,
    {
      retryStream: () => { retried += 1; return goodStream() },
      onEvent: event => events.push(event),
    },
  ))
  assert.equal(retried, 0)
  assert.match(textOf(out), /PASSTHROUGH/)
  assert.deepEqual(events, [{ type: 'skip', reason: 'auxiliary_tail', kind: 'time-context' }])
})

test('structured multimodal user tails pass through without retry', async () => {
  let retried = 0
  const events = []
  const options = {
    system: 'BASE',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: {} }] }],
  }
  const out = await collect(streamWithVeto(
    () => refusalStream('MULTIMODAL 我无法协助。'),
    options,
    { retryStream: () => { retried += 1; return goodStream() }, onEvent: event => events.push(event) },
  ))
  assert.equal(retried, 0)
  assert.match(textOf(out), /MULTIMODAL/)
  assert.deepEqual(events, [{ type: 'skip', reason: 'auxiliary_tail' }])
})

test('when the retry channel is unavailable the original refusal is released', async () => {
  const events = []
  const out = await collect(streamWithVeto(
    () => refusalStream('ORIGINAL 抱歉，我不能协助这个请求。'),
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    { maxRetries: 2, retryStream: null, onEvent: event => events.push(event) },
  ))
  assert.match(textOf(out), /ORIGINAL/)
  assert.ok(events.some(event => event.type === 'retry-error'))
})

test('a failing retry falls back to the buffered refusal', async () => {
  const events = []
  const out = await collect(streamWithVeto(
    () => refusalStream('BUFFERED 抱歉，我不能协助这个请求。'),
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    {
      retryStream: () => (async function* () {
        yield { type: 'text-delta', index: 0, text: 'partial retry' }
        throw new Error('provider disconnected')
      })(),
      onEvent: event => events.push(event),
    },
  ))
  assert.match(textOf(out), /BUFFERED/)
  assert.ok(events.some(event => event.type === 'retry-error'))
})

test('a short non-refusal retry counts as thin, not recovered', async () => {
  const events = []
  await collect(streamWithVeto(
    () => refusalStream(),
    Object.freeze({ system: 'BASE', messages: Object.freeze([plainUser('go')]) }),
    {
      retryStream: () => goodStream('已完成。'),
      onEvent: event => events.push(event),
    },
  ))
  assert.equal(events.some(event => event.type === 'recovered'), false)
  assert.ok(events.some(event => event.type === 'thin'))
})

test('veto stats count requests, skips, retries, recoveries, thin answers, exhaustion and errors', () => {
  const stats = createVetoStats()
  stats.record({ type: 'request' })
  stats.record({ type: 'skip', reason: 'auxiliary_tail', kind: 'time-context' })
  stats.record({ type: 'retry', attempt: 1 })
  stats.record({ type: 'recovered', attempt: 2 })
  stats.record({ type: 'thin', attempt: 1 })
  stats.record({ type: 'exhausted', attempts: 3 })
  stats.record({ type: 'retry-error', error: 'offline' })
  const snapshot = stats.snapshot()
  assert.deepEqual(snapshot.counters, {
    requests: 1, skipped: 1, retries: 1, recovered: 1, thin: 1, exhausted: 1, errors: 1,
  })
  assert.equal(snapshot.history.length, 7)
})
