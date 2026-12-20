/*
 * content.js - runs on tradingview.com. Reads the chart canvas pixels, finds candles,
 * draws support/resistance lines + candlestick-pattern labels on a transparent overlay.
 */
(() => {
  'use strict';
  if (window.__srpLoaded || !window.SRCore) return;
  window.__srpLoaded = true;

  const Z_INDEX = 100; // raise if the overlay ever hides behind a TradingView panel
  const DEFAULTS = {
    showSR: true, showPatterns: true, showChartPatterns: true, nearSROnly: false,
    minTouches: 3, maxLines: 4, pivotBars: 3, maxChartPatterns: 4,
    supportColor: '#2962ff', resistanceColor: '#ff9800',
    upColor: '#089981', downColor: '#f23645',
  };
  const BIAS_COLOR = { bull: '#26d07c', bear: '#ff5470', neutral: '#f5c542' };
  const FONT = '-apple-system,"Segoe UI",Roboto,sans-serif';

  let S = Object.assign({}, DEFAULTS);
  let chart = null, overlay = null, octx = null;
  let hud = null, hudBody = null, hudBtns = {}, hudKey = '', hudCollapsed = false;
  let calib = null, mouse = null, last = null;
  let timer = null, lastScanAt = 0, emptyScans = 0;
  let active = false; // turned on / off by clicking the extension icon

  const scratch = document.createElement('canvas');
  const sctx = scratch.getContext('2d', { willReadFrequently: true });

  /* ---------------- scanning ---------------- */
  function scanCanvas(c) {
    const w = c.width, h = c.height;
    if (w < 200 || h < 150) return null;
    if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(c, 0, 0);
    const img = sctx.getImageData(0, 0, w, h);
    return SRCore.analyze(img.data, w, h, S);
  }

  function pickCanvas() {
    const list = Array.from(document.querySelectorAll('canvas'))
      .map((c) => ({ c, r: c.getBoundingClientRect() }))
      .filter((o) => o.r.width > 300 && o.r.height > 200 && o.r.bottom > 0 && o.r.top < innerHeight)
      .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)
      .slice(0, 6);
    let best = null, bestN = 4;
    for (const { c } of list) {
      try {
        const r = scanCanvas(c);
        if (r && r.candles.length > bestN) { best = c; bestN = r.candles.length; }
      } catch (e) { /* tainted / unreadable canvas */ }
    }
    return best;
  }

  function requestScan(delay) {
    if (timer) return;
    timer = setTimeout(scan, delay);
  }

  function scan() {
    timer = null;
    lastScanAt = Date.now();
    if (document.hidden) return;
    if (!active) { hideAll(); return; }
    try {
      if (!chart || !chart.isConnected || emptyScans >= 3) {
        chart = pickCanvas();
        emptyScans = 0;
        calib = null;
      }
      if (!chart) { showMsg('No candlestick chart found on this page yet. Open a chart with filled candles.'); return; }
      const res = scanCanvas(chart);
      if (!res || res.candles.length < 5) {
        emptyScans++;
        showMsg('No candles detected. Check candle colours in the extension options.');
        return;
      }
      emptyScans = 0;
      last = res;
      updateCalibration(res);
      render(res);
    } catch (e) {
      console.debug('[S/R patterns]', e);
    }
  }

  /* ---------------- price calibration (optional) ----------------
   * TradingView draws the price axis on a canvas, so prices cannot be read directly.
   * We map pixels -> prices using the O/H/L/C text in the chart legend (a normal DOM element)
   * of the candle under the cursor (or the last candle when the cursor is elsewhere).
   */
  function readLegendText() {
    const el = document.querySelector('[data-name="legend-series-item"]') ||
               document.querySelector('[data-name="legend-source-item"]');
    return el ? el.textContent : '';
  }

  function updateCalibration(res) {
    const rect = chart.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = chart.width / rect.width;
    const cs = res.candles;
    let cand = null;
    const inside = mouse && mouse.x >= rect.left && mouse.x <= rect.right && mouse.y >= rect.top && mouse.y <= rect.bottom;
    if (inside) {
      const mx = (mouse.x - rect.left) * ratio;
      let best = 1e9;
      for (const c of cs) { const d = Math.abs(c.xc - mx); if (d < best) { best = d; cand = c; } }
      if (best > res.spacing * 0.6) cand = null;
    } else {
      cand = cs[cs.length - 1];
    }
    if (!cand) return;
    const lg = SRCore.parseLegend(readLegendText());
    if (!lg || lg.h < lg.l) return;
    if (cand.hasBody && ((cand.c > cand.o + 1 && lg.c < lg.o) || (cand.c < cand.o - 1 && lg.c > lg.o))) return; // legend shows another bar
    const pts = [{ v: cand.h, p: lg.h }, { v: cand.l, p: lg.l }];
    if (cand.hasBody) pts.push({ v: cand.o, p: lg.o }, { v: cand.c, p: lg.c });

    if (calib && calib.H === res.H) {
      const tol = Math.abs(calib.b) * 3;
      if (pts.every((q) => Math.abs(calib.a + calib.b * q.v - q.p) <= tol)) { calib.dec = lg.dec; return; }
      calib = null; // chart was zoomed / scrolled vertically
    }
    const f = SRCore.fitLinear(pts);
    if (f) calib = { a: f.a, b: f.b, H: res.H, dec: lg.dec };
  }

  function fmt(price) {
    const d = calib ? calib.dec : 2;
    return price.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  /* ---------------- drawing ---------------- */
  function ensureOverlay() {
    if (overlay && overlay.isConnected) return;
    overlay = document.createElement('canvas');
    overlay.id = 'srp-overlay';
    overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:' + Z_INDEX + ';';
    document.documentElement.appendChild(overlay);
    octx = overlay.getContext('2d');
  }

  function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  function visiblePatterns(res) {
    let p = res.patterns;
    if (S.nearSROnly) {
      p = p.filter((x) => {
        const c = res.candles[x.i];
        return res.levels.some((l) => {
          const d = x.bias === 'bull' ? Math.abs(c.l - l.v)
            : x.bias === 'bear' ? Math.abs(c.h - l.v)
              : Math.min(Math.abs(c.l - l.v), Math.abs(c.h - l.v));
          return d <= res.tol * 1.5;
        });
      });
    }
    return p;
  }

  function render(res) {
    const rect = chart.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ensureOverlay();
    overlay.style.display = 'block';
    if (overlay.width !== chart.width || overlay.height !== chart.height) {
      overlay.width = chart.width;
      overlay.height = chart.height;
    }
    overlay.style.left = rect.left + 'px';
    overlay.style.top = rect.top + 'px';
    overlay.style.width = rect.width + 'px';
    overlay.style.height = rect.height + 'px';
    const ratio = chart.width / rect.width;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (S.showSR) drawLevels(res, ratio);
    const pats = visiblePatterns(res);
    if (S.showPatterns) drawPatterns(res, pats, ratio);
    if (S.showChartPatterns) drawChartPatterns(res, ratio);
    updateHud(res, pats, rect);
  }

  function drawLevels(res, ratio) {
    const ctx = octx, W = overlay.width;
    ctx.save();
    ctx.font = '600 ' + 11 * ratio + 'px ' + FONT;
    ctx.textBaseline = 'middle';
    for (const L of res.levels) {
      const y = res.H - L.v;
      const col = L.kind === 'R' ? S.resistanceColor : S.supportColor;
      ctx.globalAlpha = 0.1;
      ctx.fillStyle = col;
      ctx.fillRect(0, y - res.tol * 0.5, W, res.tol);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5 * ratio;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      const price = calib ? fmt(calib.a + calib.b * L.v) + ' ' : '';
      const text = (L.kind === 'R' ? 'R ' : 'S ') + price + '\u00d7' + L.touches;
      const tw = ctx.measureText(text).width, pad = 5 * ratio, bh = 16 * ratio;
      const bx = W - tw - pad * 2 - 6 * ratio, by = y - bh - ratio;
      ctx.fillStyle = col;
      rrect(ctx, bx, by, tw + pad * 2, bh, 3 * ratio);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, bx + pad, by + bh / 2 + 0.5 * ratio);
    }
    ctx.restore();
  }

  function drawPatterns(res, pats, ratio) {
    const ctx = octx;
    ctx.save();
    ctx.font = '600 ' + 10.5 * ratio + 'px ' + FONT;
    ctx.textBaseline = 'middle';
    const full = res.spacing / ratio >= 40;
    const placed = [];
    const bh = 15 * ratio;
    const order = pats.slice().sort((a, b) => b.span - a.span || b.i - a.i);
    for (const p of order) {
      const c = res.candles[p.i];
      const col = BIAS_COLOR[p.bias];
      if (p.span > 1) {
        const first = res.candles[Math.max(0, p.i - p.span + 1)];
        let hi = -1e9, lo = 1e9;
        for (let k = p.i - p.span + 1; k <= p.i; k++) { hi = Math.max(hi, res.candles[k].h); lo = Math.min(lo, res.candles[k].l); }
        ctx.setLineDash([4 * ratio, 3 * ratio]);
        ctx.strokeStyle = col;
        ctx.lineWidth = ratio;
        ctx.strokeRect(first.x0 - 3 * ratio, res.H - hi - 3 * ratio, c.x1 - first.x0 + 6 * ratio, hi - lo + 6 * ratio);
        ctx.setLineDash([]);
      }
      const glyph = p.bias === 'bull' ? '\u25b2' : p.bias === 'bear' ? '\u25bc' : '\u25c6';
      const text = glyph + ' ' + (full ? p.name : p.abbr);
      const tw = ctx.measureText(text).width, pad = 4 * ratio, bw = tw + pad * 2;
      let bx = c.xc - bw / 2;
      bx = Math.max(2, Math.min(overlay.width - bw - 2, bx));
      const dirn = p.bias === 'bull' ? 1 : -1;
      let by = p.bias === 'bull' ? (res.H - c.l) + 7 * ratio : (res.H - c.h) - 7 * ratio - bh;
      let ok = false;
      for (let t = 0; t < 4; t++) {
        const rc = { x: bx, y: by, w: bw, h: bh };
        if (!placed.some((q) => overlap(q, rc))) { placed.push(rc); ok = true; break; }
        by += dirn * (bh + 2 * ratio);
      }
      if (!ok) continue;
      ctx.globalAlpha = 0.88;
      ctx.fillStyle = '#0d1117';
      rrect(ctx, bx, by, bw, bh, 3 * ratio);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = col;
      ctx.lineWidth = ratio;
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.fillText(text, bx + pad, by + bh / 2 + 0.5 * ratio);
    }
    ctx.restore();
  }


  function tagBox(text, cx, y, col, ratio, fill) {
    const ctx = octx;
    ctx.save();
    ctx.font = '700 ' + 11 * ratio + 'px ' + FONT;
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width, pad = 5 * ratio, bh = 17 * ratio, bw = tw + pad * 2;
    const bx = Math.max(2, Math.min(overlay.width - bw - 2, cx - bw / 2));
    const by = Math.max(2, Math.min(overlay.height - bh - 2, y));
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = fill || '#0d1117';
    rrect(ctx, bx, by, bw, bh, 3 * ratio);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = col;
    ctx.lineWidth = ratio;
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.fillText(text, bx + pad, by + bh / 2 + 0.5 * ratio);
    ctx.restore();
  }

  function drawChartPatterns(res, ratio) {
    const ctx = octx, cs = res.candles, H = res.H, n = cs.length;
    const X = (i) => (i < 0 ? cs[0].xc + i * res.spacing : i > n - 1 ? cs[n - 1].xc + (i - n + 1) * res.spacing : cs[Math.round(i)].xc);
    const Y = (v) => H - v;
    const price = (v) => (calib ? ' ' + fmt(calib.a + calib.b * v) : '');
    for (const p of res.chartPatterns || []) {
      const col = p.kind === 'cup' ? '#4fc3f7' : p.bias === 'bear' ? '#ff5470' : p.bias === 'neutral' ? '#f5c542' : '#26d07c';
      ctx.save();
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 2 * ratio;
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.95;
      if (p.kind === 'cup') {
        // fitted cup curve
        const cp = p.cup;
        ctx.beginPath();
        for (let i = cp.ia; i <= cp.ib; i++) {
          const t = (i - cp.ia) / (cp.ib - cp.ia);
          const x = X(i), y = Y(cp.c0 + cp.c1 * t + cp.c2 * t * t);
          if (i === cp.ia) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        // handle
        const h = p.pts[3], rimP = p.pts[2];
        ctx.beginPath();
        ctx.moveTo(X(rimP.i), Y(rimP.v));
        ctx.lineTo(X(h.i), Y(h.v));
        ctx.stroke();
        // breakout (rim) level
        ctx.setLineDash([6 * ratio, 4 * ratio]);
        ctx.lineWidth = 1.2 * ratio;
        ctx.beginPath();
        ctx.moveTo(X(p.pts[0].i), Y(p.rim));
        ctx.lineTo(X(n - 1) + 14 * ratio, Y(p.rim));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        for (const q of p.pts) { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X(q.i), Y(q.v), 3.5 * ratio, 0, 7); ctx.fill(); }
        const st = p.status === 'breakout' ? 'breakout \u2191' : 'forming \u2013 buy above' + price(p.rim);
        tagBox('\u25b2 ' + p.name + ' \u00b7 ' + st, (X(p.pts[0].i) + X(p.pts[2].i)) / 2, Y(p.rim) - 30 * ratio, col, ratio);
        continue;
      }
      if (p.lines) { // double/triple tops & bottoms, triangles, wedges, rectangle, flags
        ctx.lineWidth = 1.6 * ratio;
        for (const L of p.lines) {
          ctx.setLineDash(L.dash || p.kind === 'dbl' ? [6 * ratio, 4 * ratio] : []);
          ctx.beginPath();
          ctx.moveTo(X(L.i1), Y(L.v1));
          ctx.lineTo(X(L.i2), Y(L.v2));
          ctx.stroke();
        }
        ctx.setLineDash([]);
        if (p.poly) {
          ctx.lineWidth = 2 * ratio;
          ctx.beginPath();
          p.poly.forEach((q, k) => { if (k === 0) ctx.moveTo(X(q.i), Y(q.v)); else ctx.lineTo(X(q.i), Y(q.v)); });
          ctx.stroke();
        }
        ctx.restore();
        for (const q of p.pts) { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X(q.i), Y(q.v), 3.5 * ratio, 0, 7); ctx.fill(); }
        const glyph = p.bias === 'bear' ? '\u25bc ' : p.bias === 'bull' ? '\u25b2 ' : '\u25c6 ';
        let txt = glyph + p.name + ' \u00b7 ' + p.statusText;
        if (p.kind === 'dbl' && p.status === 'forming') txt += ' \u00b7 neckline' + price(p.lines[0].v1);
        tagBox(txt, X(p.tag.i), p.tag.above ? Y(p.tag.v) - 32 * ratio : Y(p.tag.v) + 16 * ratio, col, ratio);
        continue;
      }
      // head & shoulders (and inverse)
      ctx.beginPath();
      p.pts.forEach((q, k) => { if (k === 0) ctx.moveTo(X(q.i), Y(q.v)); else ctx.lineTo(X(q.i), Y(q.v)); });
      ctx.stroke();
      // neckline, extended to the right
      const nk = p.neck, slope = (nk.v2 - nk.v1) / (nk.i2 - nk.i1);
      const endI = p.status === 'confirmed' ? p.confirmI + 3 : p.pts[4].i + 8;
      const ev = nk.v1 + slope * (endI - nk.i1);
      ctx.setLineDash([6 * ratio, 4 * ratio]);
      ctx.lineWidth = 1.5 * ratio;
      ctx.beginPath();
      ctx.moveTo(X(nk.i1), Y(nk.v1));
      ctx.lineTo(X(nk.i1) + (endI - nk.i1) * res.spacing, Y(ev));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      p.pts.forEach((q, k) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(X(q.i), Y(q.v), 3.5 * ratio, 0, 7);
        ctx.fill();
        if (k === 0 || k === 2 || k === 4) {
          const lab = k === 2 ? 'H' : k === 0 ? 'LS' : 'RS';
          const above = p.kind === 'hs';
          ctx.save();
          ctx.font = '700 ' + 11 * ratio + 'px ' + FONT;
          ctx.fillStyle = col;
          ctx.textAlign = 'center';
          ctx.fillText(lab, X(q.i), Y(q.v) + (above ? -9 : 15) * ratio);
          ctx.restore();
        }
      });
      const head = p.pts[2];
      const st = p.status === 'confirmed' ? (p.bias === 'bear' ? 'neckline broken \u2193' : 'neckline broken \u2191') : 'forming';
      const yTag = p.kind === 'hs' ? Y(head.v) - 44 * ratio : Y(head.v) + 26 * ratio;
      tagBox((p.bias === 'bear' ? '\u25bc ' : '\u25b2 ') + p.name + ' \u00b7 ' + st, X(head.i), yTag, col, ratio);
    }
  }

  /* ---------------- HUD (small panel, top-right of the chart) ---------------- */
  function mkBtn(label, title, onclick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.style.cssText = 'cursor:pointer;border:1px solid #434651;background:#1e222d;color:#d1d4dc;border-radius:4px;padding:1px 6px;font:11px ' + FONT + ';margin-left:4px;';
    b.addEventListener('click', onclick);
    return b;
  }

  function saveSetting(k, v) {
    S[k] = v;
    try { chrome.storage.sync.set({ [k]: v }); } catch (e) { /* ignore */ }
    refreshHudButtons();
    if (last) render(last);
  }

  function refreshHudButtons() {
    const on = (b, v) => { b.style.opacity = v ? '1' : '0.45'; b.style.borderColor = v ? '#2962ff' : '#434651'; };
    on(hudBtns.sr, S.showSR);
    on(hudBtns.pat, S.showPatterns);
    on(hudBtns.chart, S.showChartPatterns);
    on(hudBtns.near, S.nearSROnly);
    hudBtns.min.textContent = hudCollapsed ? '+' : '\u2013';
  }

  function ensureHud() {
    if (hud && hud.isConnected) return;
    hud = document.createElement('div');
    hud.id = 'srp-hud';
    hud.style.cssText = 'position:fixed;z-index:' + (Z_INDEX + 1) + ';font:12px ' + FONT +
      ';color:#d1d4dc;background:rgba(19,23,34,.93);border:1px solid #363a45;border-radius:6px;padding:6px 8px;' +
      'min-width:190px;max-width:290px;box-shadow:0 2px 8px rgba(0,0,0,.45);';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;';
    const title = document.createElement('b');
    title.textContent = 'S/R + Patterns';
    const btns = document.createElement('span');
    hudBtns.sr = mkBtn('S/R', 'Show / hide support & resistance', () => saveSetting('showSR', !S.showSR));
    hudBtns.pat = mkBtn('Pat', 'Show / hide candlestick patterns', () => saveSetting('showPatterns', !S.showPatterns));
    hudBtns.chart = mkBtn('Chart', 'Show / hide chart patterns (head & shoulders, cup & handle)', () => saveSetting('showChartPatterns', !S.showChartPatterns));
    hudBtns.near = mkBtn('@SR', 'Only patterns that form at a support/resistance level', () => saveSetting('nearSROnly', !S.nearSROnly));
    hudBtns.min = mkBtn('\u2013', 'Collapse', () => { hudCollapsed = !hudCollapsed; hudKey = ''; refreshHudButtons(); if (last) render(last); });
    hudBtns.cfg = mkBtn('\u2699', 'Settings', () => { try { chrome.runtime.sendMessage({ type: 'options' }); } catch (e) { /* ignore */ } });
    btns.append(hudBtns.sr, hudBtns.pat, hudBtns.chart, hudBtns.near, hudBtns.cfg, hudBtns.min);
    head.append(title, btns);
    hudBody = document.createElement('div');
    hudBody.style.cssText = 'margin-top:5px;';
    hud.append(head, hudBody);
    document.documentElement.appendChild(hud);
    refreshHudButtons();
  }

  function updateHud(res, pats, rect) {
    ensureHud();
    hud.style.display = 'block';
    hudBody.style.display = hudCollapsed ? 'none' : 'block';
    const recent = pats.slice().sort((a, b) => b.i - a.i).slice(0, 5);
    const n = res.candles.length;
    const cps = res.chartPatterns || [];
    const key = [res.levels.length, pats.length, cps.map((p) => p.name + p.status + p.startI).join(), calib ? 1 : 0, hudCollapsed, recent.map((p) => p.name + p.i).join()].join('|');
    if (key !== hudKey) {
      hudKey = key;
      hudBody.textContent = '';
      const line = (txt, color) => {
        const d = document.createElement('div');
        d.style.cssText = 'margin:2px 0;color:' + (color || '#d1d4dc') + ';';
        d.textContent = txt;
        hudBody.appendChild(d);
      };
      line(res.levels.length + ' levels \u00b7 ' + pats.length + ' patterns \u00b7 ' + n + ' candles', '#9db2bd');
      for (const p of cps) line((p.bias === 'bear' ? '\u25bc ' : p.bias === 'bull' ? '\u25b2 ' : '\u25c6 ') + p.name + ' \u00b7 ' + (p.statusText || p.status), p.kind === 'cup' ? '#4fc3f7' : BIAS_COLOR[p.bias]);
      if (!calib) line('Hover a candle once to show prices on the lines', '#787b86');
      if (res.medW < 3) line('Zoom in: candles are too thin for pattern detection', '#f5c542');
      for (const p of recent) {
        const ago = n - 1 - p.i;
        line((p.bias === 'bull' ? '\u25b2 ' : p.bias === 'bear' ? '\u25bc ' : '\u25c6 ') + p.name + ' \u00b7 ' + (ago === 0 ? 'latest bar' : ago + ' bars ago'), BIAS_COLOR[p.bias]);
      }
    }
    hud.style.top = rect.top + 8 + 'px';
    hud.style.left = Math.max(0, rect.right - hud.offsetWidth - 10) + 'px';
  }

  function showMsg(text) {
    if (overlay) overlay.style.display = 'none';
    ensureHud();
    hud.style.display = 'block';
    hudKey = 'msg';
    hudBody.style.display = 'block';
    hudBody.textContent = text;
    hud.style.top = '80px';
    hud.style.left = Math.max(0, innerWidth - hud.offsetWidth - 20) + 'px';
  }

  function hideAll() {
    if (overlay) overlay.style.display = 'none';
    if (hud) hud.style.display = 'none';
  }

  /* ---------------- wiring ---------------- */
  function start() {
    const bump = (delay) => () => requestScan(delay);
    window.addEventListener('mousemove', (e) => { mouse = { x: e.clientX, y: e.clientY }; requestScan(150); }, { passive: true, capture: true });
    window.addEventListener('wheel', bump(120), { passive: true, capture: true });
    window.addEventListener('mouseup', bump(60), { passive: true, capture: true });
    window.addEventListener('keyup', bump(120), { passive: true, capture: true });
    window.addEventListener('resize', bump(200), { passive: true });
    document.addEventListener('visibilitychange', bump(100));
    setInterval(() => { if (active && Date.now() - lastScanAt > 1400) requestScan(0); }, 500);
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, send) => {
      if (msg && msg.type === 'toggle') {
        active = !active;
        if (active) { emptyScans = 0; requestScan(0); } else hideAll();
        send({ active });
      } else if (msg && msg.type === 'status') {
        send({ active });
      }
    });
  } catch (e) { /* ignore */ }
  try {
    chrome.storage.sync.get(DEFAULTS, (v) => { S = Object.assign({}, DEFAULTS, v); start(); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'sync') return;
      for (const k in ch) S[k] = ch[k].newValue;
      if (hud) refreshHudButtons();
      if (active) requestScan(0);
    });
  } catch (e) {
    start();
  }
})();
