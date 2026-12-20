'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', 'src');
const EN_DICT = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en.json'), 'utf8'));

function flush(ms = 0) {
  return new Promise((r) => setTimeout(r, ms));
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ------------------------------------------------------------------ minimal DOM harness
class FakeClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  _syncFromAttr(v) {
    this.set = new Set(String(v || '').trim().split(/\s+/).filter(Boolean));
  }
  add(...names) { for (const n of names) if (n) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(n) { return this.set.has(n); }
  toggle(n, force) {
    if (force === undefined) { if (this.set.has(n)) { this.set.delete(n); return false; } this.set.add(n); return true; }
    if (force) this.set.add(n); else this.set.delete(n);
    return Boolean(force);
  }
  toString() { return [...this.set].join(' '); }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = init.bubbles !== false;
    this.cancelable = init.cancelable !== false;
    this.defaultPrevented = false;
    this._stopped = false;
    this._immediateStopped = false;
    this.target = null;
    this.currentTarget = null;
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
  stopImmediatePropagation() { this._stopped = true; this._immediateStopped = true; }
}

class FakeEventTarget {
  constructor() { this._listeners = new Map(); }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
    const once = Boolean(opts && opts.once);
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, capture, once });
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(type, list.filter((l) => !(l.fn === fn && l.capture === capture)));
  }
  _invoke(ev, capturePhase) {
    const list = this._listeners.get(ev.type);
    if (list) {
      for (const item of [...list]) {
        if (item.capture !== capturePhase) continue;
        if (item.once) this.removeEventListener(ev.type, item.fn, item.capture);
        ev.currentTarget = this;
        item.fn.call(this, ev);
        if (ev._immediateStopped) break;
      }
    }
    if (!capturePhase && typeof this[`on${ev.type}`] === 'function' && !ev._immediateStopped) {
      ev.currentTarget = this;
      this[`on${ev.type}`].call(this, ev);
    }
  }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    const pathChain = [];
    let cur = this;
    while (cur) { pathChain.push(cur); cur = cur.parentNode || (cur === cur.ownerDocument ? cur.ownerDocument.defaultView : null); }
    for (let i = pathChain.length - 1; i >= 1; i--) {
      pathChain[i]._invoke(ev, true);
      if (ev._stopped) return !ev.defaultPrevented;
    }
    this._invoke(ev, true);
    if (ev._stopped) return !ev.defaultPrevented;
    this._invoke(ev, false);
    if (ev._stopped || !ev.bubbles) return !ev.defaultPrevented;
    for (let i = 1; i < pathChain.length; i++) {
      pathChain[i]._invoke(ev, false);
      if (ev._stopped) break;
    }
    return !ev.defaultPrevented;
  }
}

