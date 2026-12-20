'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, I18N, esc, Palette, Formats, Widgets } = window;
  let state = null;
  let hasPushedState = false;
  let reextracting = false;
  let lastHeight = 0;
  const savedIds = new Set();

  document.querySelectorAll('.mi').forEach((m) => { m.innerHTML = window.ICONS[m.dataset.icon] || ''; });

  const act = (action, id) => api.send('tray:action', { action, id });
  $('#drag').addEventListener('click', () => act('drag'));
  $('#box').addEventListener('click', () => act('box'));
  $('#reextract').addEventListener('click', () => act('reextract'));
  $('#settings').addEventListener('click', () => act('settings'));
  $('#library').addEventListener('click', () => act('library'));
  $('#quit').addEventListener('click', () => act('quit'));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.close(); });

  function render() {
    if (!state) return;
    $('#settings').innerHTML = `${window.ICONS.gear}<span>${esc(I18N.t('tray.settings'))}</span>`;
    $('#library').innerHTML = `${window.ICONS.library}<span>${esc(I18N.t('tray.library'))}</span>`;
    $('#hkDrag').innerHTML = window.accelHtml(state.hotkeys.drag);
    $('#hkBox').innerHTML = window.accelHtml(state.hotkeys.box);
    $('#hkRe').innerHTML = window.accelHtml(state.hotkeys.reextract);
    $('#reextract').disabled = !state.hasLastRegion;

    const boxes = $('#boxes');
    boxes.innerHTML = state.boxes.length ? '' : `<div class="empty">${esc(I18N.t('tray.noBoxes'))}</div>`;
    for (const b of state.boxes) {
      const d = document.createElement('div');
      d.className = `bx${b.paused ? ' paused' : ''}`;
      d.innerHTML = `<span class="d"></span><span>${esc(I18N.t('box.label', { n: b.no }))} · ${esc(I18N.t(b.paused ? 'box.paused' : 'box.live'))}</span>
        <span class="mini">${b.colors.map((h) => `<i style="background:${esc(h)}"></i>`).join('')}</span>
        <button data-a="boxPause" title="${esc(I18N.t(b.paused ? 'box.resume' : 'box.pause'))}">${b.paused ? window.ICONS.play : window.ICONS.pause}</button>
        <button data-a="boxClose" title="${esc(I18N.t('box.close'))}">${window.ICONS.close}</button>`;
      d.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => act(btn.dataset.a, b.id)));
      boxes.append(d);
    }

    const recent = $('#recent');
    recent.innerHTML = state.history.length ? '' : `<div class="empty">${esc(I18N.t('tray.noHistory'))}</div>`;
    for (const h of state.history) {
      const d = document.createElement('div');
      d.className = 'rc';
      const size = h.size ? ` · ${h.size[0]}×${h.size[1]}` : '';
      const alreadySaved = h.id && savedIds.has(h.id);
      d.innerHTML = `<div class="rt"><span>${esc(window.timeAgo(h.createdAt))} · ${esc(I18N.t(`source.${h.source}`))}${size}</span>
        <span class="acts"><button class="sv"${alreadySaved ? ' disabled' : ''}>${esc(I18N.t(alreadySaved ? 'tray.saved' : 'tray.save'))}</button><span class="cp">${esc(I18N.t('tray.copy'))}</span></span></div>
        <div class="strip">${h.colors.map((c) => `<i style="flex:${Math.max(1, c.share)};background:${esc(c.hex)}"></i>`).join('')}</div>`;
      let cpTimer = 0;
      d.addEventListener('click', async () => {
        const colors = Widgets.fromStored(h.colors);
        if (!colors.length) return;
        const cp = d.querySelector('.cp');
        try {
          await api.invoke('clipboard:write', Formats.formatAll(colors, state.copyFormat));
          cp.textContent = I18N.t('tray.copied');
        } catch (err) {
          console.error('[tray] clipboard write failed', err);
          cp.textContent = I18N.t('toast.copyFailed');
        }
        clearTimeout(cpTimer);
        cpTimer = setTimeout(() => { cpTimer = 0; cp.textContent = I18N.t('tray.copy'); }, 1400);
      });
      d.querySelector('.sv').addEventListener('click', async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await api.invoke('library:op', 'addPalette', {
            name: Widgets.defaultPaletteName(h.createdAt), colors: h.colors, source: h.source, size: h.size,
          });
          if (h.id) savedIds.add(h.id);
          btn.textContent = I18N.t('tray.saved');
        } catch (err) {
          console.error('[tray] save failed', err);
          btn.disabled = false;
          btn.textContent = I18N.saveError(err);
          setTimeout(() => { if (!btn.disabled) btn.textContent = I18N.t('tray.save'); }, 1800);
        }
      });
      recent.append(d);
    }
  }

  api.on('tray:state', (s) => { hasPushedState = true; state = s; window.i18nReady.then(render); });

  // Re-extract the last region: Rust captures it, extraction runs here with the shared palette code.
  api.on('tray:reextract', async (p) => {
    if (reextracting) return;
    reextracting = true;
    try {
      const buf = await api.invoke('capture:region', { max: 400 });
      if (!buf || buf.byteLength < 8) throw new Error('empty capture');
      const head = new DataView(buf, 0, 8);
      const w = head.getUint32(0, true), h = head.getUint32(4, true);
      if (!w || !h || buf.byteLength < 8 + w * h * 4) throw new Error('invalid capture buffer');
      const data = new Uint8ClampedArray(buf, 8, w * h * 4);
      const samples = Palette.samplePixels(data, w, h, { x: 0, y: 0, w, h }, 40000);
      const settings = (p && p.settings) || {};
      const colors = Palette.extract(samples, { count: settings.colorCount, algorithm: settings.algorithm, merge: settings.mergeDelta });
      api.send('reextract:done', { colors, size: p && p.size, text: Formats.formatAll(colors, settings.copyFormat || 'hex') });
    } catch (err) {
      console.error('[reextract]', err);
      api.send('reextract:done', { colors: [], error: String(err) });
    } finally {
      reextracting = false;
    }
  });
  document.addEventListener('i18n', render);
  window.i18nReady
    .then(() => api.invoke('tray:get-state'))
    .then((s) => { if (!hasPushedState && s) { state = s; render(); } })
    .catch((err) => console.error('[tray] init failed', err));

  new ResizeObserver(() => {
    const h = $('#fly').offsetHeight + 2;
    if (h > 2 && h !== lastHeight) {
      lastHeight = h;
      api.send('tray:size', h);
    }
  }).observe($('#fly'));
})();
