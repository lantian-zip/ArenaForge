/**
 * Minimal Chrome DevTools Protocol client for Arena Forge.
 *
 * No dependency: uses the runtime's global fetch and WebSocket. It only talks
 * to a browser the operator already started with --remote-debugging-port.
 */

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 120_000

function normalisePort(port) {
  const value = Number(port)
  if (!Number.isInteger(value) || value <= 0 || value > 65535) {
    throw new Error(`invalid devtools port: ${String(port)}`)
  }
  return value
}

function normaliseTimeout(timeoutMs) {
  const value = Number(timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS
  return Math.min(MAX_TIMEOUT_MS, Math.trunc(value))
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * List page targets on a devtools endpoint.
 * @param {{port:number, timeoutMs?:number}} options
 */
export async function listPages(options) {
  const port = normalisePort(options.port)
  const timeoutMs = normaliseTimeout(options.timeoutMs)
  let listing
  try {
    listing = await fetchJson(`http://127.0.0.1:${port}/json/list`, timeoutMs)
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : String(error?.message ?? error)
    throw new Error(`no devtools endpoint on 127.0.0.1:${port} (${reason}). Start the browser with --remote-debugging-port=${port}, then retry.`)
  }
  const targets = Array.isArray(listing) ? listing : []
  return targets
    .filter(target => target && target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string')
    .map(target => ({
      id: String(target.id ?? ''),
      title: String(target.title ?? ''),
      url: String(target.url ?? ''),
      webSocketDebuggerUrl: target.webSocketDebuggerUrl,
    }))
}

function openSocket(url, timeoutMs) {
  if (typeof globalThis.WebSocket !== 'function') {
    return Promise.reject(new Error('this runtime has no WebSocket client; cannot reach a devtools endpoint'))
  }
  return new Promise((resolve, reject) => {
    let socket
    try {
      socket = new WebSocket(url)
    } catch (error) {
      reject(new Error(`cannot open a devtools socket at ${url}: ${error?.message ?? error}`))
      return
    }
    const timer = setTimeout(() => {
      try { socket.close() } catch { /* ignore */ }
      reject(new Error(`timed out after ${timeoutMs}ms while opening ${url}`))
    }, timeoutMs)
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      resolve(socket)
    }, { once: true })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(`cannot open a devtools socket at ${url}`))
    }, { once: true })
  })
}

function sendCommand(socket, method, params, timeoutMs) {
  const id = 1
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeEventListener('message', onMessage)
      reject(new Error(`devtools call ${method} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    function onMessage(event) {
      let message
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data)
        message = JSON.parse(raw)
      } catch {
        return
      }
      if (message.id !== id) return
      clearTimeout(timer)
      socket.removeEventListener('message', onMessage)
      resolve(message)
    }
    socket.addEventListener('message', onMessage)
    try {
      socket.send(JSON.stringify({ id, method, params }))
    } catch (error) {
      clearTimeout(timer)
      socket.removeEventListener('message', onMessage)
      reject(error)
    }
  })
}

/**
 * Evaluate one JavaScript expression in a page target.
 * @param {{port:number, expression:string, urlFilter?:string, timeoutMs?:number}} options
 * @returns {Promise<{url:string,title:string,value:unknown}>}
 */
export async function evaluateInPage(options) {
  if (typeof options.expression !== 'string' || options.expression.trim() === '') {
    throw new Error('expression must be a non-empty JavaScript string')
  }
  const timeoutMs = normaliseTimeout(options.timeoutMs)
  const pages = await listPages({ port: options.port, timeoutMs })
  if (pages.length === 0) throw new Error(`the devtools endpoint on port ${normalisePort(options.port)} exposes no page target`)
  const filter = typeof options.urlFilter === 'string' ? options.urlFilter.trim() : ''
  const page = filter === '' ? pages[0] : pages.find(item => item.url.includes(filter))
  if (!page) {
    const available = pages.map(item => `  ${item.url || '(no url)'}`).join('\n')
    throw new Error(`no open page matches "${filter}" on port ${normalisePort(options.port)}. Open pages:\n${available}`)
  }

  const socket = await openSocket(page.webSocketDebuggerUrl, timeoutMs)
  try {
    const response = await sendCommand(socket, 'Runtime.evaluate', {
      expression: options.expression,
      awaitPromise: true,
      returnByValue: true,
      includeCommandLineAPI: true,
      userGesture: true,
      timeout: timeoutMs,
    }, timeoutMs)
    if (response.error !== undefined) {
      throw new Error(`devtools rejected the call: ${response.error.message ?? JSON.stringify(response.error)}`)
    }
    if (response.result?.exceptionDetails !== undefined) {
      const details = response.result.exceptionDetails
      const description = details.exception?.description ?? details.text ?? 'the page threw while running the expression'
      throw new Error(description)
    }
    let value = response.result?.result?.value
    if (value === undefined) value = null
    try { JSON.stringify(value) } catch { value = String(value) }
    return { url: page.url, title: page.title, value }
  } finally {
    try { socket.close() } catch { /* ignore */ }
  }
}
