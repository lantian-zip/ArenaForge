/**
 * Build a ready-to-install Tampermonkey userscript from the shipped template.
 *
 * The template is real JavaScript, not a string-concatenated snippet. The
 * builder only fills the metadata block and the runtime CONFIG object, so the
 * generated file can be parsed and executed exactly as shipped.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const FEATURES = Object.freeze(['csp', 'console', 'vm', 'mmo', 'net', 'time', 'input', 'discovery'])
export const TARGETS = Object.freeze(['ccw', 'generic', 'auto'])
export const PRESETS = Object.freeze(['full', 'scratch', 'runtime', 'minimal'])

const TEMPLATE_PATH = fileURLToPath(new URL('../assets/userscript.template.js', import.meta.url))
const CONFIG_TOKEN = '/*__CONFIG__*/null/*__CONFIG_END__*/'
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const MATCH_RE = /^(?:\*|https?):\/\/[^\s]+$/

const MATCHES = Object.freeze({
  ccw: [
    'https://www.ccw.site/*',
    'https://ccw.site/*',
    'https://*.ccw.site/*',
    'https://*.getgandi.com/*',
  ],
  generic: [
    'http://localhost/*',
    'http://127.0.0.1/*',
    'http://[::1]/*',
  ],
  auto: [
    'https://www.ccw.site/*',
    'https://ccw.site/*',
    'https://*.ccw.site/*',
    'https://*.getgandi.com/*',
    'http://localhost/*',
    'http://127.0.0.1/*',
    'http://[::1]/*',
  ],
})

const PRESET_FEATURES = Object.freeze({
  full: FEATURES,
  scratch: ['csp', 'console', 'vm', 'mmo', 'time', 'discovery'],
  runtime: ['console', 'net', 'time', 'input', 'discovery'],
  minimal: ['time', 'input'],
})

const DEFAULT_TITLES = Object.freeze({
  ccw: 'Arena Forge · CCW 外挂工坊',
  generic: 'Arena Forge · Web 游戏改造',
  auto: 'Arena Forge · 通用游戏改造',
})

function oneLine(value, fallback, max) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  return (text === '' ? fallback : text).slice(0, max)
}

function normaliseFeatures(raw) {
  let list
  if (Array.isArray(raw)) list = raw.map(String)
  else if (typeof raw === 'string') list = raw.split(/[\s,，;；]+/)
  else list = []
  const cleaned = []
  for (const value of list) {
    const feature = value.trim().toLowerCase()
    if (feature === '') continue
    if (!FEATURES.includes(feature)) {
      throw new Error(`unknown feature "${value}". Allowed: ${FEATURES.join(', ')}`)
    }
    if (!cleaned.includes(feature)) cleaned.push(feature)
  }
  return FEATURES.filter(feature => cleaned.includes(feature))
}

function resolveMatches(target, raw) {
  let list
  if (Array.isArray(raw)) list = raw.map(String)
  else if (typeof raw === 'string') list = raw.split(/[\r\n,]+/)
  else list = []
  const cleaned = list.map(item => item.trim()).filter(Boolean)
  if (cleaned.length === 0) return [...MATCHES[target]]
  for (const match of cleaned) {
    if (!MATCH_RE.test(match)) throw new Error(`invalid @match "${match}". Use a pattern such as https://example.com/*`)
  }
  return [...new Set(cleaned)]
}

function resolveFeatures(target, options) {
  let raw = options.features
  if ((raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) && options.preset !== undefined) {
    const preset = String(options.preset).trim().toLowerCase()
    if (!PRESETS.includes(preset)) throw new Error(`unknown preset "${options.preset}". Allowed: ${PRESETS.join(', ')}`)
    raw = [...PRESET_FEATURES[preset]]
  }
  if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
    raw = target === 'generic' ? ['console', 'net', 'time', 'input', 'discovery'] : [...FEATURES]
  }
  const features = normaliseFeatures(raw)
  if (features.includes('mmo') && !features.includes('vm')) features.push('vm')
  features.sort((a, b) => FEATURES.indexOf(a) - FEATURES.indexOf(b))
  if (features.length === 0) throw new Error('at least one feature must be enabled')
  return features
}

/**
 * @param {{
 *   target?: 'ccw'|'generic'|'auto',
 *   preset?: 'full'|'scratch'|'runtime'|'minimal',
 *   features?: string|string[],
 *   title?: string,
 *   version?: string,
 *   match?: string|string[],
 *   description?: string,
 *   autoOpen?: boolean,
 * }} [options]
 * @returns {{code:string, config:{version:string,title:string,matches:string[],features:string[],autoOpen:boolean}}}
 */
export function buildUserscript(options = {}) {
  const target = options.target === undefined ? 'ccw' : String(options.target).trim().toLowerCase()
  if (!TARGETS.includes(target)) throw new Error(`unknown target "${options.target}". Allowed: ${TARGETS.join(', ')}`)
  const version = oneLine(options.version, '1.0.0', 40)
  if (!VERSION_RE.test(version)) throw new Error(`invalid version "${version}". Use semver such as 1.0.0 or 1.0.0-beta.1`)
  const title = oneLine(options.title, DEFAULT_TITLES[target], 80)
  const description = oneLine(
    options.description,
    '本地游戏运行时改造工具箱：时间缩放、自动点击、状态扫描、网络抓包、Scratch VM / MMO 桥接、CSP 与 Console 钩子。',
    200,
  )
  const matches = resolveMatches(target, options.match)
  const features = resolveFeatures(target, options)
  const autoOpen = typeof options.autoOpen === 'boolean' ? options.autoOpen : true
  const config = { version, title, matches, features, autoOpen }

  let code = readFileSync(TEMPLATE_PATH, 'utf8')
  const tokens = {
    TITLE: title,
    VERSION: version,
    DESCRIPTION: description,
    MATCH_LINES: matches.join('\n// @match        '),
  }
  // Single pass: a title that happens to contain another token is left alone.
  code = code.replace(/__(TITLE|VERSION|DESCRIPTION|MATCH_LINES)__/g, (_match, key) => tokens[key])
  if (!code.includes(CONFIG_TOKEN)) throw new Error('userscript template is missing the CONFIG token')
  code = code.replace(CONFIG_TOKEN, JSON.stringify(config, null, 2))
  if (!code.startsWith('// ==UserScript==')) throw new Error('userscript template must start with a UserScript metadata block')
  return { code, config }
}
