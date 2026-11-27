/* NoPeek detection engine.
 * Same math the laptop engine runs on real ESP32 data (plan §10).
 * RoomSim stands in for the ESP32 serial feed until the sensor is plugged in. */
(function (root) {
  const BIN_S = 0.1;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    let u = 0; while (!u) u = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  }

  function pearson(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 3) return 0;
    let sa = 0, sb = 0;
    for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
    const ma = sa / n, mb = sb / n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) {
      const x = a[i] - ma, y = b[i] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    return da > 1e-12 && db > 1e-12 ? num / Math.sqrt(da * db) : 0;
  }

  // Best Pearson r over lags 0..maxLagS (device traffic trails the stimulus by the camera's buffer delay).
  function matchScore(stim, x, maxLagS = 3) {
    const maxLag = Math.round(maxLagS / BIN_S);
    let best = -1, bestLag = 0;
    for (let lag = 0; lag <= maxLag && stim.length - lag > 20; lag++) {
      const s = lag ? stim.slice(0, stim.length - lag) : stim;
      const r = pearson(s, x.slice(lag, lag + s.length));
      if (r > best) { best = r; bestLag = lag * BIN_S; }
    }
    return { r: best, lag: +bestLag.toFixed(1) };
  }

  function roll(a, k) {
    const n = a.length, out = new Array(n);
    for (let i = 0; i < n; i++) out[(i + k) % n] = a[i];
    return out;
  }

  // Circular-shift test: how often does a randomly shifted pattern match as well? -> p-value
  function significance(stim, x, bestR, n = 300, rng = Math.random) {
    let count = 0;
    const span = stim.length - 60;
    if (span <= 0) return 1;
    for (let i = 0; i < n; i++) {
      const k = 30 + Math.floor(rng() * span);
      if (matchScore(roll(stim, k), x).r >= bestR) count++;
    }
    return (count + 1) / (n + 1);
  }

  function median(a) {
    const s = a.slice().sort((p, q) => p - q), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function zscore(a) {
    const n = a.length; if (!n) return a;
    const m = a.reduce((p, q) => p + q, 0) / n;
    const sd = Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / n) || 1;
    return a.map(v => (v - m) / sd);
  }
  // log-compress spikes, remove slow drift with a rolling median, standardise (plan §10.2)
  function prep(bytes, halfWin = 40) {
    const x = bytes.map(v => Math.log1p(Math.max(0, v)));
    const n = x.length;
    const d = x.map((v, i) => v - median(x.slice(Math.max(0, i - halfWin), Math.min(n, i + halfWin + 1))));
    return zscore(d);
  }

  // Video vs file upload (plan §5.1): keyframe rhythm 1–4 s, continuous, not flat.
  function videoShape(bytes) {
    const n = bytes.length;
    if (n < 60) return { score: 0, periodic: 0, cont: 0, varied: 0 };
    // continuity: share of 1-s windows carrying at least video-ish volume (~160 kbps)
    let win = 0, ok = 0;
    for (let i = 0; i + 10 <= n; i += 10) { win++; let s = 0; for (let j = i; j < i + 10; j++) s += bytes[j]; if (s > 20000) ok++; }
    const cont = ok / win;
    // periodic: high-pass (remove envelope) then autocorrelation peak at 1–4 s
    const hp = bytes.map((v, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) { s += bytes[j]; c++; } return v - s / c; });
    let best = 0;
    for (let k = 10; k <= 40; k++) best = Math.max(best, pearson(hp.slice(0, n - k), hp.slice(k)));
    const periodic = clamp01((best - 0.1) / 0.4);
    const mean = bytes.reduce((p, q) => p + q, 0) / n;
    const sd = Math.sqrt(bytes.reduce((p, q) => p + (q - mean) ** 2, 0) / n);
    const varied = mean > 0 ? clamp01((sd / mean) / 0.25) : 0;
    // video is continuous AND rhythmic: continuity gates the rest
    return { score: +(cont * (0.6 * periodic + 0.4 * varied)).toFixed(2), periodic, cont, varied };
  }
  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  // Random still/move segments (plan §4.3). Durations in seconds -> bins.
  function makePattern(rng, totalS = 20, minS = 1.5, maxS = 3.5) {
    const total = Math.round(totalS / BIN_S), segs = [];
    let t = 0, type = 'still';
    while (t < total) {
      const len = Math.round((minS + rng() * (maxS - minS)) / BIN_S);
      const end = Math.min(total, t + len);
      segs.push({ type, start: t, end });
      t = end; type = type === 'still' ? 'move' : 'still';
    }
    // a too-short tail segment is folded into the previous one
    const last = segs[segs.length - 1];
    if (segs.length > 1 && last.end - last.start < 8) { segs.pop(); segs[segs.length - 1].end = total; }
    return { segs, total };
  }
  function segAt(pattern, i) { return pattern.segs.find(s => i >= s.start && i < s.end) || pattern.segs[pattern.segs.length - 1]; }

  // Confidence decision (plan §5.3, thresholds §10.6)
  const TH = { r: 0.6, p: 0.01, lagSpread: 0.5, video: 0.6, inRoomRssi: -67 };
  function decide(dev, rounds, vshape, rssi) {
    if (dev.isYou) return { level: 'you', label: 'this is you', why: 'matched the self-check burst, ignored' };
    const pass = rounds.filter(r => r.r >= TH.r && r.p < TH.p);
    const lags = pass.map(r => r.lag);
    const lagOk = lags.length ? Math.max(...lags) - Math.min(...lags) <= TH.lagSpread : false;
    if (pass.length >= 2 && lagOk) return { level: 'orange', label: 'camera likely', why: `followed ${pass.length} of ${rounds.length} random patterns with a steady ${lags[0].toFixed(1)} s delay` };
    if (vshape.score >= TH.video && rssi > TH.inRoomRssi) return { level: 'yellow', label: 'check this', why: 'looks like video but did not react to you. could be pointed away. lens-scan the room' };
    if (dev.kind === 'ap') return { level: 'grey', label: 'router', why: 'access point, mostly downlink' };
    if (vshape.cont > 0.6 && vshape.periodic < 0.3) return { level: 'grey', label: 'uploading', why: 'flat bulk upload, not video, ignored your pattern' };
    return { level: 'grey', label: 'normal', why: 'not watching you' };
  }

  /* ---------- simulated ESP32 feed ---------- */
  class RoomSim {
    constructor(seed = 7) {
      this.rng = mulberry32(seed);
      this.t = 0;
      this.act = [];
      this.burst = 0;          // phone self-check upload (0/1)
      this.devices = [
        { id: 'cam', mac: 'a4:cf:12:8e:31:07', vendor: 'Espressif module', hint: 'fixed MAC · Espressif OUI · common in cheap camera modules', kind: 'cam', rssi: -47, color: '#FF5C39' },
        { id: 'you', mac: 'da:4e:91:0c:7b:22', vendor: 'Phone', hint: 'random MAC (locally administered bit set)', kind: 'you', rssi: -36, color: '#6f8cff' },
        { id: 'lap', mac: 'f2:18:6a:d3:90:5e', vendor: 'Laptop?', hint: 'random MAC · steady bulk upload', kind: 'bulk', rssi: -62, color: '#D7FF3B' },
        { id: 'vid', mac: '7c:a7:b0:44:1e:c9', vendor: 'Unknown vendor', hint: 'fixed MAC · vendor not in our OUI list', kind: 'video', rssi: -63, color: '#FFCF3D' },
        { id: 'ap', mac: '04:d4:c4:5a:11:f0', vendor: 'Router', hint: 'access point · beacons + downlink', kind: 'ap', rssi: -55, color: '#8EF0C8' },
        { id: 'roo', mac: '5e:c1:07:aa:62:3d', vendor: 'Phone', hint: 'random MAC · idle chatter', kind: 'idle', rssi: -58, color: '#C8B6FF' },
      ];
    }
    // One 100 ms bin. activity in 0..1 = how much the scene in front of a camera is changing.
    step(activity) {
      const r = this.rng, t = ++this.t;
      this.act.push(activity); if (this.act.length > 400) this.act.shift();
      const seen = this.act[this.act.length - 1 - 14] || 0;   // camera buffers ~1.4 s
      const out = {};
      for (const d of this.devices) {
        let up = 0, down = 0;
        switch (d.kind) {
          case 'cam': up = 6500 + 32000 * seen + (t % 20 === 0 ? 22000 : 0) + gauss(r) * 1400; down = 300; break;
          case 'you': up = 400 + this.burst * 42000 + gauss(r) * 150; down = 2000 + r() * 1500; break;
          case 'bulk': up = 55000 * (1 + 0.1 * gauss(r)); down = 900; break;
          case 'video': up = 11000 + (t % 15 === 0 ? 24000 : 0) + gauss(r) * 1200; down = 250; break;
          case 'ap': up = 800 + gauss(r) * 200; down = 30000 + gauss(r) * 6000; break;
          case 'idle': up = r() < 0.04 ? 15000 + r() * 10000 : 250 + r() * 200; down = r() < 0.1 ? 8000 : 200; break;
        }
        up = Math.max(0, Math.round(up)); down = Math.max(0, Math.round(down));
        out[d.id] = { up, down, pkts: Math.max(1, Math.round((up + down) / 1100)), rssi: Math.round(d.rssi + gauss(r) * 2) };
      }
      return out;
    }
  }

  const NP = { BIN_S, TH, mulberry32, gauss, pearson, matchScore, significance, prep, zscore, videoShape, makePattern, segAt, decide, RoomSim };
  if (typeof module !== 'undefined' && module.exports) module.exports = NP; else root.NP = NP;
})(typeof window !== 'undefined' ? window : globalThis);