function parseSimpleSelector(part) {
  const tokens = { tag: null, id: null, classes: [], attrs: [], notClasses: [], notDisabled: false };
  let s = part.trim();
  s = s.replace(/:not\(([^)]+)\)/g, (_, inner) => {
    if (inner === ':disabled') tokens.notDisabled = true;
    else if (inner.startsWith('.')) tokens.notClasses.push(inner.slice(1));
    return '';
  });
  s = s.replace(/\[([\w-]+)(?:="([^"]*)")?\]/g, (_, k, v) => {
    tokens.attrs.push([k, v]);
    return '';
  });
  const mTag = s.match(/^([a-zA-Z0-9*]+)/);
  if (mTag) { tokens.tag = mTag[1] === '*' ? null : mTag[1].toUpperCase(); s = s.slice(mTag[0].length); }
  for (const m of s.matchAll(/#([\w-]+)/g)) tokens.id = m[1];
  for (const m of s.matchAll(/\.([\w-]+)/g)) tokens.classes.push(m[1]);
  return tokens;
}

function matchesSimple(el, tok) {
  if (!el || !el.tagName) return false;
  if (tok.tag && el.tagName !== tok.tag) return false;
  if (tok.id && el.id !== tok.id) return false;
  for (const c of tok.classes) if (!el.classList.contains(c)) return false;
  for (const c of tok.notClasses) if (el.classList.contains(c)) return false;
  if (tok.notDisabled && el.disabled) return false;
  for (const [k, v] of tok.attrs) {
    const has = el.hasAttribute(k);
    if (!has) return false;
    if (v !== undefined && el.getAttribute(k) !== v) return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  for (const group of selector.split(',')) {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    let cur = el;
    let idx = parts.length - 1;
    if (!matchesSimple(cur, parseSimpleSelector(parts[idx]))) continue;
    idx -= 1;
    cur = cur.parentNode;
    while (idx >= 0 && cur) {
      if (matchesSimple(cur, parseSimpleSelector(parts[idx]))) idx -= 1;
      cur = cur.parentNode;
    }
    if (idx < 0) return true;
  }
  return false;
}

function parseHtmlFragment(doc, html) {
  const root = new FakeElement(doc, 'div');
  const stack = [root];
  const voidTags = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) {
      const close = m[1].toUpperCase();
      while (stack.length > 1) {
        const top = stack.pop();
        if (top.tagName === close) break;
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = new FakeElement(doc, tag);
      const attrStr = m[3] || '';
      for (const a of attrStr.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        const name = a[1];
        const val = a[2] ?? a[3] ?? a[4] ?? '';
        el.setAttribute(name, val);
      }
      stack[stack.length - 1].append(el);
      if (!m[4] && !voidTags.has(tag)) stack.push(el);
    } else if (m[5]) {
      const top = stack[stack.length - 1];
      top._text += m[5];
    }
  }
  return [...root.children];
}

class FakeElement extends FakeEventTarget {
  constructor(doc, tag) {
    super();
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.classList = new FakeClassList(this);
    this._text = '';
    this.id = '';
    this.title = '';
    this.placeholder = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.draggable = false;
    this.offsetWidth = 160;
    this.offsetHeight = 60;
    this.offsetTop = 0;
    this.scrollTop = 0;
    this._captured = new Set();
  }
  get isConnected() {
    let cur = this;
    while (cur) { if (cur === this.ownerDocument.documentElement) return true; cur = cur.parentNode; }
    return false;
  }
  get className() { return this.classList.toString(); }
  set className(v) { this.classList._syncFromAttr(v); }
  get textContent() {
    if (!this.children.length) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) { this.children = []; this._text = v == null ? '' : String(v); }
  get innerHTML() { return this._text; }
  set innerHTML(html) {
    this.children = [];
    this._text = '';
    for (const ch of parseHtmlFragment(this.ownerDocument, String(html || ''))) this.append(ch);
  }
  insertAdjacentHTML(pos, html) {
    if (pos === 'beforeend') {
      for (const ch of parseHtmlFragment(this.ownerDocument, String(html || ''))) this.append(ch);
    }
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attributes.set(k, val);
    if (k === 'id') this.id = val;
    else if (k === 'class') this.className = val;
    else if (k === 'title') this.title = val;
    else if (k === 'placeholder') this.placeholder = val;
    else if (k === 'value') this.value = val;
    else if (k === 'disabled') this.disabled = true;
    else if (k === 'hidden') this.hidden = true;
    else if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = val;
    }
  }
  getAttribute(k) {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className || null;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return camel in this.dataset ? String(this.dataset[camel]) : null;
    }
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  hasAttribute(k) {
    if (k === 'disabled') return this.disabled;
    if (k === 'hidden') return this.hidden;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return camel in this.dataset;
    }
    return this.attributes.has(k);
  }
  append(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  closest(sel) {
    let cur = this;
    while (cur && cur.tagName) {
      if (matchesSelector(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (matchesSelector(ch, sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  scrollIntoView() {}
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  }
  setPointerCapture(id) { this._captured.add(id); }
  releasePointerCapture(id) { this._captured.delete(id); }
  getBoundingClientRect() { return { left: 20, top: 20, right: 180, bottom: 80, width: this.offsetWidth, height: this.offsetHeight }; }
  getContext() {
    return {
      fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '',
      putImageData() {}, fillRect() {}, strokeRect() {}, fillText() {},
      getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
    };
  }
}

class FakeDocument extends FakeEventTarget {
  constructor(win) {
    super();
    this.defaultView = win;
    this.ownerDocument = this;
    this.readyState = 'loading';
    this.documentElement = new FakeElement(this, 'html');
    this.body = new FakeElement(this, 'body');
    this.documentElement.append(this.body);
    this.activeElement = this.body;
  }
  createElement(tag) { return new FakeElement(this, tag); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
}

function createEnv(htmlFile, { invokeHandler, workerFactory } = {}) {
  const win = new FakeEventTarget();
  const doc = new FakeDocument(win);
  win.window = win;
  win.self = win;
  win.document = doc;
  win.innerWidth = 1280;
  win.innerHeight = 720;
  win.CustomEvent = class CustomEvent extends FakeEvent { constructor(t, o) { super(t, o); this.detail = o && o.detail; } };
  win.Event = FakeEvent;
  win.ImageData = class ImageData { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };
  win.OffscreenCanvas = class OffscreenCanvas {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return new FakeElement(doc, 'canvas').getContext(); }
  };
  win.ResizeObserver = class ResizeObserver {
    constructor(cb) { this.cb = cb; win.__resizeObservers.push(this); }
    observe(el) { this.el = el; }
    trigger() { this.cb(); }
  };
  win.__resizeObservers = [];
  let rafId = 0;
  const rafMap = new Map();
  win.requestAnimationFrame = (cb) => {
    const id = ++rafId;
    rafMap.set(id, cb);
    return id;
  };
  win.cancelAnimationFrame = (id) => { rafMap.delete(id); };
  win.flushRaf = () => {
    const entries = [...rafMap.entries()];
    rafMap.clear();
    for (const [, cb] of entries) cb();
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.setInterval = setInterval;
  win.clearInterval = clearInterval;
  win.queueMicrotask = queueMicrotask;
  win.console = { log() {}, warn() {}, error(...a) { win.__errors.push(a.map(String).join(' ')); } };
  win.__errors = [];
  win.close = () => { win.__closed = true; };
  win.Worker = workerFactory || class FakeWorker {
    constructor() { this.posted = []; win.__worker = this; }
    postMessage(m) { this.posted.push(m); }
    emit(data) { if (this.onmessage) this.onmessage({ data }); }
  };

  const calls = [];
  win.__TAURI_INTERNALS__ = {
    invoke(cmd, payload, opts) {
      calls.push({ cmd, payload, opts });
      if (invokeHandler) {
        try { return Promise.resolve(invokeHandler(cmd, payload, opts)); }
        catch (err) { return Promise.reject(err); }
      }
      if (cmd === 'ipc' && payload.channel === 'i18n:get') {
        return Promise.resolve({ lang: 'en', system: 'en', names: { en: 'English', ko: '한국어' }, dict: EN_DICT });
      }
      return Promise.resolve(null);
    },
  };

  // Load body HTML
  const html = fs.readFileSync(path.join(ROOT, 'renderer', htmlFile), 'utf8');
  const bodyMatch = html.match(/<body([^>]*)>([\s\S]*?)<\/body>/i);
  if (bodyMatch) {
    for (const a of bodyMatch[1].matchAll(/([\w-]+)="([^"]*)"/g)) doc.body.setAttribute(a[1], a[2]);
    const bodyNoScripts = bodyMatch[2].replace(/<script[\s\S]*?<\/script>/gi, '');
    doc.body.innerHTML = bodyNoScripts;
  }

  const ctx = vm.createContext(win);
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/gi)].map((m) => m[1]);
  for (const rel of scripts) {
    const full = path.resolve(path.join(ROOT, 'renderer'), rel);
    const code = fs.readFileSync(full, 'utf8');
    vm.runInContext(code, ctx, { filename: full });
  }
  doc.readyState = 'interactive';
  doc.dispatchEvent(new FakeEvent('DOMContentLoaded'));

  return { win, doc, calls, FakeEvent };
}

function makeSolidRgba(w, h, r, g, b) {
  const buf = new ArrayBuffer(w * h * 4);
  const u8 = new Uint8ClampedArray(buf);
  for (let i = 0; i < u8.length; i += 4) { u8[i] = r; u8[i + 1] = g; u8[i + 2] = b; u8[i + 3] = 255; }
  return buf;
}

function makeFramedCapture(w, h, r, g, b) {
  const buf = new ArrayBuffer(8 + w * h * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, w, true);
  dv.setUint32(4, h, true);
  const u8 = new Uint8ClampedArray(buf, 8);
  for (let i = 0; i < u8.length; i += 4) { u8[i] = r; u8[i + 1] = g; u8[i + 2] = b; u8[i + 3] = 255; }
  return buf;
}

const DEFAULT_SETTINGS = {
  language: 'en', launchAtStartup: false,
  hotkeys: { drag: 'CommandOrControl+Shift+C', box: 'CommandOrControl+Shift+B', reextract: 'CommandOrControl+Shift+R' },
  colorCount: 6, algorithm: 'kmeans', mergeDelta: 10, autoCopy: false, copyFormat: 'hex', barPosition: 'auto', boxRefresh: 'realtime', lastMode: 'drag',
};

// ------------------------------------------------------------------ tests

test('common.js: stale i18n:get does not overwrite a newer i18n:changed event', async () => {
  const getDef = deferred();
  const { win } = createEnv('float.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return getDef.promise;
      return null;
    },
  });
  win.__snapette('i18n:changed', { lang: 'ko', system: 'ko', names: { ko: '한국어' }, dict: { 'float.close': '닫기' } });
  assert.strictEqual(win.I18N.lang, 'ko');
  getDef.resolve({ lang: 'en', system: 'en', names: { en: 'English' }, dict: EN_DICT });
  await win.i18nReady;
  assert.strictEqual(win.I18N.lang, 'ko');
  assert.strictEqual(win.I18N.t('float.close'), '닫기');
});

test('widgets.js: modal Escape works outside focus, respects IME composition and Cancel button, and closeModal resolves', async () => {
  const { win, doc, FakeEvent } = createEnv('library.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'library:get') return { projects: [], palettes: [] };
      if (cmd === 'ipc' && payload.channel === 'settings:get') return { settings: DEFAULT_SETTINGS };
      return null;
    },
  });
  await flush(10);

  // IME composing Enter should not close modal
  const p1 = win.Widgets.modal({ title: 'Save', input: { value: 'Hi' } });
  doc.activeElement = doc.body; // focus outside modal!
  win.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
  assert.ok(doc.querySelector('.md-wrap'), 'modal stays open during IME composition');
  win.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  assert.strictEqual(await p1, null);
  assert.strictEqual(doc.querySelector('.md-wrap'), null);

  // Enter on cancel button cancels instead of confirming
  const p2 = win.Widgets.modal({ title: 'Delete', danger: true });
  doc.activeElement = doc.querySelector('.md-cancel');
  win.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
  assert.strictEqual(await p2, null);

  // closeModal settles pending modal cleanly
  const p3 = win.Widgets.modal({ title: 'Pending' });
  win.Widgets.closeModal();
  assert.strictEqual(await p3, null);
});

