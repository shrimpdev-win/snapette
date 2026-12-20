'use strict';
/* Renderer UI pieces shared by the overlay and the library: contrast matrix, dropdown menu, modal. */
(() => {
  const { I18N, esc, Palette, Contrast, ColorName } = window;
  const BADGE = { AAA: 'AAA', AA: 'AA', large: 'L', fail: '✕' };

  /**
   * WCAG matrix: rows are text colours, columns are backgrounds (palette + white + black).
   * Returns an HTML string; cells carry a tooltip with the exact ratio.
   */
  function contrastMatrix(colors, opts = {}) {
    const bgs = [...colors.map((c) => ({ c, label: Palette.hex(c) })),
      { c: Contrast.WHITE, label: I18N.t('contrast.white') }, { c: Contrast.BLACK, label: I18N.t('contrast.black') }];
    const cell = opts.cell || 44;
    let html = `<div class="cm" style="--cell:${cell}px;grid-template-columns:${cell + 8}px repeat(${bgs.length}, var(--cell))">`;
    html += `<div class="cm-corner">${esc(I18N.t('contrast.text'))}<br>↓ ${esc(I18N.t('contrast.bg'))} →</div>`;
    for (const b of bgs) html += `<div class="cm-head" style="background:${Palette.hex(b.c)}" title="${esc(b.label)}"></div>`;
    colors.forEach((fg) => {
      const fgHex = Palette.hex(fg);
      html += `<div class="cm-row" style="background:${fgHex}" title="${esc(fgHex)} · ${esc(ColorName.name(fg, I18N.lang))}"></div>`;
      for (const b of bgs) {
        const bgHex = Palette.hex(b.c);
        if (fgHex === bgHex) { html += '<div class="cm-cell same">—</div>'; continue; }
        const r = Contrast.ratio(fg, b.c);
        const g = Contrast.grade(r);
        const tip = I18N.t('contrast.tip', { fg: fgHex, bg: b.label, ratio: Contrast.display(r), grade: I18N.t(`contrast.grade.${g}`) });
        html += `<div class="cm-cell g-${g}" style="background:${bgHex};color:${fgHex}" title="${esc(tip)}"><b>Aa</b><u>${BADGE[g]}</u><i>${Contrast.display(r)}</i></div>`;
      }
    });
    html += `</div><p class="cm-legend">${esc(I18N.t('contrast.legend'))}</p>`;
    return html;
  }

  // ---------------------------------------------------------- dropdown
  let openMenu = null;
  let lastClosed = { anchor: null, at: 0 };
  function closeMenu(restoreFocus = false) {
    if (openMenu) {
      const anchor = openMenu.anchor;
      openMenu.remove();
      openMenu = null;
      if (restoreFocus && anchor && anchor.isConnected && typeof anchor.focus === 'function') anchor.focus();
    }
  }
  /** items: [{ label, onClick, danger, disabled, checked, hint } | { heading } | 'sep'] */
  function dropdown(anchor, items, opts = {}) {
    // Pressing the anchor of an open menu closes it (the press already closed it) instead of reopening.
    if (lastClosed.anchor === anchor && Date.now() - lastClosed.at < 300) { lastClosed.anchor = null; return null; }
    closeMenu();
    const m = document.createElement('div');
    m.className = 'dd';
    m.anchor = anchor;
    for (const it of items) {
      if (it === 'sep') { m.insertAdjacentHTML('beforeend', '<div class="dd-sep"></div>'); continue; }
      if (it.heading) { m.insertAdjacentHTML('beforeend', `<div class="dd-head">${esc(it.heading)}</div>`); continue; }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `dd-item${it.danger ? ' danger' : ''}${it.checked ? ' checked' : ''}`;
      b.disabled = Boolean(it.disabled);
      b.textContent = it.label;
      if (it.hint) b.insertAdjacentHTML('beforeend', `<kbd>${esc(it.hint)}</kbd>`);
      b.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.onClick && it.onClick(); });
      m.append(b);
    }
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const w = m.offsetWidth, h = m.offsetHeight;
    let x = opts.alignRight ? r.right - w : r.left;
    let y = r.bottom + 4;
    if (y + h > window.innerHeight - 8) y = r.top - h - 4;
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    y = Math.max(8, Math.min(y, Math.max(8, window.innerHeight - h - 8)));
    Object.assign(m.style, { left: `${x}px`, top: `${y}px` });
    openMenu = m;
    m.addEventListener('pointerdown', (e) => e.stopPropagation());
    return m;
  }
  // Capture phase so outside presses close the menu first, but never presses inside it:
  // removing the menu on pointerdown would swallow the item's click.
  window.addEventListener('pointerdown', (e) => {
    if (!openMenu || openMenu.contains(e.target)) return;
    const onAnchor = openMenu.anchor && typeof openMenu.anchor.contains === 'function' && openMenu.anchor.contains(e.target);
    lastClosed = onAnchor ? { anchor: openMenu.anchor, at: Date.now() } : { anchor: null, at: 0 };
    closeMenu();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!openMenu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(true);
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const enabled = [...openMenu.querySelectorAll('.dd-item:not(:disabled)')];
      if (!enabled.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const idx = enabled.indexOf(document.activeElement);
      let next = 0;
      if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % enabled.length;
      else if (e.key === 'ArrowUp') next = idx <= 0 ? enabled.length - 1 : idx - 1;
      else if (e.key === 'End') next = enabled.length - 1;
      enabled[next].focus();
    }
  }, true);
  window.addEventListener('blur', () => closeMenu());
  window.addEventListener('resize', () => closeMenu());

  // ---------------------------------------------------------- modal
  const activeModals = new Set();
  function closeModal() {
    for (const finish of [...activeModals]) finish(null);
  }
  /**
   * modal({ title, message, input: { value, placeholder }, select: { options: [{value,label}], value },
   *         confirm, danger }) → Promise<{ value, select } | null>
   */
  function modal(o) {
    closeMenu();
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const wrap = document.createElement('div');
      wrap.className = 'md-wrap';
      wrap.innerHTML = `<div class="md">
        ${o.title ? `<h3>${esc(o.title)}</h3>` : ''}
        ${o.message ? `<p>${esc(o.message)}</p>` : ''}
        ${o.input ? `<input class="md-in" type="text" maxlength="80" spellcheck="false" placeholder="${esc(o.input.placeholder || '')}">` : ''}
        ${o.select ? `<select class="md-sel">${o.select.options.map((x) => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join('')}</select>` : ''}
        <div class="md-acts"><button type="button" class="btn md-cancel">${esc(I18N.t('library.cancel'))}</button>
        <button type="button" class="btn ${o.danger ? 'danger' : 'pri'} md-ok">${esc(o.confirm || I18N.t('library.ok'))}</button></div></div>`;
      document.body.append(wrap);
      const input = wrap.querySelector('.md-in');
      const select = wrap.querySelector('.md-sel');
      const cancelBtn = wrap.querySelector('.md-cancel');
      const okBtn = wrap.querySelector('.md-ok');
      if (input) { input.value = o.input.value || ''; }
      if (select) select.value = o.select.value == null ? '' : o.select.value;
      const focusTimer = setTimeout(() => {
        if (settled) return;
        if (input) { input.focus(); input.select(); }
        else okBtn.focus();
      }, 0);

      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(focusTimer);
        activeModals.delete(done);
        window.removeEventListener('keydown', onKeyDown, true);
        wrap.remove();
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus();
        resolve(v);
      };
      const ok = () => done({ value: input ? input.value : true, select: select ? select.value : undefined });
      const onKeyDown = (e) => {
        if (settled) return;
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); done(null); return; }
        if (e.key === 'Enter') {
          if (e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          if (document.activeElement === cancelBtn) done(null);
          else ok();
          return;
        }
        if (e.key === 'Tab') {
          const focusables = [...wrap.querySelectorAll('.md-in, .md-sel, .md-cancel, .md-ok')].filter((el) => !el.disabled);
          if (!focusables.length) return;
          const idx = focusables.indexOf(document.activeElement);
          e.preventDefault();
          const next = e.shiftKey
            ? (idx <= 0 ? focusables.length - 1 : idx - 1)
            : (idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1);
          focusables[next].focus();
        }
      };
      activeModals.add(done);
      window.addEventListener('keydown', onKeyDown, true);
      okBtn.addEventListener('click', ok);
      cancelBtn.addEventListener('click', () => done(null));
      wrap.addEventListener('pointerdown', (e) => { if (e.target === wrap) done(null); });
    });
  }

  // ---------------------------------------------------------- misc
  function defaultPaletteName(ts = Date.now()) {
    const date = new Intl.DateTimeFormat(I18N.lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
    return I18N.t('library.defaultName', { date });
  }

  /** Library rows store {hex, share}; turn them back into colour objects. */
  function fromStored(colors) {
    if (!Array.isArray(colors)) return [];
    const out = [];
    for (const c of colors) {
      if (!c) continue;
      if (typeof c.hex === 'string') {
        const rgb = Palette.fromHex(c.hex);
        if (rgb) out.push({ ...rgb, share: c.share == null ? 0 : c.share });
      } else if (Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b)) {
        out.push({ r: c.r, g: c.g, b: c.b, share: c.share == null ? 0 : c.share });
      }
    }
    return out;
  }
  function toStored(colors) {
    return (colors || []).map((c) => ({ hex: Palette.hex(c), share: c.share == null ? 0 : c.share }));
  }

  /**
   * Palette as an image: one block per colour (width by share, at least a readable minimum)
   * with its HEX in the colour that reads best on it.
   */
  function paletteImage(colors) {
    if (!colors || !colors.length) throw new Error('empty palette');
    const H = 220, MIN = 120, PAD = 0;
    const total = colors.reduce((s, c) => s + (c.share || 1), 0);
    const base = Math.max(MIN * colors.length, 840);
    const widths = colors.map((c) => Math.max(MIN, Math.round(((c.share || 1) / total) * base)));
    const W = widths.reduce((a, b) => a + b, 0) + PAD * 2;
    const canvas = new OffscreenCanvas(W, H);
    const g = canvas.getContext('2d');
    let x = PAD;
    colors.forEach((c, i) => {
      const hex = Palette.hex(c);
      g.fillStyle = hex;
      g.fillRect(x, 0, widths[i], H);
      g.fillStyle = Palette.hex(Contrast.bestText(c));
      g.globalAlpha = 0.92;
      g.font = '600 17px "Cascadia Mono", Consolas, monospace';
      g.fillText(hex, x + 12, H - 16);
      g.globalAlpha = 1;
      x += widths[i];
    });
    const { data } = g.getImageData(0, 0, W, H);
    return { rgba: data, width: W, height: H };
  }

  async function copyImage(colors) {
    if (!colors || !colors.length) return false;
    await window.api.invoke('clipboard:image', paletteImage(colors));
    return true;
  }

  /** File export items only. */
  function fileExportItems(colors, name, onDone) {
    return window.Formats.EXPORTS.map((f) => ({
      label: I18N.t(`export.fmt.${f.id}`),
      onClick: async () => {
        if (!colors || !colors.length) {
          if (onDone) onDone({ ok: false, error: 'empty palette' });
          return;
        }
        try {
          const title = name || `Snapette ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
          const out = await window.Exporter.build(f.id, colors, title, I18N.lang);
          const data = typeof out === 'string' ? { text: out } : { bytes: Array.from(out) };
          const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
          const fileName = `${(name && window.Formats.slug(name)) || `palette-${stamp}`}${f.suffix || ''}.${f.ext}`;
          const res = await window.api.invoke('palette:export', { format: f.id, ext: f.ext, fileName, ...data });
          if (onDone) onDone(res);
        } catch (err) {
          console.error('[export]', f.id, err);
          if (onDone) onDone({ ok: false, error: String(err) });
        }
      },
    }));
  }

  /** Export menu items; the first item copies the palette as an image. */
  function exportItems(colors, name, onDone, onImage) {
    const image = {
      label: I18N.t('export.copyImage'),
      onClick: async () => {
        try {
          const ok = await copyImage(colors);
          if (onImage) onImage(ok);
        } catch (err) {
          console.error(err);
          if (onImage) onImage(false);
        }
      },
    };
    return [image, 'sep', ...fileExportItems(colors, name, onDone)];
  }

  window.Widgets = { contrastMatrix, dropdown, closeMenu, modal, closeModal, defaultPaletteName, fromStored, toStored, exportItems, fileExportItems, paletteImage, copyImage };
})();
