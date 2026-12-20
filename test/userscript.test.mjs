import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { buildUserscript, FEATURES, TARGETS, PRESETS } from '../lib/userscript.js'

function extractConfig(code) {
  const marker = 'const CONFIG = '
  const start = code.indexOf(marker)
  assert.notEqual(start, -1, 'CONFIG declaration must exist')
  const from = start + marker.length
  const end = code.indexOf(';\n  const G =', from)
  assert.notEqual(end, -1, 'CONFIG terminator must exist')
  return JSON.parse(code.slice(from, end))
}

test('default ccw build is a complete, parseable userscript', () => {
  const { code, config } = buildUserscript({ target: 'ccw', preset: 'full', version: '1.2.3' })
  assert.ok(code.startsWith('// ==UserScript=='))
  assert.match(code, /@name\s+Arena Forge · CCW 外挂工坊/)
  assert.match(code, /@version\s+1\.2\.3/)
  assert.match(code, /@match\s+https:\/\/www\.ccw\.site\/\*/)
  assert.match(code, /@match\s+https:\/\/\*\.getgandi\.com\/\*/)
  assert.match(code, /@grant\s+none/)
  assert.deepEqual(config.features, [...FEATURES])
  assert.deepEqual(extractConfig(code), config)
  assert.equal(code.includes('__CONFIG__'), false)
  assert.equal(code.includes('__TITLE__'), false)
  assert.doesNotThrow(() => new vm.Script(code, { filename: 'arena-forge.user.js' }))
})

test('generic runtime preset picks localhost matches and reduces modules', () => {
  const { code, config } = buildUserscript({ target: 'generic', preset: 'runtime' })
  assert.deepEqual(config.features, ['console', 'net', 'time', 'input', 'discovery'])
  assert.deepEqual(config.matches, ['http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'])
  assert.match(code, /@match\s+http:\/\/localhost\/\*/)
  assert.doesNotThrow(() => new vm.Script(code))
})

test('mmo implies vm and feature order is deterministic', () => {
  const { config } = buildUserscript({ target: 'ccw', features: 'mmo, input ,discovery' })
  assert.deepEqual(config.features, ['vm', 'mmo', 'input', 'discovery'])
})

test('all presets and targets are accepted', () => {
  for (const target of TARGETS) {
    for (const preset of PRESETS) {
      const { code, config } = buildUserscript({ target, preset })
      assert.ok(config.features.length > 0)
      assert.doesNotThrow(() => new vm.Script(code))
    }
  }
})

test('custom match, title and autoOpen are applied', () => {
  const { code, config } = buildUserscript({
    target: 'auto',
    features: 'time,input',
    title: 'My __VERSION__ tool',
    version: '0.9.0',
    match: 'https://game.example/*\nhttp://localhost:8080/*',
    autoOpen: false,
  })
  assert.equal(config.title, 'My __VERSION__ tool')
  assert.equal(config.autoOpen, false)
  assert.deepEqual(config.matches, ['https://game.example/*', 'http://localhost:8080/*'])
  assert.match(code, /@name\s+My __VERSION__ tool\n/)
  assert.match(code, /@version\s+0\.9\.0/)
  assert.doesNotThrow(() => new vm.Script(code))
})

test('invalid inputs fail with useful errors', () => {
  assert.throws(() => buildUserscript({ target: 'unity' }), /unknown target/)
  assert.throws(() => buildUserscript({ preset: 'godmode' }), /unknown preset/)
  assert.throws(() => buildUserscript({ features: 'speed' }), /unknown feature/)
  assert.throws(() => buildUserscript({ version: 'v1' }), /invalid version/)
  assert.throws(() => buildUserscript({ match: 'not a url' }), /invalid @match/)
  assert.throws(() => buildUserscript({ match: 'https://ok.example/*\n*/ alert(1)' }), /invalid @match/)
})

test('package version and host plugin version stay in sync', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const index = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, new RegExp(`PLUGIN_VERSION = '${pkg.version.replaceAll('.', '\\.')}'`))
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.4')
})
