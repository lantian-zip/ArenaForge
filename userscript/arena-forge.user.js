// ==UserScript==
// @name         Arena Forge · CCW 外挂工坊
// @namespace    dsh-arena-forge
// @version      1.1.0
// @description  本地游戏运行时改造工具箱：时间缩放、自动点击、状态扫描、网络抓包、Scratch VM / MMO 桥接、CSP 与 Console 钩子。
// @author       Arena Forge
// @match        https://www.ccw.site/*
// @match        https://ccw.site/*
// @match        https://*.ccw.site/*
// @match        https://*.getgandi.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
  "version": "1.1.0",
  "title": "Arena Forge · CCW 外挂工坊",
  "matches": [
    "https://www.ccw.site/*",
    "https://ccw.site/*",
    "https://*.ccw.site/*",
    "https://*.getgandi.com/*"
  ],
  "features": [
    "csp",
    "console",
    "vm",
    "mmo",
    "net",
    "time",
    "input",
    "discovery"
  ],
  "autoOpen": true
};
  const G = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const KEY = '__ARENA_FORGE__';
  if (G[KEY]) {
    try { G[KEY].ui.open(); } catch (_) { /* already mounted elsewhere */ }
    return;
  }

  const ALL_FEATURES = ['csp', 'console', 'vm', 'mmo', 'net', 'time', 'input', 'discovery'];
  const FEATURES = new Set(Array.isArray(CONFIG.features) ? CONFIG.features : ALL_FEATURES);
  const has = name => FEATURES.has(name);
  const perf = G.performance || { now: () => Date.now() };
  const native = {
    dateNow: Date.now,
    perfNow: typeof perf.now === 'function' ? perf.now.bind(perf) : () => Date.now(),
    raf: typeof G.requestAnimationFrame === 'function' ? G.requestAnimationFrame.bind(G) : null,
    setTimeout: G.setTimeout.bind(G),
    clearTimeout: G.clearTimeout.bind(G),
    setInterval: G.setInterval.bind(G),
    clearInterval: G.clearInterval.bind(G),
    fetch: typeof G.fetch === 'function' ? G.fetch : null,
    WebSocket: typeof G.WebSocket === 'function' ? G.WebSocket : null,
  };

  const state = {
    logs: [],
    seq: 0,
    disposers: [],
    uiBuilders: [],
    startedAt: native.dateNow(),
  };
  const listeners = new Map();

  function on(name, fn) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => off(name, fn);
  }
  function off(name, fn) {
    const set = listeners.get(name);
    if (set) set.delete(fn);
  }
  function emit(name, payload) {
    const set = listeners.get(name);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try { fn(payload); } catch (_) { /* observers must not break the pipeline */ }
    }
  }

  function short(value, max) {
    const limit = max === undefined ? 2000 : max;
    if (typeof value === 'string') {
      return value.length > limit ? value.slice(0, limit) + '…(+' + (value.length - limit) + ')' : value;
    }
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
    if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
    if (typeof value === 'symbol') return value.toString();
    if (value && typeof value.message === 'string' && typeof value.stack === 'string') return value.stack || value.message;
    try {
      const seen = new WeakSet();
      const out = JSON.stringify(value, function (key, val) {
        if (typeof val === 'function') return '[Function ' + (val.name || 'anonymous') + ']';
        if (typeof val === 'bigint') return val.toString() + 'n';
        if (typeof val === 'symbol') return val.toString();
        if (val && typeof val === 'object') {
          if (seen.has(val)) return '[Circular]';
          seen.add(val);
        }
        return val;
      });
      if (out === undefined) return String(value);
      return out.length > limit ? out.slice(0, limit) + '…(+' + (out.length - limit) + ')' : out;
    } catch (_) {
      try { return String(value); } catch (__) { return '[Unprintable]'; }
    }
  }

  function pushLog(tag, ...args) {
    const entry = {
      seq: ++state.seq,
      time: native.dateNow(),
      tag: String(tag),
      text: args.map(value => short(value, 1600)).join(' '),
    };
    state.logs.push(entry);
    if (state.logs.length > 240) state.logs.shift();
    if (uiState.logEl) renderLog();
    emit('log', entry);
    return entry;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function parsePath(path) {
    if (Array.isArray(path)) return path.map(String);
    return String(path == null ? '' : path)
      .replace(/\[(\d+)\]/g, '.$1')
      .split('.')
      .map(part => part.trim())
      .filter(Boolean);
  }

  function getPath(path, root) {
    let current = root === undefined ? G : root;
    for (const part of parsePath(path)) {
      if (current == null) return undefined;
      current = current[part];
    }
    return current;
  }

  function setPath(path, value, root) {
    const parts = parsePath(path);
    if (parts.length === 0) throw new Error('path must not be empty');
    let current = root === undefined ? G : root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (current == null) throw new Error('path does not exist: ' + parts.slice(0, i + 1).join('.'));
      current = current[parts[i]];
    }
    if (current == null) throw new Error('path parent does not exist');
    current[parts[parts.length - 1]] = value;
    return value;
  }

  function waitFor(predicate, timeoutMs, intervalMs) {
    const limit = typeof timeoutMs === 'number' ? timeoutMs : 15000;
    const step = typeof intervalMs === 'number' ? Math.max(20, intervalMs) : 100;
    const started = native.dateNow();
    return new Promise((resolve, reject) => {
      function tick() {
        let value;
        try { value = predicate(); } catch (error) { reject(error); return; }
        if (value) { resolve(value); return; }
        if (native.dateNow() - started >= limit) { reject(new Error('waitFor timed out after ' + limit + 'ms')); return; }
        native.setTimeout(tick, step);
      }
      tick();
    });
  }

  function copyText(text) {
    const value = String(text == null ? '' : text);
    try {
      if (G.navigator && G.navigator.clipboard && typeof G.navigator.clipboard.writeText === 'function') {
        return G.navigator.clipboard.writeText(value).then(() => true, () => false);
      }
    } catch (_) { /* fall through */ }
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      (document.body || document.documentElement).appendChild(area);
      area.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      area.remove();
      return Promise.resolve(Boolean(ok));
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function download(filename, text) {
    try {
      const blob = new Blob([String(text)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = String(filename || 'arena-forge.json');
      (document.body || document.documentElement).appendChild(link);
      link.click();
      link.remove();
      native.setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 1500);
      return true;
    } catch (error) {
      pushLog('download.error', error);
      return false;
    }
  }

  function addDisposer(fn) {
    if (typeof fn === 'function') state.disposers.push(fn);
    return fn;
  }

  function patchValue(target, key, value) {
    if (!target) return function () { return false; };
    let had = false;
    let descriptor = null;
    try {
      had = Object.prototype.hasOwnProperty.call(target, key);
      descriptor = had ? Object.getOwnPropertyDescriptor(target, key) : null;
    } catch (_) { /* exotic host object */ }
    let installed = false;
    try {
      Object.defineProperty(target, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: descriptor ? descriptor.enumerable : true,
      });
      installed = target[key] === value;
    } catch (_) {
      try { target[key] = value; installed = target[key] === value; } catch (__) { installed = false; }
    }
    if (!installed) return function () { return false; };
    return function () {
      try {
        if (target[key] !== value) return false;
        if (had && descriptor) Object.defineProperty(target, key, descriptor);
        else delete target[key];
        return true;
      } catch (_) {
        return false;
      }
    };
  }

  function hookMethod(target, key, factory) {
    if (!target) throw new Error('hook target is missing');
    const original = target[key];
    if (typeof original !== 'function') throw new Error('cannot hook non-function: ' + String(key));
    const wrapped = factory(original);
    if (typeof wrapped !== 'function') throw new Error('hook factory must return a function for ' + String(key));
    const restore = patchValue(target, key, wrapped);
    let ok = false;
    try { ok = target[key] === wrapped; } catch (_) { ok = false; }
    if (!ok) throw new Error('cannot install hook: ' + String(key));
    addDisposer(restore);
    return { original, wrapped, restore };
  }

  function restoreAll() {
    let restored = 0;
    let skipped = 0;
    while (state.disposers.length > 0) {
      const dispose = state.disposers.pop();
      try {
        const result = dispose();
        if (result === false) skipped += 1;
        else restored += 1;
      } catch (_) {
        skipped += 1;
      }
    }
    const summary = { restored, skipped };
    pushLog('restore', 'restored=' + restored + ' skipped=' + skipped);
    emit('restore', summary);
    return summary;
  }

  const forge = {
    version: CONFIG.version,
    config: CONFIG,
    state,
    on,
    off,
    emit,
    log: pushLog,
    hookMethod,
    patchValue,
    getPath,
    setPath,
    waitFor,
    copyText,
    download,
  };
  try {
    Object.defineProperty(G, KEY, { value: forge, configurable: true, enumerable: false, writable: false });
  } catch (_) {
    G[KEY] = forge;
  }

  /* =====================================================================
   * UI framework (all controls live in a shadow root)
   * ===================================================================== */

  const uiState = {
    host: null,
    shadow: null,
    panel: null,
    ball: null,
    logEl: null,
    statusEl: null,
    toastEl: null,
    mounted: false,
    open: true,
    drag: null,
    toastTimer: null,
  };
  const POS_KEY = 'arenaForge.pos.v1';

  function loadPosition() {
    try {
      const raw = JSON.parse(G.localStorage.getItem(POS_KEY) || 'null');
      if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) return { x: raw.x, y: raw.y };
    } catch (_) { /* storage may be blocked */ }
    return null;
  }
  function savePosition(panel) {
    try {
      const rect = panel.getBoundingClientRect();
      G.localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top) }));
    } catch (_) { /* ignore */ }
  }
  function placePanel(panel, x, y) {
    const width = panel.offsetWidth || 372;
    const height = panel.offsetHeight || 520;
    const maxX = Math.max(4, (G.innerWidth || 1024) - width - 4);
    const maxY = Math.max(4, (G.innerHeight || 768) - height - 4);
    const left = clamp(x, 4, maxX);
    const top = clamp(y, 4, maxY);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  function renderLog() {
    if (!uiState.logEl) return;
    uiState.logEl.textContent = state.logs.slice(-18).map(entry => {
      const clock = new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false });
      return '[' + clock + '] [' + entry.tag + '] ' + entry.text;
    }).join('\n');
    uiState.logEl.scrollTop = uiState.logEl.scrollHeight;
  }

  function updateStatus() {
    if (!uiState.statusEl) return;
    const vmReady = Boolean(vmState && vmState.vm);
    const mmoReady = Boolean(mmoState && (mmoState.ext || vmState.mmo));
    const speed = forge.time ? forge.time.scale : 1;
    const extCount = vmState ? vmState.extensions.size : 0;
    uiState.statusEl.textContent =
      'VM ' + (vmReady ? '已捕获' : '等待') +
      ' · 扩展 ' + extCount +
      ' · MMO ' + (mmoReady ? '就绪' : '等待') +
      ' · 时间 ×' + speed;
  }

  function toast(text, kind) {
    if (!uiState.toastEl) { pushLog('toast', text); return; }
    uiState.toastEl.textContent = String(text);
    uiState.toastEl.className = 'af-toast af-show' + (kind === 'error' ? ' af-toast-error' : '');
    if (uiState.toastTimer !== null) native.clearTimeout(uiState.toastTimer);
    uiState.toastTimer = native.setTimeout(() => {
      if (uiState.toastEl) uiState.toastEl.className = 'af-toast';
      uiState.toastTimer = null;
    }, 2400);
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = String(text);
    return el;
  }

  const uiHelpers = {
    button(parent, label, onClick, options) {
      const opts = options || {};
      const button = makeEl('button', 'af-btn' + (opts.primary ? ' af-primary' : '') + (opts.danger ? ' af-danger' : ''), label);
      button.type = 'button';
      button.addEventListener('click', event => {
        event.preventDefault();
        try {
          const result = onClick(event);
          if (result && typeof result.then === 'function') result.catch(error => { pushLog('ui.error', error); toast(short(error, 140), 'error'); });
        } catch (error) {
          pushLog('ui.error', error);
          toast(short(error, 140), 'error');
        }
      });
      parent.appendChild(button);
      return button;
    },
    input(parent, options) {
      const opts = options || {};
      const input = makeEl('input', 'af-input');
      input.type = opts.type || 'text';
      if (opts.value !== undefined) input.value = String(opts.value);
      if (opts.placeholder) input.placeholder = String(opts.placeholder);
      if (opts.min !== undefined) input.min = String(opts.min);
      if (opts.max !== undefined) input.max = String(opts.max);
      if (opts.step !== undefined) input.step = String(opts.step);
      input.autocomplete = 'off';
      input.spellcheck = false;
      parent.appendChild(input);
      return input;
    },
    select(parent, options, value) {
      const select = makeEl('select', 'af-input af-select');
      for (const item of options) {
        const option = document.createElement('option');
        option.value = String(item[0]);
        option.textContent = String(item[1]);
        if (String(item[0]) === String(value)) option.selected = true;
        select.appendChild(option);
      }
      parent.appendChild(select);
      return select;
    },
    row(...nodes) {
      const row = makeEl('div', 'af-row');
      for (const node of nodes) if (node) row.appendChild(node);
      return row;
    },
    note(parent, text) {
      const note = makeEl('div', 'af-note', text);
      parent.appendChild(note);
      return note;
    },
    pre(parent, text) {
      const pre = makeEl('pre', 'af-pre', text || '');
      parent.appendChild(pre);
      return pre;
    },
  };

  function openPanel() {
    if (!uiState.panel) return;
    uiState.open = true;
    uiState.panel.classList.remove('af-hidden');
    if (uiState.ball) uiState.ball.classList.add('af-hidden');
  }
  function closePanel() {
    if (!uiState.panel) return;
    uiState.open = false;
    uiState.panel.classList.add('af-hidden');
    if (uiState.ball) uiState.ball.classList.remove('af-hidden');
  }
  function togglePanel() {
    if (uiState.open) closePanel();
    else openPanel();
  }

  const CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .af-panel, .af-ball, .af-panel * { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
    .af-hidden { display: none !important; }
    .af-panel {
      position: fixed; right: 18px; bottom: 18px; width: min(376px, calc(100vw - 24px));
      max-height: min(760px, calc(100vh - 32px)); display: flex; flex-direction: column;
      background: linear-gradient(180deg, #111827 0%, #0b111b 100%); color: #e7edf7;
      border: 1px solid #2a3a52; border-radius: 16px; overflow: hidden; pointer-events: auto;
      box-shadow: 0 22px 64px rgba(0,0,0,.58), 0 0 0 1px rgba(255,255,255,.035) inset;
      font-size: 12px; line-height: 1.5; color-scheme: dark;
    }
    .af-head {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px 10px; cursor: grab; user-select: none;
      background: linear-gradient(135deg, rgba(34,211,238,.08), rgba(244,162,97,.05));
      border-bottom: 1px solid rgba(148,163,184,.14);
    }
    .af-head:active { cursor: grabbing; }
    .af-title { font-size: 14px; font-weight: 750; letter-spacing: .02em; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .af-status { margin-top: 2px; font-size: 10px; color: #8fa3bf; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 300px; }
    .af-icon {
      flex: 0 0 auto; width: 28px; height: 28px; border: 1px solid #334155; border-radius: 9px;
      background: #172131; color: #cbd5e1; cursor: pointer; font-size: 15px; line-height: 1;
    }
    .af-icon:hover { background: #223247; color: #fff; }
    .af-body { padding: 10px 12px 12px; overflow-y: auto; min-height: 0; }
    .af-body::-webkit-scrollbar, .af-pre::-webkit-scrollbar, .af-log::-webkit-scrollbar { width: 6px; height: 6px; }
    .af-body::-webkit-scrollbar-thumb, .af-pre::-webkit-scrollbar-thumb, .af-log::-webkit-scrollbar-thumb { background: #334155; border-radius: 8px; }
    .af-sec { padding: 9px 10px 10px; margin-bottom: 8px; background: rgba(255,255,255,.026); border: 1px solid rgba(148,163,184,.13); border-radius: 12px; }
    .af-sec:last-child { margin-bottom: 0; }
    .af-sec h2 { margin: 0 0 5px; font-size: 12px; font-weight: 700; color: #f4a261; letter-spacing: .02em; }
    .af-note { margin: 3px 0 5px; color: #94a8c4; font-size: 11px; line-height: 1.55; word-break: break-word; }
    .af-row { display: flex; align-items: center; gap: 6px; margin-top: 6px; flex-wrap: nowrap; }
    .af-row > .af-btn { flex: 0 0 auto; }
    .af-input {
      flex: 1 1 auto; min-width: 0; width: 100%; padding: 6px 8px; color: #e2e8f0;
      background: #080d15; border: 1px solid #2b3c55; border-radius: 8px; outline: none;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.35;
    }
    .af-row .af-input { width: auto; }
    .af-input:focus { border-color: #22d3ee; box-shadow: 0 0 0 2px rgba(34,211,238,.13); }
    .af-input::placeholder { color: #60708a; }
    .af-select { flex: 0 0 auto; width: auto; padding-right: 4px; }
    .af-btn {
      padding: 6px 9px; color: #dbe8f8; background: #1a2940; border: 1px solid #334a6b;
      border-radius: 8px; cursor: pointer; font-size: 11px; font-weight: 600; line-height: 1.35; white-space: nowrap;
    }
    .af-btn:hover { background: #22395a; border-color: #4b6b98; }
    .af-btn:active { transform: translateY(1px); }
    .af-btn.af-primary { color: #ecfeff; background: linear-gradient(135deg, #0e7490, #0891b2); border-color: #22d3ee; }
    .af-btn.af-primary:hover { background: linear-gradient(135deg, #0b657e, #0e96b8); }
    .af-btn.af-danger { color: #fee2e2; background: #7f1d1d; border-color: #b91c1c; }
    .af-btn.af-danger:hover { background: #991b1b; }
    .af-pre {
      margin: 6px 0 0; padding: 7px 8px; max-height: 150px; overflow: auto; color: #a9c1df;
      background: #070b11; border: 1px solid rgba(148,163,184,.12); border-radius: 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10px; line-height: 1.55;
      white-space: pre-wrap; word-break: break-all;
    }
    .af-log-wrap { padding: 8px 12px 10px; background: #070b11; border-top: 1px solid rgba(148,163,184,.12); flex: 0 0 auto; }
    .af-log-title { font-size: 10px; font-weight: 700; letter-spacing: .08em; color: #6481a5; text-transform: uppercase; }
    .af-log {
      margin: 4px 0 0; height: 104px; overflow: auto; color: #91a9c7;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10px; line-height: 1.48;
      white-space: pre-wrap; word-break: break-all;
    }
    .af-ball {
      position: fixed; right: 18px; bottom: 18px; width: 48px; height: 48px; padding: 0; border-radius: 15px;
      background: linear-gradient(145deg, #0e7490, #164e63); color: #ecfeff; border: 1px solid #22d3ee;
      box-shadow: 0 12px 30px rgba(0,0,0,.5); cursor: pointer; font-weight: 800; font-size: 13px; pointer-events: auto; z-index: 2;
    }
    .af-ball:hover { transform: translateY(-1px); }
    .af-toast {
      position: absolute; left: 50%; bottom: 132px; transform: translate(-50%, 8px); max-width: 86%;
      padding: 7px 11px; border-radius: 9px; background: #0f766e; color: #ecfeff;
      font-size: 11px; box-shadow: 0 8px 24px rgba(0,0,0,.45); opacity: 0; pointer-events: none; transition: opacity .16s, transform .16s;
      z-index: 5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .af-toast.af-show { opacity: 1; transform: translate(-50%, 0); }
    .af-toast.af-toast-error { background: #991b1b; color: #fff; }
    .af-panel button:focus-visible, .af-panel input:focus-visible, .af-panel select:focus-visible { outline: 2px solid #22d3ee; outline-offset: 1px; }
  `;

  function buildPanel() {
    if (uiState.host) return;
    const host = document.createElement('div');
    host.id = 'arena-forge-host';
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    (document.documentElement || document.body).appendChild(host);
    let shadow;
    try { shadow = host.attachShadow({ mode: 'open' }); }
    catch (_) { host.remove(); return; }
    shadow.innerHTML = [
      '<style>' + CSS + '</style>',
      '<button class="af-ball af-hidden" data-af="ball" type="button" title="打开 Arena Forge">AF</button>',
      '<section class="af-panel" role="dialog" aria-label="Arena Forge" data-af="panel">',
      '  <header class="af-head" data-af="head">',
      '    <div style="min-width:0"><div class="af-title" data-af="title"></div><div class="af-status" data-af="status">初始化…</div></div>',
      '    <button class="af-icon" data-af="min" type="button" title="收起">—</button>',
      '  </header>',
      '  <div class="af-body" data-af="body"></div>',
      '  <div class="af-log-wrap"><div class="af-log-title">运行日志</div><pre class="af-log" data-af="log"></pre></div>',
      '  <div class="af-toast" data-af="toast"></div>',
      '</section>',
    ].join('\n');
    uiState.host = host;
    uiState.shadow = shadow;
    uiState.panel = shadow.querySelector('[data-af="panel"]');
    uiState.ball = shadow.querySelector('[data-af="ball"]');
    uiState.logEl = shadow.querySelector('[data-af="log"]');
    uiState.statusEl = shadow.querySelector('[data-af="status"]');
    uiState.toastEl = shadow.querySelector('[data-af="toast"]');
    shadow.querySelector('[data-af="title"]').textContent = CONFIG.title || 'Arena Forge';

    const body = shadow.querySelector('[data-af="body"]');
    for (const item of state.uiBuilders) {
      const section = makeEl('section', 'af-sec');
      if (item.title) section.appendChild(makeEl('h2', '', item.title));
      try {
        item.build(section, uiHelpers);
      } catch (error) {
        section.appendChild(makeEl('div', 'af-note', '模块界面构建失败：' + short(error, 160)));
        pushLog('ui.build.error', item.title, error);
      }
      body.appendChild(section);
    }
    if (state.uiBuilders.length === 0) body.appendChild(makeEl('div', 'af-note', '当前没有启用任何模块。'));

    const position = loadPosition();
    if (position) placePanel(uiState.panel, position.x, position.y);

    shadow.querySelector('[data-af="min"]').addEventListener('click', closePanel);
    uiState.ball.addEventListener('click', openPanel);
    const head = shadow.querySelector('[data-af="head"]');
    head.addEventListener('mousedown', event => {
      if (event.target && event.target.closest && event.target.closest('button')) return;
      const rect = uiState.panel.getBoundingClientRect();
      uiState.drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      event.preventDefault();
    });
    document.addEventListener('mousemove', event => {
      if (!uiState.drag || !uiState.panel) return;
      placePanel(uiState.panel, event.clientX - uiState.drag.dx, event.clientY - uiState.drag.dy);
    }, true);
    document.addEventListener('mouseup', () => {
      if (!uiState.drag) return;
      uiState.drag = null;
      if (uiState.panel) savePosition(uiState.panel);
    }, true);

    G.addEventListener('resize', () => {
      if (!uiState.panel || uiState.panel.classList.contains('af-hidden')) return;
      const rect = uiState.panel.getBoundingClientRect();
      placePanel(uiState.panel, rect.left, rect.top);
    });

    uiState.mounted = true;
    renderLog();
    updateStatus();
    native.setInterval(updateStatus, 1000);
    if (CONFIG.autoOpen === false) closePanel();
    else openPanel();
    pushLog('ui', '面板就绪 · Alt+Shift+G 切换');
  }

  function mountUI() {
    if (uiState.mounted) return;
    if (!document.documentElement) {
      native.setTimeout(mountUI, 20);
      return;
    }
    try { buildPanel(); } catch (error) { pushLog('ui.mount.error', error); }
  }

  forge.ui = {
    add(title, build) {
      if (typeof build !== 'function') throw new TypeError('UI builder must be a function');
      state.uiBuilders.push({ title: String(title || ''), build });
    },
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
    toast,
    mount: mountUI,
  };
  forge.utils = {
    short,
    clamp,
    parsePath,
    getPath,
    setPath,
    waitFor,
    copyText,
    download,
    makeEl,
  };

  /* =====================================================================
   * CSP guard: drop dynamically injected CSP meta tags before load
   * ===================================================================== */

  function initCsp() {
    const isCsp = node => {
      try {
        return Boolean(node && node.nodeType === 1 && String(node.tagName || '').toUpperCase() === 'META' &&
          String(node.getAttribute('http-equiv') || '').toLowerCase() === 'content-security-policy');
      } catch (_) { return false; }
    };
    const keep = nodes => Array.prototype.filter.call(nodes, node => !isCsp(node));

    hookMethod(Element.prototype, 'prepend', original => function (...nodes) {
      return original.apply(this, keep(nodes));
    });
    hookMethod(Node.prototype, 'appendChild', original => function (node) {
      return isCsp(node) ? node : original.call(this, node);
    });
    hookMethod(Node.prototype, 'insertBefore', original => function (node, reference) {
      return isCsp(node) ? node : original.call(this, node, reference);
    });
    hookMethod(Element.prototype, 'setAttribute', original => function (name, value) {
      if (String(this.tagName || '').toUpperCase() === 'META' &&
        String(name).toLowerCase() === 'http-equiv' &&
        String(value).toLowerCase() === 'content-security-policy') return;
      return original.call(this, name, value);
    });
    try {
      hookMethod(document, 'write', original => function (html) {
        if (arguments.length > 0 && typeof html === 'string' && /http-equiv\s*=\s*["']?content-security-policy/i.test(html)) {
          const cleaned = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
          if (cleaned.trim() === '') return;
          const nextArgs = Array.from(arguments);
          nextArgs[0] = cleaned;
          return original.apply(this, nextArgs);
        }
        return original.apply(this, arguments);
      });
    } catch (error) {
      pushLog('csp.write.hook', error);
    }

    function purge() {
      let removed = 0;
      try {
        document.querySelectorAll('meta[http-equiv]').forEach(node => {
          if (isCsp(node)) { node.remove(); removed += 1; }
        });
      } catch (_) { /* document may not be ready */ }
      return removed;
    }

    try {
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const node of Array.from(mutation.addedNodes || [])) {
            if (isCsp(node)) { try { node.remove(); } catch (_) { /* ignore */ } continue; }
            if (node && node.nodeType === 1 && typeof node.querySelectorAll === 'function') {
              try { node.querySelectorAll('meta[http-equiv]').forEach(el => { if (isCsp(el)) el.remove(); }); } catch (_) { /* ignore */ }
            }
          }
        }
      });
      observer.observe(document, { childList: true, subtree: true });
      addDisposer(() => { try { observer.disconnect(); } catch (_) { /* ignore */ } return true; });
    } catch (error) {
      pushLog('csp.observer', error);
    }
    const onReady = () => { const removed = purge(); if (removed > 0) pushLog('csp', '移除 ' + removed + ' 个 CSP meta'); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady, { once: true });
    else native.setTimeout(onReady, 0);
    G.addEventListener('load', onReady, { once: true });
    purge();
    pushLog('csp', 'CSP 注入守卫已启用');
  }

  /* =====================================================================
   * Console mirror + page-context eval
   * ===================================================================== */

  function initConsole() {
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    for (const name of methods) {
      const raw = console[name];
      if (typeof raw !== 'function') continue;
      const original = raw.bind(console);
      let wrapped;
      try {
        wrapped = function (...args) {
          pushLog('console.' + name, ...args);
          try { original(...args); } catch (_) { /* ignore */ }
        };
        try { Object.defineProperty(wrapped, 'name', { value: name, configurable: true }); } catch (_) { /* ignore */ }
        try { Object.defineProperty(wrapped, 'toString', { value: () => 'function () { [native code] }', configurable: true }); } catch (_) { /* ignore */ }
      } catch (_) {
        wrapped = function (...args) {
          pushLog('console.' + name, ...args);
          try { original(...args); } catch (__) { /* ignore */ }
        };
      }
      try { hookMethod(console, name, () => wrapped); }
      catch (error) { pushLog('console.hook', name, error); }
    }

    forge.console = {
      log: (...args) => pushLog('manual', ...args),
      eval(code, label) {
        const source = String(code == null ? '' : code);
        const tag = label || 'eval';
        try {
          const result = (0, eval)(source);
          if (result && typeof result.then === 'function') {
            result.then(value => pushLog(tag, value), error => pushLog(tag + '.error', error));
            return result;
          }
          pushLog(tag, result);
          return result;
        } catch (error) {
          pushLog(tag + '.error', error);
          throw error;
        }
      },
    };

    forge.ui.add('Console / Eval', (section, h) => {
      h.note(section, '页面日志会镜像到下方；此处代码在页面上下文执行，结果会写入日志。');
      const row = h.row();
      const input = h.input(row, { placeholder: '__ARENA_FORGE__.vm.instance?.runtime?.targets?.length' });
      input.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const run = () => {
        try { forge.console.eval(input.value); } catch (_) { /* already logged */ }
      };
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); run(); }
      });
      h.button(row, '执行', run, { primary: true });
      const row2 = h.row();
      h.button(row2, '清空日志', () => { state.logs.length = 0; renderLog(); });
      h.button(row2, '复制日志', () => {
        forge.copyText(state.logs.map(entry => '[' + entry.tag + '] ' + entry.text).join('\n')).then(ok => toast(ok ? '日志已复制' : '复制失败', ok ? '' : 'error'));
      });
    });
  }

  /* =====================================================================
   * Time scaling
   * ===================================================================== */

  function initTime() {
    const clock = {
      scale: 1,
      baseDate: native.dateNow(),
      basePerf: native.perfNow(),
      virtDate: native.dateNow(),
      virtPerf: native.perfNow(),
    };
    function commit() {
      const realDate = native.dateNow();
      const realPerf = native.perfNow();
      clock.virtDate += (realDate - clock.baseDate) * clock.scale;
      clock.virtPerf += (realPerf - clock.basePerf) * clock.scale;
      clock.baseDate = realDate;
      clock.basePerf = realPerf;
    }
    const virtualDate = () => clock.virtDate + (native.dateNow() - clock.baseDate) * clock.scale;
    const virtualPerf = () => clock.virtPerf + (native.perfNow() - clock.basePerf) * clock.scale;

    addDisposer(patchValue(Date, 'now', virtualDate));
    addDisposer(patchValue(perf, 'now', virtualPerf));
    if (native.raf) {
      const rafWrapped = function (callback) {
        if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame callback must be a function');
        return native.raf(function (timestamp) {
          const virtual = clock.virtPerf + (timestamp - clock.basePerf) * clock.scale;
          return callback(virtual);
        });
      };
      addDisposer(patchValue(G, 'requestAnimationFrame', rafWrapped));
    }

    forge.time = {
      get scale() { return clock.scale; },
      setScale(value) {
        const next = Number(value);
        if (!Number.isFinite(next) || next < 0 || next > 50) throw new RangeError('时间倍率范围是 0 到 50');
        commit();
        clock.scale = next;
        pushLog('time', 'scale=' + next);
        emit('time', next);
        updateStatus();
        return next;
      },
      now: virtualDate,
      perfNow: virtualPerf,
      realNow: native.dateNow,
      realPerfNow: native.perfNow,
    };

    forge.ui.add('时间缩放', (section, h) => {
      h.note(section, '改写 Date.now / performance.now / rAF 时间戳；0 表示冻结，建议 0.25–5。只影响页面本地时钟。');
      const presets = h.row();
      for (const speed of [0.25, 0.5, 1, 2, 5]) {
        h.button(presets, '×' + speed, () => forge.time.setScale(speed), { primary: speed === 1 });
      }
      const custom = h.row();
      const input = h.input(custom, { type: 'number', value: 3, min: 0, max: 50, step: 0.25 });
      input.style.maxWidth = '92px';
      h.button(custom, '应用倍率', () => {
        try { forge.time.setScale(Number(input.value)); } catch (error) { pushLog('time.error', error); }
      }, { primary: true });
      h.button(custom, '冻结', () => forge.time.setScale(0), { danger: true });
    });
  }

  /* =====================================================================
   * Network instrumentation (fetch / XHR / WebSocket)
   * ===================================================================== */

  function initNet() {
    const net = { entries: [], sockets: [], lastWSIn: null, lastWSOut: null };
    const record = entry => {
      const item = Object.assign({ time: native.dateNow(), seq: ++state.seq }, entry);
      net.entries.push(item);
      if (net.entries.length > 180) net.entries.shift();
      emit('net', item);
    };
    const bodyText = value => short(value, 1200);
    const urlOf = input => {
      try {
        if (typeof input === 'string') return input;
        if (input && typeof input.url === 'string') return input.url;
        return String(input);
      } catch (_) { return ''; }
    };

    if (typeof G.fetch === 'function') {
      try {
        hookMethod(G, 'fetch', original => function (input, init) {
          const url = urlOf(input);
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          record({ channel: 'fetch', dir: 'out', url, method, body: init && init.body !== undefined ? bodyText(init.body) : '' });
          const promise = original.apply(this, arguments);
          if (promise && typeof promise.then === 'function') {
            promise.then(response => {
              const status = response && response.status;
              record({ channel: 'fetch', dir: 'in', url, status });
              try {
                const type = response && response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') || '' : '';
                if (response && typeof response.clone === 'function' && /json|text|javascript|xml/i.test(type)) {
                  response.clone().text().then(text => record({ channel: 'fetch', dir: 'body', url, body: bodyText(text) })).catch(() => {});
                }
              } catch (_) { /* body peek is best effort */ }
            }, error => record({ channel: 'fetch', dir: 'error', url, error: short(error, 240) }));
          }
          return promise;
        });
      } catch (error) { pushLog('net.fetch.hook', error); }
    }

    if (typeof XMLHttpRequest !== 'undefined') {
      try {
        hookMethod(XMLHttpRequest.prototype, 'open', original => function (method, url) {
          this.__arenaTransport = { method: String(method || 'GET').toUpperCase(), url: String(url) };
          return original.apply(this, arguments);
        });
        hookMethod(XMLHttpRequest.prototype, 'send', original => function (body) {
          const meta = this.__arenaTransport || { method: 'GET', url: '' };
          record({ channel: 'xhr', dir: 'out', method: meta.method, url: meta.url, body: body === undefined ? '' : bodyText(body) });
          if (!this.__arenaLoadHooked) {
            this.__arenaLoadHooked = true;
            this.addEventListener('loadend', () => {
              let responseBody;
              try {
                responseBody = this.responseType === '' || this.responseType === 'text'
                  ? bodyText(this.responseText)
                  : '[responseType ' + this.responseType + ']';
              } catch (error) { responseBody = '[unreadable: ' + short(error, 80) + ']'; }
              record({ channel: 'xhr', dir: 'in', method: meta.method, url: meta.url, status: this.status, body: responseBody });
            });
          }
          return original.apply(this, arguments);
        });
      } catch (error) { pushLog('net.xhr.hook', error); }
    }

    if (native.WebSocket) {
      const OriginalWebSocket = native.WebSocket;
      try {
        function hookSocket(socket, wsUrl) {
          net.sockets.push(socket);
          record({ channel: 'ws', dir: 'system', url: wsUrl, event: 'connect' });
          const cleanup = () => {
            const index = net.sockets.indexOf(socket);
            if (index >= 0) net.sockets.splice(index, 1);
          };
          socket.addEventListener('open', () => record({ channel: 'ws', dir: 'system', url: wsUrl, event: 'open' }));
          socket.addEventListener('close', event => {
            cleanup();
            record({ channel: 'ws', dir: 'system', url: wsUrl, event: 'close', code: event && event.code, reason: event && event.reason });
          });
          socket.addEventListener('error', () => record({ channel: 'ws', dir: 'error', url: wsUrl, event: 'error' }));
          socket.addEventListener('message', event => {
            let data = event && event.data;
            if (data && typeof data === 'object') {
              if (typeof data.size === 'number') data = '[Blob ' + data.size + ' bytes]';
              else if (typeof data.byteLength === 'number') data = '[Binary ' + data.byteLength + ' bytes]';
              else data = bodyText(data);
            }
            net.lastWSIn = { url: wsUrl, data: String(data == null ? '' : data) };
            record({ channel: 'ws', dir: 'in', url: wsUrl, data: bodyText(data) });
          });
          try {
            hookMethod(socket, 'send', original => function (data) {
              net.lastWSOut = { url: wsUrl, data: String(data == null ? '' : data) };
              record({ channel: 'ws', dir: 'out', url: wsUrl, data: bodyText(data) });
              return original.call(this, data);
            });
          } catch (error) { pushLog('net.ws.send.hook', error); }
          return socket;
        }
        class ArenaWebSocket extends OriginalWebSocket {
          constructor(url, protocols) {
            if (protocols === undefined) super(url);
            else super(url, protocols);
            hookSocket(this, String(url));
          }
        }
        addDisposer(patchValue(G, 'WebSocket', ArenaWebSocket));
      } catch (error) { pushLog('net.ws.hook', error); }
    }

    function formatEntry(entry) {
      const time = new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false });
      const channel = entry.channel + ' ' + entry.dir;
      if (entry.channel === 'ws') {
        return '[' + time + '] ' + channel + ' ' + (entry.event || '') + (entry.data ? ' ' + short(entry.data, 180) : '') + (entry.url ? ' · ' + short(entry.url, 80) : '');
      }
      return '[' + time + '] ' + channel + ' ' + (entry.method || '') + ' ' + short(entry.url || '', 100) +
        (entry.status !== undefined ? ' → ' + entry.status : '') + (entry.body ? ' · ' + short(entry.body, 180) : '') +
        (entry.error ? ' · ' + short(entry.error, 120) : '');
    }

    forge.net = {
      entries: net.entries,
      sockets: net.sockets,
      get lastWSIn() { return net.lastWSIn; },
      get lastWSOut() { return net.lastWSOut; },
      last(count) { return net.entries.slice(-Math.max(1, Math.min(180, Number(count) || 20))); },
      clear() { net.entries.length = 0; emit('net', null); },
      sendWS(data, index) { return forge.net.sendSocket(data, index); },
      sendSocket(data, index) {
        const at = Number.isInteger(index) ? index : 0;
        const socket = net.sockets[at];
        if (!socket || socket.readyState !== 1) throw new Error('没有处于 OPEN 状态的 WebSocket（索引 ' + at + '）');
        socket.send(String(data));
        return true;
      },
      formatEntry,
    };

    forge.ui.add('网络抓包 / WS 注入', (section, h) => {
      h.note(section, '记录 fetch / XHR / WebSocket 流量，可向第一个 OPEN 的 WebSocket 发送任意文本。发送前请确认该连接与游戏协议匹配。');
      const pre = h.pre(section, '暂无流量');
      const render = () => {
        const items = net.entries.slice(-8);
        pre.textContent = items.length === 0 ? '暂无流量' : items.map(formatEntry).join('\n');
      };
      render();
      on('net', render);
      const row = h.row();
      const input = h.input(row, { placeholder: 'WebSocket 文本消息' });
      h.button(row, '发送 WS', () => {
        try {
          forge.net.sendSocket(input.value, 0);
          pushLog('net.ws', '已发送 ' + String(input.value).length + ' 字符');
        } catch (error) { pushLog('net.ws.error', error); }
      }, { primary: true });
      const row2 = h.row();
      h.button(row2, '刷新', render);
      h.button(row2, '填入最后入站', () => { if (net.lastWSIn) input.value = net.lastWSIn.data; });
      h.button(row2, '填最后出站', () => { if (net.lastWSOut) input.value = net.lastWSOut.data; });
      h.button(row2, '清空', () => { forge.net.clear(); render(); }, { danger: true });
    });
  }

  /* =====================================================================
   * Input automation
   * ===================================================================== */

  function initInput() {
    const inputState = {
      x: Math.floor((G.innerWidth || 0) / 2),
      y: Math.floor((G.innerHeight || 0) / 2),
      timer: null,
    };
    G.addEventListener('mousemove', event => {
      if (Number.isFinite(event.clientX)) inputState.x = event.clientX;
      if (Number.isFinite(event.clientY)) inputState.y = event.clientY;
    }, { passive: true, capture: true });

    function isOwnElement(element) {
      if (!element) return false;
      try {
        if (element === uiState.host) return true;
        if (uiState.shadow && element.getRootNode && element.getRootNode() === uiState.shadow) return true;
        if (element.closest && element.closest('#arena-forge-host')) return true;
      } catch (_) { /* ignore */ }
      return false;
    }

    function fire(element, type, x, y) {
      try {
        const pointer = type.indexOf('pointer') === 0;
        const Ctor = pointer && typeof G.PointerEvent === 'function' ? G.PointerEvent : G.MouseEvent;
        if (typeof Ctor !== 'function') return;
        const init = {
          bubbles: true, cancelable: true, composed: true, view: G, button: 0,
          buttons: type === 'pointerdown' || type === 'mousedown' ? 1 : 0,
          clientX: x, clientY: y, screenX: x, screenY: y,
        };
        if (pointer) { init.pointerId = 1; init.pointerType = 'mouse'; init.isPrimary = true; }
        element.dispatchEvent(new Ctor(type, init));
      } catch (_) { /* synthetic events are best effort */ }
    }

    function click(x, y, target) {
      const px = Number.isFinite(Number(x)) ? Number(x) : inputState.x;
      const py = Number.isFinite(Number(y)) ? Number(y) : inputState.y;
      let element = target || null;
      if (!element) {
        try { element = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(px, py) : null; } catch (_) { element = null; }
      }
      if (!element) element = document.body || document.documentElement;
      if (!element || isOwnElement(element)) return false;
      fire(element, 'pointerdown', px, py);
      fire(element, 'mousedown', px, py);
      fire(element, 'pointerup', px, py);
      fire(element, 'mouseup', px, py);
      fire(element, 'click', px, py);
      return true;
    }

    function stopAuto() {
      if (inputState.timer !== null) {
        native.clearInterval(inputState.timer);
        inputState.timer = null;
        emit('input.auto', false);
      }
    }
    function autoClick(options) {
      const opts = options || {};
      const interval = clamp(Math.trunc(Number(opts.interval) || 100), 10, 10 * 60 * 1000);
      stopAuto();
      inputState.timer = native.setInterval(() => {
        click(opts.x, opts.y, opts.target || null);
      }, interval);
      emit('input.auto', true);
      return { interval, stop: stopAuto };
    }

    forge.input = {
      click,
      autoClick,
      stop: stopAuto,
      get running() { return inputState.timer !== null; },
      get pointer() { return { x: inputState.x, y: inputState.y }; },
    };

    forge.ui.add('输入 / 连点器', (section, h) => {
      h.note(section, '发送合成鼠标事件（isTrusted=false）。默认点击当前指针位置，移动鼠标即可改变目标；点击面板自身会被跳过。');
      const row = h.row();
      const interval = h.input(row, { type: 'number', value: 120, min: 10, step: 10 });
      interval.style.maxWidth = '88px';
      interval.title = '点击间隔（毫秒）';
      h.button(row, '启动连点', () => {
        const result = forge.input.autoClick({ interval: Number(interval.value) || 120 });
        pushLog('input', '连点开始 · ' + result.interval + 'ms');
        toast('连点已启动');
      }, { primary: true });
      h.button(row, '停止', () => { stopAuto(); pushLog('input', '连点已停止'); toast('连点已停止'); }, { danger: true });
      h.button(row, '点一次', () => {
        const ok = click();
        pushLog('input', ok ? '点击 ' + inputState.x + ',' + inputState.y : '点击被跳过（指针位于面板上）');
      });
    });
  }

  /* =====================================================================
   * Runtime state discovery
   * ===================================================================== */

  function initDiscovery() {
    const KEY_RE = /(?:^|_)(hp|health|life|lives|score|coin|coins|money|gold|ammo|bullet|bullets|mana|energy|speed|damage|attack|defen[cs]e|level|exp|xp|kill|kills|win|wins|player|players|hero|enemy|enemies|boss|fuel|armor|shield|invincible|god|power|range|firerate|reload)(?:$|_)/i;
    const SKIP = new Set(['window', 'self', 'top', 'parent', 'frames', 'document', 'location', 'history', 'navigator', 'screen', 'performance', 'crypto', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'console', 'external', 'chrome', 'opener', 'closed', 'length', 'name', 'status', 'origin', 'event', 'onmessage', 'onerror']);
    const discovery = { last: null };

    function safeGet(target, key) {
      try {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        if (!descriptor) return { skip: true };
        if (descriptor.get && !('value' in descriptor)) return { skip: true };
        return { value: descriptor.value };
      } catch (_) { return { skip: true }; }
    }

    function scan(options) {
      const opts = options || {};
      const maxDepth = clamp(Math.trunc(Number(opts.maxDepth) || 3), 1, 5);
      const maxNodes = clamp(Math.trunc(Number(opts.maxNodes) || 1200), 50, 4000);
      const queue = [{ obj: G, path: 'window', depth: 0 }];
      const seen = new WeakSet();
      const found = [];
      let visited = 0;
      while (queue.length > 0 && visited < maxNodes) {
        const item = queue.shift();
        const obj = item.obj;
        if (!obj || (typeof obj !== 'object' && typeof obj !== 'function') || seen.has(obj)) continue;
        if (obj.nodeType !== undefined && typeof obj.nodeType === 'number') continue;
        try { if (obj === G || obj === document) { /* root is allowed; other globals are skipped below */ } } catch (_) { /* ignore */ }
        seen.add(obj);
        visited += 1;
        let names;
        try {
          names = Array.isArray(obj)
            ? Array.from({ length: Math.min(obj.length, 16) }, (_, index) => String(index))
            : Object.getOwnPropertyNames(obj).slice(0, 110);
        } catch (_) { continue; }
        for (const key of names) {
          if (item.depth === 0 && SKIP.has(key)) continue;
          if (key === '__proto__' || key === 'prototype' || key === 'constructor' || key === 'caller' || key === 'callee' || key === 'arguments') continue;
          const bucket = safeGet(obj, key);
          if (bucket.skip) continue;
          const value = bucket.value;
          const path = item.path + (Array.isArray(obj) ? '[' + key + ']' : (item.depth === 0 ? '.' + key : '.' + key));
          const type = typeof value;
          if (type === 'number' || type === 'boolean' || type === 'string') {
            if (KEY_RE.test(key)) {
              found.push({ path, key, value: type === 'string' ? short(value, 180) : value, score: 1 });
              if (found.length > 300) break;
            }
            continue;
          }
          if (value && type === 'object' && item.depth < maxDepth) {
            if (value === G || value === document || value.nodeType !== undefined || value.window === value || value === perf) continue;
            if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) continue;
            queue.push({ obj: value, path, depth: item.depth + 1 });
          }
        }
        if (found.length > 300) break;
      }
      found.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
      discovery.last = found.slice(0, 100);
      emit('discovery', discovery.last);
      return discovery.last;
    }

    forge.discovery = {
      scan,
      get last() { return discovery.last; },
      set(path, value) {
        let clean = String(path || '').trim();
        if (clean.indexOf('window.') === 0) clean = clean.slice(7);
        else if (clean === 'window') throw new Error('不能替换 window 本身');
        return setPath(clean, value, G);
      },
    };

    forge.ui.add('状态扫描 / 内存路径', (section, h) => {
      h.note(section, '浅层扫描 window 上名称像血量/金币/伤害/速度的字段，给出可直接 set 的路径。扫描不会调用 getter。');
      const pre = h.pre(section, '尚未扫描');
      const scanRow = h.row();
      section.appendChild(scanRow);
      h.button(scanRow, '扫描候选状态', () => {
        try {
          const rows = scan();
          pre.textContent = rows.length === 0
            ? '未发现候选字段；尝试增加游戏深度或使用 VM/MMO 模块。'
            : rows.slice(0, 14).map(row => row.path + ' = ' + short(row.value, 100)).join('\n') + '\n共 ' + rows.length + ' 条（完整数组在 __ARENA_FORGE__.discovery.last）';
          pushLog('discovery', '找到 ' + rows.length + ' 个候选字段');
        } catch (error) { pushLog('discovery.error', error); }
      }, { primary: true });
      const row = h.row();
      const path = h.input(row, { placeholder: 'window.game.player.hp' });
      const value = h.input(row, { placeholder: '999999' });
      h.button(row, '写入', () => {
        try {
          const raw = value.value;
          const parsed = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw;
          forge.discovery.set(path.value, parsed);
          pushLog('discovery.set', path.value + ' = ' + parsed);
        } catch (error) { pushLog('discovery.set.error', error); }
      }, { primary: true });
    });
  }

  /* =====================================================================
   * Scratch / CCW VM bridge
   * ===================================================================== */

  const vmState = {
    vm: null,
    source: null,
    resolve: null,
    promise: null,
    extensions: new Map(),
    mmo: null,
    mmoName: null,
    scanTimer: null,
    extTimer: null,
  };
  vmState.promise = new Promise(resolve => { vmState.resolve = resolve; });

  function isVM(value) {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
    try {
      if (Object.prototype.hasOwnProperty.call(value, 'editingTarget') && Object.prototype.hasOwnProperty.call(value, 'runtime')) return true;
      if (value.runtime && Array.isArray(value.runtime.targets) && value.extensionManager) return true;
      if (value.runtime && Array.isArray(value.runtime.targets) && typeof value.runtime.getTargetById === 'function') return true;
    } catch (_) { /* ignore */ }
    return false;
  }

  function findInFiber(start) {
    const queue = [start];
    const seen = new Set();
    let visited = 0;
    while (queue.length > 0 && visited < 3500) {
      const node = queue.shift();
      if (!node || seen.has(node)) continue;
      seen.add(node);
      visited += 1;
      try {
        const props = node.memoizedProps;
        if (props) {
          if (isVM(props.vm)) return props.vm;
          if (props.scratchGui && isVM(props.scratchGui.vm)) return props.scratchGui.vm;
          if (isVM(props.runtimeOwner)) return props.runtimeOwner;
        }
        const stateNode = node.stateNode;
        if (isVM(stateNode)) return stateNode;
        if (stateNode && stateNode.state && stateNode.state.scratchGui && isVM(stateNode.state.scratchGui.vm)) return stateNode.state.scratchGui.vm;
        if (stateNode && isVM(stateNode.vm)) return stateNode.vm;
        let hook = node.memoizedState;
        let depth = 0;
        while (hook && depth < 30) {
          try {
            if (hook.state && hook.state.scratchGui && isVM(hook.state.scratchGui.vm)) return hook.state.scratchGui.vm;
            const candidate = hook.memoizedState;
            if (isVM(candidate)) return candidate;
            if (candidate && candidate.current && isVM(candidate.current)) return candidate.current;
          } catch (_) { /* ignore this hook */ }
          hook = hook.next;
          depth += 1;
        }
      } catch (_) { /* hostile fiber */ }
      if (node.child) queue.push(node.child);
      if (node.sibling) queue.push(node.sibling);
    }
    return null;
  }

  function findVM() {
    if (vmState.vm) return vmState.vm;
    const direct = [];
    try { direct.push(G.vm, G.scratchVm, G.__vm, G.__CCW_VM__); } catch (_) { /* ignore */ }
    try { if (G.eureka) direct.push(G.eureka.vm, G.eureka.scratchVm); } catch (_) { /* ignore */ }
    try { if (G.Scratch) { direct.push(G.Scratch.vm); if (G.Scratch.runtime && G.Scratch.runtime.extensionManager) direct.push(G.Scratch.runtime.extensionManager.vm); } } catch (_) { /* ignore */ }
    for (const candidate of direct) if (isVM(candidate)) return candidate;
    try {
      const keys = Object.keys(G).slice(0, 1400);
      for (const key of keys) {
        if (key === KEY || key === 'window' || key === 'self' || key === 'top' || key === 'parent') continue;
        let value;
        try { value = G[key]; } catch (_) { continue; }
        if (isVM(value)) return value;
      }
    } catch (_) { /* ignore */ }

    const fiberRoots = [];
    const addFiberRoots = element => {
      if (!element) return;
      try {
        for (const key of Object.keys(element)) {
          if (key.indexOf('__reactContainer') === 0 || key.indexOf('__reactFiber') === 0 || key.indexOf('__reactInternalInstance') === 0) fiberRoots.push(element[key]);
        }
      } catch (_) { /* ignore */ }
    };
    try { addFiberRoots(G.root); } catch (_) { /* ignore */ }
    try { addFiberRoots(document.getElementById('root')); } catch (_) { /* ignore */ }
    try { addFiberRoots(document.getElementById('app')); } catch (_) { /* ignore */ }
    try { document.querySelectorAll('canvas, [class*="stage"], [class*="player"]').forEach(addFiberRoots); } catch (_) { /* ignore */ }
    try {
      const hook = G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
      if (hook && typeof hook.getFiberRoots === 'function') {
        const roots = hook.getFiberRoots(1);
        if (roots && typeof roots.forEach === 'function') roots.forEach(root => { if (root && root.current) fiberRoots.push(root.current); });
      }
    } catch (_) { /* ignore */ }
    for (const root of fiberRoots) {
      const found = findInFiber(root);
      if (found) return found;
    }
    return null;
  }

  function ingestCompilerArgs(args) {
    let name = null;
    let ext = null;
    for (const arg of args) {
      if (typeof arg === 'string' && !name) name = arg;
      else if (arg && (typeof arg === 'object' || typeof arg === 'function') && !ext) ext = arg;
    }
    if (ext && !name) {
      try {
        const info = typeof ext.getInfo === 'function' ? ext.getInfo() : null;
        name = (info && (info.id || info.name)) || ext.id || ext.extensionId || null;
      } catch (_) { /* ignore */ }
    }
    return { name: name || 'extension', ext };
  }

  function registerExtension(name, ext) {
    if (!ext || (typeof ext !== 'object' && typeof ext !== 'function')) return;
    for (const existing of vmState.extensions.values()) if (existing === ext) return;
    let id = String(name || 'extension');
    if (vmState.extensions.has(id)) {
      let index = 2;
      while (vmState.extensions.has(id + '#' + index)) index += 1;
      id = id + '#' + index;
    }
    vmState.extensions.set(id, ext);
    let info = null;
    try { info = typeof ext.getInfo === 'function' ? ext.getInfo() : null; } catch (_) { /* ignore */ }
    const display = (info && (info.name || info.id)) || id;
    pushLog('vm.ext', display);
    const looksMMO = /mmo|gandi/i.test(id) || /mmo|gandi/i.test(String((info && info.id) || '')) ||
      typeof ext.broadcastMsg === 'function' || typeof ext.dispatchNewMessageWithParams === 'function' || typeof ext.joinRoom === 'function';
    if (looksMMO && !vmState.mmo) {
      vmState.mmo = ext;
      vmState.mmoName = id;
      if (has('mmo')) initMmoHooks(ext);
    }
    emit('extension', { name: id, ext, info });
  }

  function scanExtensions(vm) {
    if (!vm) return;
    const manager = vm.extensionManager;
    for (const property of ['_loadedExtensions', 'loadedExtensions', '_extensionInstances', 'extensionInstances', '_extensions', 'extensions']) {
      let registry;
      try { registry = manager && manager[property]; } catch (_) { continue; }
      if (!registry || typeof registry !== 'object') continue;
      try {
        if (typeof registry.forEach === 'function') {
          registry.forEach((value, key) => {
            const ext = value && value.instance ? value.instance : value;
            registerExtension(key || (ext && ext.id) || 'extension', ext);
          });
        } else {
          for (const key of Object.keys(registry)) {
            const value = registry[key];
            registerExtension(key, value && value.instance ? value.instance : value);
          }
        }
      } catch (_) { /* ignore this registry */ }
    }
    try {
      for (const key of Object.keys(vm.runtime || {})) {
        if (key.indexOf('ext_') === 0) registerExtension(key.slice(4), vm.runtime[key]);
      }
    } catch (_) { /* ignore */ }
  }

  function hookCompiler(holder) {
    if (!holder) return;
    try {
      const original = holder.compilerRegisterExtension;
      if (typeof original !== 'function' || original.__arenaForgeCompiler) return;
      const wrapped = function (...args) {
        try {
          const pair = ingestCompilerArgs(args);
          if (pair.ext) registerExtension(pair.name, pair.ext);
        } catch (_) { /* never block registration */ }
        return original.apply(this, args);
      };
      try { Object.defineProperty(wrapped, '__arenaForgeCompiler', { value: true }); } catch (_) { /* ignore */ }
      const restore = patchValue(holder, 'compilerRegisterExtension', wrapped);
      if (holder.compilerRegisterExtension === wrapped) addDisposer(restore);
    } catch (_) { /* ignore */ }
  }

  function hookRuntimeExtensions(vm) {
    const runtime = vm.runtime;
    if (!runtime) return;
    hookCompiler(runtime);
    try { hookCompiler(Object.getPrototypeOf(runtime)); } catch (_) { /* ignore */ }
    try { hookCompiler(vm.constructor && vm.constructor.prototype); } catch (_) { /* ignore */ }
  }

  function captureVM(vm, source) {
    if (vmState.vm || !isVM(vm)) return vmState.vm;
    vmState.vm = vm;
    vmState.source = source || 'unknown';
    if (vmState.scanTimer !== null) { native.clearInterval(vmState.scanTimer); vmState.scanTimer = null; }
    let targets = '?';
    try { targets = vm.runtime.targets.length; } catch (_) { /* ignore */ }
    pushLog('vm', '已捕获 VM（' + vmState.source + '）targets=' + targets);
    try { hookRuntimeExtensions(vm); } catch (error) { pushLog('vm.hookExtensions', error); }
    scanExtensions(vm);
    let tries = 0;
    vmState.extTimer = native.setInterval(() => {
      tries += 1;
      try { scanExtensions(vm); } catch (_) { /* ignore */ }
      if (tries >= 30) { native.clearInterval(vmState.extTimer); vmState.extTimer = null; }
    }, 700);
    if (has('mmo')) { try { initMmoHooks(vmState.mmo); } catch (error) { pushLog('mmo.hook', error); } }
    if (vmState.resolve) { const resolve = vmState.resolve; vmState.resolve = null; resolve(vm); }
    emit('vm', vm);
    updateStatus();
    return vm;
  }

  function getStage(vm) {
    if (!vm || !vm.runtime) return null;
    try { if (typeof vm.runtime.getTargetForStage === 'function') { const stage = vm.runtime.getTargetForStage(); if (stage) return stage; } } catch (_) { /* ignore */ }
    try { return (vm.runtime.targets || []).find(target => target && target.isStage) || null; } catch (_) { return null; }
  }

  function listVariables() {
    const vm = vmState.vm;
    if (!vm || !vm.runtime) return [];
    const rows = [];
    for (const target of vm.runtime.targets || []) {
      let variables = null;
      try { variables = target && target.variables; } catch (_) { variables = null; }
      let pairs = [];
      try {
        if (variables && typeof variables.entries === 'function' && typeof variables.get === 'function') pairs = Array.from(variables.entries());
        else if (variables && typeof variables === 'object') pairs = Object.entries(variables);
      } catch (_) { pairs = []; }
      for (const pair of pairs) {
        const id = pair[0];
        const variable = pair[1];
        if (!variable || typeof variable !== 'object') continue;
        let name = '';
        let type = '';
        let value;
        try { name = variable.name; type = variable.type; value = variable.value; } catch (_) { continue; }
        rows.push({
          target: (typeof target.getName === 'function' && target.getName()) || target.name || 'target',
          targetId: target.id,
          id: String(id),
          name: String(name || id),
          type: type === '' ? 'unknown' : String(type),
          value,
        });
      }
    }
    return rows;
  }

  function coerceVariableValue(current, value) {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if ((Array.isArray(current) || (current && typeof current === 'object')) && (trimmed.charAt(0) === '[' || trimmed.charAt(0) === '{')) {
      try { return JSON.parse(trimmed); } catch (_) { /* keep string */ }
    }
    if (typeof current === 'number' && trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed);
    if (typeof current === 'boolean') {
      if (trimmed === 'true') return true;
      if (trimmed === 'false') return false;
    }
    return value;
  }

  function setVariable(name, value, options) {
    const opts = options || {};
    const wanted = String(name == null ? '' : name);
    const targetFilter = opts.targetName ? String(opts.targetName) : '';
    let count = 0;
    for (const target of (vmState.vm && vmState.vm.runtime && vmState.vm.runtime.targets) || []) {
      let variables = null;
      try { variables = target.variables; } catch (_) { variables = null; }
      let pairs = [];
      try {
        if (variables && typeof variables.entries === 'function' && typeof variables.get === 'function') pairs = Array.from(variables.entries());
        else if (variables && typeof variables === 'object') pairs = Object.entries(variables);
      } catch (_) { pairs = []; }
      const targetName = (typeof target.getName === 'function' && target.getName()) || target.name || '';
      if (targetFilter && targetName !== targetFilter) continue;
      for (const pair of pairs) {
        const variable = pair[1];
        if (!variable || typeof variable !== 'object') continue;
        let variableName = '';
        try { variableName = String(variable.name || ''); } catch (_) { continue; }
        if (variableName !== wanted) continue;
        const next = coerceVariableValue(variable.value, value);
        variable.value = next;
        count += 1;
        if (!opts.all) return count;
      }
    }
    if (count === 0) throw new Error('没有找到变量：' + wanted + (targetFilter ? '（目标 ' + targetFilter + '）' : ''));
    return count;
  }

  function invokePrimitive(op, args, targetName) {
    const vm = vmState.vm;
    if (!vm || !vm.runtime) throw new Error('VM 尚未捕获');
    const primitives = vm.runtime._primitives;
    const fn = primitives && primitives[op];
    if (typeof fn !== 'function') throw new Error('未找到 Scratch 原语：' + op);
    let target = null;
    if (targetName) {
      target = (vm.runtime.targets || []).find(item => {
        try { return ((typeof item.getName === 'function' && item.getName()) || item.name) === targetName; } catch (_) { return false; }
      });
      if (!target) throw new Error('未找到目标：' + targetName);
    } else {
      target = getStage(vm);
    }
    if (!target) throw new Error('未找到舞台或目标');
    return Reflect.apply(fn, primitives, [args && typeof args === 'object' ? args : {}, { target, runtime: vm.runtime }]);
  }

  function initVM() {
    try {
      const originalBind = Function.prototype.bind;
      const bindTrap = function (...args) {
        if (!vmState.vm) {
          try { if (isVM(args[0])) captureVM(args[0], 'bind-trap'); } catch (_) { /* ignore */ }
        }
        return originalBind.apply(this, args);
      };
      addDisposer(patchValue(Function.prototype, 'bind', bindTrap));
    } catch (error) { pushLog('vm.bind.hook', error); }

    forge.vm = {
      get instance() { return vmState.vm; },
      get source() { return vmState.source; },
      get ready() { return vmState.promise; },
      capture() {
        const found = findVM();
        if (found) captureVM(found, 'manual-scan');
        return vmState.vm;
      },
      async wait(timeoutMs) {
        if (vmState.vm) return vmState.vm;
        const found = findVM();
        if (found) return captureVM(found, 'manual-scan');
        const limit = typeof timeoutMs === 'number' ? timeoutMs : 15000;
        if (limit <= 0) return vmState.vm;
        return Promise.race([
          vmState.promise,
          new Promise(resolve => native.setTimeout(() => resolve(vmState.vm), limit)),
        ]);
      },
      extensions() {
        const out = {};
        for (const entry of vmState.extensions.entries()) out[entry[0]] = entry[1];
        return out;
      },
      ext(name) { return vmState.extensions.get(String(name)) || null; },
      stage() { return getStage(vmState.vm); },
      variables() { return listVariables(); },
      setVariable,
      invoke: invokePrimitive,
    };

    const initial = findVM();
    if (initial) captureVM(initial, 'initial-scan');
    let attempts = 0;
    vmState.scanTimer = native.setInterval(() => {
      if (vmState.vm) { native.clearInterval(vmState.scanTimer); vmState.scanTimer = null; return; }
      attempts += 1;
      const found = findVM();
      if (found) { captureVM(found, 'window-scan'); native.clearInterval(vmState.scanTimer); vmState.scanTimer = null; return; }
      if (attempts >= 120) {
        native.clearInterval(vmState.scanTimer);
        vmState.scanTimer = null;
        pushLog('vm', '自动捕获超时；可调用 __ARENA_FORGE__.vm.capture() 重试');
      }
    }, 400);

    forge.ui.add('Scratch / CCW VM', (section, h) => {
      h.note(section, '捕获页面里的 Scratch VM，读取/写入变量并调用 runtime._primitives。变量名与目标名以当前作品为准。');
      const pre = h.pre(section, '等待 VM 捕获…');
      const refresh = () => {
        const vm = vmState.vm;
        if (!vm) { pre.textContent = '等待 VM 捕获…（也可点击“重新捕获”）'; updateStatus(); return; }
        const rows = listVariables();
        pre.textContent = rows.length === 0
          ? '已捕获 VM，但没有发现变量。'
          : rows.slice(0, 9).map(row => row.target + ' :: ' + row.name + ' = ' + short(row.value, 100)).join('\n') + (rows.length > 9 ? '\n…共 ' + rows.length + ' 项' : '');
        updateStatus();
      };
      refresh();
      on('vm', refresh);
      on('extension', refresh);
      const captureRow = h.row();
      section.appendChild(captureRow);
      h.button(captureRow, '重新捕获', () => {
        const found = findVM();
        if (found) captureVM(found, 'manual-ui');
        else pushLog('vm', '未找到 VM');
        refresh();
      }, { primary: true });

      const row1 = h.row();
      const target = h.input(row1, { placeholder: '角色名（留空=全部）' });
      target.style.maxWidth = '116px';
      const variableName = h.input(row1, { placeholder: '变量名' });
      const row1b = h.row();
      const variableValue = h.input(row1b, { placeholder: '新值' });
      h.button(row1b, '写变量', () => {
        try {
          const count = setVariable(variableName.value, variableValue.value, { targetName: target.value.trim() || undefined, all: true });
          pushLog('vm.set', '已写入 ' + count + ' 个变量');
          refresh();
        } catch (error) { pushLog('vm.set.error', error); }
      }, { primary: true });

      const row2 = h.row();
      const op = h.input(row2, { placeholder: '原语名，如 CCWMMO_broadcastMsg' });
      const row2b = h.row();
      const args = h.input(row2b, { placeholder: 'JSON 参数，如 {"TYPE":"chat","CONTENT":"hi"}' });
      h.button(row2b, '调用', () => {
        try {
          let parsed = {};
          if (args.value.trim() !== '') parsed = JSON.parse(args.value);
          const result = invokePrimitive(op.value.trim(), parsed, target.value.trim() || undefined);
          pushLog('vm.invoke', op.value.trim(), result);
        } catch (error) { pushLog('vm.invoke.error', error); }
      });
    });
  }

  /* =====================================================================
   * CCW MMO bridge
   * ===================================================================== */

  const mmoState = { ext: null, name: null, rules: [], messages: [], seq: 0, wrapped: new WeakSet() };

  function findMMO() {
    if (mmoState.ext) return mmoState.ext;
    if (vmState.mmo) return vmState.mmo;
    for (const entry of vmState.extensions.entries()) {
      const ext = entry[1];
      if (ext && (typeof ext.broadcastMsg === 'function' || typeof ext.dispatchNewMessageWithParams === 'function' || typeof ext.getClientList === 'function')) {
        vmState.mmo = ext;
        vmState.mmoName = entry[0];
        return ext;
      }
    }
    return null;
  }

  function recordMMO(message) {
    const item = Object.assign({ seq: ++mmoState.seq, time: native.dateNow() }, message);
    mmoState.messages.push(item);
    if (mmoState.messages.length > 300) mmoState.messages.shift();
    emit('mmo', item);
    return item;
  }

  function matchRule(message) {
    for (const rule of mmoState.rules) {
      if (!rule.enabled) continue;
      if (rule.type && message.type !== rule.type) continue;
      if (rule.contentPattern) {
        let re;
        try { re = new RegExp(rule.contentPattern); } catch (_) { continue; }
        if (!re.test(String(message.content == null ? '' : message.content))) continue;
      }
      return rule;
    }
    return null;
  }

  function initMmoHooks(ext) {
    if (!ext || (typeof ext !== 'object' && typeof ext !== 'function') || mmoState.wrapped.has(ext)) return;
    mmoState.wrapped.add(ext);
    mmoState.ext = ext;
    if (vmState.mmoName) mmoState.name = vmState.mmoName;
    pushLog('mmo', '开始挂钩 MMO 扩展');
    try {
      if (typeof ext.dispatchNewMessageWithParams === 'function') {
        hookMethod(ext, 'dispatchNewMessageWithParams', original => function (session, util) {
          let hp = null;
          try { hp = util && util.thread && util.thread.hatParam; } catch (_) { hp = null; }
          if (hp) {
            const message = {
              dir: 'in',
              type: String(hp.type || ''),
              content: hp.content,
              sender: hp.sender,
              senderUID: hp.senderUID,
              name: String(hp.name || ''),
              action: 'pass',
            };
            const rule = matchRule(message);
            if (rule) {
              message.rule = { type: rule.type, contentPattern: rule.contentPattern, action: rule.action };
              if (rule.action === 'drop') {
                message.action = 'drop';
                recordMMO(message);
                return false;
              }
              message.action = 'replace';
              message.modified = rule.replacement;
              hp.content = rule.replacement;
            }
            recordMMO(message);
          }
          return original.apply(this, arguments);
        });
      }
    } catch (error) { pushLog('mmo.incoming.hook', error); }
    for (const method of ['broadcastMsg', 'sendMsg', 'broadcast', 'sendBroadcast']) {
      try {
        if (typeof ext[method] !== 'function') continue;
        hookMethod(ext, method, original => function (...args) {
          recordMMO({
            dir: 'out',
            method,
            args: args.map(value => short(value, 1200)),
            action: 'sent',
          });
          return original.apply(this, args);
        });
      } catch (error) { pushLog('mmo.outgoing.hook', method, error); }
    }
    emit('extension', { name: mmoState.name || 'mmo', ext, info: null });
    updateStatus();
  }

  function initMMO() {
    function room() {
      const ext = findMMO();
      if (!ext) return null;
      try { if (ext.currentRoom) return ext.currentRoom; } catch (_) { /* ignore */ }
      for (const method of ['getRoomInfo', 'getCurrentRoom', 'getMyInfo']) {
        try {
          if (typeof ext[method] === 'function') {
            const value = ext[method]();
            if (value && typeof value === 'object') return value;
          }
        } catch (_) { /* ignore */ }
      }
      return null;
    }

    function players() {
      const ext = findMMO();
      const current = room();
      try {
        if (current) {
          if (Array.isArray(current.players)) return current.players;
          if (current.players && typeof current.players === 'object') {
            return Object.keys(current.players).map(uid => {
              const value = current.players[uid];
              return value && typeof value === 'object' ? Object.assign({ uid }, value) : { uid, name: String(value) };
            });
          }
          if (typeof current.getPlayers === 'function') {
            const list = current.getPlayers();
            if (Array.isArray(list)) return list;
          }
        }
      } catch (_) { /* ignore */ }
      try {
        if (ext && typeof ext.getClientList === 'function') {
          let list = ext.getClientList({ FORMAT: 'JSON' });
          if (typeof list === 'string') list = JSON.parse(list);
          if (Array.isArray(list)) return list;
          if (list && typeof list === 'object') return Object.keys(list).map(uid => {
            const value = list[uid];
            return value && typeof value === 'object' ? Object.assign({ uid }, value) : { uid, name: String(value) };
          });
        }
      } catch (_) { /* ignore */ }
      return [];
    }

    function send(type, content) {
      const ext = findMMO();
      const lower = { type: String(type || ''), content: content == null ? '' : content };
      const upper = { TYPE: lower.type, CONTENT: lower.content };
      if (ext) {
        for (const method of ['broadcastMsg', 'sendMsg', 'broadcast', 'sendBroadcast']) {
          if (typeof ext[method] !== 'function') continue;
          try { return ext[method](lower); }
          catch (first) {
            try { return ext[method](upper); }
            catch (_) { /* try the next send method */ }
          }
        }
      }
      if (vmState.vm) {
        try {
          const result = invokePrimitive('CCWMMO_broadcastMsg', upper);
          pushLog('mmo.send', '通过 VM 原语发送', result);
          return result;
        } catch (error) { pushLog('mmo.send.primitive', error); }
      }
      throw new Error('MMO 扩展未就绪，无法发送广播');
    }

    function inject(type, content, sender) {
      const ext = findMMO();
      let current = null;
      try { current = ext && ext.currentRoom; } catch (_) { current = null; }
      const handlers = current && current.onMessageHandlers;
      if (!handlers) return false;
      let entry;
      try { entry = handlers[type]; } catch (_) { entry = undefined; }
      if (!entry) return false;
      const from = sender || {};
      const payload = {
        type,
        content,
        name: from.name || 'arena-forge',
        senderUID: from.senderUID || 'arena-forge',
        sender: from.sender || from.senderUID || 'arena-forge',
      };
      try {
        if (Array.isArray(entry)) {
          const candidates = entry.flat ? entry.flat(3) : [].concat(...entry);
          for (const candidate of candidates) {
            if (typeof candidate === 'function') { candidate(payload); return true; }
          }
          return false;
        }
        if (typeof entry === 'function') { entry(payload); return true; }
        if (typeof entry.handle === 'function') { entry.handle(payload); return true; }
      } catch (error) { pushLog('mmo.inject.error', error); }
      return false;
    }

    function addRule(rule) {
      const input = rule || {};
      const next = {
        enabled: true,
        type: String(input.type || ''),
        contentPattern: String(input.contentPattern || ''),
        action: input.action === 'replace' ? 'replace' : 'drop',
        replacement: input.replacement == null ? '' : String(input.replacement),
      };
      if (next.contentPattern) new RegExp(next.contentPattern);
      mmoState.rules.push(next);
      if (mmoState.rules.length > 50) mmoState.rules.shift();
      return next;
    }

    forge.mmo = {
      get ext() { return findMMO(); },
      get name() { return mmoState.name; },
      get rules() { return mmoState.rules; },
      get messages() { return mmoState.messages; },
      room,
      players,
      send,
      raw(method, ...args) {
        const ext = findMMO();
        if (!ext || typeof ext[method] !== 'function') throw new Error('MMO 扩展没有方法：' + String(method));
        return ext[method](...args);
      },
      inject,
      addRule,
      clearRules() { mmoState.rules.length = 0; },
    };

    forge.ui.add('MMO 桥接', (section, h) => {
      h.note(section, '捕获 broadcastMsg 与 dispatchNewMessageWithParams；支持广播、本地注入、丢弃/替换入站消息。');
      const pre = h.pre(section, '未捕获 MMO');
      const refresh = () => {
        const ext = findMMO();
        if (!ext) { pre.textContent = '未捕获 MMO 扩展'; updateStatus(); return; }
        const list = players();
        const names = list.slice(0, 10).map(player => (player && (player.name || player.nick || player.uid)) || '?').join(', ');
        pre.textContent = '扩展：' + (mmoState.name || 'mmo') + '\n玩家：' + (names || '(未返回)') + '\n消息记录：' + mmoState.messages.length + ' 条 · 规则：' + mmoState.rules.length + ' 条';
        updateStatus();
      };
      refresh();
      on('mmo', refresh);
      on('extension', refresh);

      const sendRow = h.row();
      const type = h.input(sendRow, { value: 'chat', placeholder: 'type' });
      type.style.maxWidth = '86px';
      const content = h.input(sendRow, { placeholder: 'content' });
      h.button(sendRow, '发送', () => {
        try {
          const result = send(type.value.trim(), content.value);
          pushLog('mmo.send', type.value.trim(), result);
          refresh();
        } catch (error) { pushLog('mmo.send.error', error); }
      }, { primary: true });

      const actRow = h.row();
      h.button(actRow, '刷新', refresh);
      h.button(actRow, '本地注入', () => {
        const ok = inject(type.value.trim(), content.value, { name: 'arena-forge' });
        pushLog('mmo.inject', ok ? '已调用 onMessageHandlers' : '未找到对应 handler');
        refresh();
      });
      h.button(actRow, '最近消息', () => {
        if (mmoState.messages.length === 0) { pushLog('mmo', '暂无消息'); return; }
        pushLog('mmo.messages', mmoState.messages.slice(-10).map(item =>
          '[' + item.dir + '/' + item.action + '] ' + (item.type || item.method || '') + ' ' + short(item.content !== undefined ? item.content : item.args, 200)
        ).join('\n'));
      });

      const ruleRow1 = h.row();
      const ruleType = h.input(ruleRow1, { placeholder: 'type（可空）' });
      ruleType.style.maxWidth = '104px';
      const rulePattern = h.input(ruleRow1, { placeholder: 'content 正则（可空）' });
      const ruleRow2 = h.row();
      const ruleAction = h.select(ruleRow2, [['drop', '丢弃'], ['replace', '替换']], 'drop');
      ruleAction.style.maxWidth = '82px';
      const ruleReplacement = h.input(ruleRow2, { placeholder: '替换为' });
      h.button(ruleRow2, '加规则', () => {
        try {
          addRule({ type: ruleType.value.trim(), contentPattern: rulePattern.value.trim(), action: ruleAction.value, replacement: ruleReplacement.value });
          pushLog('mmo.rule', '已添加 ' + ruleAction.value + ' 规则');
          refresh();
        } catch (error) { pushLog('mmo.rule.error', error); }
      }, { primary: true });
      h.button(ruleRow2, '清空规则', () => { forge.mmo.clearRules(); pushLog('mmo.rule', '规则已清空'); refresh(); }, { danger: true });
    });
  }

  /* =====================================================================
   * Boot
   * ===================================================================== */

  function safeInit(label, fn) {
    try { fn(); } catch (error) { pushLog('init.error', label, error); }
  }

  if (has('csp')) safeInit('csp', initCsp);
  if (has('console')) safeInit('console', initConsole);
  if (has('time')) safeInit('time', initTime);
  if (has('net')) safeInit('net', initNet);
  if (has('input')) safeInit('input', initInput);
  if (has('discovery')) safeInit('discovery', initDiscovery);
  if (has('vm')) safeInit('vm', initVM);
  if (has('mmo')) safeInit('mmo', initMMO);

  forge.restoreAll = restoreAll;
  forge.modules = Array.from(FEATURES);

  try {
    G.addEventListener('keydown', event => {
      if (event.altKey && event.shiftKey && (event.key === 'g' || event.key === 'G')) {
        event.preventDefault();
        forge.ui.toggle();
      }
    }, true);
  } catch (_) { /* ignore */ }

  pushLog('boot', 'Arena Forge ' + CONFIG.version + ' · 模块 ' + Array.from(FEATURES).join(', '));
  forge.ui.mount();
})();