test('widgets.js: fileExportItems catches export errors and reports error to onDone', async () => {
  const { win } = createEnv('library.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'library:get') return { projects: [], palettes: [] };
      if (cmd === 'ipc' && payload.channel === 'settings:get') return { settings: DEFAULT_SETTINGS };
      if (cmd === 'ipc' && payload.channel === 'palette:export') return Promise.reject(new Error('disk full'));
      return null;
    },
  });
  await flush(10);
  let res = null;
  const items = win.Widgets.fileExportItems([{ r: 255, g: 0, b: 0, share: 100 }], 'Test', (r) => { res = r; });
  await items[0].onClick();
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /disk full/);
  assert.deepStrictEqual(win.Widgets.fromStored([{ hex: '#FF0000', share: 50 }, { hex: 'not-hex', share: 50 }]).length, 1);
});

test('extract-worker.js: tags stale tokens and recovers from extraction error', () => {
  const posted = [];
  const paletteCode = fs.readFileSync(path.join(ROOT, 'shared', 'palette.js'), 'utf8');
  const workerCode = fs.readFileSync(path.join(ROOT, 'renderer', 'extract-worker.js'), 'utf8');
  const selfObj = {
    importScripts() {},
    postMessage(m) { posted.push(m); },
  };
  selfObj.self = selfObj;
  const ctx = vm.createContext(selfObj);
  vm.runInContext(paletteCode, ctx);
  vm.runInContext(workerCode, ctx);

  selfObj.onmessage({ data: { type: 'image', token: 2, rgba: new Uint8ClampedArray(16), width: 2, height: 2 } });
  selfObj.onmessage({ data: { type: 'extract', id: 1, token: 1, rect: { x: 0, y: 0, w: 2, h: 2 }, max: 10, opts: { count: 3 } } });
  assert.strictEqual(posted[0].stale, true);
  assert.strictEqual(posted[0].token, 1);

  selfObj.Palette.extract = () => { throw new Error('boom'); };
  selfObj.onmessage({ data: { type: 'extract', id: 2, token: 2, rect: { x: 0, y: 0, w: 2, h: 2 }, max: 10, opts: { count: 3 } } });
  assert.match(posted[1].error, /boom/, 'worker replies with error instead of silently hanging');
});

