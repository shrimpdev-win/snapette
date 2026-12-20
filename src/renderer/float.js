'use strict';
/* Floating palette: just the swatches in a small window; click copies, pin keeps it on top. */
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, I18N, Palette, Formats, Contrast, Widgets } = window;
  const S = { name: '', colors: [], settings: null, pinned: true };

  $('#pin').innerHTML = window.ICONS.pin;
  $('#close').innerHTML = window.ICONS.close;
  $('#image').innerHTML = window.ICONS.image;

  let noteTimer = 0;
  function note(text, isError = false) {
    const n = $('#note');
    n.textContent = text;
    n.classList.toggle('err', isError);
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { n.textContent = ''; n.classList.remove('err'); }, isError ? 2000 : 1400);
  }

  const fmt = () => (S.settings ? S.settings.copyFormat : 'hex');

  async function copyOne(i, swatchEl) {
    if (!S.colors[i]) return;
    const text = Formats.formatOne(S.colors, i, fmt());
    try {
      await api.invoke('clipboard:write', text);
      if (swatchEl) {
        swatchEl.classList.add('copied');
        clearTimeout(swatchEl._timer);
        swatchEl._timer = setTimeout(() => swatchEl.classList.remove('copied'), 900);
      }
      note(I18N.t('toast.copiedOne', { value: text }));
    } catch (err) {
      console.error('[float] clipboard write failed', err);
      note(I18N.t('toast.copyFailed'), true);
    }
  }

  async function copyAll() {
    if (!S.colors.length) return;
    const f = fmt();
    try {
      await api.invoke('clipboard:write', Formats.formatAll(S.colors, f));
      note(I18N.t('toast.copiedAll', { fmt: Formats.LABEL[f] || f.toUpperCase(), n: S.colors.length }));
    } catch (err) {
      console.error('[float] clipboard write failed', err);
      note(I18N.t('toast.copyFailed'), true);
    }
  }

  function render() {
    $('#name').textContent = S.name;
    $('#image').disabled = !S.colors.length;
    const box = $('#sw');
    box.innerHTML = '';
    S.colors.forEach((c, i) => {
      const hex = Palette.hex(c);
      const el = document.createElement('i');
      el.style.background = hex;
      el.style.color = Palette.hex(Contrast.bestText(c));
      el.title = `${hex} · ${window.ColorName.name(c, I18N.lang)} — ${I18N.t('float.copyHint')}`;
      el.innerHTML = `<span>${hex}</span>`;
      el.addEventListener('click', () => copyOne(i, el));
      box.append(el);
    });
  }

  api.on('float:init', (p) => {
    S.name = p.name || '';
    S.colors = Widgets.fromStored(p.colors || []);
    S.settings = p.settings;
    window.i18nReady.then(render);
  });
  api.on('settings:changed', (s) => { S.settings = s; });
  document.addEventListener('i18n', render);

  $('#pin').addEventListener('click', () => {
    S.pinned = !S.pinned;
    $('#pin').classList.toggle('on', S.pinned);
    api.send('float:pin', S.pinned);
  });
  $('#close').addEventListener('click', () => api.send('float:close'));
  $('#image').addEventListener('click', async () => {
    if (!S.colors.length) return;
    try {
      const ok = await Widgets.copyImage(S.colors);
      if (ok) note(I18N.t('toast.imageCopied'));
    } catch (err) {
      console.error('[float] copy image failed', err);
      note(I18N.t('toast.copyFailed'), true);
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey) return;
    if (e.key === 'Escape') { e.preventDefault(); api.send('float:close'); return; }
    const isC = e.key.toLowerCase() === 'c' || (!/^[a-z0-9]$/i.test(e.key) && e.code === 'KeyC');
    if (isC) { e.preventDefault(); copyAll(); return; }
    if (!e.ctrlKey && /^[1-9]$/.test(e.key)) {
      const i = Number(e.key) - 1;
      const swatches = document.querySelectorAll('#sw i');
      copyOne(i, swatches[i]);
    }
  });

  window.__test = { state: () => S };
})();
