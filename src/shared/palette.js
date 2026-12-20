/* Palette extraction + color formatting. Works in Node (main/tests) and in the renderer (window.Palette). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Palette = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- color space ----------
  const clampByte = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n >= 255) return 255;
    return Math.round(n);
  };

  const LIN = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  const fLab = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

  function rgbToLab(r, g, b) {
    const R = LIN[clampByte(r)], G = LIN[clampByte(g)], B = LIN[clampByte(b)];
    const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
    const y = R * 0.2126729 + G * 0.7151522 + B * 0.0721750;
    const z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883;
    const fx = fLab(x), fy = fLab(y), fz = fLab(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  function deltaE(a, b) {
    const d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2];
    return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2);
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- sampling ----------
  /**
   * Sample pixels of `rect` (in pixel coordinates) from a 4-channel buffer.
   * Returns a Uint8Array of packed r,g,b triples. `order` is 'rgba' or 'bgra'.
   * Uses exact full scan within budget, and deterministic stratified jittered
   * sampling when downsampling so extreme aspect ratios respect `maxSamples`
   * and periodic patterns (checkerboards, stripes) do not alias.
   */
  function samplePixels(data, width, height, rect, maxSamples = 20000, order = 'rgba') {
    if (!data || !rect || !Number.isFinite(width) || !Number.isFinite(height)) return new Uint8Array(0);
    const w = Math.floor(width);
    const h = Math.floor(height);
    if (w <= 0 || h <= 0) return new Uint8Array(0);
    if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.w) || !Number.isFinite(rect.h)) {
      return new Uint8Array(0);
    }
    const maxRows = Math.floor(data.length / (w * 4));
    const effH = Math.min(h, maxRows);
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(w, Math.ceil(rect.x + rect.w));
    const y1 = Math.min(effH, Math.ceil(rect.y + rect.h));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) return new Uint8Array(0);

    const budget = Math.max(1, Math.floor(Number.isFinite(maxSamples) ? maxSamples : 20000));
    const ri = order === 'bgra' ? 2 : 0;
    const bi = order === 'bgra' ? 0 : 2;
    const area = rw * rh;

    if (area <= budget) {
      const out = new Uint8Array(area * 3);
      let n = 0;
      for (let py = y0; py < y1; py++) {
        let i = (py * w + x0) * 4;
        for (let px = x0; px < x1; px++, i += 4) {
          out[n++] = data[i + ri];
          out[n++] = data[i + 1];
          out[n++] = data[i + bi];
        }
      }
      return out;
    }

    const scale = Math.sqrt(budget / area);
    let nx, ny;
    if (rw <= rh) {
      nx = Math.max(1, Math.min(rw, Math.floor(rw * scale)));
      ny = Math.max(1, Math.min(rh, Math.floor(budget / nx)));
    } else {
      ny = Math.max(1, Math.min(rh, Math.floor(rh * scale)));
      nx = Math.max(1, Math.min(rw, Math.floor(budget / ny)));
    }

    const stepX = rw / nx;
    const stepY = rh / ny;
    const out = new Uint8Array(nx * ny * 3);
    let n = 0;
    for (let iy = 0; iy < ny; iy++) {
      const baseY = iy * stepY;
      const iyHash = Math.imul(iy + 1, 0x85ebca77);
      for (let ix = 0; ix < nx; ix++) {
        let hash = (Math.imul(ix + 1, 0x9e3779b1) ^ iyHash) >>> 0;
        hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b) >>> 0;
        hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35) >>> 0;
        hash = (hash ^ (hash >>> 16)) >>> 0;
        const u = (hash & 0xffff) / 65536;
        const v = (hash >>> 16) / 65536;
        const px = x0 + Math.min(rw - 1, Math.floor((ix + u) * stepX));
        const py = y0 + Math.min(rh - 1, Math.floor(baseY + v * stepY));
        const i = (py * w + px) * 4;
        out[n++] = data[i + ri];
        out[n++] = data[i + 1];
        out[n++] = data[i + bi];
      }
    }
    return out;
  }

  function sortByCount(list) {
    return list.sort((a, b) => b.count - a.count);
  }

  /** Count exact RGB triples once, retaining their first-seen order for deterministic clustering. */
  function dedupeSamples(samples, n) {
    const counts = new Map();
    for (let i = 0, p = 0; i < n; i++, p += 3) {
      const rgb = (samples[p] << 16) | (samples[p + 1] << 8) | samples[p + 2];
      counts.set(rgb, (counts.get(rgb) || 0) + 1);
    }
    const u = counts.size;
    const ur = new Uint8Array(u), ug = new Uint8Array(u), ub = new Uint8Array(u);
    const uw = new Uint32Array(u);
    let i = 0;
    for (const [rgb, weight] of counts) {
      ur[i] = rgb >>> 16;
      ug[i] = (rgb >>> 8) & 255;
      ub[i] = rgb & 255;
      uw[i] = weight;
      i++;
    }
    return { u, ur, ug, ub, uw };
  }

  // ---------- algorithms ----------
  function kmeans(samples, k, opts = {}) {
    const n = Math.floor(samples.length / 3);
    if (!n || k < 1) return [];
    const { u, ur, ug, ub, uw } = dedupeSamples(samples, n);
    let kk = Math.min(Math.floor(k), u);
    if (kk < 1) return [];

    // Exact shortcut: when unique colours fit within k, each unique colour is its own zero-error cluster.
    if (u <= kk) {
      const out = new Array(u);
      for (let i = 0; i < u; i++) out[i] = { r: ur[i], g: ug[i], b: ub[i], count: uw[i] };
      return sortByCount(out);
    }

    const lab = new Float64Array(u * 3);
    for (let i = 0, p = 0; i < u; i++, p += 3) {
      const R = LIN[ur[i]], G = LIN[ug[i]], B = LIN[ub[i]];
      const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
      const y = R * 0.2126729 + G * 0.7151522 + B * 0.0721750;
      const z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883;
      const fx = fLab(x), fy = fLab(y), fz = fLab(z);
      lab[p] = 116 * fy - 16;
      lab[p + 1] = 500 * (fx - fy);
      lab[p + 2] = 200 * (fy - fz);
    }

    const rand = mulberry32(opts.seed == null ? 7 : opts.seed);
    const centers = new Float64Array(kk * 3);
    const setCenter = (c, i) => {
      const cp = c * 3, ip = i * 3;
      centers[cp] = lab[ip]; centers[cp + 1] = lab[ip + 1]; centers[cp + 2] = lab[ip + 2];
    };

    // Weighted k-means++ seeding (deterministic)
    {
      let r = rand() * n, idx = 0;
      for (; idx < u - 1; idx++) { r -= uw[idx]; if (r <= 0) break; }
      setCenter(0, idx);
    }
    const d2 = new Float64Array(u).fill(Infinity);
    for (let c = 1; c < kk; c++) {
      const cp = (c - 1) * 3;
      const cL = centers[cp], cA = centers[cp + 1], cB = centers[cp + 2];
      let sum = 0, lastPos = -1;
      for (let i = 0, p = 0; i < u; i++, p += 3) {
        const dl = lab[p] - cL, da = lab[p + 1] - cA, db = lab[p + 2] - cB;
        const d = dl * dl + da * da + db * db;
        if (d < d2[i]) d2[i] = d;
        const w = d2[i] * uw[i];
        if (w > 0) { sum += w; lastPos = i; }
      }
      if (sum === 0 || lastPos < 0) { kk = c; break; }
      let r = rand() * sum, idx = 0;
      for (; idx < lastPos; idx++) { r -= d2[idx] * uw[idx]; if (r <= 0) break; }
      setCenter(c, idx);
    }

    const assign = new Int32Array(u).fill(-1);
    const sums = new Float64Array(kk * 3);
    const counts = new Float64Array(kk);
    const iterations = Math.max(1, Math.floor(opts.iterations) || 16);
    for (let it = 0; it < iterations; it++) {
      let changed = 0;
      sums.fill(0);
      counts.fill(0);
      for (let i = 0, p = 0; i < u; i++, p += 3) {
        const l0 = lab[p], a0 = lab[p + 1], b0 = lab[p + 2];
        let best = 0, bd = Infinity;
        for (let c = 0, cp = 0; c < kk; c++, cp += 3) {
          const dl = l0 - centers[cp], da = a0 - centers[cp + 1], db = b0 - centers[cp + 2];
          const d = dl * dl + da * da + db * db;
          if (d < bd) { bd = d; best = c; }
        }
        if (assign[i] !== best) { assign[i] = best; changed++; }
        const w = uw[i], bp = best * 3;
        sums[bp] += l0 * w; sums[bp + 1] += a0 * w; sums[bp + 2] += b0 * w;
        counts[best] += w;
      }
      for (let c = 0, cp = 0; c < kk; c++, cp += 3) {
        const cnt = counts[c];
        if (cnt) {
          centers[cp] = sums[cp] / cnt;
          centers[cp + 1] = sums[cp + 1] / cnt;
          centers[cp + 2] = sums[cp + 2] / cnt;
        }
      }
      if (!changed) break;
    }

    // Output the weighted mean sRGB of each cluster (more faithful than converting Lab centers back).
    const rs = new Float64Array(kk * 3), cnt = new Float64Array(kk);
    for (let i = 0; i < u; i++) {
      const c = assign[i], w = uw[i], cp = c * 3;
      rs[cp] += ur[i] * w; rs[cp + 1] += ug[i] * w; rs[cp + 2] += ub[i] * w;
      cnt[c] += w;
    }
    const out = [];
    for (let c = 0, cp = 0; c < kk; c++, cp += 3) {
      if (!cnt[c]) continue;
      out.push({ r: Math.round(rs[cp] / cnt[c]), g: Math.round(rs[cp + 1] / cnt[c]), b: Math.round(rs[cp + 2] / cnt[c]), count: cnt[c] });
    }
    return sortByCount(out);
  }

  function medianCut(samples, k) {
    const n = Math.floor(samples.length / 3);
    if (!n || k < 1) return [];
    const idx = new Uint32Array(n);
    const scratch = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    const hist = new Uint32Array(256);
    const offs = new Uint32Array(256);
    const boxes = [{ s: 0, e: n, ch: 0, span: 0 }];
    const measure = (box) => {
      let mn0 = 255, mn1 = 255, mn2 = 255;
      let mx0 = 0, mx1 = 0, mx2 = 0;
      for (let j = box.s; j < box.e; j++) {
        const p = idx[j] * 3;
        const r = samples[p], g = samples[p + 1], b = samples[p + 2];
        if (r < mn0) mn0 = r; if (r > mx0) mx0 = r;
        if (g < mn1) mn1 = g; if (g > mx1) mx1 = g;
        if (b < mn2) mn2 = b; if (b > mx2) mx2 = b;
      }
      const s0 = mx0 - mn0, s1 = mx1 - mn1, s2 = mx2 - mn2;
      if (s1 > s0 && s1 >= s2) { box.ch = 1; box.span = s1; }
      else if (s2 > s0 && s2 > s1) { box.ch = 2; box.span = s2; }
      else { box.ch = 0; box.span = s0; }
    };
    measure(boxes[0]);
    const target = Math.floor(k);
    while (boxes.length < target) {
      let pick = -1, score = 0;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        const len = b.e - b.s;
        const sc = b.span * len;
        if (len > 1 && b.span > 0 && sc > score) { score = sc; pick = i; }
      }
      if (pick < 0) break;
      const b = boxes[pick];
      const ch = b.ch;
      // 256-bucket counting sort on 8-bit channel `ch` (O(len + 256), stable).
      hist.fill(0);
      for (let j = b.s; j < b.e; j++) hist[samples[idx[j] * 3 + ch]]++;
      let pos = b.s;
      for (let v = 0; v < 256; v++) { offs[v] = pos; pos += hist[v]; }
      for (let j = b.s; j < b.e; j++) {
        const id = idx[j];
        scratch[offs[samples[id * 3 + ch]]++] = id;
      }
      idx.set(scratch.subarray(b.s, b.e), b.s);
      // Split at the median, but never between identical values: flat regions must stay in one box.
      const m0 = (b.s + b.e) >>> 1;
      const v = samples[idx[m0] * 3 + ch];
      const hi = offs[v];
      const lo = hi - hist[v];
      const mid = lo > b.s && (hi >= b.e || m0 - lo <= hi - m0) ? lo : hi;
      const left = { s: b.s, e: mid, ch: 0, span: 0 };
      const right = { s: mid, e: b.e, ch: 0, span: 0 };
      measure(left); measure(right);
      boxes.splice(pick, 1, left, right);
    }
    return sortByCount(boxes.map((b) => {
      let r = 0, g = 0, bl = 0;
      for (let j = b.s; j < b.e; j++) { const p = idx[j] * 3; r += samples[p]; g += samples[p + 1]; bl += samples[p + 2]; }
      const c = b.e - b.s;
      return { r: Math.round(r / c), g: Math.round(g / c), b: Math.round(bl / c), count: c };
    }));
  }

  function dominant(samples, k) {
    const n = Math.floor(samples.length / 3);
    if (!n || k < 1) return [];
    const sums = new Float64Array(4096 * 3), counts = new Float64Array(4096);
    for (let i = 0, p = 0; i < n; i++, p += 3) {
      const r = samples[p], g = samples[p + 1], b = samples[p + 2];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const kp = key * 3;
      sums[kp] += r; sums[kp + 1] += g; sums[kp + 2] += b; counts[key]++;
    }
    const bins = [];
    for (let key = 0; key < 4096; key++) {
      const c = counts[key];
      if (!c) continue;
      const kp = key * 3;
      const sr = sums[kp], sg = sums[kp + 1], sb = sums[kp + 2];
      bins.push({ sr, sg, sb, count: c, lab: rgbToLab(Math.round(sr / c), Math.round(sg / c), Math.round(sb / c)) });
    }
    bins.sort((a, b) => b.count - a.count);
    // Keep distinct colours chosen at stricter thresholds and only fill remaining slots at looser thresholds.
    const target = Math.min(Math.floor(k), bins.length);
    const chosen = [];
    const used = new Uint8Array(bins.length);
    for (const thr of [18, 10, 4, 0]) {
      if (chosen.length >= target) break;
      const thr2 = thr * thr;
      for (let i = 0; i < bins.length && chosen.length < target; i++) {
        if (used[i]) continue;
        const bl = bins[i].lab;
        let ok = true;
        for (let j = 0; j < chosen.length; j++) {
          const cl = chosen[j].lab;
          const d0 = cl[0] - bl[0], d1 = cl[1] - bl[1], d2 = cl[2] - bl[2];
          if (d0 * d0 + d1 * d1 + d2 * d2 < thr2) { ok = false; break; }
        }
        if (ok) { chosen.push(bins[i]); used[i] = 1; }
      }
    }
    const acc = chosen.map(() => ({ r: 0, g: 0, b: 0, count: 0 }));
    for (let bi = 0; bi < bins.length; bi++) {
      const bin = bins[bi], bl = bin.lab;
      let best = 0, bd = Infinity;
      for (let i = 0; i < chosen.length; i++) {
        const cl = chosen[i].lab;
        const d0 = cl[0] - bl[0], d1 = cl[1] - bl[1], d2 = cl[2] - bl[2];
        const d = d0 * d0 + d1 * d1 + d2 * d2;
        if (d < bd) { bd = d; best = i; }
      }
      const a = acc[best];
      a.r += bin.sr; a.g += bin.sg; a.b += bin.sb; a.count += bin.count;
    }
    return sortByCount(acc.filter((a) => a.count).map((a) => ({
      r: Math.round(a.r / a.count), g: Math.round(a.g / a.count), b: Math.round(a.b / a.count), count: a.count,
    })));
  }

  /** Merge colors closer than `threshold` (CIE76 ΔE), weighted by pixel count. */
  function mergeSimilar(colors, threshold = 5) {
    if (!colors || !colors.length) return [];
    if (!(threshold > 0)) return sortByCount(colors.map((c) => ({ ...c })));
    const list = colors.map((c) => {
      const count = Number.isFinite(c.count) && c.count >= 0 ? c.count : 0;
      const r = clampByte(c.r), g = clampByte(c.g), b = clampByte(c.b);
      return {
        ...c, r, g, b, count,
        sr: r * count, sg: g * count, sb: b * count,
        n: 1, ur: r, ug: g, ub: b,
        lab: rgbToLab(r, g, b),
      };
    });
    for (;;) {
      let bi = -1, bj = -1, bd = threshold;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const d = deltaE(list[i].lab, list[j].lab);
          if (d < bd || (bi < 0 && d <= bd)) { bd = d; bi = i; bj = j; }
        }
      }
      if (bi < 0) break;
      const a = list[bi], b = list[bj];
      const count = a.count + b.count;
      const sr = a.sr + b.sr, sg = a.sg + b.sg, sb = a.sb + b.sb;
      const n = a.n + b.n;
      const ur = a.ur + b.ur, ug = a.ug + b.ug, ub = a.ub + b.ub;
      const r = count > 0 ? Math.round(sr / count) : Math.round(ur / n);
      const g = count > 0 ? Math.round(sg / count) : Math.round(ug / n);
      const bl = count > 0 ? Math.round(sb / count) : Math.round(ub / n);
      list.splice(bj, 1);
      list[bi] = { r, g, b: bl, count, sr, sg, sb, n, ur, ug, ub, lab: rgbToLab(r, g, bl) };
    }
    return sortByCount(list.map(({ lab, sr, sg, sb, n, ur, ug, ub, ...c }) => c));
  }

  /** Integer percentages that sum to 100 (largest remainder). */
  function withShares(colors) {
    if (!colors || !colors.length) return [];
    const counts = colors.map((c) => (Number.isFinite(c.count) && c.count > 0 ? c.count : 0));
    const total = counts.reduce((s, v) => s + v, 0);
    if (!total) return [];
    const raw = counts.map((v) => (v / total) * 100);
    const floor = raw.map(Math.floor);
    let rest = 100 - floor.reduce((s, v) => s + v, 0);
    raw.map((v, i) => [v - floor[i], i])
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .forEach(([, i]) => { if (rest > 0) { floor[i]++; rest--; } });
    return colors.map((c, i) => ({ r: clampByte(c.r), g: clampByte(c.g), b: clampByte(c.b), count: counts[i], share: floor[i] }));
  }

  const ALGORITHMS = { kmeans, median: medianCut, dominant };

  /** Merge threshold as CIE76 ΔE (0 = off). `true` from old settings means the default 10. */
  function mergeThreshold(v) {
    if (v === true) return 10;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /**
   * With merging on, twice as many candidates are extracted and near-duplicates merged, then the
   * largest `count` are kept — so merged slots are filled by other distinct colours, not lost.
   */
  function extract(samples, opts = {}) {
    const rawCount = Number(opts.count);
    const count = Math.max(1, Math.min(16, Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 6));
    const fn = ALGORITHMS[opts.algorithm] || kmeans;
    const threshold = mergeThreshold(opts.merge);
    if (!threshold) return withShares(fn(samples, count, opts));
    const merged = mergeSimilar(fn(samples, Math.min(32, count * 2), opts), threshold);
    return withShares(merged.slice(0, count));
  }

  // ---------- formatting ----------
  const h2 = (v) => clampByte(v).toString(16).padStart(2, '0').toUpperCase();
  const hex = (c) => '#' + h2(c.r) + h2(c.g) + h2(c.b);

  function fromHex(s) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(s == null ? '' : s).trim());
    if (!m) return null;
    const raw = m[1].length === 3 ? m[1][0] + m[1][0] + m[1][1] + m[1][1] + m[1][2] + m[1][2] : m[1];
    const v = parseInt(raw, 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }

  function hsl(c) {
    const r = clampByte(c.r) / 255, g = clampByte(c.g) / 255, b = clampByte(c.b) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [Math.round(h) % 360, Math.round(s * 100), Math.round(l * 100)];
  }

  function format(c, fmt, i = 0) {
    switch (fmt) {
      case 'rgb': return `rgb(${clampByte(c.r)}, ${clampByte(c.g)}, ${clampByte(c.b)})`;
      case 'hsl': { const [h, s, l] = hsl(c); return `hsl(${h}, ${s}%, ${l}%)`; }
      case 'css': return `--color-${i + 1}: ${hex(c)};`;
      default: return hex(c);
    }
  }

  function formatAll(colors, fmt) {
    if (fmt === 'css') return colors.length ? ':root {\n' + colors.map((c, i) => '  ' + format(c, 'css', i)).join('\n') + '\n}' : ':root {}';
    return colors.map((c, i) => format(c, fmt, i)).join('\n');
  }

  return { mergeThreshold, rgbToLab, deltaE, samplePixels, kmeans, medianCut, dominant, mergeSimilar, withShares, extract, hex, fromHex, hsl, format, formatAll };
});