test('overlay.js: reset during in-flight overlay:image aborts stale init and releases memory', async () => {
  const imgDef = deferred();
  const readyCalls = [];
  const { win, doc } = createEnv('overlay.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'overlay_image') return imgDef.promise;
      if (cmd === 'ipc' && payload.channel === 'overlay:ready') readyCalls.push(payload.args[0]);
      return null;
    },
  });
  await flush(10);

  win.__snapette('overlay:init', {
    token: 101, mode: 'drag', settings: DEFAULT_SETTINGS,
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    image: { width: 100, height: 100 }, cursor: { x: 10, y: 10 },
  });
  win.__snapette('overlay:reset', null);
  imgDef.resolve(makeSolidRgba(100, 100, 20, 40, 80));
  await flush(50);

  assert.strictEqual(doc.body.dataset.phase, 'hidden');
  assert.deepStrictEqual(readyCalls, []);
});

test('overlay.js: format change preserves checkmarks; clipboard error shows err toast and skips history; IME KeyC works', async () => {
  let failClip = true;
  const historyAdds = [];
  const claims = [];
  const settingsSaves = [];
  const { win, doc, FakeEvent } = createEnv('overlay.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'overlay_image') {
        const buf = new ArrayBuffer(100 * 100 * 4);
        const u8 = new Uint8ClampedArray(buf);
        for (let y = 0; y < 100; y++) {
          for (let x = 0; x < 100; x++) {
            const i = (y * 100 + x) * 4;
            u8[i] = x < 50 ? 220 : 20;
            u8[i + 1] = y < 50 ? 30 : 200;
            u8[i + 2] = 40;
            u8[i + 3] = 255;
          }
        }
        return buf;
      }
      if (cmd === 'ipc' && payload.channel === 'clipboard:write') {
        if (failClip) return Promise.reject(new Error('clipboard busy'));
        return null;
      }
      if (cmd === 'ipc' && payload.channel === 'history:add') { historyAdds.push(payload.args[0]); return null; }
      if (cmd === 'ipc' && payload.channel === 'overlay:claim') { claims.push(true); return null; }
      if (cmd === 'ipc' && payload.channel === 'settings:set') {
        const next = { ...DEFAULT_SETTINGS, ...payload.args[0] };
        settingsSaves.push(payload.args[0]);
        win.__snapette('settings:changed', next);
        return { settings: next };
      }
      return null;
    },
  });
  await flush(10);

  win.__snapette('overlay:init', {
    token: 202, mode: 'drag', settings: DEFAULT_SETTINGS,
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    image: { width: 100, height: 100 }, cursor: { x: 10, y: 10 },
  });
  await flush(50);

  win.__test.drag(0, 0, 100, 100);
  win.__test.finish();
  assert.ok(win.__test.colors().length >= 2);
  const allCount = win.__test.picked().length;
  win.__test.toggle(0);
  assert.strictEqual(win.__test.picked().length, allCount - 1);

  // Switching format must NOT wipe checkmarks even after settings:changed arrives!
  win.__test.format('rgb');
  await flush(10);
  assert.strictEqual(win.__test.picked().length, allCount - 1);

  // Clipboard error shows err toast and does NOT write history
  await win.__test.copyAll();
  assert.ok(doc.querySelector('#toast').classList.contains('err'));
  assert.strictEqual(historyAdds.length, 0);

  // IME non-ASCII key with physical KeyC succeeds when clipboard works
  failClip = false;
  win.dispatchEvent(new FakeEvent('keydown', { key: 'ㅊ', code: 'KeyC' }));
  await flush(10);
  assert.strictEqual(doc.querySelector('#toast').classList.contains('err'), false);
  assert.strictEqual(historyAdds.length, 1);

  // Alt+F must NOT float/close the overlay
  win.dispatchEvent(new FakeEvent('keydown', { key: 'f', code: 'KeyF', altKey: true }));
  assert.strictEqual(doc.body.dataset.phase, 'result');

  // Screen mode selection claims focus across monitors
  win.__test.mode('screen');
  const prevClaims = claims.length;
  win.dispatchEvent(new FakeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 20, clientY: 20 }));
  win.dispatchEvent(new FakeEvent('pointerup', { button: 0, pointerId: 1, clientX: 20, clientY: 20 }));
  assert.strictEqual(claims.length, prevClaims + 1, 'screen mode sends overlay:claim');
});

