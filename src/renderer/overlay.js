'use strict';
/* Full-screen capture overlay: drag / fixed-box / full-screen selection over a frozen screenshot. */
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, Palette, ColorName, I18N, Formats, Widgets } = window;
  const FMTS = Formats.COPY;
  const FMT_LABEL = Formats.LABEL;
  const MODES = ['drag', 'box', 'screen'];
  // One sampling budget for the live preview and the result, so both give the same palette.
  const SAMPLES = 40000;

  const el = {
    body: document.body, bg: $('#bg'), sel: $('#sel'), size: $('#size'), crossH: $('#crossH'), crossV: $('#crossV'),
    guideTitle: $('#guideTitle'), guideBody: $('#guideBody'), loupe: $('#loupe'), loupeC: $('#loupeC'),
    loupeSw: $('#loupeSw'), loupeHex: $('#loupeHex'), loupeXY: $('#loupeXY'), live: $('#live'), result: $('#result'),
    chips: $('#chips'), resSize: $('#resSize'), toast: $('#toast'), toastText: $('#toastText'), hints: $('#hints'),
    cCount: $('#cCount'), fmtBtn: $('#fmtBtn'),
  };
  const bgx = el.bg.getContext('2d');
  const lx = el.loupeC.getContext('2d');

  const S = {
    token: 0, phase: 'hidden', mode: 'drag', settings: null, bounds: null,
    rgba: null, imgW: 0, imgH: 0, scale: 1,
    cursor: { x: 0, y: 0 }, prev: { x: 0, y: 0 },
    sel: null, anchor: null, grab: null, kind: 'area', colors: [],
    keys: { shift: false, alt: false, space: false },
    frame: 0, toastTimer: 0, readyTimer: 0, moved: false, view: 'palette',
    checked: new Set(), live: { seq: 0, id: 0, busy: false, pending: null, key: '' },
    liveRenderKey: '', extractedKey: '', pointerId: null, saving: false,
    inFlightPatch: null, pendingPatch: null, savingSettings: false,
  };
  const extractOpts = () => ({ count: S.settings.colorCount, algorithm: S.settings.algorithm, merge: S.settings.mergeDelta });
  const extractKey = (s = S.settings) => (s ? `${s.colorCount}:${s.algorithm}:${s.mergeDelta}` : '');

  // Preview extraction runs in a worker with the same code and inputs as the final result,
  // so the preview for a selection is exactly the result for that selection; dragging stays smooth.
  const worker = new Worker('extract-worker.js');
  function flushLive() {
    if (!S.live.pending) return;
    const p = S.live.pending;
    S.live.pending = null;
    if (p.token === S.token && (S.phase === 'dragging' || S.phase === 'moving' || S.phase === 'adjusting')) postLive(p);
  }
  worker.onmessage = (e) => {
    S.live.busy = false;
    const d = e.data || {};
    const live = S.phase === 'dragging' || S.phase === 'moving' || S.phase === 'adjusting';
    if (live && d.token === S.token && d.id === S.live.id && !d.stale && !d.error) {
      S.colors = d.colors;
      drawLive(true);
    }
    flushLive();
  };
  worker.onerror = (err) => {
    console.error('[overlay] extract worker error', err);
    S.live.busy = false;
    flushLive();
  };
  function postLive(job) {
    if (S.live.busy) { S.live.pending = job; return; }
    S.live.busy = true;
    S.live.id = job.id;
    worker.postMessage(job);
  }
  function requestLive(r) {
    if (!S.settings || !S.rgba) return;
    const s = S.scale;
    const rect = { x: r.x * s, y: r.y * s, w: r.w * s, h: r.h * s };
    const key = `${extractKey()}|${[rect.x, rect.y, rect.w, rect.h].map((v) => v.toFixed(2)).join(',')}`;
    if (key === S.live.key) return;
    S.live.key = key;
    S.live.seq += 1;
    postLive({ type: 'extract', id: S.live.seq, token: S.token, rect, max: SAMPLES, opts: extractOpts() });
  }

  /** Colours the user ticked (all by default). Copy, save, export, float and image use these. */
  const picked = () => S.colors.filter((_, i) => S.checked.has(i));
  function resetChecks() { S.checked = new Set(S.colors.map((_, i) => i)); }
  const modalOpen = () => Boolean(document.querySelector('.md-wrap'));

  function releasePointer() {
    if (S.pointerId != null) {
      try { document.body.releasePointerCapture(S.pointerId); } catch {}
      S.pointerId = null;
    }
  }

  function resetTransient() {
    clearTimeout(S.readyTimer); S.readyTimer = 0;
    clearTimeout(S.toastTimer); S.toastTimer = 0;
    if (S.frame) { cancelAnimationFrame(S.frame); S.frame = 0; }
    el.toast.classList.remove('show', 'err');
    Widgets.closeMenu();
    Widgets.closeModal();
    releasePointer();
    S.grab = null; S.anchor = null; S.saving = false;
    S.keys = { shift: false, alt: false, space: false };
    S.checked.clear();
    S.live.pending = null; S.live.key = ''; S.live.seq += 1; S.live.id = 0;
    S.liveRenderKey = ''; S.extractedKey = '';
    el.body.classList.remove('over-sel');
  }

  document.querySelectorAll('.mi').forEach((m) => { m.innerHTML = window.ICONS[m.dataset.icon] || ''; });
  $('#closeBtn').innerHTML = window.ICONS.close;

  // ------------------------------------------------------------ lifecycle
  api.on('overlay:init', async (p) => {
    const token = p.token;
    S.token = token;
    resetTransient();
    S.settings = p.settings;
    // bounds: x/y are the display origin in physical pixels, width/height are CSS pixels.
    S.bounds = p.display.bounds;
    S.mode = MODES.includes(p.mode) ? p.mode : 'drag';
    let buf;
    try {
      buf = await api.invoke('overlay:image', { token });
    } catch (err) {
      console.error('[overlay] image load failed', err);
      return;
    }
    if (S.token !== token) return;
    const { width, height } = p.image || {};
    if (!width || !height || !buf || buf.byteLength !== width * height * 4) {
      console.error('[overlay] invalid image buffer');
      return;
    }
    const rgba = new Uint8ClampedArray(buf);
    S.rgba = rgba; S.imgW = width; S.imgH = height;
    S.scale = S.bounds && S.bounds.width > 0 ? width / S.bounds.width : 1;
    worker.postMessage({ type: 'image', token, rgba, width, height });
    S.live.key = '';
    el.bg.width = width; el.bg.height = height;
    bgx.putImageData(new ImageData(rgba, width, height), 0, 0);
    S.cursor = { x: (p.cursor.x - S.bounds.x) / S.scale, y: (p.cursor.y - S.bounds.y) / S.scale };
    S.moved = false;
    el.body.classList.remove('moved');
    toIdle();
    syncToolbar();
    // A hidden webview may not run animation frames, so don't wait on one.
    S.readyTimer = setTimeout(() => {
      S.readyTimer = 0;
      if (S.token === token && S.phase !== 'hidden') api.send('overlay:ready', token);
    }, 30);
  });

  api.on('overlay:reset', (token) => {
    if (token && S.token && token !== S.token) return;
    S.token = 0;
    S.phase = 'hidden';
    resetTransient();
    el.body.dataset.phase = 'hidden';
    el.body.classList.remove('moved');
    el.live.style.display = 'none';
    el.result.style.display = 'none';
    el.sel.style.display = 'none';
    el.size.style.display = 'none';
    S.rgba = null; S.sel = null; S.colors = [];
    el.bg.width = 1; el.bg.height = 1;
    worker.postMessage({ type: 'image', token: 0, rgba: null });
  });

  api.on('overlay:clear-selection', () => { if (S.phase !== 'hidden') toIdle(); });
  api.on('overlay:mode', (m) => { if (S.phase !== 'hidden') setMode(m, false); });
  api.on('settings:changed', (s) => {
    const merged = { ...s, ...(S.inFlightPatch || {}), ...(S.pendingPatch || {}) };
    const prevKey = S.extractedKey;
    S.settings = merged;
    syncToolbar();
    if (S.phase === 'result' && S.kind === 'area' && extractKey(merged) !== prevKey) {
      S.live.key = '';
      S.colors = extract(S.sel, SAMPLES);
      S.extractedKey = extractKey(merged);
      resetChecks();
      drawResult();
    } else if (S.phase === 'result') {
      drawResult();
    }
  });
  document.addEventListener('i18n', () => {
    S.liveRenderKey = '';
    if (S.settings) syncToolbar();
    renderGuide();
    renderHints();
    if (S.phase === 'result') drawResult();
  });

  // ------------------------------------------------------------ helpers
  const W = () => window.innerWidth;
  const H = () => window.innerHeight;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = () => S.settings.copyFormat;

  function clampRect(r) {
    const x = clamp(r.x, 0, W()), y = clamp(r.y, 0, H());
    const x2 = clamp(r.x + r.w, 0, W()), y2 = clamp(r.y + r.h, 0, H());
    return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
  }

  /** Selection -> global physical pixels (what Rust stores and captures). */
  function toScreen(r) {
    const s = S.scale;
    return { x: Math.round(S.bounds.x + r.x * s), y: Math.round(S.bounds.y + r.y * s), w: Math.round(r.w * s), h: Math.round(r.h * s) };
  }

  function pxSize(r) { return [Math.round(r.w * S.scale), Math.round(r.h * S.scale)]; }

  function extract(r, max) {
    if (!r || r.w < 1 || r.h < 1 || !S.rgba) return [];
    const s = S.scale;
    const samples = Palette.samplePixels(S.rgba, S.imgW, S.imgH, { x: r.x * s, y: r.y * s, w: r.w * s, h: r.h * s }, max);
    return Palette.extract(samples, extractOpts());
  }

  function pixelAt(x, y) {
    const px = clamp(Math.floor(x * S.scale), 0, S.imgW - 1), py = clamp(Math.floor(y * S.scale), 0, S.imgH - 1);
    const i = (py * S.imgW + px) * 4;
    return { r: S.rgba[i], g: S.rgba[i + 1], b: S.rgba[i + 2] };
  }

  function insideSel(p) {
    const r = S.sel;
    return r && S.kind === 'area' && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }

  // ------------------------------------------------------------ phases
  function setPhase(p) {
    S.phase = p;
    el.body.dataset.phase = p;
    el.body.dataset.mode = S.mode;
    renderHints();
    requestRender();
  }

  function toIdle() {
    Widgets.closeMenu();
    releasePointer();
    S.sel = null; S.grab = null; S.colors = []; S.kind = 'area';
    S.extractedKey = ''; S.live.pending = null; S.live.key = ''; S.liveRenderKey = '';
    el.body.classList.remove('over-sel');
    el.live.style.display = 'none';
    el.result.style.display = 'none';
    renderGuide();
    setPhase('idle');
  }

  function setMode(m, notify = true) {
    if (!MODES.includes(m)) return;
    S.mode = m;
    if (notify) api.send('overlay:mode', m);
    syncToolbar();
    toIdle();
  }

  function finalize() {
    const r = S.sel;
    if (!r || r.w < 2 || r.h < 2) { toIdle(); return; }
    if (S.mode === 'box') { createBox(); return; }
    el.live.style.display = 'none';
    S.kind = 'area';
    S.colors = extract(r, SAMPLES);
    S.extractedKey = extractKey();
    resetChecks();
    setPhase('result');
    drawResult();
    if (S.settings && S.settings.autoCopy) copyAll(true);
  }

  function pickPoint(p) {
    if (!S.rgba) { toIdle(); return; }
    el.live.style.display = 'none';
    S.kind = 'point';
    S.sel = { x: p.x, y: p.y, w: 0, h: 0 };
    S.colors = [{ ...pixelAt(p.x, p.y), count: 1, share: 100 }];
    S.extractedKey = '';
    resetChecks();
    setPhase('result');
    drawResult();
    if (S.settings && S.settings.autoCopy) copyAll(true);
  }

  function selectScreen() {
    api.send('overlay:claim');
    S.sel = { x: 0, y: 0, w: W(), h: H() };
    S.mode = 'screen';
    finalize();
  }

  // ------------------------------------------------------------ actions
  function toast(text, isError = false) {
    const badge = el.toast.querySelector('b');
    if (badge) badge.textContent = isError ? '!' : '✓';
    el.toast.classList.toggle('err', isError);
    el.toastText.textContent = text;
    el.toast.classList.add('show');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => { S.toastTimer = 0; el.toast.classList.remove('show'); }, isError ? 2400 : 1800);
  }

  const resultSize = () => (S.kind === 'point' ? [1, 1] : S.sel ? pxSize(S.sel) : [0, 0]);

  /** Manual copies are what goes into recent history (auto copy does not). */
  function remember(colors, size = resultSize()) {
    if (colors.length) api.send('history:add', { source: 'drag', colors, size });
  }

  async function copyAll(auto = false) {
    const colors = picked();
    if (!colors.length) { if (!auto) toast(I18N.t('toast.noneSelected')); return; }
    const token = S.token;
    const f = fmt();
    const size = resultSize();
    const text = Formats.formatAll(colors, f);
    try {
      if (auto) {
        await api.invoke('overlay:auto-copy', { token, text, colors, size });
      } else {
        await api.invoke('clipboard:write', text);
      }
      if (S.token !== token || S.phase === 'hidden') return;
      const msg = I18N.t('toast.copiedAll', { fmt: FMT_LABEL[f], n: colors.length });
      toast(auto ? `${msg} · ${I18N.t('toast.autoCopy')}` : msg);
      if (!auto) remember(colors, size);
    } catch (err) {
      console.error('[overlay] clipboard write failed', err);
      if (S.token === token && S.phase !== 'hidden') toast(I18N.t('toast.copyFailed'), true);
    }
  }

  async function copyOne(i) {
    if (!S.colors[i]) return;
    const token = S.token;
    const text = Formats.formatOne(S.colors, i, fmt());
    const toRemember = picked().length ? picked() : [S.colors[i]];
    const size = resultSize();
    try {
      await api.invoke('clipboard:write', text);
      if (S.token !== token || S.phase === 'hidden') return;
      toast(I18N.t('toast.copiedOne', { value: text }));
      remember(toRemember, size);
    } catch (err) {
      console.error('[overlay] clipboard write failed', err);
      if (S.token === token && S.phase !== 'hidden') toast(I18N.t('toast.copyFailed'), true);
    }
  }

  function toggleCheck(i) {
    if (S.checked.has(i)) S.checked.delete(i); else S.checked.add(i);
    drawResult();
  }

  function toggleAll() {
    if (S.checked.size === S.colors.length) S.checked.clear(); else resetChecks();
    drawResult();
  }
  function selectAll() { resetChecks(); drawResult(); }
  function selectNone() { S.checked.clear(); drawResult(); }
  function invertSelection() {
    S.checked = new Set(S.colors.map((_, i) => i).filter((i) => !S.checked.has(i)));
    drawResult();
  }

  async function copyImage() {
    const colors = picked();
    if (!colors.length) { toast(I18N.t('toast.noneSelected')); return; }
    const token = S.token;
    const size = resultSize();
    try {
      const ok = await Widgets.copyImage(colors);
      if (!ok || S.token !== token || S.phase === 'hidden') return;
      toast(I18N.t('toast.imageCopied'));
      remember(colors, size);
    } catch (err) {
      console.error('[overlay] copy image failed', err);
      if (S.token === token && S.phase !== 'hidden') toast(I18N.t('toast.copyFailed'), true);
    }
  }

  function floatPalette() {
    const colors = picked();
    if (!colors.length) { toast(I18N.t('toast.noneSelected')); return; }
    api.send('float:open', { name: Widgets.defaultPaletteName(), colors: Widgets.toStored(colors) });
    close();
  }

  async function saveToLibrary() {
    if (!S.colors.length || S.saving || modalOpen()) return;
    const colors = picked();
    if (!colors.length) { toast(I18N.t('toast.noneSelected')); return; }
    const token = S.token;
    const size = resultSize();
    const defaultName = Widgets.defaultPaletteName();
    S.saving = true;
    try {
      const lib = await api.invoke('library:get');
      if (S.token !== token || S.phase !== 'result') return;
      const res = await Widgets.modal({
        title: I18N.t('result.save'),
        input: { value: defaultName, placeholder: I18N.t('library.name') },
        select: {
          options: [{ value: '', label: I18N.t('library.unsorted') }, ...lib.projects.map((p) => ({ value: p.id, label: p.name }))],
          value: '',
        },
        confirm: I18N.t('library.save'),
      });
      if (!res || S.token !== token || S.phase !== 'result') return;
      const chosen = picked();
      const toSave = chosen.length ? chosen : colors;
      await api.invoke('library:op', 'addPalette', {
        name: res.value.trim() || defaultName,
        projectId: res.select || null,
        colors: Widgets.toStored(toSave),
        source: 'drag',
        size,
      });
      if (S.token === token && S.phase !== 'hidden') toast(I18N.t('toast.saved'));
    } catch (err) {
      console.error('[overlay] save to library failed', err);
      if (S.token === token && S.phase !== 'hidden') toast(I18N.saveError(err), true);
    } finally {
      S.saving = false;
    }
  }

  /** Every secondary action of the result lives in this one menu. */
  function openActionMenu() {
    if (!S.colors.length || S.saving || modalOpen()) return;
    const colors = picked();
    const none = !colors.length;
    const token = S.token;
    Widgets.dropdown($('#aMenu'), [
      { label: I18N.t('result.reselect'), onClick: toIdle },
      { label: I18N.t('result.toBox'), hint: 'B', onClick: createBox, disabled: S.kind === 'point' },
      'sep',
      { label: I18N.t('result.float'), hint: 'F', onClick: floatPalette, disabled: none },
      { label: I18N.t('export.copyImage'), hint: 'I', onClick: copyImage, disabled: none },
      { label: I18N.t('result.save'), hint: 'S', onClick: saveToLibrary, disabled: none },
      'sep',
      { heading: I18N.t('export.heading') },
      ...Widgets.fileExportItems(colors, '', (res) => {
        if (S.token !== token || S.phase === 'hidden') return;
        if (res && res.ok) toast(I18N.t('toast.exported'));
        else if (res && res.error) toast(I18N.t('toast.exportFailed'), true);
      }).map((it) => ({ ...it, disabled: none })),
    ], { alignRight: true });
  }

  function setView(v) {
    S.view = v;
    if (S.phase === 'result') drawResult();
  }

  function resultPayload() {
    if (S.phase !== 'result' || !S.colors.length || !S.sel) return null;
    return { kind: S.kind, rect: toScreen(S.sel), size: S.kind === 'point' ? [1, 1] : pxSize(S.sel), colors: S.colors };
  }

  function close() {
    const payload = resultPayload();
    S.token = 0;
    S.phase = 'hidden';
    resetTransient();
    api.send('overlay:close', payload);
  }

  function createBox() {
    const r = S.sel;
    const minSize = S.phase === 'result' ? 2 : 8;
    if (!r || r.w < minSize || r.h < minSize) { toIdle(); return; }
    const colors = S.colors.length ? S.colors : extract(r, SAMPLES);
    const payload = { rect: toScreen(r), colors, size: pxSize(r) };
    S.token = 0;
    S.phase = 'hidden';
    resetTransient();
    api.send('overlay:create-box', payload);
  }

  function enqueueSettings(patch) {
    S.pendingPatch = S.pendingPatch ? { ...S.pendingPatch, ...patch } : { ...patch };
    if (S.savingSettings) return;
    S.savingSettings = true;
    (async () => {
      try {
        while (S.pendingPatch) {
          const next = S.pendingPatch;
          S.pendingPatch = null;
          S.inFlightPatch = next;
          const res = await api.invoke('settings:set', next);
          S.inFlightPatch = null;
          if (res && res.settings && !S.pendingPatch) {
            S.settings = res.settings;
            syncToolbar();
          }
        }
      } catch (err) {
        console.error('[overlay] settings save failed', err);
        S.inFlightPatch = null;
        S.pendingPatch = null;
        if (S.phase !== 'hidden') toast(I18N.t('toast.actionFailed'), true);
      } finally {
        S.inFlightPatch = null;
        S.savingSettings = false;
      }
    })();
  }

  function setFormat(f) {
    if (!S.settings || !FMTS.includes(f)) return;
    if (f === S.settings.copyFormat) return;
    S.settings = { ...S.settings, copyFormat: f };
    enqueueSettings({ copyFormat: f });
    syncToolbar();
    if (S.phase === 'result') drawResult();
  }

  function setCount(n) {
    if (!S.settings) return;
    n = clamp(n, 3, 12);
    if (n === S.settings.colorCount) return;
    S.settings = { ...S.settings, colorCount: n };
    syncToolbar();
    enqueueSettings({ colorCount: n });
    S.live.key = '';
    if (S.phase === 'result' && S.kind === 'area') {
      S.colors = extract(S.sel, SAMPLES);
      S.extractedKey = extractKey();
      resetChecks();
      drawResult();
    }
  }

  /** Similar-colour merging, ΔE 0 (off) … 40 in steps of 2 — a stepper like the colour count. */
  function setMerge(n) {
    if (!S.settings) return;
    n = clamp(n, 0, 40);
    if (n === S.settings.mergeDelta) return;
    S.settings = { ...S.settings, mergeDelta: n };
    syncToolbar();
    enqueueSettings({ mergeDelta: n });
    S.live.key = '';
    if (S.phase === 'result' && S.kind === 'area') {
      S.colors = extract(S.sel, SAMPLES);
      S.extractedKey = extractKey();
      resetChecks();
      drawResult();
    }
  }

  // ------------------------------------------------------------ rendering
  function requestRender() {
    if (S.frame || S.phase === 'hidden') return;
    S.frame = requestAnimationFrame(() => {
      S.frame = 0;
      render();
    });
  }

  function render() {
    if (S.phase === 'hidden') return;
    const live = S.phase === 'dragging' || S.phase === 'moving' || S.phase === 'adjusting';
    if (live && S.sel && S.sel.w >= 2 && S.sel.h >= 2) requestLive(S.sel);
    drawSel();
    drawCursorUI();
    drawLive(live);
    if (S.phase === 'result') place(el.result);
  }

  function drawSel() {
    const r = S.sel;
    const show = r && S.phase !== 'idle' && (S.kind === 'point' || r.w > 0 || r.h > 0);
    el.sel.style.display = show ? 'block' : 'none';
    $('#dim').style.display = show ? 'none' : 'block';
    if (!show) { el.size.style.display = 'none'; return; }
    el.sel.classList.toggle('result', S.phase === 'result' || S.phase === 'moving' || S.phase === 'adjusting');
    el.sel.classList.toggle('point', S.kind === 'point');
    Object.assign(el.sel.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    if (S.kind === 'point') { el.size.style.display = 'none'; return; }
    const [pw, ph] = pxSize(r);
    el.size.textContent = `${pw} × ${ph} · ${(pw * ph).toLocaleString(I18N.lang)} px`;
    el.size.style.display = 'block';
    const top = r.y - 32 >= 0 ? r.y - 32 : r.y + 6;
    el.size.style.left = `${clamp(r.x, 4, W() - el.size.offsetWidth - 4)}px`;
    el.size.style.top = `${top}px`;
  }

  function drawCursorUI() {
    const screenIdle = S.mode === 'screen' && S.phase === 'idle';
    const showCross = !screenIdle && (S.phase === 'idle' || S.phase === 'dragging');
    const showLoupe = !screenIdle && (S.phase === 'idle' || S.phase === 'dragging' || S.phase === 'adjusting');
    const { x, y } = S.cursor;
    if (showCross) {
      el.crossH.style.top = `${Math.round(y)}px`;
      el.crossV.style.left = `${Math.round(x)}px`;
    }
    if (!showLoupe || !S.rgba) return;
    const C = 14, half = 5; // 11×11 pixels, 14px each
    const cx = Math.floor(x * S.scale), cy = Math.floor(y * S.scale);
    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) {
        const px = clamp(cx + dx, 0, S.imgW - 1), py = clamp(cy + dy, 0, S.imgH - 1);
        const i = (py * S.imgW + px) * 4;
        lx.fillStyle = `rgb(${S.rgba[i]},${S.rgba[i + 1]},${S.rgba[i + 2]})`;
        lx.fillRect((dx + half) * C, (dy + half) * C, C, C);
      }
    }
    lx.lineWidth = 1;
    lx.strokeStyle = 'rgba(0,0,0,.8)';
    lx.strokeRect(half * C - 0.5, half * C - 0.5, C + 1, C + 1);
    lx.strokeStyle = '#fff';
    lx.lineWidth = 2;
    lx.strokeRect(half * C + 1, half * C + 1, C - 2, C - 2);
    const c = pixelAt(x, y);
    const hex = Palette.hex(c);
    el.loupeSw.style.background = hex;
    el.loupeHex.textContent = hex;
    el.loupeXY.textContent = `${cx}, ${cy}`;
    const lw = 176, lh = 196;
    let lxp = x + 24, lyp = y + 24;
    if (lxp + lw > W() - 8) lxp = x - 24 - lw;
    if (lyp + lh > H() - 8) lyp = y - 24 - lh;
    el.loupe.style.left = `${clamp(lxp, 8, Math.max(8, W() - lw - 8))}px`;
    el.loupe.style.top = `${clamp(lyp, 8, Math.max(8, H() - lh - 8))}px`;
  }

  function drawLive(show) {
    if (!show || !S.colors.length || S.mode === 'box') { el.live.style.display = 'none'; return; }
    const renderKey = `${I18N.lang}:${S.colors.map(Palette.hex).join(',')}`;
    if (renderKey !== S.liveRenderKey) {
      S.liveRenderKey = renderKey;
      el.live.innerHTML = S.colors.map((c) => {
        const hex = Palette.hex(c);
        return `<div class="chip"><i style="background:${hex}"></i><span class="mono">${hex}</span></div>`;
      }).join('') + `<div class="tag"><i></i>${window.esc(I18N.t('overlay.preview'))}</div>`;
    }
    el.live.style.display = 'flex';
    place(el.live);
  }

  function drawResult() {
    if (!S.sel || !S.settings) return;
    const n = S.colors.length;
    const cols = Math.max(1, Math.min(n, 6));
    const contrastView = S.view === 'contrast' && n > 0;
    el.result.classList.toggle('view-contrast', contrastView);
    document.querySelectorAll('#viewTabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === (contrastView ? 'contrast' : 'palette')));
    const cell = n > 8 ? 34 : 42;
    const matrixW = (n + 2) * (cell + 3) + cell + 8 + 30;
    const desiredW = Math.max(580, contrastView ? matrixW : cols * 88 + 30);
    el.result.style.width = `${Math.min(Math.max(320, W() - 24), desiredW)}px`;
    if (contrastView) $('#contrast').innerHTML = Widgets.contrastMatrix(S.colors, { cell });
    el.chips.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    el.chips.innerHTML = '';
    const names = fmt() === 'tailwind' ? Formats.tokenNames(S.colors) : null;
    S.colors.forEach((c, i) => {
      const hex = Palette.hex(c);
      const d = document.createElement('div');
      d.className = `pc${S.checked.has(i) ? '' : ' off'}`;
      d.title = I18N.t('result.copyHint');
      d.innerHTML = `<i style="background:${hex}">${i < 9 ? `<u>${i + 1}</u>` : ''}<s class="ck" title="${window.esc(I18N.t('result.check'))}"></s></i><b></b><span class="mono"></span><em class="mono"></em>`;
      d.querySelector('.ck').addEventListener('click', (e) => { e.stopPropagation(); toggleCheck(i); });
      d.querySelector('b').textContent = ColorName.name(c, I18N.lang);
      d.querySelector('span').textContent = Formats.chipValue(c, fmt(), i, names);
      d.querySelector('em').textContent = `${c.share}%`;
      d.addEventListener('click', () => copyOne(i));
      el.chips.append(d);
    });
    if (S.kind === 'point') {
      el.resSize.textContent = `· ${I18N.t('overlay.point')} ${Math.floor(S.sel.x * S.scale)}, ${Math.floor(S.sel.y * S.scale)}`;
    } else {
      const [pw, ph] = pxSize(S.sel);
      el.resSize.textContent = `· ${pw}×${ph}`;
    }
    document.querySelectorAll('#fmtTabs button').forEach((b) => b.classList.toggle('on', b.dataset.fmt === fmt()));
    const all = S.checked.size === S.colors.length;
    $('#aCopy').querySelector('span:not(.mi)').textContent = all ? I18N.t('result.copyAll') : I18N.t('result.copySelected', { n: S.checked.size });
    $('#aCopy').disabled = S.checked.size === 0;
    $('#aAll').disabled = all;
    $('#aNone').disabled = S.checked.size === 0;
    $('#selCount').textContent = I18N.t('result.selCount', { n: S.checked.size, total: S.colors.length });
    el.result.style.display = 'flex';
    place(el.result);
  }

  /** Position a panel next to the selection: below first (or above per setting), flipping when there is no room. */
  function place(panel) {
    const r = S.sel;
    if (!r || !S.settings) return;
    const m = 12, w = panel.offsetWidth, h = panel.offsetHeight;
    const rh = S.kind === 'point' ? 8 : r.h;
    const ry = S.kind === 'point' ? r.y - 4 : r.y;
    const below = ry + rh + m, above = ry - m - h;
    const fitsBelow = below + h <= H() - m, fitsAbove = above >= m;
    let y;
    if (S.settings.barPosition === 'above') y = fitsAbove ? above : fitsBelow ? below : null;
    else y = fitsBelow ? below : fitsAbove ? above : null;
    if (y === null) y = clamp(ry + rh - h - m, m, Math.max(m, H() - h - m));
    const x = clamp(r.x, m, Math.max(m, W() - w - m));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  function renderGuide() {
    const key = S.mode === 'box' ? 'overlay.guideBox' : S.mode === 'screen' ? 'overlay.guideScreen' : 'overlay.guide';
    el.guideTitle.textContent = I18N.t(`${key}Title`);
    el.guideBody.textContent = I18N.t(`${key}Body`);
  }

  function renderHints() {
    const k = (keys, label) => `<span>${keys.map((x) => `<kbd>${window.esc(x)}</kbd>`).join('')} ${window.esc(I18N.t(label))}</span>`;
    let html = '';
    if (S.phase === 'idle') html = k(['1', '2', '3'], 'hint.modes') + k(['Esc'], 'hint.cancel');
    else if (S.phase === 'dragging') html = k(['Shift'], 'hint.square') + k(['Space'], 'hint.move') + k(['Alt'], 'hint.center') + k(['Esc'], 'hint.cancel');
    else if (S.phase === 'result') {
      html = k(['C'], 'hint.copyAll') + k([S.colors.length > 1 ? `1–${Math.min(9, S.colors.length)}` : '1'], 'hint.copyOne');
      if (S.kind === 'area') html += k(['B'], 'hint.toBox') + k(['←', '↑', '↓', '→'], 'hint.nudge');
      html += k(['A'], 'hint.selectAll') + k(['S'], 'hint.save') + k(['F'], 'hint.float') + k(['I'], 'hint.image') + k(['E'], 'hint.actions') + k(['Enter'], 'hint.done') + k(['Esc'], 'hint.close');
    }
    el.hints.innerHTML = html;
  }

  function syncToolbar() {
    if (!S.settings) return;
    document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
    el.cCount.textContent = S.settings.colorCount;
    $('#cMinus').disabled = S.settings.colorCount <= 3;
    $('#cPlus').disabled = S.settings.colorCount >= 12;
    const merge = S.settings.mergeDelta || 0;
    $('#mDelta').textContent = merge ? merge : I18N.t('merge.off');
    $('#mDelta').classList.toggle('off', !merge);
    $('#mMinus').disabled = merge <= 0;
    $('#mPlus').disabled = merge >= 40;
    el.fmtBtn.textContent = FMT_LABEL[fmt()];
    el.body.dataset.mode = S.mode;
    renderGuide();
  }

  // ------------------------------------------------------------ input
  const isUi = (t) => t && t.closest && t.closest('#toolbar, #result, .dd, .md-wrap');

  function cancelActiveInteraction() {
    releasePointer();
    if ((S.phase === 'moving' || S.phase === 'adjusting') && S.grab && S.grab.sel0) {
      S.sel = { ...S.grab.sel0 };
      S.grab = null;
      S.live.pending = null;
      el.live.style.display = 'none';
      setPhase('result');
      drawResult();
      return;
    }
    S.grab = null;
    if (S.phase === 'dragging') toIdle();
  }

  window.addEventListener('pointerdown', (e) => {
    if (S.phase === 'hidden' || e.button !== 0 || isUi(e.target)) return;
    const p = { x: e.clientX, y: e.clientY };
    S.cursor = p; S.prev = p;
    S.pointerId = e.pointerId;
    try { document.body.setPointerCapture(e.pointerId); } catch {}

    if (S.phase === 'result' && S.kind === 'area') {
      const h = e.target.dataset && e.target.dataset.h;
      if (h) { S.grab = { type: 'resize', dir: h, start: p, sel0: { ...S.sel } }; setPhase('adjusting'); return; }
      if (insideSel(p)) { S.grab = { type: 'move', start: p, sel0: { ...S.sel } }; setPhase('moving'); return; }
    }
    if (S.mode === 'screen') { S.grab = { type: 'screen' }; return; }
    api.send('overlay:claim');
    el.result.style.display = 'none';
    S.kind = 'area';
    S.anchor = p;
    S.sel = { x: p.x, y: p.y, w: 0, h: 0 };
    S.colors = [];
    S.live.key = '';
    S.liveRenderKey = '';
    setPhase('dragging');
  });

  window.addEventListener('pointermove', (e) => {
    if (S.phase === 'hidden') return;
    const p = { x: e.clientX, y: e.clientY };
    S.prev = S.cursor;
    S.cursor = p;
    if (!S.moved) { S.moved = true; el.body.classList.add('moved'); }
    if (S.phase === 'dragging') updateDrag();
    else if (S.phase === 'moving' && S.grab) {
      const { sel0, start } = S.grab;
      S.sel = { ...sel0, x: clamp(sel0.x + p.x - start.x, 0, W() - sel0.w), y: clamp(sel0.y + p.y - start.y, 0, H() - sel0.h) };
    } else if (S.phase === 'adjusting' && S.grab) {
      const { sel0, start, dir } = S.grab;
      const dx = p.x - start.x, dy = p.y - start.y;
      let x1 = sel0.x, y1 = sel0.y, x2 = sel0.x + sel0.w, y2 = sel0.y + sel0.h;
      if (dir.includes('w')) x1 += dx;
      if (dir.includes('e')) x2 += dx;
      if (dir.includes('n')) y1 += dy;
      if (dir.includes('s')) y2 += dy;
      S.sel = clampRect({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) });
    }
    if (S.phase === 'result') el.body.classList.toggle('over-sel', insideSel(p));
    requestRender();
  });

  window.addEventListener('pointerup', (e) => {
    if (S.phase === 'hidden' || e.button !== 0) return;
    releasePointer();
    if (S.grab && S.grab.type === 'screen') { S.grab = null; if (!isUi(e.target)) selectScreen(); return; }
    if (S.phase === 'dragging') {
      const r = S.sel;
      if (r && r.w < 3 && r.h < 3) {
        if (S.mode === 'box') toIdle();
        else pickPoint(S.anchor);
      } else finalize();
    } else if (S.phase === 'moving' || S.phase === 'adjusting') {
      S.grab = null;
      finalize();
    }
  });

  window.addEventListener('pointercancel', () => {
    if (S.phase === 'hidden') return;
    cancelActiveInteraction();
  });

  function updateDrag() {
    const a = S.anchor, p = S.cursor;
    if (S.keys.space) {
      a.x += p.x - S.prev.x;
      a.y += p.y - S.prev.y;
    }
    let dx = p.x - a.x, dy = p.y - a.y;
    if (S.keys.shift) {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * m;
      dy = Math.sign(dy || 1) * m;
    }
    const r = S.keys.alt
      ? { x: a.x - Math.abs(dx), y: a.y - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 }
      : { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
    S.sel = clampRect(r);
  }

  /** ASCII shortcut key, falling back to physical key code when an IME outputs non-ASCII characters. */
  function shortcutChar(e) {
    if (/^[a-z0-9]$/i.test(e.key)) return e.key.toLowerCase();
    if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
    if (/^Digit[1-9]$/.test(e.code)) return e.code.slice(5);
    return '';
  }

  window.addEventListener('keydown', (e) => {
    if (S.phase === 'hidden' || modalOpen() || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    const k = e.key;
    if (k === 'Shift' || k === 'Alt' || k === ' ') {
      const onBtn = e.target && e.target.closest && e.target.closest('button');
      if (k === ' ' && S.phase !== 'dragging' && onBtn) return;
      S.keys[k === ' ' ? 'space' : k.toLowerCase()] = true;
      if (S.phase === 'dragging' || k === 'Alt') e.preventDefault();
      if (S.phase === 'dragging') { updateDrag(); requestRender(); }
      return;
    }
    if (k === 'Escape') {
      e.preventDefault();
      if (S.phase === 'dragging' || S.phase === 'moving' || S.phase === 'adjusting') cancelActiveInteraction();
      else close();
      return;
    }
    if (e.altKey || e.metaKey) return;
    const ch = shortcutChar(e);
    if (S.phase === 'idle' && !e.ctrlKey && ['1', '2', '3'].includes(ch)) { setMode(MODES[Number(ch) - 1]); return; }
    if (S.phase !== 'result') return;
    if (k === 'Enter' && !e.ctrlKey) { e.preventDefault(); close(); return; }
    if (e.ctrlKey) {
      if (ch === 'c') { e.preventDefault(); copyAll(); }
      else if (ch === 's') { e.preventDefault(); saveToLibrary(); }
      return;
    }
    if (ch === 'c') copyAll();
    else if (/^[1-9]$/.test(ch)) copyOne(Number(ch) - 1);
    else if (ch === 'b' && S.kind === 'area') createBox();
    else if (ch === 'r') toIdle();
    else if (ch === 's') { e.preventDefault(); saveToLibrary(); }
    else if (ch === 'a') toggleAll();
    else if (ch === 'f') floatPalette();
    else if (ch === 'i') copyImage();
    else if (ch === 'e') openActionMenu();
    else if (ch === 'v') setView(S.view === 'contrast' ? 'palette' : 'contrast');
    else if (k.startsWith('Arrow') && S.kind === 'area' && S.sel) {
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
      e.preventDefault();
      const nx = clamp(S.sel.x + d[0], 0, W() - S.sel.w);
      const ny = clamp(S.sel.y + d[1], 0, H() - S.sel.h);
      if (nx === S.sel.x && ny === S.sel.y) return;
      S.sel = { ...S.sel, x: nx, y: ny };
      S.colors = extract(S.sel, SAMPLES);
      S.extractedKey = extractKey();
      resetChecks();
      drawResult();
      requestRender();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') S.keys.shift = false;
    else if (e.key === 'Alt') { S.keys.alt = false; e.preventDefault(); }
    else if (e.key === ' ') S.keys.space = false;
    if (S.phase === 'dragging') { updateDrag(); requestRender(); }
  });

  window.addEventListener('blur', () => {
    S.keys = { shift: false, alt: false, space: false };
    if (S.phase === 'dragging' || S.phase === 'moving' || S.phase === 'adjusting' || (S.grab && S.grab.type === 'screen')) {
      cancelActiveInteraction();
    }
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());

  // toolbar + result buttons
  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('#cMinus').addEventListener('click', () => { if (S.settings) setCount(S.settings.colorCount - 1); });
  $('#cPlus').addEventListener('click', () => { if (S.settings) setCount(S.settings.colorCount + 1); });
  $('#mMinus').addEventListener('click', () => { if (S.settings) setMerge((S.settings.mergeDelta || 0) - 2); });
  $('#mPlus').addEventListener('click', () => { if (S.settings) setMerge((S.settings.mergeDelta || 0) + 2); });
  el.fmtBtn.addEventListener('click', () => { if (S.settings) setFormat(FMTS[(FMTS.indexOf(fmt()) + 1) % FMTS.length]); });
  document.querySelectorAll('#fmtTabs button').forEach((b) => b.addEventListener('click', () => setFormat(b.dataset.fmt)));
  $('#closeBtn').addEventListener('click', close);
  $('#aAll').addEventListener('click', selectAll);
  $('#aNone').addEventListener('click', selectNone);
  $('#aInvert').addEventListener('click', invertSelection);
  $('#aMenu').addEventListener('click', openActionMenu);
  $('#aCopy').addEventListener('click', () => copyAll());
  document.querySelectorAll('#viewTabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  // hooks for the --smoke run
  window.__test = {
    drag(x, y, w, h) {
      S.anchor = { x, y }; S.prev = { x: x + w, y: y + h }; S.cursor = { x: x + w, y: y + h };
      S.kind = 'area'; S.sel = { x, y, w, h };
      setPhase('dragging');
      render();
    },
    finish() { finalize(); render(); },
    close() { close(); },
    mode(m) { setMode(m); },
    view(v) { setView(v); render(); },
    format(f) { setFormat(f); },
    exportMenu() { openActionMenu(); },
    copyAll() { return copyAll(); },
    toggle(i) { toggleCheck(i); },
    setMerge(n) { setMerge(n); },
    float() { floatPalette(); },
    copyImage() { return copyImage(); },
    picked() { return picked().map((c) => Palette.hex(c)); },
    colors() { return S.colors.map((c) => ({ hex: Palette.hex(c), share: c.share, name: ColorName.name(c, I18N.lang) })); },
  };
})();
