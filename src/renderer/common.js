'use strict';
/* Shared renderer helpers: i18n binding, escaping, accelerator labels, relative time. */
(() => {
  const I18N = {
    lang: 'en',
    system: 'en',
    names: {},
    dict: {},
    saveError(err) {
      const msg = String(err || '');
      if (msg === 'library.full' || msg.includes('library.full')) return this.t('library.full');
      if (msg === 'library.unavailable' || msg.includes('library.unavailable')) return this.t('library.unavailable');
      return this.t('toast.saveFailed');
    },
    t(key, vars) {
      let s = this.dict[key] ?? key;
      if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
      return s;
    },
    apply(root = document) {
      root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = this.t(el.dataset.i18n); });
      root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = this.t(el.dataset.i18nTitle); });
      root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = this.t(el.dataset.i18nPlaceholder); });
    },
  };

  let version = 0;
  function set(p, fromEvent = false) {
    if (!p || typeof p !== 'object') return;
    if (fromEvent) version += 1;
    Object.assign(I18N, {
      lang: p.lang || 'en',
      system: p.system || 'en',
      names: p.names || {},
      dict: p.dict || {},
    });
    document.documentElement.lang = I18N.lang;
    I18N.apply();
    document.dispatchEvent(new CustomEvent('i18n'));
  }

  window.I18N = I18N;
  const initVersion = version;
  window.i18nReady = window.api.invoke('i18n:get')
    .then((p) => { if (version === initVersion) set(p, false); })
    .catch((err) => { console.error('[i18n] init failed', err); });
  window.api.on('i18n:changed', (p) => set(p, true));

  window.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  window.accelKeys = (acc) => String(acc || '').split('+').filter(Boolean)
    .map((k) => (k === 'CommandOrControl' || k === 'CmdOrCtrl' ? 'Ctrl' : k === 'Super' ? 'Win' : k));
  window.accelHtml = (acc) => window.accelKeys(acc).map((k) => `<kbd>${window.esc(k)}</kbd>`).join('+');

  window.timeAgo = (ts) => {
    if (!Number.isFinite(ts)) return '';
    const m = Math.floor((Date.now() - ts) / 60000);
    if (m < 1) return I18N.t('time.justNow');
    if (m < 60) return I18N.t('time.minutesAgo', { n: m });
    const h = Math.floor(m / 60);
    if (h < 24) return I18N.t('time.hoursAgo', { n: h });
    return I18N.t('time.daysAgo', { n: Math.floor(h / 24) });
  };

  window.ICONS = {
    rect: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2"><rect x="3" y="4" width="14" height="12" rx="1"/></svg>',
    box: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="4" width="14" height="12" rx="1.5"/><rect x="6.5" y="7.5" width="7" height="5" rx=".5" fill="currentColor" stroke="none"/></svg>',
    screen: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 7V4h3M14 4h3v3M17 13v3h-3M6 16H3v-3"/></svg>',
    pin: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3l5 5-3 1-3 3 .5 3.5L10 17l-3.5-3.5L3 17M6.5 13.5L3 10l1.5-1.5L8 9l3-3 1-3z"/></svg>',
    pause: '<svg class="ico" viewBox="0 0 20 20" fill="currentColor"><rect x="5" y="4" width="3.2" height="12" rx="1"/><rect x="11.8" y="4" width="3.2" height="12" rx="1"/></svg>',
    play: '<svg class="ico" viewBox="0 0 20 20" fill="currentColor"><path d="M6 4l10 6-10 6z"/></svg>',
    close: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 5l10 10M15 5L5 15"/></svg>',
    copy: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5" y="5" width="9" height="9" rx="2"/><path d="M11 5V3.5A1.5 1.5 0 009.5 2h-6A1.5 1.5 0 002 3.5v6A1.5 1.5 0 003.5 11H5"/></svg>',
    refresh: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M16 10a6 6 0 11-1.8-4.3M16 3v3.5h-3.5"/></svg>',
    reselect: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 10a6 6 0 101.8-4.3M4 3v3.5h3.5"/></svg>',
    download: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 3v10M6 9l4 4 4-4M4 16h12"/></svg>',
    bookmark: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M5.5 3h9v14l-4.5-3.2L5.5 17z"/></svg>',
    library: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/></svg>',
    image: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.4"/><path d="M4 15l4.5-4.5 3 3L14 11l3 3"/></svg>',
    float: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3" y="7" width="10" height="10" rx="2"/><path d="M8 4h8.5v8.5M16.5 4L10 10.5"/></svg>',
    more: '<svg class="ico" viewBox="0 0 20 20" fill="currentColor"><circle cx="5" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="15" cy="10" r="1.6"/></svg>',
    gear: '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/></svg>',
  };
})();