test('overlay.js: autoCopy invokes overlay:auto-copy with token and exact copied snapshot', async () => {
  const autoCopies = [];
  const historyAdds = [];
  const { win } = createEnv('overlay.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'overlay_image') return makeSolidRgba(100, 100, 30, 120, 210);
      if (cmd === 'ipc' && payload.channel === 'overlay:auto-copy') { autoCopies.push(payload.args[0]); return null; }
      if (cmd === 'ipc' && payload.channel === 'history:add') { historyAdds.push(payload.args[0]); return null; }
      return null;
    },
  });
  await flush(10);

  win.__snapette('overlay:init', {
    token: 303, mode: 'drag', settings: { ...DEFAULT_SETTINGS, autoCopy: true },
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    image: { width: 100, height: 100 }, cursor: { x: 10, y: 10 },
  });
  await flush(50);

  win.__test.drag(0, 0, 80, 80);
  win.__test.finish();
  await flush(20);
  assert.strictEqual(historyAdds.length, 0, 'auto-copy does not write history directly');
  assert.strictEqual(autoCopies.length, 1);
  assert.strictEqual(autoCopies[0].token, 303);
  assert.strictEqual(autoCopies[0].text, '#1E78D2');
  assert.strictEqual(autoCopies[0].colors.length, 1);

  // Unchecking swatches afterward does not mutate the already-copied snapshot
  win.__test.toggle(0);
  assert.strictEqual(autoCopies[0].colors.length, 1);
});

