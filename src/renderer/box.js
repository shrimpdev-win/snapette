'use strict';
/* Fixed box: a click-through frame that live-samples the screen under it (captured natively by Rust). */
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, Palette, I18N } = window;
  const INTERVAL = { realtime: 300, '1s': 1000, manual: 0 };
  const MAX_EDGE = 220; // Rust downscales the captured region to this longest edge
  let previousSamples = null;

  function sameSamples(a, b) {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  const el = {
    tab: $('#tab'), frame: $('#frame'), bar: $('#bar'), chips: $('#chips'), msg: $('#msg'), label: $('#label'),
    meta: $('#meta'), pin: $('#pin'), pause: $('#pause'), copy: $('#copy'),
  };

  const S = {
    id: 0, no: 1, settings: null, layout: null, paused: false, pinned: true, refresh: 'realtime',
    colors: [], key: '', timer: 0, dragging: null, error: false, starting: true, busy: false,
    closed: false, captureSeq: 0, pendingForce: false, hitsFrame: 0,
    copyTimer: 0, saveTimer: 0, msgTimer: 0, noteErr: '', saving: false, pointerId: null,
  };

  $('#pin').innerHTML = window.ICONS.pin;
  $('#close').innerHTML = window.ICONS.close;
  $('#refreshNow').innerHTML = window.ICONS.refresh;
  $('#save').innerHTML = window.ICONS.bookmark;

  const extractKey = (s) => (s ? `${s.colorCount}:${s.algorithm}:${s.mergeDelta}` : '');

  // ------------------------------------------------------------ init / layout
  api.on('box:init', (p) => {
    S.id = p.id; S.no = p.no; S.settings = p.settings; S.refresh = p.settings.boxRefresh;
    window.i18nReady.then(() => {
      if (S.closed) return;
      renderAll();
      startCapture();
    });
    reportHits();
  });

  api.on('box:layout', (l) => {
    if (S.closed) return;
    S.layout = l;
    Object.assign(el.tab.style, { left: `${l.tabIn.x}px`, top: `${l.tabIn.y}px` });
    Object.assign(el.frame.style, { left: `${l.rectIn.x - 2}px`, top: `${l.rectIn.y - 2}px`, width: `${l.rect.w + 4}px`, height: `${l.rect.h + 4}px` });
    Object.assign(el.bar.style, { left: `${l.barIn.x}px`, top: `${l.barIn.y}px` });
    renderMeta();
    reportHits();
    if (S.starting && S.settings && !S.colors.length && !S.paused) tick(true);
  });

  api.on('box:restart', () => {
    S.captureSeq += 1;
    if (!S.paused) tick(true);
  });
  api.on('box:command', (cmd) => {
    if (cmd === 'close') closeBox();
    else if (cmd === 'toggle-pause') togglePause();
  });
  api.on('settings:changed', (s) => {
    const prevKey = extractKey(S.settings);
    S.settings = s;
    if (!S.paused && extractKey(s) !== prevKey) {
      S.captureSeq += 1;
      tick(true);
    }
  });
  document.addEventListener('i18n', renderAll);

  new ResizeObserver(() => {
    if (S.closed) return;
    api.send('box:bar-size', { w: el.bar.offsetWidth, h: el.bar.offsetHeight });
    reportHits();
  }).observe(el.bar);

  /** Interactive areas (CSS px, window-relative). Rust lets the mouse through everywhere else. */
  function reportHits() {
    if (S.closed || S.hitsFrame) return;
    S.hitsFrame = requestAnimationFrame(() => {
      S.hitsFrame = 0;
      if (S.closed) return;
      const rects = [...document.querySelectorAll('.hit')].map((h) => {
        const r = h.getBoundingClientRect();
        return { x: r.left - 2, y: r.top - 2, w: r.width + 4, h: r.height + 4 };
      }).filter((r) => r.w > 4 && r.h > 4);
      api.send('box:hits', rects);
    });
  }
  const pxSize = () => (S.layout ? S.layout.px : [0, 0]);

  // ------------------------------------------------------------ capture
  function startCapture() {
    S.starting = true; S.error = false;
    renderChips();
    schedule();
    tick(true);
  }

  function schedule() {
    clearInterval(S.timer);
    S.timer = 0;
    const ms = INTERVAL[S.refresh];
    if (ms && !S.closed) S.timer = setInterval(() => tick(false), ms);
    document.body.classList.toggle('manual', S.refresh === 'manual');
  }

  async function tick(force) {
    if (S.closed || (S.paused && !force) || !S.layout || S.dragging || !S.settings) return;
    if (S.busy) {
      if (force) S.pendingForce = true;
      return;
    }
    S.busy = true;
    const seq = S.captureSeq;
    let buf;
    try {
      buf = await api.invoke('box:capture', { max: MAX_EDGE });
    } catch (err) {
      console.error('[box] capture failed', err);
      S.busy = false;
      S.pendingForce = false;
      if (!S.closed) { S.starting = false; S.error = true; renderChips(); }
      return;
    }
    S.busy = false;
    if (S.closed || S.dragging || (S.paused && !force)) {
      S.pendingForce = false;
      return;
    }
    if (S.captureSeq !== seq) {
      if (S.pendingForce) { S.pendingForce = false; tick(true); }
      return;
    }
    if (!buf || buf.byteLength < 8) {
      S.starting = false; S.error = true; renderChips();
      return;
    }
    const head = new DataView(buf, 0, 8);
    const tw = head.getUint32(0, true), th = head.getUint32(4, true);
    if (!tw || !th || buf.byteLength < 8 + tw * th * 4) {
      S.starting = false; S.error = true; renderChips();
      return;
    }
    const data = new Uint8ClampedArray(buf, 8, tw * th * 4);
    const samples = Palette.samplePixels(data, tw, th, { x: 0, y: 0, w: tw, h: th }, 20000);
    if (!force && !S.pendingForce && !S.error && sameSamples(previousSamples, samples)) return;
    const colors = Palette.extract(samples, { count: S.settings.colorCount, algorithm: S.settings.algorithm, merge: S.settings.mergeDelta });
    previousSamples = samples;
    const recovered = S.error;
    S.starting = false; S.error = false;
    const key = colors.map((c) => `${Palette.hex(c)}:${c.share}`).join(',');
    if (key !== S.key || force || recovered) {
      const changed = S.key && key !== S.key;
      S.key = key;
      S.colors = colors;
      renderChips();
      reportState();
      if (changed) { el.bar.classList.add('flash'); setTimeout(() => el.bar.classList.remove('flash'), 220); }
    }
    if (S.pendingForce) {
      S.pendingForce = false;
      tick(true);
    }
  }

  // ------------------------------------------------------------ rendering
  function renderAll() {
    clearTimeout(S.copyTimer); S.copyTimer = 0;
    I18N.apply();
    el.label.textContent = I18N.t('box.label', { n: S.no });
    el.copy.innerHTML = `${window.ICONS.copy}<span>${window.esc(I18N.t('box.copy'))}</span>`;
    renderPause();
    renderMeta();
    renderChips();
    document.querySelectorAll('#refresh button').forEach((b) => b.classList.toggle('on', b.dataset.r === S.refresh));
  }

  function renderMeta() {
    if (!S.layout) return;
    const status = S.paused ? I18N.t('box.paused') : I18N.t('box.live');
    el.meta.textContent = `${pxSize()[0]}×${pxSize()[1]} · ${status}`;
  }

  function renderPause() {
    el.pause.innerHTML = S.paused ? window.ICONS.play : window.ICONS.pause;
    el.pause.title = I18N.t(S.paused ? 'box.resume' : 'box.pause');
    document.body.classList.toggle('paused', S.paused);
  }

  function renderMsg() {
    if (S.noteErr) {
      el.msg.textContent = S.noteErr;
      el.msg.classList.add('err');
      return;
    }
    el.msg.classList.toggle('err', S.error);
    el.msg.textContent = S.error ? I18N.t('box.captureError') : S.starting && !S.colors.length ? I18N.t('box.starting') : '';
  }

  function showError(text) {
    S.noteErr = text;
    renderMsg();
    clearTimeout(S.msgTimer);
    S.msgTimer = setTimeout(() => { S.msgTimer = 0; S.noteErr = ''; renderMsg(); }, 2000);
  }

  function renderChips() {
    renderMsg();
    el.chips.innerHTML = '';
    S.colors.forEach((c, i) => {
      const hex = Palette.hex(c);
      const d = document.createElement('div');
      d.className = 'chip';
      d.title = `${window.ColorName.name(c, I18N.lang)} · ${c.share}%`;
      d.innerHTML = `<i style="background:${hex}"></i><span class="mono">${hex}</span>`;
      d.addEventListener('click', () => copyOne(i));
      el.chips.append(d);
    });
    el.copy.disabled = !S.colors.length;
  }

  function reportState() {
    if (S.closed) return;
    api.send('box:state', { paused: S.paused, colors: S.colors.map((c) => Palette.hex(c)) });
  }

  // ------------------------------------------------------------ actions
  function flashCopy() {
    const span = el.copy.querySelector('span');
    if (!span) return;
    span.textContent = I18N.t('box.copied');
    clearTimeout(S.copyTimer);
    S.copyTimer = setTimeout(() => {
      S.copyTimer = 0;
      const cur = el.copy.querySelector('span');
      if (cur) cur.textContent = I18N.t('box.copy');
    }, 1200);
  }

  async function copyAll() {
    if (!S.colors.length || !S.settings) return;
    const colors = [...S.colors];
    try {
      await api.invoke('clipboard:write', window.Formats.formatAll(colors, S.settings.copyFormat));
      if (S.closed) return;
      api.send('box:history', { colors, size: pxSize() });
      flashCopy();
    } catch (err) {
      console.error('[box] clipboard write failed', err);
      if (!S.closed) showError(I18N.t('toast.copyFailed'));
    }
  }

  async function copyOne(i) {
    if (!S.colors[i] || !S.settings) return;
    const colors = [...S.colors];
    try {
      await api.invoke('clipboard:write', window.Formats.formatOne(colors, i, S.settings.copyFormat));
      if (S.closed) return;
      flashCopy();
      api.send('box:history', { colors, size: pxSize() });
    } catch (err) {
      console.error('[box] clipboard write failed', err);
      if (!S.closed) showError(I18N.t('toast.copyFailed'));
    }
  }

  async function saveToLibrary() {
    if (!S.colors.length || S.saving || S.closed) return;
    S.saving = true;
    const b = $('#save');
    b.disabled = true;
    try {
      await api.invoke('library:op', 'addPalette', {
        name: window.Widgets.defaultPaletteName(), colors: window.Widgets.toStored(S.colors), source: 'box',
        size: pxSize(),
      });
      if (S.closed) return;
      b.classList.add('done');
      b.title = I18N.t('box.saved');
      clearTimeout(S.saveTimer);
      S.saveTimer = setTimeout(() => { S.saveTimer = 0; b.classList.remove('done'); b.title = I18N.t('box.save'); }, 1500);
    } catch (err) {
      console.error('[box] save failed', err);
      if (!S.closed) showError(I18N.saveError(err));
    } finally {
      S.saving = false;
      b.disabled = false;
    }
  }

  function togglePause() {
    S.paused = !S.paused;
    S.captureSeq += 1;
    renderPause();
    renderMeta();
    reportState();
    if (!S.paused) tick(true);
  }

  function cleanup() {
    S.closed = true;
    clearInterval(S.timer); S.timer = 0;
    clearTimeout(S.copyTimer); S.copyTimer = 0;
    clearTimeout(S.saveTimer); S.saveTimer = 0;
    clearTimeout(S.msgTimer); S.msgTimer = 0;
    if (S.hitsFrame) { cancelAnimationFrame(S.hitsFrame); S.hitsFrame = 0; }
    endDrag(false);
  }

  function closeBox() {
    cleanup();
    api.send('box:close');
  }

  el.copy.addEventListener('click', copyAll);
  $('#save').addEventListener('click', saveToLibrary);
  el.pause.addEventListener('click', togglePause);
  $('#close').addEventListener('click', closeBox);
  $('#refreshNow').addEventListener('click', () => tick(true));
  el.pin.addEventListener('click', () => {
    S.pinned = !S.pinned;
    el.pin.classList.toggle('on', S.pinned);
    api.send('box:pin', S.pinned);
  });
  document.querySelectorAll('#refresh button').forEach((b) => b.addEventListener('click', () => {
    S.refresh = b.dataset.r;
    document.querySelectorAll('#refresh button').forEach((x) => x.classList.toggle('on', x === b));
    schedule();
  }));

  // ------------------------------------------------------------ move / resize
  // The window lets the mouse through except over .hit parts (Rust checks the cursor against
  // the rects from reportHits), so the area inside the frame stays usable.
  function beginDrag(e, type, dir) {
    if (e.button !== 0 || !S.layout || S.closed) return;
    e.preventDefault();
    S.captureSeq += 1;
    S.pointerId = e.pointerId;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    S.dragging = { type, dir, sx: e.screenX, sy: e.screenY, r0: { ...S.layout.rect }, target: e.currentTarget, pending: null, raf: 0 };
    api.send('box:drag', true);
  }

  function endDrag(shouldTick = true) {
    const d = S.dragging;
    if (!d) return;
    S.dragging = null;
    if (d.raf) { cancelAnimationFrame(d.raf); d.raf = 0; }
    if (S.pointerId != null) {
      try { d.target.releasePointerCapture(S.pointerId); } catch {}
      S.pointerId = null;
    }
    const last = d.pending;
    d.pending = null;
    if (last && !S.closed) api.send('box:set-rect', last);
    if (!S.closed) api.send('box:drag', false);
    if (shouldTick && !S.closed && !S.paused) setTimeout(() => tick(true), 60);
  }

  el.tab.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) beginDrag(e, 'move'); });
  el.frame.querySelectorAll('i').forEach((h) => h.addEventListener('pointerdown', (e) => beginDrag(e, 'resize', h.dataset.h)));

  window.addEventListener('pointermove', (e) => {
    const d = S.dragging;
    if (!d) return;
    const dx = e.screenX - d.sx, dy = e.screenY - d.sy;
    let r;
    if (d.type === 'move') r = { ...d.r0, x: d.r0.x + dx, y: d.r0.y + dy };
    else {
      let x1 = d.r0.x, y1 = d.r0.y, x2 = d.r0.x + d.r0.w, y2 = d.r0.y + d.r0.h;
      if (d.dir.includes('w')) x1 = Math.min(x1 + dx, x2 - 16);
      if (d.dir.includes('e')) x2 = Math.max(x2 + dx, x1 + 16);
      if (d.dir.includes('n')) y1 = Math.min(y1 + dy, y2 - 16);
      if (d.dir.includes('s')) y2 = Math.max(y2 + dy, y1 + 16);
      r = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    d.pending = r;
    if (!d.raf) {
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        if (d.pending && S.dragging === d) {
          api.send('box:set-rect', d.pending);
          d.pending = null;
        }
      });
    }
  });

  window.addEventListener('pointerup', () => endDrag(true));
  window.addEventListener('pointercancel', () => endDrag(true));
  window.addEventListener('blur', () => endDrag(true));
  window.addEventListener('beforeunload', cleanup);

  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey) return;
    if (e.key === 'Escape') { e.preventDefault(); closeBox(); return; }
    const isC = e.key.toLowerCase() === 'c' || (!/^[a-z0-9]$/i.test(e.key) && e.code === 'KeyC');
    if (isC) { e.preventDefault(); copyAll(); }
  });
})();
