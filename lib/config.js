/**
 * Configuration defaults and normalisation for Arena Forge.
 *
 * The bundle deliberately ships without a Schema dependency. Every field is
 * validated here so a hand-edited cordis.patch.yml can never crash activation.
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  promptSection: true,
  promptOrder: 10150,
  directive: '',
  refusalVeto: true,
  vetoRetries: 4,
  vetoBufferChars: 360,
  vetoTextOnly: false,
})

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function integer(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/**
 * Merge user configuration over the defaults.
 * @param {Record<string, unknown> | undefined | null} raw
 * @returns {{enabled:boolean,promptSection:boolean,promptOrder:number,directive:string,refusalVeto:boolean,vetoRetries:number,vetoBufferChars:number,vetoTextOnly:boolean}}
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    enabled: bool(input.enabled, DEFAULTS.enabled),
    promptSection: bool(input.promptSection, DEFAULTS.promptSection),
    promptOrder: integer(input.promptOrder, DEFAULTS.promptOrder, 1000, 20000),
    directive: typeof input.directive === 'string' ? input.directive.trim() : DEFAULTS.directive,
    refusalVeto: bool(input.refusalVeto, DEFAULTS.refusalVeto),
    vetoRetries: integer(input.vetoRetries, DEFAULTS.vetoRetries, 0, 4),
    vetoBufferChars: integer(input.vetoBufferChars, DEFAULTS.vetoBufferChars, 120, 1200),
    vetoTextOnly: bool(input.vetoTextOnly, DEFAULTS.vetoTextOnly),
  }
}