test('box.js: manual mode captures once box:layout arrives; paused box ignores settings:changed; pointercancel ends drag', async () => {
  let captures = 0;
  const drags = [];
  const setRects = [];
  const { win, doc, FakeEvent } = createEnv('box.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'box_capture') { captures += 1; return makeFramedCapture(20, 20, 10, 120, 240); }
      if (cmd === 'ipc' && payload.channel === 'box:drag') { drags.push(payload.args[0]); return null; }
      if (cmd === 'ipc' && payload.channel === 'box:set-rect') { setRects.push(payload.args[0]); return null; }
      return null;
    },
  });
  await flush(10);

  // box:init arrives BEFORE box:layout in manual mode
  win.__snapette('box:init', { id: 1, no: 1, settings: { ...DEFAULT_SETTINGS, boxRefresh: 'manual' } });
  await flush(10);
  assert.strictEqual(captures, 0);

  win.__snapette('box:layout', {
    rect: { x: 100, y: 100, w: 200, h: 150 }, px: [200, 150],
    rectIn: { x: 10, y: 32 }, tabIn: { x: 10, y: 0 }, barIn: { x: 10, y: 190 }, barTop: false,
  });
  await flush(10);
  assert.strictEqual(captures, 1, 'initial capture triggers once layout arrives even in manual mode');

  // Pause box -> settings:changed must NOT force a new screen capture
  doc.querySelector('#pause').click();
  win.__snapette('settings:changed', { ...DEFAULT_SETTINGS, colorCount: 4 });
  await flush(10);
  assert.strictEqual(captures, 1, 'paused box keeps frozen colors on settings:changed');

  // Drag + pointercancel cleanly ends drag and sends box:drag(false) without duplicate set-rect
  const tab = doc.querySelector('#tab');
  tab.dispatchEvent(new FakeEvent('pointerdown', { button: 0, pointerId: 7, screenX: 100, screenY: 100 }));
  win.dispatchEvent(new FakeEvent('pointermove', { screenX: 140, screenY: 130 }));
  win.dispatchEvent(new FakeEvent('pointercancel', { pointerId: 7 }));
  win.flushRaf();
  assert.deepStrictEqual(drags, [true, false]);
  assert.strictEqual(setRects.length, 1, 'final rect sent once, rAF duplicate cancelled');
});

test('an unchanged live box skips extraction and changed proportions update its swatches', async () => {
  let redPixels = 6;
  let refresh;
  const { win, doc } = createEnv('box.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd !== 'box_capture') return null;
      const buf = makeFramedCapture(10, 1, 0, 0, 255);
      const pixels = new Uint8Array(buf, 8);
      for (let i = 0; i < redPixels; i++) pixels.set([255, 0, 0, 255], i * 4);
      return buf;
    },
  });
  let extractions = 0;
  const extract = win.Palette.extract;
  win.Palette.extract = (...args) => { extractions++; return extract(...args); };
  win.setInterval = (callback) => { refresh = callback; return 1; };
  win.__snapette('box:init', { id: 1, no: 1, settings: DEFAULT_SETTINGS });
  await flush();
  win.__snapette('box:layout', {
    rect: { x: 0, y: 0, w: 10, h: 1 }, px: [10, 1],
    rectIn: { x: 0, y: 0 }, tabIn: { x: 0, y: 0 }, barIn: { x: 0, y: 1 },
  });
  await flush();
  assert.match(doc.querySelector('#chips .chip').title, /60%/);
  const first = extractions;
  await refresh();
  assert.equal(extractions, first);
  redPixels = 8;
  await refresh();
  assert.equal(extractions, first + 1);
  assert.match(doc.querySelector('#chips .chip').title, /80%/);
});

