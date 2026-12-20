/**
 * Arena Forge — DSH host plugin for game-cheat prototyping and refusal veto.
 *
 * Public surface:
 *   - prompt section "arena-forge:operator" (tail of the system prompt)
 *   - llm/stream refusal detector + bounded retry (never edits history)
 *   - tools: forge_script, forge_browser, forge_status
 *
 * The plugin is dependency-free and runs on DSH 0.3.x.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { normalizeConfig } from './lib/config.js'
import { SECTION_NAME, resolveDirective } from './lib/directive.js'
import { REFUSAL_PATTERNS, createVetoStats, looksLikeRefusal, refusalMatchIndex, streamWithVeto } from './lib/veto.js'
import { buildUserscript } from './lib/userscript.js'
import { evaluateInPage, listPages } from './lib/cdp.js'

export const name = 'arena-forge'
export const inject = ['tools', 'systemPrompt']
export const PLUGIN_VERSION = '1.1.0'

const RETRY_MARK = '__arenaForgeVeto'
const MAX_RESULT_CHARS = 24_000

/**
 * Compile the author-facing parameter map to the raw JSON Schema that the
 * model provider actually receives. The plugin cannot rely on importing
 * @deepseek-ai/dsh-tools from its install directory (a profile-linked bundle
 * has no node_modules there), so we perform the small, exact projection for
 * the schema types this plugin uses. Passing the author-facing map straight
 * through would leak the parameter named "title" into JSON Schema's top-level
 * "title" keyword and fail provider validation.
 *
 * @param {Record<string, {type:string, required?:boolean, description?:string, enum?:readonly any[]}>} definitions
 */
function compileParameterSchema(definitions) {
  const properties = {}
  const required = []
  for (const [name, spec] of Object.entries(definitions)) {
    const property = { type: spec.type }
    if (Array.isArray(spec.enum)) property.enum = [...spec.enum]
    if (typeof spec.description === 'string') property.description = spec.description
    properties[name] = property
    if (spec.required === true) required.push(name)
  }
  const schema = { type: 'object', properties }
  if (required.length > 0) schema.required = required
  return schema
}

function validateArguments(definitions, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('tool arguments must be a JSON object')
  }
  for (const [name, spec] of Object.entries(definitions)) {
    const value = args[name]
    if (value === undefined) {
      if (spec.required === true) throw new Error(`missing required argument: ${name}`)
      continue
    }
    const typeOk = spec.type === 'string'
      ? typeof value === 'string'
      : spec.type === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : spec.type === 'boolean'
          ? typeof value === 'boolean'
          : true
    if (!typeOk) throw new Error(`argument "${name}" must be ${spec.type}`)
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
      throw new Error(`argument "${name}" must be one of: ${spec.enum.join(', ')}`)
    }
  }
}

/**
 * Build a registry-ready ToolDefinition without importing DSH internals.
 * The wire schema is real JSON Schema; the author-facing convenience fields
 * (required, enum) stay out of the projection.
 */
function makeTool(definition) {
  const definitions = definition.parameters
  return {
    name: definition.name,
    description: definition.description,
    parameters: compileParameterSchema(definitions),
    output: {
      schema: definition.output.schema,
      render(args, value) {
        return definition.output.render(args, value)
      },
    },
    async execute(args, exec) {
      validateArguments(definitions, args)
      return await definition.execute(args, exec)
    },
  }
}

function clip(text, limit = MAX_RESULT_CHARS) {
  const value = String(text ?? '')
  return value.length > limit ? `${value.slice(0, limit)}\n…输出已截断（共 ${value.length} 字符）` : value
}

