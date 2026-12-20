'use strict';
/* Palette library: projects sidebar, palette list, and detail with colours / WCAG contrast / harmonies. */
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, I18N, esc, Palette, ColorName, Formats, Contrast, Harmony, Widgets } = window;

  const S = {
    data: { projects: [], palettes: [] },
    filter: 'all', // 'all' | 'unsorted' | projectId
    query: '',
    selected: null,
    tab: 'colors',
    base: 0,
    harmony: 'complementary',
    copyFormat: 'hex',
    loadError: '',
  };

  const sel = () => S.data.palettes.find((p) => p.id === S.selected) || null;
  const projectName = (id) => (S.data.projects.find((p) => p.id === id) || {}).name;
  const op = (name, args) => api.invoke('library:op', name, args);
  const modalOpen = () => Boolean(document.querySelector('.md-wrap'));
  const actionError = (err) => (String(err || '').includes('library.unavailable') ? I18N.t('library.unavailable') : I18N.t('toast.actionFailed'));

  let toastTimer = 0;
  function toast(msg, isError = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('err', isError);
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastTimer = 0; t.classList.remove('on'); }, isError ? 2400 : 1600);
  }

  async function copy(text, label) {
    try {
      await api.invoke('clipboard:write', text);
      toast(label || I18N.t('library.copied'));
    } catch (err) {
      console.error('[library] clipboard write failed', err);
      toast(I18N.t('toast.copyFailed'), true);
    }
  }

  // ------------------------------------------------------------ filtering
  function visible() {
    const q = S.query.trim().toLowerCase();
    const qHex = q.replace(/^#/, '');
    return S.data.palettes.filter((p) => {
      if (S.filter === 'unsorted' && p.projectId) return false;
      if (S.filter !== 'all' && S.filter !== 'unsorted' && p.projectId !== S.filter) return false;
      if (!q) return true;
      if (p.name.toLowerCase().includes(q)) return true;
      if (qHex.length >= 2 && /^[0-9a-f]+$/.test(qHex) && p.colors.some((c) => c.hex.slice(1).toLowerCase().includes(qHex))) return true;
      return false;
    });
  }

  // ------------------------------------------------------------ sidebar
  function renderSide() {
    const all = S.data.palettes;
    $('#cAll').textContent = all.length;
    $('#cUnsorted').textContent = all.filter((p) => !p.projectId).length;
    const box = $('#projects');
    box.innerHTML = '';
    for (const pj of S.data.projects) {
      const n = all.filter((p) => p.projectId === pj.id).length;
      const b = document.createElement('button');
      b.className = 'pj';
      b.dataset.pj = pj.id;
      b.innerHTML = `<span>${esc(pj.name)}</span><i class="more" title="${esc(I18N.t('library.renameProject'))}">${window.ICONS.more}</i><em>${n}</em>`;
      b.querySelector('.more').addEventListener('click', (e) => {
        e.stopPropagation();
        Widgets.dropdown(e.currentTarget, [
          { label: I18N.t('library.renameProject'), onClick: () => renameProject(pj) },
          { label: I18N.t('library.deleteProject'), danger: true, onClick: () => deleteProject(pj) },
        ]);
      });
      box.append(b);
    }
    document.querySelectorAll('.pj').forEach((b) => {
      b.classList.toggle('on', b.dataset.pj === S.filter);
      b.onclick = () => { S.filter = b.dataset.pj; renderAll(); };
      // Drop target: drag a palette card onto a project to move it.
      b.ondragover = (e) => { if (b.dataset.pj !== 'all') { e.preventDefault(); b.classList.add('drop'); } };
      b.ondragleave = () => b.classList.remove('drop');
      b.ondrop = async (e) => {
        e.preventDefault();
        b.classList.remove('drop');
        if (b.dataset.pj === 'all') return;
        const id = e.dataTransfer.getData('text/x-palette');
        if (!id) return;
        try {
          await op('updatePalette', { id, projectId: b.dataset.pj === 'unsorted' ? null : b.dataset.pj });
        } catch (err) {
          console.error('[library] move palette failed', err);
          toast(actionError(err), true);
        }
      };
    });
  }

  async function addProject() {
    if (modalOpen()) return;
    const r = await Widgets.modal({ title: I18N.t('library.newProject'), input: { placeholder: I18N.t('library.projectName') }, confirm: I18N.t('library.save') });
    if (!r || !r.value.trim()) return;
    try {
      const pj = await op('addProject', { name: r.value });
      if (pj && pj.id) S.filter = pj.id;
      renderAll();
    } catch (err) {
      console.error('[library] add project failed', err);
      toast(actionError(err), true);
    }
  }

  async function renameProject(pj) {
    if (modalOpen()) return;
    const r = await Widgets.modal({ title: I18N.t('library.renameProject'), input: { value: pj.name, placeholder: I18N.t('library.projectName') }, confirm: I18N.t('library.save') });
    if (!r || !r.value.trim()) return;
    try {
      await op('renameProject', { id: pj.id, name: r.value });
    } catch (err) {
      console.error('[library] rename project failed', err);
      toast(actionError(err), true);
    }
  }

  async function deleteProject(pj) {
    if (modalOpen()) return;
    const r = await Widgets.modal({ title: I18N.t('library.deleteProject'), message: I18N.t('library.deleteProjectConfirm', { name: pj.name }), confirm: I18N.t('library.delete'), danger: true });
    if (!r) return;
    try {
      await op('deleteProject', { id: pj.id });
      if (S.filter === pj.id) { S.filter = 'all'; renderAll(); }
    } catch (err) {
      console.error('[library] delete project failed', err);
      toast(actionError(err), true);
    }
  }

  // ------------------------------------------------------------ list
  function renderList() {
    const list = $('#list');
    if (S.loadError) {
      list.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = I18N.saveError(S.loadError);
      list.append(empty);
      return;
    }
    const items = visible();
    if (!items.length) {
      list.innerHTML = S.data.palettes.length
        ? `<div class="list-empty">${esc(I18N.t('library.noResults'))}</div>`
        : `<div class="list-empty"><b>${esc(I18N.t('library.empty'))}</b>${esc(I18N.t('library.emptyHint'))}</div>`;
      return;
    }
    list.innerHTML = '';
    for (const p of items) {
      const d = document.createElement('div');
      d.className = `card${p.id === S.selected ? ' on' : ''}`;
      d.draggable = true;
      const pjn = S.filter === 'all' && p.projectId ? `<span class="pjn">${esc(projectName(p.projectId) || '')}</span>` : '';
      d.innerHTML = `<div class="top"><b>${esc(p.name)}</b><small>${esc(window.timeAgo(p.createdAt))}</small></div>
        <div class="st">${p.colors.map((c) => `<i style="flex:${Math.max(1, c.share)};background:${esc(c.hex)}"></i>`).join('')}</div>${pjn}`;
      d.addEventListener('click', () => select(p.id));
      d.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-palette', p.id); e.dataTransfer.effectAllowed = 'move'; });
      d.addEventListener('dragend', () => document.querySelectorAll('.pj.drop').forEach((x) => x.classList.remove('drop')));
      list.append(d);
    }
  }

  function select(id) {
    if (S.selected !== id) S.base = 0;
    S.selected = id;
    renderList();
    renderDetail();
  }

  // ------------------------------------------------------------ detail
  function renderDetail() {
    const p = sel();
    $('#pane').hidden = !p;
    $('#empty').hidden = Boolean(p);
    $('#empty').textContent = S.loadError ? I18N.saveError(S.loadError) : S.data.palettes.length ? I18N.t('library.selectHint') : I18N.t('library.empty');
    document.body.dataset.tab = S.tab;
    if (!p) return;
    const colors = Widgets.fromStored(p.colors);
    $('#pName').textContent = p.name;
    $('#pName').title = I18N.t('library.rename');
    const bits = [I18N.t('library.colorsCount', { n: colors.length }), I18N.t(`source.${p.source}`)];
    if (p.size && p.source !== 'harmony') bits.push(`${p.size[0]}×${p.size[1]}`);
    bits.push(projectName(p.projectId) || I18N.t('library.unsorted'));
    bits.push(new Date(p.createdAt).toLocaleString(I18N.lang));
    $('#pMeta').textContent = bits.join(' · ');
    $('#pStrip').innerHTML = colors.map((c) => `<i style="flex:${Math.max(1, c.share)};background:${Palette.hex(c)}"></i>`).join('');
    $('#dCopy').innerHTML = `${window.ICONS.copy}<span>${esc(I18N.t('library.copy'))} · ${esc(Formats.LABEL[S.copyFormat])}</span>`;
    $('#dExport').innerHTML = `${window.ICONS.download}<span>${esc(I18N.t('library.export'))} ▾</span>`;
    $('#dFloat').innerHTML = `${window.ICONS.float}<span>${esc(I18N.t('library.float'))}</span>`;
    $('#dMore').innerHTML = window.ICONS.more;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tab));

    if (S.tab === 'colors') renderColors(colors);
    else if (S.tab === 'contrast') $('#tContrast').innerHTML = Widgets.contrastMatrix(colors, { cell: colors.length > 8 ? 40 : 52 });
    else renderHarmony(colors);
  }

  function renderColors(colors) {
    const names = Formats.tokenNames(colors);
    const g = document.createElement('div');
    g.className = 'cg';
    colors.forEach((c, i) => {
      const hex = Palette.hex(c);
      const txt = Palette.hex(Contrast.bestText(c));
      const d = document.createElement('div');
      d.className = 'cc';
      d.title = I18N.t('result.copyHint');
      const best = Contrast.bestText(c);
      const r = Contrast.ratio(c, best);
      const tip = I18N.t('contrast.tip', { fg: I18N.t(best === Contrast.WHITE ? 'contrast.white' : 'contrast.black'), bg: hex, ratio: Contrast.display(r), grade: I18N.t(`contrast.grade.${Contrast.grade(r)}`) });
      d.innerHTML = `<i style="background:${hex};color:${txt}"><span>${i + 1}</span><span title="${esc(tip)}">Aa ${Contrast.display(r)}:1</span></i>
        <div><b>${esc(ColorName.name(c, I18N.lang))}</b><span class="mono">${esc(Formats.chipValue(c, S.copyFormat === 'tailwind' ? 'tailwind' : S.copyFormat, i, names))}</span>
        <span class="mono">${esc(Palette.format(c, 'rgb'))}</span><em>${c.share}%</em></div>`;
      d.addEventListener('click', () => {
        const v = Formats.formatOne(colors, i, S.copyFormat);
        copy(v, I18N.t('toast.copiedOne', { value: v }));
      });
      g.append(d);
    });
    $('#tColors').innerHTML = '';
    $('#tColors').append(g);
  }

  // ------------------------------------------------------------ harmony
  function arc(r0, r1, a0, a1) {
    const p = (r, a) => `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
    return `M${p(r1, a0)} A${r1} ${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 0 0 ${p(r0, a0)} Z`;
  }
  // Hue 0 (red) at the top, clockwise.
  const angle = (h) => ((h - 90) * Math.PI) / 180;
  let wheelBaseCache = '';
  function wheelBaseSvg() {
    if (wheelBaseCache) return wheelBaseCache;
    let s = '';
    const N = 72;
    for (let i = 0; i < N; i++) {
      const h0 = (i * 360) / N, h1 = ((i + 1) * 360) / N + 0.6;
      s += `<path d="${arc(70, 100, angle(h0), angle(h1))}" fill="${Palette.hex(Harmony.fromHsl({ h: h0 + 2.5, s: 0.85, l: 0.55 }))}"/>`;
    }
    s += '<circle r="70" fill="#1d1d27"/>';
    wheelBaseCache = s;
    return s;
  }

  function wheelSvg(colors, base, type) {
    let s = wheelBaseSvg();
    // Palette colours: position by hue, radius by saturation.
    colors.forEach((c, i) => {
      const hsl = Harmony.toHsl(c);
      const r = 14 + hsl.s * 50, a = angle(hsl.h);
      s += `<circle cx="${(r * Math.cos(a)).toFixed(1)}" cy="${(r * Math.sin(a)).toFixed(1)}" r="${i === S.base ? 7 : 5}" fill="${Palette.hex(c)}" stroke="${i === S.base ? '#fff' : 'rgba(255,255,255,.35)'}" stroke-width="${i === S.base ? 2 : 1}"/>`;
    });
    // Harmony hue markers on the ring.
    const bh = Harmony.toHsl(base).h;
    const offs = [...new Set(Harmony.OFFSETS[type])];
    for (const o of offs) {
      const a = angle(bh + o);
      const x = 85 * Math.cos(a), y = 85 * Math.sin(a);
      s += `<line x1="0" y1="0" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.35)" stroke-dasharray="3 3"/>`;
      s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${o === 0 ? 9 : 7}" fill="none" stroke="#fff" stroke-width="2.5"/>`;
    }
    return s;
  }

  function renderHarmony(colors) {
    if (!colors.length) {
      $('#wheel').innerHTML = '';
      $('#bases').innerHTML = '';
      $('#hList').innerHTML = '';
      return;
    }
    if (S.base >= colors.length) S.base = 0;
    const base = colors[S.base];
    $('#wheel').innerHTML = wheelSvg(colors, base, S.harmony);
    const bases = $('#bases');
    bases.innerHTML = '';
    colors.forEach((c, i) => {
      const b = document.createElement('button');
      b.style.background = Palette.hex(c);
      b.title = `${Palette.hex(c)} · ${ColorName.name(c, I18N.lang)}`;
      b.classList.toggle('on', i === S.base);
      b.addEventListener('click', () => { S.base = i; renderDetail(); });
      bases.append(b);
    });

    const list = $('#hList');
    list.innerHTML = '';
    for (const type of Harmony.TYPES) {
      const gen = Harmony.generate(base, type).map((c) => ({ ...c, share: 0 }));
      const label = I18N.t(`harmony.${type}`);
      const row = document.createElement('div');
      row.className = `hr${type === S.harmony ? ' on' : ''}`;
      row.innerHTML = `<div class="hh"><b>${esc(label)}</b><button class="cp">${esc(I18N.t('harmony.copy'))}</button><button class="sv">${esc(I18N.t('harmony.save'))}</button></div>
        <div class="hs">${gen.map((c) => `<i style="background:${Palette.hex(c)};color:${Palette.hex(Contrast.bestText(c))}" title="${Palette.hex(c)}"><span>${Palette.hex(c)}</span></i>`).join('')}</div>`;
      row.addEventListener('mouseenter', () => { if (S.harmony !== type) { S.harmony = type; $('#wheel').innerHTML = wheelSvg(colors, base, type); list.querySelectorAll('.hr').forEach((r) => r.classList.toggle('on', r === row)); } });
      row.querySelectorAll('.hs i').forEach((sw, i) => sw.addEventListener('click', () => {
        const v = Formats.formatOne(gen, i, S.copyFormat);
        copy(v, I18N.t('toast.copiedOne', { value: v }));
      }));
      row.querySelector('.cp').addEventListener('click', () => copy(Formats.formatAll(gen, S.copyFormat)));
      row.querySelector('.sv').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const current = sel();
        if (!current || btn.disabled) return;
        btn.disabled = true;
        try {
          const share = Math.floor(100 / gen.length);
          const created = await op('addPalette', {
            name: I18N.t('harmony.saved', { type: label, hex: Palette.hex(base) }),
            projectId: current.projectId, colors: gen.map((c) => ({ hex: Palette.hex(c), share })), source: 'harmony',
          });
          toast(I18N.t('toast.saved'));
          if (created && created.id) {
            S.tab = 'colors';
            select(created.id);
          }
        } catch (err) {
          console.error('[library] save harmony failed', err);
          toast(I18N.saveError(err), true);
        } finally {
          btn.disabled = false;
        }
      });
      list.append(row);
    }
  }

  // ------------------------------------------------------------ palette actions
  async function renamePalette() {
    const p = sel();
    if (!p || modalOpen()) return;
    const r = await Widgets.modal({ title: I18N.t('library.rename'), input: { value: p.name, placeholder: I18N.t('library.name') }, confirm: I18N.t('library.save') });
    if (!r || !r.value.trim()) return;
    try {
      await op('updatePalette', { id: p.id, name: r.value });
    } catch (err) {
      console.error('[library] rename palette failed', err);
      toast(actionError(err), true);
    }
  }

  async function movePalette() {
    const p = sel();
    if (!p || modalOpen()) return;
    const r = await Widgets.modal({
      title: I18N.t('library.moveTo'),
      select: { options: [{ value: '', label: I18N.t('library.unsorted') }, ...S.data.projects.map((x) => ({ value: x.id, label: x.name }))], value: p.projectId || '' },
      confirm: I18N.t('library.ok'),
    });
    if (!r) return;
    try {
      await op('updatePalette', { id: p.id, projectId: r.select || null });
    } catch (err) {
      console.error('[library] move palette failed', err);
      toast(actionError(err), true);
    }
  }

  async function deletePalette() {
    const p = sel();
    if (!p || modalOpen()) return;
    const r = await Widgets.modal({ title: I18N.t('library.delete'), message: I18N.t('library.deleteConfirm', { name: p.name }), confirm: I18N.t('library.delete'), danger: true });
    if (!r) return;
    const items = visible();
    const i = items.findIndex((x) => x.id === p.id);
    const next = items[i + 1] || items[i - 1];
    try {
      await op('deletePalette', { id: p.id });
      if (S.selected === p.id) { S.selected = next ? next.id : null; renderAll(); }
    } catch (err) {
      console.error('[library] delete palette failed', err);
      toast(actionError(err), true);
    }
  }

  $('#pName').addEventListener('click', renamePalette);
  $('#dCopy').addEventListener('click', () => {
    const p = sel();
    if (p) copy(Formats.formatAll(Widgets.fromStored(p.colors), S.copyFormat), I18N.t('toast.copiedAll', { fmt: Formats.LABEL[S.copyFormat], n: p.colors.length }));
  });
  $('#dExport').addEventListener('click', (e) => {
    const p = sel();
    if (p) Widgets.dropdown(e.currentTarget, Widgets.exportItems(Widgets.fromStored(p.colors), p.name,
      (res) => {
        if (res && res.ok) toast(I18N.t('toast.exported'));
        else if (res && res.error) toast(I18N.t('toast.exportFailed'), true);
      },
      (ok) => {
        if (ok) toast(I18N.t('toast.imageCopied'));
        else toast(I18N.t('toast.copyFailed'), true);
      }), { alignRight: true });
  });
  $('#dFloat').addEventListener('click', () => {
    const p = sel();
    if (p) api.send('float:open', { name: p.name, colors: p.colors });
  });
  $('#dMore').addEventListener('click', (e) => {
    Widgets.dropdown(e.currentTarget, [
      { label: I18N.t('library.rename'), onClick: renamePalette },
      { label: I18N.t('library.moveTo'), onClick: movePalette },
      'sep',
      { label: I18N.t('library.delete'), danger: true, onClick: deletePalette },
    ], { alignRight: true });
  });
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => { S.tab = b.dataset.tab; renderDetail(); }));
  $('#addProject').addEventListener('click', addProject);
  $('#q').addEventListener('input', (e) => { S.query = e.target.value; renderList(); });
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#q').value) { S.query = ''; $('#q').value = ''; renderList(); }
      $('#q').blur();
      e.preventDefault();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (modalOpen()) return;
    if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('#q').focus();
      $('#q').select();
      return;
    }
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const isVisibleSel = sel() && visible().some((p) => p.id === S.selected);
    if (e.key === 'Delete' && isVisibleSel) { e.preventDefault(); deletePalette(); return; }
    if (e.key === 'F2' && isVisibleSel) { e.preventDefault(); renamePalette(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = visible();
      if (!items.length) return;
      e.preventDefault();
      const i = items.findIndex((x) => x.id === S.selected);
      const n = e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
      select(items[n].id);
      const on = document.querySelector('.card.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
  });

  // ------------------------------------------------------------ data
  function renderAll() {
    if (S.filter !== 'all' && S.filter !== 'unsorted' && !S.data.projects.some((p) => p.id === S.filter)) S.filter = 'all';
    const items = visible();
    if (!S.selected || !items.some((p) => p.id === S.selected)) {
      S.selected = items.length ? items[0].id : null;
      S.base = 0;
    }
    renderSide();
    renderList();
    renderDetail();
  }

  let hasLiveData = false, hasLiveSettings = false;
  let loaded = false, pendingSelect = null;
  api.on('library:changed', (d) => { hasLiveData = true; S.loadError = ''; S.data = d; renderAll(); });
  api.on('library:select', (id) => {
    if (!loaded) { pendingSelect = id; return; } // applied once the data arrives
    S.filter = 'all';
    S.query = '';
    $('#q').value = '';
    S.selected = id;
    renderAll();
  });
  api.on('settings:changed', (s) => { hasLiveSettings = true; S.copyFormat = s.copyFormat; renderDetail(); });
  document.addEventListener('i18n', renderAll);

  Promise.allSettled([window.i18nReady, api.invoke('library:get'), api.invoke('settings:get')]).then(([, libRes, setRes]) => {
    if (setRes.status === 'fulfilled') {
      const s = setRes.value;
      if (!hasLiveSettings && s && s.settings) S.copyFormat = s.settings.copyFormat;
    } else {
      console.error('[library] settings init failed', setRes.reason);
    }
    if (libRes.status === 'fulfilled') {
      S.loadError = '';
      if (!hasLiveData && libRes.value) S.data = libRes.value;
      loaded = true;
      if (pendingSelect) {
        const id = pendingSelect;
        pendingSelect = null;
        if (S.data.palettes.some((p) => p.id === id)) {
          S.filter = 'all';
          S.query = '';
          $('#q').value = '';
          S.selected = id;
        }
      }
      renderAll();
    } else {
      console.error('[library] init failed', libRes.reason);
      if (!hasLiveData) {
        S.loadError = String(libRes.reason || 'library.unavailable');
        renderAll();
        toast(I18N.saveError(libRes.reason), true);
      } else {
        renderAll();
      }
    }
  });

  window.__test = {
    state: () => S,
    tab(t) { S.tab = t; renderDetail(); },
    harmony(type) { S.harmony = type; renderDetail(); },
  };
})();