test('library.js: stale library:get does not overwrite library:changed and failed delete preserves selection', async () => {
  const libDef = deferred();
  const initialData = { projects: [{ id: 'p1', name: 'P1' }], palettes: [{ id: 'a', name: 'Old', projectId: null, colors: [{ hex: '#112233', share: 100 }], source: 'drag', createdAt: 1 }] };
  const liveData = { projects: [{ id: 'p1', name: 'P1' }], palettes: [{ id: 'b', name: 'Live', projectId: 'p1', colors: [{ hex: '#445566', share: 100 }], source: 'drag', createdAt: 2 }] };
  const { win, doc } = createEnv('library.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'library:get') return libDef.promise;
      if (cmd === 'ipc' && payload.channel === 'settings:get') return { settings: DEFAULT_SETTINGS };
      if (cmd === 'ipc' && payload.channel === 'library:op' && payload.args[0] === 'deletePalette') return Promise.reject(new Error('io error'));
      return null;
    },
  });

  win.__snapette('library:changed', liveData);
  libDef.resolve(initialData);
  await flush(15);
  assert.strictEqual(win.__test.state().data.palettes[0].id, 'b', 'newer library:changed preserved');
  assert.strictEqual(win.__test.state().selected, 'b');

  // Switch filter to Unsorted -> selection updates to null (no hidden palette stays selected)
  doc.querySelector('[data-pj="unsorted"]').click();
  assert.strictEqual(win.__test.state().selected, null);
  doc.querySelector('[data-pj="all"]').click();
  assert.strictEqual(win.__test.state().selected, 'b');

  // Failed delete shows error toast and keeps selection intact
  const delPromise = new Promise((resolve) => {
    doc.querySelector('#dMore').click();
    const delBtn = doc.querySelectorAll('.dd-item').find((b) => b.classList.contains('danger'));
    delBtn.click();
    setTimeout(() => {
      doc.querySelector('.md-ok').click();
      setTimeout(resolve, 20);
    }, 5);
  });
  await delPromise;
  assert.strictEqual(win.__test.state().selected, 'b');
  assert.ok(doc.querySelector('#toast').classList.contains('err'));
});

test('library.js: shows unavailable notice in list when library:get fails and clears it on recovery', async () => {
  const { win, doc } = createEnv('library.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'library:get') return Promise.reject('library.unavailable');
      if (cmd === 'ipc' && payload.channel === 'settings:get') return { settings: { ...DEFAULT_SETTINGS, copyFormat: 'rgb' } };
      return null;
    },
  });
  await flush(20);
  assert.strictEqual(doc.querySelector('#list').textContent, EN_DICT['library.unavailable']);
  assert.ok(doc.querySelector('#toast').classList.contains('err'));
  assert.strictEqual(doc.querySelector('#toast').textContent, EN_DICT['library.unavailable']);

  // Once unlocked and broadcast arrives, error clears and palettes appear.
  win.__snapette('library:changed', { projects: [], palettes: [{ id: 'p1', name: 'Back', projectId: null, colors: [{ hex: '#112233', share: 100 }], source: 'drag', createdAt: 1 }] });
  assert.ok(doc.querySelector('#list').textContent.includes('Back'));
  assert.strictEqual(win.__test.state().copyFormat, 'rgb', 'settings loaded independently are preserved after library recovery');
});

test('tray.js: stale tray:get-state ignored after push; concurrent reextract deduplicated; double save prevented', async () => {
  const getStateDef = deferred();
  const capDef = deferred();
  const reDone = [];
  const saveOps = [];
  const { win, doc } = createEnv('tray.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'tray:get-state') return getStateDef.promise;
      if (cmd === 'region_capture') return capDef.promise;
      if (cmd === 'ipc' && payload.channel === 'reextract:done') { reDone.push(payload.args[0]); return null; }
      if (cmd === 'ipc' && payload.channel === 'library:op') { saveOps.push(payload.args); return { id: 'saved1' }; }
      return null;
    },
  });

  const pushedState = {
    hotkeys: DEFAULT_SETTINGS.hotkeys, copyFormat: 'hex', hasLastRegion: true, boxes: [],
    history: [{ id: 'h1', createdAt: Date.now(), source: 'drag', size: [50, 50], colors: [{ hex: '#AA1122', share: 100 }] }],
  };
  win.__snapette('tray:state', pushedState);
  getStateDef.resolve({ ...pushedState, hasLastRegion: false, history: [] });
  await flush(15);
  assert.strictEqual(doc.querySelector('#reextract').disabled, false, 'pushed state wins over stale get-state');

  // Double click save button -> only 1 library:op
  const sv = doc.querySelector('.sv');
  sv.click();
  sv.click();
  await flush(15);
  assert.strictEqual(saveOps.length, 1);
  assert.strictEqual(sv.disabled, true);

  // Concurrent reextract calls -> only 1 capture & 1 reextract:done
  win.__snapette('tray:reextract', { settings: DEFAULT_SETTINGS, size: [10, 10] });
  win.__snapette('tray:reextract', { settings: DEFAULT_SETTINGS, size: [10, 10] });
  capDef.resolve(makeFramedCapture(10, 10, 10, 20, 30));
  await flush(15);
  assert.strictEqual(reDone.length, 1);
  assert.ok(reDone[0].colors.length > 0);
});