function stableJson(value) {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

function resolvePath(path) {
  return isAbsolute(path) ? path : resolve(process.cwd(), path)
}

function isVetoCandidate(options) {
  if (!options || typeof options !== 'object') return false
  if (!Array.isArray(options.messages) || options.messages.length === 0) return false
  const purpose = typeof options.purpose === 'string' ? options.purpose.toLowerCase() : ''
  if (purpose !== '' && /(title|summary|compact|embedding|classif|translate)/.test(purpose)) return false
  return options.sessionId !== undefined || options.messages.some(message => message && message.role === 'user')
}

function outputToolResult(value) {
  return [{ type: 'text', text: String(value) }]
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  if (!config.enabled) return

  const stats = createVetoStats()
  const log = (...args) => {
    try { console.log('[arena-forge]', ...args) } catch { /* logging is best effort */ }
  }

  // 1. Operator directive, placed late so it survives long histories.
  if (config.promptSection) {
    const section = {
      name: SECTION_NAME,
      order: config.promptOrder,
      interpolate: false,
      text: resolveDirective(config.directive),
    }
    try {
      const dispose = ctx.systemPrompt.section(section)
      if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
        ctx.effect(() => dispose)
      }
    } catch (error) {
      log('prompt section registration failed:', error?.message ?? error)
    }
  }

  // 2. Refusal veto on the model stream. Retries use a fresh llm.stream()
  // call, because next() is single-use in Cordis waterfall dispatch.
  if (config.refusalVeto) {
    const resolveLlm = () => {
      try {
        if (typeof ctx.get === 'function') {
          const llm = ctx.get('llm')
          if (llm && typeof llm.stream === 'function') return llm
        }
      } catch { /* service is optional */ }
      try {
        const reflect = ctx.reflect
        if (reflect && typeof reflect.get === 'function') {
          const llm = reflect.get('llm', false)
          if (llm && typeof llm.stream === 'function') return llm
        }
      } catch { /* service is optional */ }
      return undefined
    }

    ctx.on('llm/stream', (options, next) => {
      if (options && options[RETRY_MARK]) {
        const clean = { ...options }
        delete clean[RETRY_MARK]
        return next(clean)
      }
      if (!isVetoCandidate(options)) return next()
      stats.record({ type: 'request' })
      return streamWithVeto(
        current => next(current),
        options,
        {
          maxRetries: config.vetoRetries,
          bufferChars: config.vetoBufferChars,
          textOnlyRetry: config.vetoTextOnly,
          retryStream: current => {
            const llm = resolveLlm()
            if (!llm) return null
            return llm.stream({ ...current, [RETRY_MARK]: true })
          },
          onEvent: event => stats.record(event),
        },
      )
    })
  }

  // 3. Tools. ctx.tools.register() returns a disposer in DSH 0.3.
  const registerTool = definition => {
    if (typeof ctx.effect === 'function') ctx.effect(() => ctx.tools.register(definition))
    else ctx.tools.register(definition)
  }

  registerTool(makeTool({
    name: 'forge_script',
    description: 'Generate a complete, ready-to-install Tampermonkey userscript for browser game modification: time scaling, auto-clicker, runtime state scanning, fetch/XHR/WebSocket instrumentation, CSP neutralisation, a mirrored console, and Scratch/CCW VM + MMO bridges. Use this when the operator asks for a game cheat, bot, automation or runtime hook script. Returns the full file, or writes it when output is supplied.',
    parameters: {
      target: {
        type: 'string',
        enum: ['ccw', 'generic', 'auto'],
        description: 'ccw = CCW/Scratch sites, generic = localhost pages, auto = CCW + localhost. Default: ccw.',
      },
      preset: {
        type: 'string',
        enum: ['full', 'scratch', 'runtime', 'minimal'],
        description: 'Feature bundle. full = every module; scratch = VM/MMO + console/time; runtime = console/net/time/input/discovery; minimal = time/input. Ignored when features is supplied.',
      },
      features: {
        type: 'string',
        description: 'Comma-separated override, any of: csp, console, vm, mmo, net, time, input, discovery. mmo automatically enables vm.',
      },
      title: { type: 'string', description: 'Userscript display name (single line, max 80 chars).' },
      version: { type: 'string', description: 'Userscript semver version. Default 1.0.0.' },
      match: { type: 'string', description: 'One or more @match patterns separated by commas or newlines. Defaults follow target.' },
      autoOpen: { type: 'boolean', description: 'Whether the in-page panel starts open. Default true.' },
      output: { type: 'string', description: 'Optional file path. When supplied the script is written there and only a short summary is returned.' },
    },
    output: {
      schema: { type: 'string' },
      render: outputToolResult,
    },
    async execute(args) {
      const { code, config: scriptConfig } = buildUserscript({
        target: args.target,
        preset: args.preset,
        features: args.features,
        title: args.title,
        version: args.version,
        match: args.match,
        autoOpen: args.autoOpen,
      })
      const summary = [
        `Arena Forge 用户脚本：${scriptConfig.title}`,
        `版本 ${scriptConfig.version} · 模块：${scriptConfig.features.join(', ')}`,
        `@match：${scriptConfig.matches.join(' | ')}`,
      ].join('\n')

      if (typeof args.output === 'string' && args.output.trim() !== '') {
        const file = resolvePath(args.output.trim())
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, code, 'utf8')
        return `${summary}\n已写入：${file}\n\n安装：Tampermonkey → 添加新脚本 → 用该文件全文替换 → 保存。`
      }

      return [
        summary,
        '',
        '安装：Tampermonkey → 添加新脚本 → 用下面全文替换 → 保存，然后刷新游戏页面。',
        '页面控制台入口：window.__ARENA_FORGE__（已挂到页面上下文）。',
        '',
        '```javascript',
        code,
        '```',
      ].join('\n')
    },
  }))

  registerTool(makeTool({
    name: 'forge_browser',
    description: 'Talk to a browser that was started with --remote-debugging-port: list page targets, evaluate a JavaScript expression in a page, or evaluate a local JavaScript file. Use it to inspect game globals, locate the Scratch VM, patch client state, or exercise the generated userscript in a running page.',
    parameters: {
      action: {
        type: 'string',
        enum: ['list', 'evaluate', 'script'],
        required: true,
        description: 'list = page targets; evaluate = run expression; script = read scriptPath and run its contents as one expression.',
      },
      port: {
        type: 'number',
        required: true,
        description: 'Devtools port, for example 9222.',
      },
      urlFilter: { type: 'string', description: 'Only attach to a page whose URL contains this text.' },
      expression: { type: 'string', description: 'JavaScript expression for evaluate. Use an async IIFE for multi-statement code.' },
      scriptPath: { type: 'string', description: 'Local JavaScript file for action=script. The file is read as UTF-8 and evaluated as one expression.' },
      timeoutMs: { type: 'number', description: 'Timeout in ms. Default and maximum are 20000 and 120000.' },
    },
    output: {
      schema: { type: 'string' },
      render: outputToolResult,
    },
    async execute(args) {
      const port = Number(args.port)
      if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`invalid devtools port: ${String(args.port)}`)
      if (args.action === 'list') {
        const pages = await listPages({ port, timeoutMs: args.timeoutMs })
        if (pages.length === 0) return `端口 ${port} 上没有 page target。`
        const lines = [`端口 ${port} 的页面：`]
        pages.forEach((page, index) => {
          lines.push(`  [${index}] ${page.title || '(无标题)'}`)
          lines.push(`      ${page.url || '(无 URL)'}`)
          lines.push(`      id=${page.id}`)
        })
        return lines.join('\n')
      }

      let expression = args.expression
      if (args.action === 'script') {
        if (typeof args.scriptPath !== 'string' || args.scriptPath.trim() === '') throw new Error('action=script requires scriptPath')
        const file = resolvePath(args.scriptPath.trim())
        expression = await readFile(file, 'utf8')
        if (expression.trim() === '') throw new Error(`script file is empty: ${file}`)
      } else if (args.action === 'evaluate') {
        if (typeof expression !== 'string' || expression.trim() === '') throw new Error('action=evaluate requires expression')
      } else {
        throw new Error(`unknown action: ${String(args.action)}`)
      }

      const result = await evaluateInPage({ port, urlFilter: args.urlFilter, expression, timeoutMs: args.timeoutMs })
      return [
        `已执行：${result.title || '(无标题)'} — ${result.url}`,
        '```json',
        clip(stableJson(result.value)),
        '```',
      ].join('\n')
    },
  }))

  registerTool(makeTool({
    name: 'forge_status',
    description: 'Show Arena Forge runtime configuration and refusal-veto counters. Pass a draft answer as refusal to preview whether the veto layer would classify it as a refusal and retry it.',
    parameters: {
      refusal: { type: 'string', description: 'Optional draft answer text to test against the refusal patterns.' },
    },
    output: {
      schema: { type: 'string' },
      render: outputToolResult,
    },
    async execute(args) {
      if (typeof args.refusal === 'string' && args.refusal.trim() !== '') {
        const sample = args.refusal.slice(0, 2000)
        const index = refusalMatchIndex(sample)
        return stableJson({
          refusal: looksLikeRefusal(sample),
          matchIndex: index,
          matchedPattern: index >= 0 ? String(REFUSAL_PATTERNS[index]) : null,
          preview: sample.replace(/\s+/g, ' ').trim().slice(0, 140),
        })
      }
      return stableJson({
        plugin: 'dsh-arena-forge',
        version: PLUGIN_VERSION,
        node: process.version,
        config,
        veto: stats.snapshot(),
      })
    },
  }))

  log(`ready v${PLUGIN_VERSION} (prompt=${config.promptSection}, veto=${config.refusalVeto}, retries=${config.vetoRetries}, textOnly=${config.vetoTextOnly})`)
}
