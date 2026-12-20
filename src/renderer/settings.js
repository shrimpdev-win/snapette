'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const { api, I18N, esc } = window;
  const HOTKEYS = ['drag', 'box', 'reextract'];
  const KEY_NAMES = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', '+': 'Plus' };
  const MOD_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);
  const BAD_KEYS = new Set(['Dead', 'Process', 'Unidentified']);

  let settings = null, defaults = null, hotkeyStatus = {}, historyCount = 0, recording = null, notice = {};
  let hasLiveSettings = false;
  let inFlightPatch = null, pendingPatch = null, saving = false, clearingHistory = false, toastTimer = 0;

  function toast(msg, isError = false) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.toggle('err', isError);
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastTimer = 0; t.classList.remove('on'); }, isError ? 2400 : 1600);
  }

  function mergePatch(base, patch) {
    if (!base) return patch;
    const out = { ...base, ...patch };
    if (patch.hotkeys) out.hotkeys = { ...(base.hotkeys || {}), ...patch.hotkeys };
    return out;
  }

  function applyLocal(patch) {
    if (!settings) return;
    settings = mergePatch(settings, patch);
    render();
  }

  async function save(patch) {
    if (!settings) return;
    applyLocal(patch);
    pendingPatch = pendingPatch ? mergePatch(pendingPatch, patch) : mergePatch({}, patch);
    if (saving) return;
    saving = true;
    try {
      while (pendingPatch) {
        const next = pendingPatch;
        pendingPatch = null;
        inFlightPatch = next;
        try {
          const res = await api.invoke('settings:set', next);
          inFlightPatch = null;
          if (res && res.settings && !pendingPatch) settings = res.settings;
          if (res && res.hotkeyStatus) hotkeyStatus = res.hotkeyStatus;
          render();
        } catch (err) {
          console.error('[settings] save failed', err);
          inFlightPatch = null;
          pendingPatch = null;
          if (next.hotkeys) api.send('hotkeys:resume');
          toast(I18N.t('toast.actionFailed'), true);
          try {
            const fresh = await api.invoke('settings:get');
            if (fresh && fresh.settings) {
              settings = fresh.settings;
              hotkeyStatus = fresh.hotkeyStatus || hotkeyStatus;
              render();
            }
          } catch {}
        }
      }
    } finally {
      inFlightPatch = null;
      saving = false;
    }
  }

  function render() {
    if (!settings) return;
    // language list: system + native names
    const lang = $('#language');
    lang.innerHTML = `<option value="system">${esc(I18N.t('lang.system', { lang: I18N.names[I18N.system] || I18N.system }))}</option>`
      + ['ko', 'en', 'zh', 'ja'].map((l) => `<option value="${l}">${esc(I18N.names[l] || l)}</option>`).join('');
    lang.value = settings.language;
    for (const id of ['algorithm', 'copyFormat', 'barPosition', 'boxRefresh']) $(`#${id}`).value = settings[id];
    for (const id of ['launchAtStartup', 'autoCopy']) {
      $(`#${id}`).classList.toggle('on', settings[id]);
      $(`#${id}`).setAttribute('aria-checked', String(settings[id]));
    }
    $('#colorCount').textContent = settings.colorCount;
    $('#cMinus').disabled = settings.colorCount <= 3;
    $('#cPlus').disabled = settings.colorCount >= 12;
    $('#mergeDelta').textContent = settings.mergeDelta ? `ΔE ${settings.mergeDelta}` : I18N.t('merge.off');
    $('#mMinus').disabled = settings.mergeDelta <= 0;
    $('#mPlus').disabled = settings.mergeDelta >= 40;
    $('#historyCount').textContent = I18N.t('settings.historyCount', { n: historyCount });
    $('#clearHistory').disabled = clearingHistory || historyCount === 0;

    const rows = $('#hotkeyRows');
    rows.innerHTML = '';
    for (const k of HOTKEYS) {
      const row = document.createElement('div');
      row.className = 'sr';
      const failed = hotkeyStatus[k] === false;
      const warn = notice[k] || (failed ? I18N.t('shortcut.conflict') : '');
      const label = recording === k ? esc(I18N.t('shortcut.record')) : (window.accelHtml(settings.hotkeys[k]) || '—');
      row.innerHTML = `<div><b>${esc(I18N.t(`shortcut.${k}`))}</b>${warn ? `<small class="warn">${esc(warn)}</small>` : ''}</div>
        <div class="hk"><button class="rec${recording === k ? ' recording' : ''}">${label}</button>
        <button class="reset">${esc(I18N.t('shortcut.reset'))}</button></div>`;
      row.querySelector('.rec').addEventListener('click', () => {
        if (recording === k) stopRecording();
        else startRecording(k);
      });
      row.querySelector('.reset').addEventListener('click', () => {
        if (!defaults) return;
        recording = null;
        notice[k] = '';
        save({ hotkeys: { [k]: defaults.hotkeys[k] } });
      });
      rows.append(row);
    }
  }

  function startRecording(k) {
    const already = Boolean(recording);
    recording = k;
    notice[k] = '';
    if (!already) api.send('hotkeys:suspend');
    render();
  }

  function stopRecording() {
    if (!recording) return;
    recording = null;
    api.send('hotkeys:resume');
    render();
  }

  window.addEventListener('keydown', (e) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.key === 'Escape') { stopRecording(); return; }
    if (MOD_KEYS.has(e.key) || BAD_KEYS.has(e.key)) return;
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !(e.shiftKey && /^F\d+$/.test(e.key))) {
      notice[recording] = I18N.t('shortcut.needModifier');
      render();
      return;
    }
    let key = KEY_NAMES[e.key] || e.key;
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (key.length === 1) key = key.toUpperCase();
    const parts = [];
    if (e.ctrlKey) parts.push('CommandOrControl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Super');
    parts.push(key);
    const k = recording;
    recording = null;
    notice[k] = '';
    save({ hotkeys: { [k]: parts.join('+') } }); // main re-registers all shortcuts
  });
  window.addEventListener('blur', () => { if (recording) stopRecording(); });

  // controls
  $('#language').addEventListener('change', (e) => { if (settings) save({ language: e.target.value }); });
  for (const id of ['algorithm', 'copyFormat', 'barPosition', 'boxRefresh']) {
    $(`#${id}`).addEventListener('change', (e) => { if (settings) save({ [id]: e.target.value }); });
  }
  for (const id of ['launchAtStartup', 'autoCopy']) {
    $(`#${id}`).addEventListener('click', () => { if (settings) save({ [id]: !settings[id] }); });
  }
  $('#cMinus').addEventListener('click', () => { if (settings && settings.colorCount > 3) save({ colorCount: settings.colorCount - 1 }); });
  $('#cPlus').addEventListener('click', () => { if (settings && settings.colorCount < 12) save({ colorCount: settings.colorCount + 1 }); });
  $('#mMinus').addEventListener('click', () => { if (settings && settings.mergeDelta > 0) save({ mergeDelta: Math.max(0, settings.mergeDelta - 2) }); });
  $('#mPlus').addEventListener('click', () => { if (settings && settings.mergeDelta < 40) save({ mergeDelta: Math.min(40, settings.mergeDelta + 2) }); });
  $('#clearHistory').addEventListener('click', async () => {
    if (clearingHistory || historyCount === 0) return;
    clearingHistory = true;
    render();
    try {
      historyCount = await api.invoke('history:clear');
    } catch (err) {
      console.error('[settings] clear history failed', err);
      toast(I18N.t('toast.actionFailed'), true);
    } finally {
      clearingHistory = false;
      render();
    }
  });

  // nav highlight
  const main = $('#main');
  const links = [...document.querySelectorAll('nav a')];
  const onScroll = () => {
    let current = links[0];
    for (const a of links) {
      const sec = $(a.getAttribute('href'));
      if (sec && sec.offsetTop - main.scrollTop < 120) current = a;
    }
    links.forEach((a) => a.classList.toggle('on', a === current));
  };
  main.addEventListener('scroll', onScroll);
  window.addEventListener('resize', onScroll);

  api.on('settings:changed', (s) => {
    hasLiveSettings = true;
    let next = s;
    if (inFlightPatch) next = mergePatch(next, inFlightPatch);
    if (pendingPatch) next = mergePatch(next, pendingPatch);
    settings = next;
    render();
  });
  document.addEventListener('i18n', render);

  Promise.all([window.i18nReady, api.invoke('settings:get'), api.invoke('app:info')]).then(([, s, info]) => {
    if (!hasLiveSettings && s && s.settings) settings = s.settings;
    defaults = s.defaults;
    hotkeyStatus = s.hotkeyStatus || {};
    historyCount = s.historyCount || 0;
    const version = () => { $('#version').textContent = `${I18N.t('settings.version', { v: info.version })} · ${info.runtime}`; };
    version();
    document.addEventListener('i18n', version);
    render();
    onScroll();
  }).catch((err) => {
    console.error('[settings] init failed', err);
    toast(I18N.t('toast.actionFailed'), true);
  });
})();