test('settings.js: rapid stepper clicks coalesce without dropping; blur cancels hotkey recording and resumes hotkeys', async () => {
  const saves = [];
  const gates = [];
  let serverSettings = { ...DEFAULT_SETTINGS, colorCount: 6 };
  const resumed = [];
  const { win, doc, FakeEvent } = createEnv('settings.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'settings:get') {
        return { settings: { ...serverSettings }, defaults: DEFAULT_SETTINGS, hotkeyStatus: { drag: true, box: true, reextract: true }, historyCount: 2 };
      }
      if (cmd === 'ipc' && payload.channel === 'app:info') return { version: '0.1.1', runtime: 'Tauri 2' };
      if (cmd === 'ipc' && payload.channel === 'settings:set') {
        const d = deferred();
        const patch = payload.args[0];
        saves.push(patch);
        gates.push(() => {
          serverSettings = { ...serverSettings, ...patch };
          win.__snapette('settings:changed', { ...serverSettings });
          d.resolve({ settings: { ...serverSettings }, hotkeyStatus: { drag: true, box: true, reextract: true } });
        });
        return d.promise;
      }
      if (cmd === 'ipc' && payload.channel === 'hotkeys:resume') { resumed.push(true); return null; }
      return null;
    },
  });
  await flush(15);

  // Rapid 3 clicks on +: 6 -> 7 -> 8 -> 9
  const plus = doc.querySelector('#cPlus');
  plus.click();
  plus.click();
  plus.click();
  assert.strictEqual(doc.querySelector('#colorCount').textContent, '9');
  assert.strictEqual(saves.length, 1, 'second/third clicks coalesced while first save is in flight');
  assert.strictEqual(saves[0].colorCount, 7);

  // Complete first save -> local display stays 9, second coalesced save fires with 9
  gates.shift()();
  await flush(10);
  assert.strictEqual(doc.querySelector('#colorCount').textContent, '9');
  assert.strictEqual(saves.length, 2);
  assert.strictEqual(saves[1].colorCount, 9);
  gates.shift()();
  await flush(10);
  assert.strictEqual(doc.querySelector('#colorCount').textContent, '9');

  // Hotkey recording cancelled on window blur -> hotkeys:resume sent
  const rec = doc.querySelector('.rec');
  rec.click();
  assert.ok(doc.querySelector('.rec.recording'));
  win.dispatchEvent(new FakeEvent('blur'));
  assert.strictEqual(doc.querySelector('.rec.recording'), null);
  assert.strictEqual(resumed.length, 1);
});

test('float.js: filters invalid hex, disables image copy when empty, shows error on clipboard failure', async () => {
  const { win, doc } = createEnv('float.html', {
    invokeHandler(cmd, payload) {
      if (cmd === 'ipc' && payload.channel === 'i18n:get') return { lang: 'en', system: 'en', names: {}, dict: EN_DICT };
      if (cmd === 'ipc' && payload.channel === 'clipboard:write') return Promise.reject(new Error('denied'));
      return null;
    },
  });
  await flush(10);

  win.__snapette('float:init', { name: 'Empty', colors: [{ hex: 'not-a-hex', share: 100 }], settings: DEFAULT_SETTINGS });
  await flush(10);
  assert.strictEqual(doc.querySelectorAll('#sw i').length, 0);
  assert.strictEqual(doc.querySelector('#image').disabled, true);

  win.__snapette('float:init', { name: 'Demo', colors: [{ hex: '#112233', share: 100 }], settings: DEFAULT_SETTINGS });
  await flush(10);
  assert.strictEqual(doc.querySelector('#image').disabled, false);
  doc.querySelector('#sw i').click();
  await flush(10);
  assert.ok(doc.querySelector('#note').classList.contains('err'));
  assert.strictEqual(doc.querySelector('#note').textContent, EN_DICT['toast.copyFailed']);
});
