/* Lens scan (plan §11.4): a lens throws the flash straight back (retroreflection).
 * Find small, round, very bright spots that exist only when the torch is on.
 * Demo scene: flash on/off frames are rendered and diffed by the same detector the camera path uses. */
(function (root) {
  const AN_W = 220;                 // analysis width (px)
  let cv, ctx, video, view, opts;
  let mode = null, raf = 0, tick = 0, cone = { x: 0.25, y: 0.35 }, albedo = null, stream = null, torchOK = false;
  let tracks = [], found = null, lastAn = 0;
  const an = document.createElement('canvas'), anx = an.getContext('2d', { willReadFrequently: true });
  const GLINT = { x: 0.705, y: 0.548 };   // lens inside the charger, scene coords

  /* ---------- detector ---------- */
  function lum(img) {
    const d = img.data, L = new Uint8ClampedArray(img.width * img.height);
    for (let i = 0; i < L.length; i++) L[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0;
    return L;
  }
  function blobs(mask, w, h, maxArea) {
    const seen = new Uint8Array(w * h), out = [], st = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || seen[i]) continue;
      let area = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      st.push(i); seen[i] = 1;
      while (st.length) {
        const j = st.pop(), x = j % w, y = (j / w) | 0;
        area++; sx += x; sy += y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < mask.length && mask[k] && !seen[k] && Math.abs((k % w) - x) <= 1) { seen[k] = 1; st.push(k); }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      // small + roughly round: fills its box and isn't a streak
      if (area <= maxArea && area / (bw * bh) >= 0.45 && Math.max(bw, bh) / Math.min(bw, bh) <= 2) out.push({ x: sx / area / w, y: sy / area / h, area });
    }
    return out;
  }
  function detectDiff(on, off, w, h) {
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = on[i] >= 230 && on[i] - off[i] >= 90 ? 1 : 0;
    return blobs(m, w, h, 30);
  }
  function detectSingle(L, w, h) {
    // local mean from an integral image, 9x9 box
    const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += L[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
    const m = new Uint8Array(w * h), r = 4;
    for (let y = r; y < h - r; y++) for (let x = r; x < w - r; x++) {
      const a = I[(y - r) * (w + 1) + x - r], b = I[(y - r) * (w + 1) + x + r + 1], c = I[(y + r + 1) * (w + 1) + x - r], d = I[(y + r + 1) * (w + 1) + x + r + 1];
      const mean = (d - b - c + a) / 81, v = L[y * w + x];
      m[y * w + x] = v >= 245 && v - mean >= 60 ? 1 : 0;
    }
    return blobs(m, w, h, 25);
  }
  // persistence: a glint must keep showing up in the same place
  function track(dets) {
    for (const t of tracks) t.miss++;
    for (const d of dets) {
      const t = tracks.find(t => Math.hypot(t.x - d.x, t.y - d.y) < 0.035);
      if (t) { t.x = t.x * 0.6 + d.x * 0.4; t.y = t.y * 0.6 + d.y * 0.4; t.hits++; t.miss = 0; }
      else tracks.push({ x: d.x, y: d.y, hits: 1, miss: 0 });
    }
    tracks = tracks.filter(t => t.miss < 6).slice(0, 8);
    const best = tracks.find(t => t.hits >= 5);
    if (best && !found) { found = best; opts.onFound && opts.onFound(best); }
  }

  /* ---------- demo scene ---------- */
  function paintScene(c, W, H) {
    const g = c;
    g.fillStyle = '#3b3f5c'; g.fillRect(0, 0, W, H);                         // wall
    g.fillStyle = 'rgba(255,255,255,.05)';
    for (let x = 0; x < W; x += W / 9) g.fillRect(x, 0, 2, H * 0.62);          // wallpaper stripes
    g.fillStyle = '#6a4b35'; g.fillRect(0, H * 0.62, W, H * 0.05);            // shelf plank
    g.fillStyle = '#4e3626'; g.fillRect(0, H * 0.67, W, H * 0.015);
    g.fillStyle = '#2a2b3d'; g.fillRect(0, H * 0.685, W, H);                  // below shelf
    // books
    [['#e85d3f', .06, .17], ['#f2c14e', .1, .2], ['#7dd3b0', .135, .15], ['#a78bfa', .165, .19]].forEach(([col, x, hgt]) => {
      g.fillStyle = col; g.fillRect(W * x, H * (0.62 - hgt), W * 0.03, H * hgt);
      g.fillStyle = 'rgba(0,0,0,.15)'; g.fillRect(W * x, H * (0.62 - hgt) + H * 0.02, W * 0.03, H * 0.01);
    });
    // clock
    const cx = W * 0.36, cy = H * 0.5, cr = Math.min(W, H) * 0.085;
    g.fillStyle = '#f4efe6'; g.beginPath(); g.arc(cx, cy, cr, 0, 7); g.fill();
    g.lineWidth = cr * 0.12; g.strokeStyle = '#1d1d1d'; g.stroke();
    g.lineWidth = cr * 0.07; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy - cr * 0.6); g.moveTo(cx, cy); g.lineTo(cx + cr * 0.45, cy + cr * 0.15); g.stroke();
    g.fillStyle = '#1d1d1d'; g.fillRect(cx - cr * 0.6, cy + cr * 0.95, cr * 1.2, H * 0.62 - (cy + cr * 0.95));
    // plant
    g.fillStyle = '#c96f4a'; g.fillRect(W * 0.86, H * 0.53, W * 0.09, H * 0.09);
    g.fillStyle = '#4caf6e';
    for (let i = 0; i < 6; i++) { g.beginPath(); g.ellipse(W * (0.88 + (i % 3) * 0.025), H * (0.46 + (i > 2 ? 0.03 : 0)), W * 0.018, H * 0.05, (i - 2.5) * 0.4, 0, 7); g.fill(); }
    // phone charger (the camera)
    const x = W * 0.66, y = H * 0.5, w = W * 0.1, h = H * 0.12;
    g.fillStyle = '#ecebe6'; roundRect(g, x, y, w, h, w * 0.18); g.fill();
    g.fillStyle = '#d3d1ca'; g.fillRect(x, y + h * 0.78, w, h * 0.22);
    g.fillStyle = '#b9b7b0'; g.fillRect(x + w * 0.3, y - h * 0.18, w * 0.1, h * 0.18); g.fillRect(x + w * 0.6, y - h * 0.18, w * 0.1, h * 0.18);
    g.fillStyle = '#222'; g.beginPath(); g.arc(W * GLINT.x, H * GLINT.y, Math.max(1.5, W * 0.006), 0, 7); g.fill();   // pinhole
    g.fillStyle = '#3a3a3a'; g.fillRect(x + w * 0.2, y + h * 0.84, w * 0.6, h * 0.06);                               // usb slot
  }
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

  function renderDemo(g, W, H, torchOn, small, glint = true) {
    g.drawImage(albedo, 0, 0, W, H);
    const R = Math.min(W, H) * 0.24, px = cone.x * W, py = cone.y * H;
    const grad = g.createRadialGradient(px, py, R * 0.15, px, py, R);
    grad.addColorStop(0, `rgba(0,0,0,${torchOn ? 0 : 0.3})`);
    grad.addColorStop(1, 'rgba(0,0,0,.8)');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    if (torchOn) {
      const warm = g.createRadialGradient(px, py, 0, px, py, R);
      warm.addColorStop(0, 'rgba(255,248,220,.18)'); warm.addColorStop(1, 'rgba(255,248,220,0)');
      g.fillStyle = warm; g.fillRect(0, 0, W, H);
      const gx = GLINT.x * W, gy = GLINT.y * H, d = Math.hypot(gx - px, gy - py);
      if (glint && d < R * 0.8) {          // retroreflection only when the flash actually hits the lens
        const s = small ? 1.4 : Math.max(2.2, W * 0.007);
        if (!small) { const glow = g.createRadialGradient(gx, gy, 0, gx, gy, s * 5); glow.addColorStop(0, 'rgba(255,255,255,.9)'); glow.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = glow; g.fillRect(gx - s * 5, gy - s * 5, s * 10, s * 10); }
        g.fillStyle = '#fff'; g.beginPath(); g.arc(gx, gy, s, 0, 7); g.fill();
      }
    }
  }

  function sizeCanvas() {
    const dpr = Math.min(2, root.devicePixelRatio || 1);
    const W = Math.round(view.clientWidth * dpr), H = Math.round(view.clientHeight * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; albedo = null; }
    if (!albedo && W && H) { albedo = document.createElement('canvas'); albedo.width = W; albedo.height = H; paintScene(albedo.getContext('2d'), W, H); }
    an.width = AN_W; an.height = Math.max(1, Math.round(AN_W * H / Math.max(1, W)));
  }

  function drawRings(W, H, t) {
    for (const tr of tracks) {
      if (tr.hits < 2) continue;
      const ok = tr.hits >= 5, x = tr.x * W, y = tr.y * H, r = (ok ? 22 : 16) * (W / 380) + Math.sin(t / 140) * 2;
      ctx.lineWidth = 3 * (W / 380); ctx.strokeStyle = ok ? '#D7FF3B' : '#FF5C39';
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke();
      ctx.font = `600 ${12 * (W / 380)}px JetBrains Mono, monospace`; ctx.fillStyle = ok ? '#D7FF3B' : '#FF5C39';
      ctx.fillText(ok ? 'lens?' : 'glint', x + r + 6, y + 4);
    }
  }

  function loop(t) {
    raf = requestAnimationFrame(loop);
    sizeCanvas();
    const W = cv.width, H = cv.height; if (!W || !H) return;
    tick++;
    if (mode === 'demo') {
      const phaseOn = Math.floor(t / 125) % 2 === 0;           // 4 Hz blink; only the tiny glint visibly blinks
      renderDemo(ctx, W, H, true, false, phaseOn);
      if (t - lastAn > 110) {
        lastAn = t;
        renderDemo(anx, an.width, an.height, true, true); const on = lum(anx.getImageData(0, 0, an.width, an.height));
        renderDemo(anx, an.width, an.height, false, true); const off = lum(anx.getImageData(0, 0, an.width, an.height));
        track(detectDiff(on, off, an.width, an.height));
      }
    } else if (mode === 'camera' && video.readyState >= 2) {
      const vw = video.videoWidth, vh = video.videoHeight, s = Math.max(W / vw, H / vh);
      const dw = vw * s, dh = vh * s;
      ctx.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh);
      if (t - lastAn > 110) {
        lastAn = t;
        anx.drawImage(cv, 0, 0, an.width, an.height);
        track(detectSingle(lum(anx.getImageData(0, 0, an.width, an.height)), an.width, an.height));
      }
    }
    drawRings(W, H, t);
  }

  function onPoint(e) {
    if (mode !== 'demo') return;
    const r = view.getBoundingClientRect();
    cone.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    cone.y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  }

  const Lens = {
    init(canvas, videoEl, viewEl, o) {
      cv = canvas; ctx = cv.getContext('2d'); video = videoEl; view = viewEl; opts = o || {};
      view.addEventListener('pointermove', onPoint);
      view.addEventListener('pointerdown', e => { onPoint(e); view.setPointerCapture && view.setPointerCapture(e.pointerId); });
    },
    reset() { tracks = []; found = null; cone = { x: 0.22, y: 0.32 }; },
    startDemo() {
      this.stopCamera(); mode = 'demo'; this.reset();
      cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
      opts.onMode && opts.onMode('demo');
    },
    async startCamera() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      } catch (e) { return { ok: false, error: e.name || 'camera unavailable' }; }
      video.srcObject = stream; video.hidden = true; await video.play().catch(() => {});
      const track0 = stream.getVideoTracks()[0];
      torchOK = false;
      try { if (track0.getCapabilities && track0.getCapabilities().torch) { await track0.applyConstraints({ advanced: [{ torch: true }] }); torchOK = true; } } catch {}
      mode = 'camera'; this.reset();
      cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
      opts.onMode && opts.onMode('camera', torchOK);
      return { ok: true, torch: torchOK };
    },
    stopCamera() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } },
    stop() { cancelAnimationFrame(raf); raf = 0; this.stopCamera(); mode = null; },
    resume() { if (found) { tracks = tracks.filter(t => t !== found); found = null; } },
    snapshot() {   // crop around the glint so the evidence photo shows the lens, not the wall
      const W = cv.width, H = cv.height, cw = Math.round(W * 0.9), ch = Math.min(H, Math.round(cw * 0.62));
      const fx = (found ? found.x : 0.5) * W, fy = (found ? found.y : 0.5) * H;
      const sx = Math.max(0, Math.min(W - cw, fx - cw / 2)), sy = Math.max(0, Math.min(H - ch, fy - ch / 2));
      const c = document.createElement('canvas'); c.width = 360; c.height = Math.round(360 * ch / cw);
      c.getContext('2d').drawImage(cv, sx, sy, cw, ch, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.72);
    },
    get mode() { return mode; },
    get torch() { return torchOK; },
    // exposed for tests
    _detectDiff: detectDiff, _detectSingle: detectSingle,
  };
  root.Lens = Lens;
})(window);
