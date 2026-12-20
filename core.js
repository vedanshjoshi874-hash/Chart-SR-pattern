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

    const minTouches = Math.max(2, (opt.minTouches | 0) || 3);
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
      // important = a major swing that was tested again, or touched many times
      if (!((nMaj >= 1 && touches >= 2) || touches >= minTouches)) continue;
      const score = touches + 4 * nMaj + (nH && nL ? 2 : 0) + 1.0 * (lastI / (n - 1));
      cand.push({ v, touches, score, kind: v >= lastClose ? 'R' : 'S' });
    }
    cand.sort((a, b) => b.score - a.score);
    const maxLines = Math.max(1, (opt.maxLines | 0) || 4);
    const chosen = [];
    for (const c of cand) {
      if (chosen.length >= maxLines) break;
      if (chosen.some((q) => Math.abs(q.v - c.v) < tol * 12)) continue;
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

  /* ---------- 5. chart patterns: head & shoulders, cup & handle ---------- */
  function zigzag(cs, thr) {
    const n = cs.length, pts = [];
    if (n < 3) return pts;
    let dir = 0, ext = null;
    let hi = { i: 0, v: cs[0].h }, lo = { i: 0, v: cs[0].l };
    for (let i = 1; i < n; i++) {
      const c = cs[i];
      if (dir === 0) {
        if (c.h > hi.v) hi = { i, v: c.h };
        if (c.l < lo.v) lo = { i, v: c.l };
        if (hi.v - c.l >= thr && hi.i < i) { pts.push({ i: hi.i, v: hi.v, t: 'H' }); dir = -1; ext = { i, v: c.l }; }
        else if (c.h - lo.v >= thr && lo.i < i) { pts.push({ i: lo.i, v: lo.v, t: 'L' }); dir = 1; ext = { i, v: c.h }; }
      } else if (dir === 1) {
        if (c.h >= ext.v) ext = { i, v: c.h };
        else if (ext.v - c.l >= thr) { pts.push({ i: ext.i, v: ext.v, t: 'H' }); dir = -1; ext = { i, v: c.l }; }
      } else {
        if (c.l <= ext.v) ext = { i, v: c.l };
        else if (c.h - ext.v >= thr) { pts.push({ i: ext.i, v: ext.v, t: 'L' }); dir = 1; ext = { i, v: c.h }; }
      }
    }
    if (ext) pts.push({ i: ext.i, v: ext.v, t: dir === 1 ? 'H' : 'L', tent: true });
    return pts;
  }

  function polyfit2(ys) { // y = c0 + c1*t + c2*t^2, t in [0,1]
    const m = ys.length;
    if (m < 6) return null;
    let s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (let j = 0; j < m; j++) {
      const t = j / (m - 1), t2 = t * t, y = ys[j];
      s1 += t; s2 += t2; s3 += t2 * t; s4 += t2 * t2; y0 += y; y1 += t * y; y2 += t2 * y;
    }
    const A = [[m, s1, s2, y0], [s1, s2, s3, y1], [s2, s3, s4, y2]];
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-12) return null;
      const tmp = A[c]; A[c] = A[p]; A[p] = tmp;
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 4; k++) A[r][k] -= f * A[c][k];
      }
    }
    const c0 = A[0][3] / A[0][0], c1 = A[1][3] / A[1][1], c2 = A[2][3] / A[2][2];
    const mean = y0 / m;
    let ssr = 0, sst = 0;
    for (let j = 0; j < m; j++) {
      const t = j / (m - 1), f = c0 + c1 * t + c2 * t * t;
      ssr += (ys[j] - f) * (ys[j] - f);
      sst += (ys[j] - mean) * (ys[j] - mean);
    }
    return { c0, c1, c2, r2: sst > 0 ? 1 - ssr / sst : 0 };
  }

  function findHS(cs, zz, range) {
    const n = cs.length, out = [];
    for (let s = 0; s + 4 < zz.length; s++) {
      const p = zz.slice(s, s + 5);
      const top = p[0].t === 'H';
      // normalise to "top" geometry with sign: sg=+1 for top, -1 for inverse
      const sg = top ? 1 : -1;
      const A = p.map((q) => sg * q.v); // shoulders/head are the maxima in this space
      const ls = A[0], n1 = A[1], hd = A[2], n2 = A[3], rs = A[4];
      const neck = (n1 + n2) / 2, head = hd - neck;
      if (head < range * 0.15) continue;
      if (!(hd > ls && hd > rs)) continue;
      if (hd - Math.max(ls, rs) < 0.12 * head) continue; // head must clearly stand out
      // a reversal pattern needs a prior move into it: the swing before the left shoulder must start well below the neckline
      const pre = s > 0 ? sg * zz[s - 1].v : sg * cs[0].c;
      if (neck - pre < 0.25 * head) continue;
      const s1 = ls - neck, s3 = rs - neck;
      if (s1 < 0.4 * head || s3 < 0.4 * head || s1 > 0.85 * head || s3 > 0.85 * head) continue;
      if (Math.abs(ls - rs) > 0.25 * head) continue;
      if (Math.abs(n1 - n2) > 0.3 * head) continue;
      const d1 = p[2].i - p[0].i, d2 = p[4].i - p[2].i;
      if (d1 < 4 || d2 < 4 || p[4].i - p[0].i < 14) continue;
      if (p[1].i - p[0].i < 3 || p[2].i - p[1].i < 3 || p[3].i - p[2].i < 3 || p[4].i - p[3].i < 3) continue; // each swing needs a few bars
      const r = d1 / d2;
      if (r < 0.4 || r > 2.5) continue;
      const nv = (i) => p[1].v + (p[3].v - p[1].v) * (i - p[1].i) / (p[3].i - p[1].i);
      let status = 'forming', confirmI = -1;
      for (let i = p[4].i + 1; i < n; i++) {
        if (top ? cs[i].c < nv(i) : cs[i].c > nv(i)) { status = 'confirmed'; confirmI = i; break; }
      }
      const labels = ['Left shoulder', 'Neck', 'Head', 'Neck', 'Right shoulder'];
      out.push({
        kind: top ? 'hs' : 'ihs',
        name: top ? 'Head & Shoulders' : 'Inverse Head & Shoulders',
        bias: top ? 'bear' : 'bull',
        status, confirmI,
        size: head,
        pts: p.map((q, k) => ({ i: q.i, v: q.v, label: labels[k] })),
        neck: { i1: p[1].i, v1: p[1].v, i2: p[3].i, v2: p[3].v },
        startI: p[0].i, endI: Math.max(p[4].i, confirmI),
      });
    }
    out.sort((a, b) => b.size - a.size);
    const chosen = [];
    for (const o of out) {
      if (chosen.some((q) => !(o.endI < q.startI || o.startI > q.endI))) continue;
      chosen.push(o);
      if (chosen.length >= 2) break;
    }
    return chosen;
  }

  function findCup(cs, zz, range) {
    const n = cs.length, found = [];
    const highs = zz.filter((p) => p.t === 'H');
    for (const a of highs) {
      for (const b of highs) {
        if (b.i <= a.i) continue;
        const w = b.i - a.i;
        if (w < 20 || w > n * 0.85 || n - 1 - b.i < 3) continue;
        let minV = Infinity, minI = -1, maxBetween = -Infinity;
        for (let i = a.i; i <= b.i; i++) {
          if (cs[i].l < minV) { minV = cs[i].l; minI = i; }
          if (i > a.i && i < b.i && cs[i].h > maxBetween) maxBetween = cs[i].h;
        }
        const rim = (a.v + b.v) / 2, depth = rim - minV;
        if (depth < range * 0.1) continue;
        if (Math.abs(a.v - b.v) > 0.15 * depth) continue;
        if (maxBetween > Math.max(a.v, b.v) + 0.08 * depth) continue;
        if (minI < a.i + 0.2 * w || minI > b.i - 0.2 * w) continue;
        const ys = [];
        let low3 = 0;
        for (let i = a.i; i <= b.i; i++) { ys.push(cs[i].c); if (cs[i].c <= minV + depth / 3) low3++; }
        if (low3 / ys.length < 0.42) continue; // too V-shaped (a parabola spends ~58% of its width in the lower third)
        const f = polyfit2(ys);
        if (!f || f.c2 <= 0 || f.r2 < 0.8) continue;
        const vx = -f.c1 / (2 * f.c2);
        if (vx < 0.3 || vx > 0.7) continue;
        // handle: shallow pull-back after the right rim, staying in the upper half of the cup
        const hEnd = Math.min(n - 1, b.i + Math.ceil(w * 0.5));
        let hLow = Infinity, hI = -1;
        for (let i = b.i + 1; i <= hEnd; i++) if (cs[i].l < hLow) { hLow = cs[i].l; hI = i; }
        if (hI < b.i + 2) continue;
        const pull = b.v - hLow;
        if (pull < 0.06 * depth || pull > 0.5 * depth) continue;
        if (hLow < minV + 0.5 * depth) continue;
        let status = 'forming', breakI = -1;
        for (let i = b.i + 1; i < n; i++) if (cs[i].c > b.v + 0.02 * depth) { status = 'breakout'; breakI = i; break; }
        found.push({
          kind: 'cup', name: 'Cup & Handle', bias: 'bull', status, confirmI: breakI, size: depth,
          score: f.r2 + 0.3 * depth / range,
          pts: [
            { i: a.i, v: a.v, label: 'Left rim' }, { i: minI, v: minV, label: 'Bottom' },
            { i: b.i, v: b.v, label: 'Right rim' }, { i: hI, v: hLow, label: 'Handle' },
          ],
          cup: { ia: a.i, ib: b.i, c0: f.c0, c1: f.c1, c2: f.c2 },
          rim: b.v, startI: a.i, endI: Math.max(hI, breakI),
        });
      }
    }
    found.sort((x, y) => y.score - x.score);
    const chosen = [];
    for (const o of found) {
      if (chosen.some((q) => !(o.endI < q.startI || o.startI > q.endI))) continue;
      chosen.push(o);
      if (chosen.length >= 1) break;
    }
    return chosen;
  }

  function linfit(pts) { // v = m*i + b
    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) { sx += p.i; sy += p.v; sxx += p.i * p.i; sxy += p.i * p.v; }
    const den = n * sxx - sx * sx;
    if (n < 2 || Math.abs(den) < 1e-9) return null;
    const m = (n * sxy - sx * sy) / den;
    return { m, b: (sy - m * sx) / n };
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

  /* double / triple top & bottom */
  function findDoubles(cs, zz, range) {
    const n = cs.length, out = [];
    for (let s = 0; s < zz.length; s++) {
      for (const cnt of [5, 3]) {
        if (s + cnt > zz.length) continue;
        const p = zz.slice(s, s + cnt);
        const top = p[0].t === 'H', sg = top ? 1 : -1;
        const A = p.map((q) => sg * q.v);
        const peaks = A.filter((_, k) => k % 2 === 0), troughs = A.filter((_, k) => k % 2 === 1);
        const depth = mean(peaks) - mean(troughs);
        if (depth < range * 0.12) continue;
        if (Math.max.apply(null, peaks) - Math.min.apply(null, peaks) > 0.15 * depth) continue;
        if (troughs.length > 1 && Math.max.apply(null, troughs) - Math.min.apply(null, troughs) > 0.2 * depth) continue;
        let gapOk = true;
        for (let k = 1; k < p.length; k++) if (p[k].i - p[k - 1].i < 3) gapOk = false;
        if (!gapOk || p[p.length - 1].i - p[0].i < 8) continue;
        const pre = s > 0 ? sg * zz[s - 1].v : sg * cs[0].c;
        if (mean(troughs) - pre < 0.25 * depth) continue; // needs a prior move into the pattern
        const neckV = sg * Math.min.apply(null, troughs);
        const lastI = p[p.length - 1].i;
        let confirmI = -1;
        for (let i = lastI + 1; i < n; i++) {
          if (top ? cs[i].c < neckV : cs[i].c > neckV) { confirmI = i; break; }
        }
        let ext = p[0];
        for (const q of p) if (sg * q.v > sg * ext.v) ext = q;
        out.push({
          kind: 'dbl', bias: top ? 'bear' : 'bull',
          name: (cnt === 5 ? 'Triple ' : 'Double ') + (top ? 'Top' : 'Bottom'),
          status: confirmI >= 0 ? 'confirmed' : 'forming',
          statusText: confirmI >= 0 ? (top ? 'neckline broken \u2193' : 'neckline broken \u2191') : 'forming',
          size: depth, startI: p[0].i, endI: Math.max(lastI, confirmI),
          pts: p.map((q) => ({ i: q.i, v: q.v })), poly: p.map((q) => ({ i: q.i, v: q.v })),
          lines: [{ i1: p[1].i, v1: neckV, i2: confirmI >= 0 ? confirmI + 3 : lastI + 8, v2: neckV }],
          tag: { i: ext.i, v: ext.v, above: top },
        });
      }
    }
    return out;
  }

  /* triangles, wedges, rectangle */
  function findTriangles(cs, zz, range) {
    const n = cs.length, out = [];
    for (let s = 0; s + 3 < zz.length; s++) {
      for (let len = 4; len <= 7 && s + len <= zz.length; len++) {
        const seg = zz.slice(s, s + len);
        if (seg.some((q) => q.tent)) continue;
        const highs = seg.filter((q) => q.t === 'H'), lows = seg.filter((q) => q.t === 'L');
        if (highs.length < 2 || lows.length < 2 || highs.length + lows.length < 5) continue; // 2 points always fit a line: need a 3rd touch
        const i0 = seg[0].i, i1 = seg[seg.length - 1].i, L = i1 - i0;
        if (L < 20 || L > n * 0.9) continue;
        const fu = linfit(highs), fl = linfit(lows);
        if (!fu || !fl) continue;
        const U = (i) => fu.m * i + fu.b, Lw = (i) => fl.m * i + fl.b;
        const w0 = U(i0) - Lw(i0), w1 = U(i1) - Lw(i1);
        if (w0 < range * 0.12 || w1 <= 0) continue;
        if (highs.some((q) => Math.abs(q.v - U(q.i)) > 0.08 * w0) || lows.some((q) => Math.abs(q.v - Lw(q.i)) > 0.08 * w0)) continue;
        let inside = true;
        for (let i = i0; i <= i1; i++) {
          const w = U(i) - Lw(i);
          if (cs[i].c > U(i) + 0.1 * w0 || cs[i].c < Lw(i) - 0.1 * w0 || w <= 0) { inside = false; break; }
        }
        if (!inside) continue;
        // swings inside a triangle/wedge keep shrinking (compare swings of the same direction)
        const sw = [];
        for (let k = 1; k < seg.length; k++) sw.push(Math.abs(seg[k].v - seg[k - 1].v));
        let shrink = sw[sw.length - 1] <= 0.8 * sw[0] || sw[sw.length - 2] <= 0.8 * sw[Math.max(0, sw.length - 4)];
        for (let k = 2; k < sw.length; k++) if (sw[k] > sw[k - 2] * 1.2) shrink = false;
        const dU = fu.m * L, dL = fl.m * L, ratio = w1 / w0;
        const flatU = Math.abs(dU) < 0.12 * w0, flatL = Math.abs(dL) < 0.12 * w0;
        let name = null, bias = 'neutral';
        if (ratio <= 0.6 && shrink) {
          if (flatU && dL > 0.2 * w0) { name = 'Ascending Triangle'; bias = 'bull'; }
          else if (flatL && dU < -0.2 * w0) { name = 'Descending Triangle'; bias = 'bear'; }
          else if (dU < -0.15 * w0 && dL > 0.15 * w0) { name = 'Symmetrical Triangle'; }
          else if (dU > 0.12 * w0 && dL > 0.12 * w0 && dL > dU) { name = 'Rising Wedge'; bias = 'bear'; }
          else if (dU < -0.12 * w0 && dL < -0.12 * w0 && dU < dL) { name = 'Falling Wedge'; bias = 'bull'; }
        } else if (ratio >= 0.75 && ratio <= 1.3 && flatU && flatL && L >= 24) {
          name = 'Rectangle (range)';
        }
        if (!name) continue;
        let brk = 0, bi = -1;
        for (let i = i1 + 1; i < n; i++) {
          if (cs[i].c > U(i) + 0.05 * w0) { brk = 1; bi = i; break; }
          if (cs[i].c < Lw(i) - 0.05 * w0) { brk = -1; bi = i; break; }
        }
        const endI = bi >= 0 ? bi : n - 1;
        out.push({
          kind: 'tri', name, bias, status: brk ? 'breakout' : 'forming',
          statusText: brk > 0 ? 'breakout \u2191' : brk < 0 ? 'breakout \u2193' : 'forming',
          size: w0, startI: i0, endI,
          pts: seg.map((q) => ({ i: q.i, v: q.v })), poly: null,
          lines: [{ i1: i0, v1: U(i0), i2: endI, v2: U(endI) }, { i1: i0, v1: Lw(i0), i2: endI, v2: Lw(endI) }],
          tag: { i: Math.round((i0 + endI) / 2), v: U(Math.round((i0 + endI) / 2)), above: true },
        });
      }
    }
    return out;
  }

  /* bull / bear flags: sharp pole, then a shallow counter-trend channel */
  function findFlags(cs, zz, range) {
    const n = cs.length, out = [];
    for (const b of zz) {
      if (b.tent && b.i >= n - 1) continue;
      const bull = b.t === 'H';
      const sg = bull ? 1 : -1;
      // pole start = lowest low (bull) / highest high (bear) within the 20 bars before the pole top
      let ai = -1, av = bull ? Infinity : -Infinity;
      for (let i = Math.max(0, b.i - 20); i < b.i; i++) {
        if (bull ? cs[i].l < av : cs[i].h > av) { av = bull ? cs[i].l : cs[i].h; ai = i; }
      }
      if (ai < 0 || b.i - ai < 3) continue;
      const a = { i: ai, v: av };
      const pole = sg * (b.v - a.v);
      if (pole < range * 0.35) continue;
      let path = 0;
      for (let i = a.i + 1; i <= b.i; i++) path += Math.abs(cs[i].c - cs[i - 1].c);
      if (pole / Math.max(path, 1) < 0.7) continue; // pole must be a clean, one-directional move
      let e = b.i, brk = 0;
      for (let i = b.i + 1; i < n && i <= b.i + 30; i++) {
        const retr = sg * (b.v - (bull ? cs[i].l : cs[i].h));
        if (retr > 0.4 * pole) break;
        if (sg * (cs[i].c - b.v) > 0.05 * pole) { brk = 1; break; }
        e = i;
      }
      const len = e - b.i;
      if (len < 6 || len > 22) continue;
      const wi = [];
      for (let i = b.i + 1; i <= e; i++) wi.push(i);
      const fu = linfit(wi.map((i) => ({ i, v: cs[i].h }))), fl = linfit(wi.map((i) => ({ i, v: cs[i].l })));
      if (!fu || !fl) continue;
      const mid = (b.i + 1 + e) / 2;
      const width = (fu.m * mid + fu.b) - (fl.m * mid + fl.b);
      if (width > 0.3 * pole || width < range * 0.03) continue;
      let resid = 0;
      for (const i of wi) resid += Math.abs(cs[i].h - (fu.m * i + fu.b)) + Math.abs(cs[i].l - (fl.m * i + fl.b));
      if (resid / wi.length / 2 > 0.3 * width) continue; // bars must hug a channel
      if (e < n - 16) continue; // only flags that are forming now (or just broke out)
      const drift = ((fu.m + fl.m) / 2) * len;
      const cd = -sg * drift; // counter-trend drift, should be >= 0 (or ~flat)
      if (cd < -0.08 * pole || cd > 0.45 * pole) continue;
      if (Math.abs(fu.m - fl.m) * len > 0.35 * width) continue; // roughly parallel
      const U = (i) => fu.m * i + fu.b, Lw = (i) => fl.m * i + fl.b;
      const mi = Math.round((b.i + e) / 2);
      out.push({
        kind: 'flag', name: bull ? 'Bull Flag' : 'Bear Flag', bias: bull ? 'bull' : 'bear',
        status: brk ? 'breakout' : 'forming',
        statusText: brk ? (bull ? 'breakout \u2191' : 'breakout \u2193') : 'forming',
        size: pole, startI: a.i, endI: brk ? e + 1 : e,
        pts: [{ i: a.i, v: a.v }, { i: b.i, v: b.v }], poly: [{ i: a.i, v: a.v }, { i: b.i, v: b.v }],
        lines: [{ i1: b.i, v1: U(b.i), i2: e, v2: U(e), dash: true }, { i1: b.i, v1: Lw(b.i), i2: e, v2: Lw(e), dash: true }],
        tag: { i: mi, v: bull ? U(mi) : Lw(mi), above: bull },
      });
    }
    return out;
  }

  function pickPatterns(list, n, range, maxN) {
    for (const o of list) o.score = o.size / range + 0.4 * (o.endI / n) + (o.status === 'forming' ? 0.1 : 0.05);
    list.sort((a, b) => b.score - a.score);
    const chosen = [];
    for (const o of list) {
      const clash = chosen.some((q) => {
        const ov = Math.min(o.endI, q.endI) - Math.max(o.startI, q.startI);
        return ov > 0.25 * Math.min(o.endI - o.startI, q.endI - q.startI);
      });
      if (clash) continue;
      chosen.push(o);
      if (chosen.length >= maxN) break;
    }
    return chosen.sort((a, b) => a.startI - b.startI);
  }

  function detectChartPatterns(cs, opt) {
    const n = cs.length;
    if (n < 40) return [];
    let mx = -Infinity, mn = Infinity;
    for (const c of cs) { if (c.h > mx) mx = c.h; if (c.l < mn) mn = c.l; }
    const range = mx - mn;
    if (range < 30) return [];
    const zz = zigzag(cs, Math.max(10, range * 0.06));
    const all = [].concat(
      findHS(cs, zz, range), findCup(cs, zz, range), findDoubles(cs, zz, range),
      findTriangles(cs, zz, range), findFlags(cs, zz, range)
    );
    return pickPatterns(all, n, range, (opt && opt.maxChartPatterns) || 4);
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
    const chartPatterns = detectChartPatterns(ex.candles, opt);
    return { candles: ex.candles, medW: ex.medW, spacing: ex.spacing, H: h, W: w, levels: lv.levels, tol: lv.tol, patterns, chartPatterns };
  }

  const API = { analyze, detectChartPatterns, zigzag, findFlags, buildMask, extractCandles, findLevels, detectPatterns, fitLinear, parseLegend };
  root.SRCore = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : this);
