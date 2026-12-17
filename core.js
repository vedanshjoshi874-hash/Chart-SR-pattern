/*
 * core.js - pure analysis code (no DOM). Works on raw RGBA pixel data of a chart canvas.
 *  1. buildMask      : find candle-coloured pixels (green / red)
 *  2. extractCandles : turn pixels into O/H/L/C candles (in "pixel units", higher = higher price)
 *  3. findLevels     : support / resistance from clustered swing highs & lows
 *  4. detectPatterns : classic candlestick patterns
 */
(function (root) {
  'use strict';

  const DEFAULT_UP = ['#089981', '#26a69a'];
  const DEFAULT_DOWN = ['#f23645', '#ef5350'];

  function hexToRgb(hex) {
    let h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function colorSets(opt) {
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean).map((s) => String(s).toLowerCase())));
    return [
      uniq([opt.upColor].concat(DEFAULT_UP)).map(hexToRgb),
      uniq([opt.downColor].concat(DEFAULT_DOWN)).map(hexToRgb),
    ];
  }

  /* ---------- 1. colour mask ---------- */
  function buildMask(data, w, h, up, down, tol) {
    const mask = new Uint8Array(w * h);
    const t2 = tol * tol;
    for (let p = 0, i = 0, n = w * h; p < n; p++, i += 4) {
      if (data[i + 3] < 200) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (mx - mn < 40) continue; // grey / background / text
      let m = 0;
      for (let k = 0; k < up.length; k++) {
        const c = up[k], dr = r - c[0], dg = g - c[1], db = b - c[2];
        if (dr * dr + dg * dg + db * db <= t2) { m = 1; break; }
      }
      if (!m) {
        for (let k = 0; k < down.length; k++) {
          const c = down[k], dr = r - c[0], dg = g - c[1], db = b - c[2];
          if (dr * dr + dg * dg + db * db <= t2) { m = 2; break; }
        }
      }
      mask[p] = m;
    }
    return mask;
  }

  /* ---------- 2. candles ---------- */
  function extractCandles(mask, w, h, data) {
    // per column: keep only the longest vertical run of candle-coloured pixels
    // (a candle is one solid run; this ignores stray volume bars / icons in the same column)
    const colTop = new Int32Array(w).fill(-1);
    const colBot = new Int32Array(w).fill(-1);
    const colUp = new Int32Array(w);
    const colDn = new Int32Array(w);
    for (let x = 0; x < w; x++) {
      let start = -1, bestLen = 0, bs = -1, be = -1, up = 0, dn = 0, bup = 0, bdn = 0;
      for (let y = 0; y <= h; y++) {
        const m = y < h ? mask[y * w + x] : 0;
        if (m) {
          if (start < 0) { start = y; up = 0; dn = 0; }
          if (m === 1) up++; else dn++;
        } else if (start >= 0) {
          const len = y - start;
          if (len > bestLen) { bestLen = len; bs = start; be = y - 1; bup = up; bdn = dn; }
          start = -1;
        }
      }
      if (bs >= 0) { colTop[x] = bs; colBot[x] = be; colUp[x] = bup; colDn[x] = bdn; }
    }
    // group neighbouring columns of the same colour into one candle
    const groups = [];
    let cur = null;
    for (let x = 0; x < w; x++) {
      const has = colTop[x] >= 0;
      const dir = has ? (colUp[x] >= colDn[x] ? 1 : 2) : 0;
      if (has && cur && cur.dir === dir) {
        cur.x1 = x;
      } else {
        if (cur) groups.push(cur);
        cur = has ? { x0: x, x1: x, dir } : null;
      }
    }
    if (cur) groups.push(cur);

    const widths = groups.map((g) => g.x1 - g.x0 + 1).sort((a, b) => a - b);
    const medW = widths.length ? widths[widths.length >> 1] : 0;

    const candles = [];
    for (const g of groups) {
      const gw = g.x1 - g.x0 + 1;
      if (gw > Math.max(medW * 2, medW + 3)) continue; // markers / icons / merged blobs
      let top = h, bot = -1;
      for (let x = g.x0; x <= g.x1; x++) {
        if (colTop[x] >= 0 && colTop[x] < top) top = colTop[x];
        if (colBot[x] > bot) bot = colBot[x];
      }
      if (bot < 0) continue;
      // wicks are often 1px wide and anti-aliased (dimmer than the body): grow them with a looser colour test
      if (data && gw >= 3) {
        const dir = g.dir, yMax = Math.floor(h * 0.94) - 1, maxC = Math.max(2, Math.floor(gw * 0.5));
        const loose = (p) => {
          const i = p * 4;
          if (data[i + 3] < 200) return false;
          const r = data[i], gg = data[i + 1], b = data[i + 2];
          return dir === 1 ? (gg > r + 45 && gg >= b - 6 && gg > 80) : (r > gg + 50 && r > b + 30 && r > 100);
        };
        const grow = (from, step) => {
          let y = from + step, gap = 0, last = from;
          while (y >= 0 && y <= yMax) {
            let c = 0;
            for (let x = g.x0; x <= g.x1; x++) if (loose(y * w + x)) c++;
            if (c > maxC) break; // bar-like (volume / icon), not a wick
            if (c >= 1) { last = y; gap = 0; } else if (++gap > 3) break;
            y += step;
          }
          return last;
        };
        top = grow(top, -1);
        bot = grow(bot, 1);
      }
      let bTop = -1, bBot = -1;
      if (gw >= 3) {
        const need = Math.ceil(gw * 0.7);
        for (let y = top; y <= bot; y++) {
          let c = 0;
          const row = y * w;
          for (let x = g.x0; x <= g.x1; x++) if (mask[row + x]) c++;
          if (c >= need) { if (bTop < 0) bTop = y; bBot = y; }
        }
      }
      const hasBody = bTop >= 0;
      const hv = h - (top + 0.5);
      const lv = h - (bot + 0.5);
      let o, c;
      if (hasBody) {
        const tv = h - (bTop + 0.5), bv = h - (bBot + 0.5);
        if (g.dir === 1) { c = tv; o = bv; } else { o = tv; c = bv; }
      } else {
        o = c = (hv + lv) / 2;
      }
      candles.push({ x0: g.x0, x1: g.x1, xc: (g.x0 + g.x1) / 2 + 0.5, w: gw, up: g.dir === 1, hasBody, o, c, h: hv, l: lv });
    }
    const gaps = [];
    for (let i = 1; i < candles.length; i++) gaps.push(candles[i].xc - candles[i - 1].xc);
    gaps.sort((a, b) => a - b);
    const spacing = gaps.length ? gaps[gaps.length >> 1] : 10;
    return { candles, medW, spacing, H: h };
  }

  /* ---------- 3. support / resistance ---------- */
  function pivots(candles, k) {
    const n = candles.length, out = [];
    for (let i = k; i < n - k; i++) {
      let isH = true, isL = true;
      for (let j = i - k; j <= i + k && (isH || isL); j++) {
        if (j === i) continue;
        if (j < i) {
          if (candles[j].h >= candles[i].h) isH = false;
          if (candles[j].l <= candles[i].l) isL = false;
        } else {
          if (candles[j].h > candles[i].h) isH = false;
          if (candles[j].l < candles[i].l) isL = false;
        }
      }
      if (isH) out.push({ v: candles[i].h, i, t: 'H' });
      if (isL) out.push({ v: candles[i].l, i, t: 'L' });
    }
    return out;
  }

  function findLevels(candles, opt) {
    const n = candles.length;
    if (n < 10) return { levels: [], tol: 0 };
    let maxV = -Infinity, minV = Infinity;
    for (const c of candles) { if (c.h > maxV) maxV = c.h; if (c.l < minV) minV = c.l; }
    const tol = Math.max(4, (maxV - minV) * 0.012); // ~1.2% of the visible height
    const k = Math.max(2, (opt.pivotBars | 0) || 3);
    const K = Math.max(k * 3, Math.round(n / 14)); // "major" swing = extreme of a much wider window

    const small = pivots(candles, k);
    const major = pivots(candles, K);
    const all = small.map((p) => ({ v: p.v, i: p.i, t: p.t, maj: 0 }));
    for (const p of major) {
      const hit = all.find((q) => q.i === p.i && q.t === p.t);
      if (hit) hit.maj = 1; else all.push({ v: p.v, i: p.i, t: p.t, maj: 1 });
    }
    all.sort((a, b) => a.v - b.v);

    const clusters = [];
    let cl = null;
    for (const p of all) {
      if (cl && Math.abs(p.v - cl.sum / cl.pts.length) <= tol) { cl.pts.push(p); cl.sum += p.v; }
      else { cl = { pts: [p], sum: p.v }; clusters.push(cl); }
    }

    const minTouches = Math.max(1, (opt.minTouches | 0) || 2);
    const lastClose = candles[n - 1].c;
    const cand = [];
    for (const c of clusters) {
      const v = c.sum / c.pts.length;
      let nH = 0, nL = 0, nMaj = 0, lastI = 0;
      for (const p of c.pts) {
        if (p.t === 'H') nH++; else nL++;
        nMaj += p.maj;
        if (p.i > lastI) lastI = p.i;
      }
      const touches = c.pts.length;
      if (touches < minTouches && !nMaj) continue;
      const score = touches + 3 * nMaj + (nH && nL ? 1.5 : 0) + 1.0 * (lastI / (n - 1));
      cand.push({ v, touches, score, kind: v >= lastClose ? 'R' : 'S' });
    }
    cand.sort((a, b) => b.score - a.score);
    const maxLines = Math.max(1, (opt.maxLines | 0) || 6);
    const chosen = [];
    for (const c of cand) {
      if (chosen.length >= maxLines) break;
      if (chosen.some((q) => Math.abs(q.v - c.v) < tol * 6)) continue;
      chosen.push(c);
    }
    chosen.sort((a, b) => b.v - a.v);
    return { levels: chosen, tol };
  }

  /* ---------- 4. candlestick patterns ---------- */
  function detectPatterns(candles) {
    const n = candles.length;
    const out = [];
    if (n < 8) return out;
    const R = candles.map((c) => c.h - c.l).sort((a, b) => a - b);
    const B = candles.map((c) => Math.abs(c.c - c.o)).sort((a, b) => a - b);
    const medR = R[n >> 1] || 1;
    const medB = B[n >> 1] || 1;
    const minR = Math.max(6, medR * 0.4);

    const m = candles.map((c) => {
      const top = Math.max(c.o, c.c), bot = Math.min(c.o, c.c);
      return { top, bot, body: top - bot, range: c.h - c.l, upper: c.h - top, lower: bot - c.l, up: c.up, mid: (top + bot) / 2, h: c.h, l: c.l };
    });

    // trend that ENDS at candle i (inclusive): +1 up, -1 down, 0 sideways
    const trendAt = (i) => {
      const L = 5;
      if (i < L) return 0;
      let s = 0;
      for (let j = i - L + 1; j <= i; j++) s += m[j].range;
      const avg = s / L;
      const d = candles[i].c - candles[i - L].c;
      if (d > avg * 0.8) return 1;
      if (d < -avg * 0.8) return -1;
      return 0;
    };
    const P = (name, abbr, bias, span) => ({ name, abbr, bias, span });
    const big = (i) => m[i].range >= minR;

    const three = (i) => {
      if (i < 2) return null;
      const a = m[i - 2], b = m[i - 1], c = m[i];
      if (!big(i - 2) || !big(i) || b.range < 3) return null;
      const t = trendAt(i - 2);
      // Morning / Evening star
      if (t < 0 && !a.up && a.body >= 0.5 * a.range && a.body >= 0.8 * medB && b.body <= 0.4 * a.body &&
          b.top <= a.bot + 0.3 * a.body && c.up && c.body >= 0.4 * c.range && c.top > a.mid) {
        return P('Morning Star', 'MS', 'bull', 3);
      }
      if (t > 0 && a.up && a.body >= 0.5 * a.range && a.body >= 0.8 * medB && b.body <= 0.4 * a.body &&
          b.bot >= a.top - 0.3 * a.body && !c.up && c.body >= 0.4 * c.range && c.bot < a.mid) {
        return P('Evening Star', 'ES', 'bear', 3);
      }
      // Three white soldiers / black crows
      const t0 = trendAt(i - 3);
      if (t0 <= 0 && a.up && b.up && c.up && big(i - 1) &&
          a.body >= 0.55 * a.range && b.body >= 0.55 * b.range && c.body >= 0.55 * c.range &&
          b.top > a.top && c.top > b.top && b.bot >= a.bot && b.bot <= a.top && c.bot >= b.bot && c.bot <= b.top &&
          a.upper <= 0.3 * a.body && b.upper <= 0.3 * b.body && c.upper <= 0.3 * c.body) {
        return P('Three White Soldiers', '3WS', 'bull', 3);
      }
      if (t0 >= 0 && !a.up && !b.up && !c.up && big(i - 1) &&
          a.body >= 0.55 * a.range && b.body >= 0.55 * b.range && c.body >= 0.55 * c.range &&
          b.bot < a.bot && c.bot < b.bot && b.top <= a.top && b.top >= a.bot && c.top <= b.top && c.top >= b.bot &&
          a.lower <= 0.3 * a.body && b.lower <= 0.3 * b.body && c.lower <= 0.3 * c.body) {
        return P('Three Black Crows', '3BC', 'bear', 3);
      }
      return null;
    };

    const two = (i) => {
      if (i < 1) return null;
      const a = m[i - 1], b = m[i];
      if (!big(i - 1) || !big(i)) return null;
      const t = trendAt(i - 1);
      // Engulfing
      if (t < 0 && !a.up && b.up && b.bot <= a.bot + 1 && b.top >= a.top - 1 && b.body > a.body && a.body >= 2) {
        return P('Bullish Engulfing', 'BE', 'bull', 2);
      }
      if (t > 0 && a.up && !b.up && b.top >= a.top - 1 && b.bot <= a.bot + 1 && b.body > a.body && a.body >= 2) {
        return P('Bearish Engulfing', 'BrE', 'bear', 2);
      }
      // Piercing line / Dark cloud cover
      if (t < 0 && !a.up && b.up && a.body >= 0.5 * a.range && b.bot <= a.bot + 1 && b.top > a.mid && b.top < a.top) {
        return P('Piercing Line', 'PL', 'bull', 2);
      }
      if (t > 0 && a.up && !b.up && a.body >= 0.5 * a.range && b.top >= a.top - 1 && b.bot < a.mid && b.bot > a.bot) {
        return P('Dark Cloud Cover', 'DCC', 'bear', 2);
      }
      // Harami
      if (t < 0 && !a.up && b.up && a.body >= 0.5 * a.range && a.body >= 0.8 * medB &&
          b.top <= a.top && b.bot >= a.bot && b.body <= 0.6 * a.body) {
        return P('Bullish Harami', 'BH', 'bull', 2);
      }
      if (t > 0 && a.up && !b.up && a.body >= 0.5 * a.range && a.body >= 0.8 * medB &&
          b.top <= a.top && b.bot >= a.bot && b.body <= 0.6 * a.body) {
        return P('Bearish Harami', 'BrH', 'bear', 2);
      }
      // Tweezers
      const tt = Math.max(2, medR * 0.06);
      if (t < 0 && !a.up && b.up && Math.abs(a.l - b.l) <= tt) return P('Tweezer Bottom', 'TB', 'bull', 2);
      if (t > 0 && a.up && !b.up && Math.abs(a.h - b.h) <= tt) return P('Tweezer Top', 'TT', 'bear', 2);
      return null;
    };

    const single = (i) => {
      const x = m[i];
      if (x.range < minR) return null;
      const t = trendAt(i - 1);
      const b = x.body, r = x.range, bb = Math.max(b, 1);
      if (b <= 0.1 * r && r >= medR * 0.7) {
        if (x.lower >= 0.65 * r && x.upper <= 0.12 * r) return P('Dragonfly Doji', 'DD', t < 0 ? 'bull' : 'neutral', 1);
        if (x.upper >= 0.65 * r && x.lower <= 0.12 * r) return P('Gravestone Doji', 'GD', t > 0 ? 'bear' : 'neutral', 1);
        if (x.upper >= 0.3 * r && x.lower >= 0.3 * r) return P('Long-legged Doji', 'LLD', 'neutral', 1);
        return P('Doji', 'D', 'neutral', 1);
      }
      if (b <= 0.35 * r) {
        if (x.lower >= 2 * bb && x.lower >= 0.55 * r && x.upper <= 0.15 * r) {
          if (t < 0) return P('Hammer', 'H', 'bull', 1);
          if (t > 0) return P('Hanging Man', 'HM', 'bear', 1);
        }
        if (x.upper >= 2 * bb && x.upper >= 0.55 * r && x.lower <= 0.15 * r) {
          if (t < 0) return P('Inverted Hammer', 'IH', 'bull', 1);
          if (t > 0) return P('Shooting Star', 'SS', 'bear', 1);
        }
      }
      if (b >= 0.92 * r && r >= medR * 1.3) {
        return x.up ? P('Bullish Marubozu', 'BMz', 'bull', 1) : P('Bearish Marubozu', 'RMz', 'bear', 1);
      }
      return null;
    };

    for (let i = 0; i < n; i++) {
      const p = three(i) || two(i) || single(i);
      if (p) { p.i = i; out.push(p); }
    }
    return out;
  }

  /* ---------- helpers for price calibration ---------- */
  function fitLinear(pts) { // price = a + b * v
    const n = pts.length;
    if (n < 2) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, mn = Infinity, mx = -Infinity;
    for (const p of pts) {
      sx += p.v; sy += p.p; sxx += p.v * p.v; sxy += p.v * p.p;
      if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v;
    }
    if (mx - mn < 10) return null;
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-9) return null;
    const b = (n * sxy - sx * sy) / den;
    const a = (sy - b * sx) / n;
    if (!(b > 0)) return null;
    return { a, b };
  }

  function parseLegend(text) {
    if (!text) return null;
    const t = String(text).replace(/\u2212/g, '-');
    const num = '([\\d,]+(?:\\.\\d+)?)';
    const m = t.match(new RegExp('O\\s*' + num + '\\s*H\\s*' + num + '\\s*L\\s*' + num + '\\s*C\\s*' + num));
    if (!m) return null;
    const f = (s) => parseFloat(s.replace(/,/g, ''));
    return { o: f(m[1]), h: f(m[2]), l: f(m[3]), c: f(m[4]), dec: (m[4].split('.')[1] || '').length };
  }

  /* ---------- public entry ---------- */
  function analyze(data, w, h, opt) {
    opt = opt || {};
    const sets = colorSets(opt);
    const mask = buildMask(data, w, h, sets[0], sets[1], 45);
    mask.fill(0, Math.floor(h * 0.94) * w); // event markers (E, D ...) are drawn in the bottom strip
    const ex = extractCandles(mask, w, h, data);
    const lv = findLevels(ex.candles, opt);
    const patterns = ex.medW >= 3 ? detectPatterns(ex.candles) : [];
    return { candles: ex.candles, medW: ex.medW, spacing: ex.spacing, H: h, W: w, levels: lv.levels, tol: lv.tol, patterns };
  }

  const API = { analyze, buildMask, extractCandles, findLevels, detectPatterns, fitLinear, parseLegend };
  root.SRCore = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : this);
