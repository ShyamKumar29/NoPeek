/* NoPeek phone app prototype: guided scan → results → find → lens → agent.
 * shortcut: data comes from NP.RoomSim; on hackathon day swap sim.step() for the engine's WebSocket feed. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };

  const app = $('#app');
  const seed = (Date.now() % 100000) | 0;
  const rng = NP.mulberry32(seed);
  const sim = new NP.RoomSim(seed + 11);
  const DEV = Object.fromEntries(sim.devices.map(d => [d.id, d]));
  const LV = { red: '#FF3B2F', orange: '#FF8A1F', yellow: '#FFD23F', grey: '#CFC8BA', you: '#6f8cff' };
  const short = mac => mac.slice(0, 5) + '…' + mac.slice(-2);

  const S = {};
  function resetState() {
    Object.assign(S, {
      screen: S.screen || 'home', phase: null, self: null, round: null, rounds: [], results: null, youId: null, suspect: null,
      callWatch: false, find: null, rssiTrail: [], lensShot: null, lensAt: null, startedAt: null, pack: null, agentRan: false, confirmed: false,
    });
  }
  resetState();
  const hist = {}; sim.devices.forEach(d => (hist[d.id] = []));
  const actHist = [];

  /* ---------- motion input: accelerometer on phones, cursor speed on laptops ---------- */
  let lastPt = null, ptEnv = 0, accEnv = 0;
  addEventListener('pointermove', e => {
    const now = performance.now();
    if (lastPt) { const dt = Math.max(8, now - lastPt.t); ptEnv = Math.max(ptEnv, clamp(Math.hypot(e.clientX - lastPt.x, e.clientY - lastPt.y) / dt / 1.2)); }
    lastPt = { x: e.clientX, y: e.clientY, t: now };
  }, { passive: true });
  function onMotion(e) {
    const a = e.acceleration; let m;
    if (a && a.x != null) m = Math.hypot(a.x, a.y, a.z);
    else { const g = e.accelerationIncludingGravity; if (!g || g.x == null) return; m = Math.abs(Math.hypot(g.x, g.y, g.z) - 9.81); }
    accEnv = Math.max(accEnv, clamp(m / 6));
  }
  async function enableMotion() {
    try { if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) await DeviceMotionEvent.requestPermission(); } catch {}
    addEventListener('devicemotion', onMotion, { passive: true });
  }

  /* ---------- the 100 ms tick (one ESP32 report) ---------- */
  function tick() {
    const measured = Math.max(ptEnv, accEnv); ptEnv *= 0.7; accEnv *= 0.7;
    let act = 0;
    const R = S.round;
    if (S.phase === 'round' && R.lead <= 0 && R.i < R.pat.total) {
      const target = NP.segAt(R.pat, R.i).type === 'move' ? 1 : 0;
      if (R.mode === 'flash') { act = target; setFlash(!!target); }
      else if ($('#autopilot').checked) { R.auto = clamp(R.auto + (target - R.auto) * 0.35 + (target ? NP.gauss(rng) * 0.08 : 0)); act = R.auto; }
      else act = measured;
    }
    sim.burst = S.phase === 'self' ? selfBurst() : 0;
    const bins = sim.step(act);
    for (const id in bins) { hist[id].push(bins[id]); if (hist[id].length > 300) hist[id].shift(); }
    actHist.push(act); if (actHist.length > 300) actHist.shift();

    if (S.phase === 'self') selfTick(bins);
    if (S.phase === 'round') roundTick(bins, act, measured);
    if (S.callWatch) callTick(bins);
    if (S.screen === 'find') findTick(bins);
    termTick(bins);
    drawHood();
  }

  /* ---------- screens ---------- */
  const EX = {
    home: ['what\'s happening', 'the sensor is listening.', 'An ESP32 in promiscuous mode hears every WiFi frame on the channel. Content stays encrypted. We only read headers: who sent it, how many bytes, how loud.'],
    self: ['step 1 · self-check', 'first, we find you.', 'Your phone uploads a known on/off burst. Whichever device\'s traffic matches it gets tagged "you" and dropped from the results.'],
    test: ['step 2 · random challenge', 'a question only a watcher can answer.', 'You move on a random beat. Video compression sends what changed, so a camera that can see you spikes on that beat, 1–3 s late. Nobody else does.'],
    results: ['step 3 · scoring', 'math, not vibes.', 'Per device: best Pearson r over 0–3 s of lag, then a 300-shuffle significance test. "Camera likely" = r ≥ 0.6 and p < 0.01 in 2 rounds (a 3rd breaks ties), with the same delay.'],
    call: ['edge case', 'the honest one.', 'A roommate on a video call can genuinely see you, so it matches. The agent asks before escalating. A paused call drops its traffic. A spy cam keeps streaming.'],
    find: ['step 4 · locate', 'hotter, colder.', 'The ESP32 locks onto the suspect\'s channel and MAC and reads its signal 10×/s. Smoothed (EMA, α 0.3), because one reading can jump ±5 dB.'],
    lens: ['step 5 · lens scan', 'the safety net.', 'Any camera that can film you has a lens facing you. Flash-on frame minus flash-off frame: a tiny round spot that only exists with the flash is a lens. Works on SD-card and 4G cams too.'],
    agent: ['step 6 · the agent', 'proof that can\'t be edited.', 'Every record is SHA-256 hashed into the next, and the last hash is signed on the phone. The agent drafts the FIR and alerts only the people you pick.'],
  };
  const PIPE = { home: 'ingest', self: 'self', test: 'stim', results: 'score', call: 'score', find: 'find', lens: 'lens', agent: 'sign' };
  const ORDER = ['ingest', 'self', 'stim', 'score', 'find', 'lens', 'sign'];

  function go(name) {
    const cur = $(`.scr[data-scr="${S.screen}"]`), nxt = $(`.scr[data-scr="${name}"]`);
    if (cur && cur !== nxt) { cur.classList.remove('on'); cur.classList.add('gone'); setTimeout(() => cur.classList.remove('gone'), 450); }
    nxt.classList.add('on'); nxt.scrollTop = 0;
    if (S.screen === 'lens' && name !== 'lens') { Lens.stop(); $('#lensSheet').hidden = true; }
    S.screen = name;
    app.classList.toggle('dark', name === 'test' || name === 'lens');
    explain(name);
    const k = ORDER.indexOf(PIPE[name]);
    $$('#pipeline span').forEach((el, i) => { el.classList.toggle('done', i < k); el.classList.toggle('now', i === k); });
    if (name === 'find') initFind();
    if (name === 'lens') Lens.startDemo();
    if (name === 'agent' && !S.agentRan) runAgent();
  }
  function explain(name) {
    const box = $('#explain'), [k, t, b] = EX[name];
    box.classList.add('swap');
    setTimeout(() => { $('#exKick').textContent = k; $('#exTitle').textContent = t; $('#exBody').textContent = b; box.classList.remove('swap'); }, 220);
  }

  /* ---------- self-check ---------- */
  function startScan() {
    buzz(15); enableMotion();
    S.startedAt = new Date().toISOString();
    const segs = []; let t = 0, on = 0;
    while (t < 30) { const len = 4 + Math.floor(rng() * 5); segs.push({ on, start: t, end: Math.min(30, t + len) }); t += len; on ^= 1; }
    S.self = { i: 0, total: 30, segs, stim: [], series: {} };
    sim.devices.forEach(d => (S.self.series[d.id] = []));
    S.phase = 'self';
    term('cmd', '> SCAN   # hop ch 1–13, 300 ms each');
    term('cmd', '> LOCK 6 # most video-shaped uploaders on ch 6');
    go('self');
  }
  function selfBurst() { const s = S.self; return s.segs.find(g => s.i >= g.start && s.i < g.end)?.on || 0; }
  function selfTick(bins) {
    const s = S.self;
    s.stim.push(sim.burst);
    for (const id in bins) s.series[id].push(bins[id].up);
    s.i++;
    $('#selfProg').style.width = (s.i / s.total * 100) + '%';
    if (s.i < s.total) return;
    let best = null, bestR = 0.6;
    for (const d of sim.devices) { const r = NP.matchScore(NP.zscore(s.stim), NP.zscore(s.series[d.id]), 0.5).r; if (r > bestR) { bestR = r; best = d.id; } }
    S.youId = best;
    if (best) term('you', `# self-check: ${DEV[best].mac} matched burst r=${bestR.toFixed(2)} → "you"`);
    S.phase = null;
    setTimeout(() => startRound(0), 500);
  }

  /* ---------- stimulus rounds ---------- */
  const MODES = ['wave', 'flash', 'wave'];   // round 3 only as a tie-break (plan: ≥ 2 of 3)
  const passed = x => x.r >= NP.TH.r && x.p < NP.TH.p;
  const lagOf = sus => sus.rounds.find(passed).lag.toFixed(1);
  const tally = sus => `${sus.rounds.filter(passed).length} of ${sus.rounds.length}`;
  function startRound(k) {
    const pat = NP.makePattern(rng);
    S.round = { k, mode: MODES[k], pat, i: 0, lead: 20, stim: [], series: {}, auto: 0, seg: -1 };
    sim.devices.forEach(d => (S.round.series[d.id] = []));
    $('#roundLabel').textContent = `round ${k + 1} / ${k === 2 ? 3 : 2} · ${MODES[k]}`;
    $('#segTrack').innerHTML = pat.segs.map(g => `<i class="${g.type === 'move' ? 'mv' : ''}" style="flex:${g.end - g.start}"></i>`).join('');
    $('#leader').textContent = 'listening…';
    $('#nudge').textContent = '';
    S.phase = 'round';
    if (S.screen !== 'test') go('test');
  }
  function roundTick(bins, act, measured) {
    const R = S.round, stage = $('.stage');
    if (R.lead > 0) {
      R.lead--;
      setCue(['get ready', 'flash next', 'one more'][R.k], String(Math.ceil(R.lead / 10) || 'go'), false);
      $('#ringFg').style.strokeDashoffset = 326.7 * (1 - R.lead / 20);
      return;
    }
    R.stim.push(act);
    for (const id in bins) R.series[id].push(bins[id].up);
    const segIdx = R.pat.segs.indexOf(NP.segAt(R.pat, R.i)), seg = R.pat.segs[segIdx];
    const move = seg.type === 'move';
    if (segIdx !== R.seg) { R.seg = segIdx; stage.classList.remove('pop'); void stage.offsetWidth; stage.classList.add('pop'); if (move) buzz(40); }
    const left = (seg.end - R.i) / 10;
    if (R.mode === 'flash') setCue(move ? 'flash on' : 'flash off', left.toFixed(1) + 's', move);
    else setCue(move ? 'wave!' : 'stay still', left.toFixed(1) + 's', move);
    $('#ringFg').style.strokeDashoffset = 326.7 * (1 - (seg.end - R.i) / (seg.end - seg.start));
    $$('#segTrack i').forEach((el, j) => {
      const g = R.pat.segs[j];
      el.style.setProperty('--p', (j < segIdx ? 100 : j > segIdx ? 0 : (R.i - g.start) / (g.end - g.start) * 100) + '%');
    });
    $('#roundTime').textContent = ((R.pat.total - R.i) / 10).toFixed(1) + 's';
    $('#nudge').textContent = R.mode === 'wave' && move && !$('#autopilot').checked && measured < 0.15 ? 'move more! shake the phone or wiggle your cursor' : '';
    R.i++;
    if (R.i % 5 === 0) liveChart(R);
    if (R.i >= R.pat.total) {
      setFlash(false);
      S.rounds.push(R); S.phase = null;
      if (R.k === 0) { setCue('nice.', 'now the flash', false); setTimeout(() => startRound(1), 1100); }
      else { setCue('scoring…', 'hold on', false); setTimeout(finishScan, 350); }
    }
  }
  function setCue(t, sub, move) {
    $('#cue').textContent = t; $('#cueSub').textContent = sub;
    $('.stage').classList.toggle('move', !!move);
  }
  function setFlash(on) { $('#flashLayer').classList.toggle('on', on); }

  function liveChart(R) {
    const c = $('#liveChart'), x = sizeCanvas(c), W = c.width, H = c.height;
    x.clearRect(0, 0, W, H);
    const n = R.pat.total, px = i => i / (n - 1) * W;
    // stimulus as a lime area
    x.fillStyle = 'rgba(215,255,59,.22)'; x.strokeStyle = '#D7FF3B'; x.lineWidth = 2 * dpr();
    x.beginPath(); x.moveTo(0, H);
    R.stim.forEach((v, i) => x.lineTo(px(i), H - 6 * dpr() - v * (H * 0.75)));
    x.lineTo(px(R.stim.length - 1), H); x.closePath(); x.fill();
    if (R.i < 40) return;
    let lead = null, leadR = -1;
    const s = NP.zscore(R.stim);
    for (const d of sim.devices) {
      if (d.id === S.youId) continue;
      const m = NP.matchScore(s, NP.prep(R.series[d.id]));
      if (m.r > leadR) { leadR = m.r; lead = d.id; }
    }
    for (const d of sim.devices) {
      if (d.id === S.youId) continue;
      const lg = R.series[d.id].map(v => Math.log1p(v));
      const ser = lg.map((_, i) => { const w = lg.slice(Math.max(0, i - 3), i + 1); return w.reduce((p, q) => p + q, 0) / w.length; });   // display-only smoothing
      const mn = Math.min(...ser), mx = Math.max(...ser) || 1;
      x.strokeStyle = d.id === lead ? '#FF5C39' : 'rgba(255,255,255,.18)'; x.lineWidth = (d.id === lead ? 2.5 : 1) * dpr();
      x.beginPath(); ser.forEach((v, i) => { const y = H - 6 * dpr() - (v - mn) / ((mx - mn) || 1) * (H * 0.8); i ? x.lineTo(px(i), y) : x.moveTo(px(i), y); }); x.stroke();
    }
    $('#leader').textContent = leadR > 0.35 ? `${short(DEV[lead].mac)} · r ${leadR.toFixed(2)}` : 'nobody yet';
  }

  /* ---------- results ---------- */
  function finishScan() {
    const res = [];
    for (const d of sim.devices) {
      const isYou = d.id === S.youId;
      const rounds = isYou ? [] : S.rounds.map(R => {
        const s = NP.zscore(R.stim), x = NP.prep(R.series[d.id]), m = NP.matchScore(s, x);
        return { ...m, p: NP.significance(s, x, m.r, 300, rng), mode: R.mode };
      });
      const vs = NP.videoShape(hist[d.id].slice(-200).map(b => b.up));
      res.push({ d, isYou, rounds, vs, dec: NP.decide({ ...d, isYou }, rounds, vs, d.rssi) });
    }
    if (S.rounds.length === 2 && !res.some(x => x.dec.level === 'orange') && res.some(x => x.rounds.filter(passed).length === 1)) {
      setCue('one more', 'to be sure', false); term('t', '# 1 of 2 rounds matched → tie-break round');
      return setTimeout(() => startRound(2), 1200);
    }
    const rank = { orange: 0, yellow: 1, grey: 2, you: 3 };
    res.sort((a, b) => rank[a.dec.level] - rank[b.dec.level]);
    S.results = res;
    S.suspect = res.find(r => r.dec.level === 'orange') || null;
    if (S.suspect) term('hot', `# MATCH ${S.suspect.d.mac} r=${S.suspect.rounds.map(r => r.r.toFixed(2)).join('/')} lag=${lagOf(S.suspect)}s`);
    renderResults();
    go('results');
  }
  function renderResults() {
    const sus = S.suspect, v = $('#verdict');
    const stillWave = S.rounds[0] && Math.max(...S.rounds[0].stim) < 0.1;
    if (sus) {
      const ok = sus.rounds.filter(passed), odds = Math.round(1 / ok.reduce((p, r) => p * r.p, 1));
      v.className = 'verdict v-orange';
      v.innerHTML = `<span class="lvl">● camera likely</span><h4>a camera can probably see you.</h4>
        <p>One device followed <b>${ok.length === sus.rounds.length ? (ok.length === 2 ? 'both' : 'all ' + ok.length) : ok.length + ' of ' + sus.rounds.length}</b> of your random patterns, ${ok[0].lag.toFixed(1)} s behind you each time. Odds of that by chance: under 1 in ${odds.toLocaleString('en-IN')}.</p>`;
      $('#resultsCta').innerHTML = '<button class="btn btn-ink btn-block" id="toCall">find it →</button>';
      $('#toCall').onclick = () => go('call');
    } else {
      v.className = 'verdict v-ok';
      v.innerHTML = `<span class="lvl">○ nothing reacted</span><h4>no wifi device followed you.</h4>
        <p>${stillWave ? 'Heads up: we barely felt you move in round 1. Turn autopilot on or wave harder, then rerun.<br>' : ''}Offline (SD-card) and 4G cameras don't use WiFi. Finish with a lens scan.</p>`;
      $('#resultsCta').innerHTML = '<button class="btn btn-ink btn-block" id="toLensNo">do a lens scan →</button>';
      $('#toLensNo').onclick = () => go('lens');
    }
    $('#devCount').textContent = `(${S.results.length})`;
    $('#devList').innerHTML = S.results.map((r, i) => {
      const lv = r.dec.level, col = LV[lv];
      const name = r.isYou ? 'Your phone' : r.d.vendor;
      const scores = r.rounds.map((x, j) => `<div class="score-row"><span>R${j + 1}</span><div class="score-bar"><i data-w="${Math.max(2, x.r * 100)}"></i></div><span>r ${x.r.toFixed(2)}</span></div>`).join('');
      const detail = r.isYou ? `<div>${esc(r.dec.why)}</div>` : `${scores}
        <div>${r.rounds.map((x, j) => `R${j + 1}: p ${x.p < 0.004 ? '< 0.004' : x.p.toFixed(3)} · lag ${x.lag.toFixed(1)} s`).join('<br>')}</div>
        <div>video-shape ${r.vs.score.toFixed(2)} · rssi ${r.d.rssi} dBm</div><div class="muted">${esc(r.d.hint)}</div><div><b>${esc(r.dec.why)}</b></div>`;
      return `<div class="dev lv-${lv}" style="--i:${i}">
        <button class="dev-row" aria-expanded="false"><span class="dev-dot" style="background:${col}"></span>
          <span class="dev-name">${esc(name)}<small>${r.d.mac}</small></span>
          <span class="dev-tag" style="background:${col}">${esc(r.dec.label)}</span></button>
        <div class="dev-more"><div class="dev-more-in">${detail}</div></div></div>`;
    }).join('');
    $$('#devList .dev-row').forEach(b => b.onclick = () => {
      const el = b.parentElement, open = !el.classList.contains('open');
      el.classList.toggle('open', open); b.setAttribute('aria-expanded', open);
      if (open) requestAnimationFrame(() => $$('.score-bar i', el).forEach(i => (i.style.width = i.dataset.w + '%')));
      buzz(8);
    });
    // open the suspect row by default so the numbers are visible
    const first = $('#devList .dev-row'); if (sus && first) setTimeout(() => first.click(), 700);
  }

  /* ---------- video-call check ---------- */
  $$('#callChoice [data-call]').forEach(b => b.onclick = () => {
    buzz(10);
    if (b.dataset.call === 'no') return go('find');
    $('#callChoice').hidden = true; $('#callPause').hidden = false; S.callWatch = true; S.callLog = [];
  });
  function callTick(bins) {
    const up = bins[S.suspect.d.id].up;
    S.callLog.push(up);
    $('#pmVal').textContent = (up * 10 / 1024).toFixed(0) + ' kB/s';
    $('#pmBar').style.width = clamp(up / 45000) * 100 + '%';
  }
  $('#paused').onclick = async () => {
    const before = S.callLog.slice(-20); const btn = $('#paused');
    btn.disabled = true; btn.textContent = 'watching for 3 s…';
    await sleep(3000);
    const after = S.callLog.slice(-25);
    const avg = a => a.reduce((p, q) => p + q, 0) / (a.length || 1);
    const drop = 1 - avg(after) / (avg(before) || 1);
    S.callWatch = false;
    $('#callResult').innerHTML = drop > 0.6
      ? 'Traffic dropped when the call paused. It was the call. You\'re clear. (Still worth a lens scan.)'
      : `Traffic didn't drop (${Math.round(Math.max(0, drop) * 100)}% change). That's not a call. Let's find it.`;
    if (drop <= 0.6) setTimeout(() => go('find'), 1600);
  };

  /* ---------- hotter / colder ---------- */
  const CAM_POS = { x: 0.86, y: 0.58 }, ROOM_M = 3.5;
  function initFind() {
    if (!S.find) S.find = { x: 0.5, y: 0.86, ema: null, level: '', hot: 0, n: 0 };
    placeMe();
    term('cmd', `> WATCH ${S.suspect ? S.suspect.d.mac : DEV.cam.mac}   # rssi @ 10 Hz`);
  }
  function placeMe() { const me = $('#me'); me.style.left = S.find.x * 100 + '%'; me.style.top = S.find.y * 100 + '%'; }
  function findTick() {
    const f = S.find; if (!f) return;
    const d = Math.hypot(f.x - CAM_POS.x, f.y - CAM_POS.y) * ROOM_M;
    const raw = -47 - 22 * Math.log10(d + 0.2) + NP.gauss(rng) * 3;
    f.ema = f.ema == null ? raw : f.ema + 0.3 * (raw - f.ema);
    const level = f.ema > -43 ? 'hot' : f.ema > -50 ? 'warm' : 'cold';
    const col = { cold: '#6fb8ff', warm: '#e0a400', hot: '#FF5C39' }[level];
    if (level !== f.level) { f.level = level; buzz(level === 'hot' ? [30, 40, 30] : 20); const h = $('#heat'); h.textContent = level; h.style.color = col; }
    $('#me').style.setProperty('--heat', col);
    $('#dbm').textContent = Math.round(f.ema);
    $('#thermo').style.left = clamp((f.ema + 58) / 22) * 100 + '%';
    f.hot = level === 'hot' ? f.hot + 1 : 0;
    if (f.hot >= 8) { $('#toLens').disabled = false; $('#findTip').innerHTML = '<b>It\'s strongest at the shelf.</b> Something in there is streaming. Time for the lens scan.'; }
    if (++f.n % 5 === 0) S.rssiTrail.push({ t: +(f.n / 10).toFixed(1), rssi: Math.round(f.ema) });
    if (S.rssiTrail.length > 300) S.rssiTrail.shift();
  }
  (function dragMe() {
    const room = $('#room'), me = $('#me'); let drag = false, lastDot = 0;
    const move = e => {
      const r = room.getBoundingClientRect();
      S.find.x = clamp((e.clientX - r.left) / r.width, 0.04, 0.96); S.find.y = clamp((e.clientY - r.top) / r.height, 0.04, 0.96);
      placeMe();
      const now = performance.now();
      if (now - lastDot > 120) {
        lastDot = now; const dot = document.createElement('i');
        dot.style.left = S.find.x * 100 + '%'; dot.style.top = S.find.y * 100 + '%'; dot.style.background = getComputedStyle(me).getPropertyValue('--heat') || '#6fb8ff';
        $('#trail').appendChild(dot); setTimeout(() => dot.remove(), 2400);
      }
    };
    room.addEventListener('pointerdown', e => { if (!S.find) return; drag = true; room.setPointerCapture(e.pointerId); move(e); });
    room.addEventListener('pointermove', e => drag && move(e));
    room.addEventListener('pointerup', () => (drag = false));
    room.addEventListener('pointercancel', () => (drag = false));
    me.addEventListener('keydown', e => {
      const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!k || !S.find) return; e.preventDefault();
      S.find.x = clamp(S.find.x + k[0] * 0.03, 0.04, 0.96); S.find.y = clamp(S.find.y + k[1] * 0.03, 0.04, 0.96); placeMe();
    });
  })();
  $('#toLens').onclick = () => go('lens');

  /* ---------- lens ---------- */
  Lens.init($('#lensCanvas'), $('#lensVideo'), $('#lensView'), {
    onFound() { $('#lensSheet').hidden = false; buzz([40, 60, 40]); },
    onMode(m, torch) {
      $('#lensMode').textContent = m === 'demo' ? 'demo scene · torch blinking 4×/s' : torch ? 'your camera · torch on' : 'your camera · no torch control';
      $('#lensSwitch').textContent = m === 'demo' ? 'use my camera' : 'back to demo';
      $('#lensTip').textContent = m === 'demo' ? 'sweep the light slowly, close up. a lens throws the flash straight back at you.' : 'move slowly. tiny, sharp, bright dots get ringed. confirm only what you can see.';
    },
  });
  $('#lensSwitch').onclick = async () => {
    if (Lens.mode === 'demo') {
      const r = await Lens.startCamera();
      if (!r.ok) toast(`camera unavailable (${r.error}). staying on the demo scene.`);
    } else Lens.startDemo();
  };
  $('#lensNo').onclick = () => { $('#lensSheet').hidden = true; Lens.resume(); };
  $('#lensYes').onclick = () => {
    S.lensShot = Lens.snapshot(); S.lensAt = new Date().toISOString(); S.lensMethod = Lens.mode === 'demo' ? 'flash on/off diff (demo scene)' : 'single-frame glint (camera)';
    S.confirmed = true;
    if (S.suspect) { S.suspect.dec = { level: 'red', label: 'camera confirmed', why: 'reacted to you, loudest at the shelf, lens found' }; }
    $('#lensSheet').hidden = true; buzz(60);
    go('agent');
  };

  /* ---------- agent ---------- */
  const chat = () => $('#chat');
  function scrollChat() { const s = $('.scr-agent'); s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }); }
  async function say(html, ms = 700, user = false) {
    const t = document.createElement('div'); t.className = 'msg';
    t.innerHTML = user ? '' : '<div class="av">np</div><div class="typing"><i></i><i></i><i></i></div>';
    if (!user) { chat().appendChild(t); scrollChat(); await sleep(ms); }
    t.className = 'msg' + (user ? ' msg-user' : '');
    t.innerHTML = (user ? '' : '<div class="av">np</div>') + `<div class="bubble">${html}</div>`;
    if (user) chat().appendChild(t);
    scrollChat();
  }
  function tool(name) {
    const el = document.createElement('div'); el.className = 'tool'; el.innerHTML = `<i></i>${name}`;
    chat().appendChild(el); scrollChat();
    return { done: () => { el.classList.add('done'); } };
  }
  function card(html) { const el = document.createElement('div'); el.className = 'card'; el.innerHTML = html; chat().appendChild(el); scrollChat(); return el; }

  async function runAgent() {
    S.agentRan = true; chat().innerHTML = '';
    const sus = S.suspect;
    await say('<b>You found it. Take a breath, you did this right.</b><br>Don\'t touch or unplug it. Police need it as evidence. If you feel unsafe, step out of the room. I\'ll handle the paperwork.', 1000);
    let t = tool('safety_checklist()'); await sleep(500); t.done();
    await say(sus
      ? `Confirmed: <b>${sus.d.mac}</b> (${esc(sus.d.vendor)}), inside the charger on the shelf. It followed you in ${tally(sus)} test rounds, ${lagOf(sus)} s late each time, and the lens glint matched. Locking all of it into a signed evidence pack.`
      : 'Confirmed by lens scan only: this one doesn\'t stream over WiFi (likely SD-card or 4G). Locking what we have into a signed evidence pack.', 800);
    t = tool('build_evidence_pack()');
    try { S.pack = await buildPack(); await sleep(600); t.done(); evidenceCard(); }
    catch (e) { t.done(); await say('Couldn\'t sign here: ' + esc(e.message)); }
    await say(`Each record is hashed into the next, and the last hash is signed on this phone (${S.pack ? S.pack.signature.alg : 'n/a'}). Change one byte anywhere and it shows. Go on, try tampering.`, 900);
    t = tool('draft_complaint()'); await sleep(700); t.done(); complaintCard();
    await say('Who should know? <b>You decide.</b> I never message the warden on my own. In past cases, wardens and owners were involved.', 900);
    t = tool('notify_contacts()'); await sleep(300); t.done(); contactsCard();
    t = tool('find_police_station(location)'); await sleep(400); t.done(); sosCard();
  }

  async function buildPack() {
    const sus = S.suspect, recs = [{ type: 'session', startedAt: S.startedAt, sensor: 'ESP32 promiscuous, listen-only (simulated feed)', channel: 6, app: 'nopeek-proto-0.1' }];
    if (sus) {
      recs.push({ type: 'device', mac: sus.d.mac, vendorHint: sus.d.vendor, hint: sus.d.hint, channel: 6, rssi: sus.d.rssi, videoShape: sus.vs.score });
      S.rounds.forEach((R, i) => {
        const m = sus.rounds[i];
        recs.push({ type: 'round', n: i + 1, mode: R.mode, segments: R.pat.segs, r: +m.r.toFixed(3), p: +m.p.toFixed(4), lagS: m.lag, stimulus: R.stim.map(v => +v.toFixed(2)), uploadBytes: R.series[sus.d.id] });
      });
      recs.push({ type: 'rssi_trail', samples: S.rssiTrail });
    }
    recs.push({ type: 'lens_scan', at: S.lensAt, method: S.lensMethod, photoSha256: S.lensShot ? await Evidence.sha256(S.lensShot) : null });
    recs.push({ type: 'summary', text: sus ? `Device ${sus.d.mac} followed ${tally(sus)} random stimulus rounds (r=${sus.rounds.map(r => r.r.toFixed(2)).join(', ')}) with a consistent ${lagOf(sus)} s lag; strongest signal at the shelf; camera lens confirmed by flash glint.` : 'Camera lens confirmed by flash glint; no matching WiFi traffic.' });
    const pack = await Evidence.build(recs);
    pack.attachments = { lensPhoto: S.lensShot };
    return pack;
  }

  function evidenceCard() {
    const p = S.pack;
    const el = card(`<h6>evidence pack · ${p.chain.length} records</h6>
      ${S.lensShot ? `<img src="${S.lensShot}" alt="Lens scan snapshot" style="width:100%;border-radius:10px;border:1.5px solid var(--ink)">` : ''}
      <div class="chain">${p.chain.map((l, i) => `<div class="blk" style="animation-delay:${i * 90}ms"><b>${i + 1}</b><span>${l.record.type}${l.record.n ? ' ' + l.record.n : ''} <em>· ${l.hash.slice(0, 10)}…${l.hash.slice(-4)}</em></span></div>`).join('')}</div>
      <div class="sig-box">${p.signature.alg} · key ${p.signature.fingerprint}<br>head ${p.head.slice(0, 32)}…<br>sig ${p.signature.value.slice(0, 40)}…</div>
      <div class="btn-row"><button class="btn btn-xs btn-lime" data-a="verify">verify</button><button class="btn btn-xs" data-a="tamper">try tampering</button><button class="btn btn-xs" data-a="dl">evidence.json</button></div>
      <div class="verify-out" aria-live="polite"></div>`);
    let tampered = null;
    const out = $('.verify-out', el), blocks = $$('.blk', el);
    const show = async pack => {
      const r = await Evidence.verify(pack);
      blocks.forEach((b, i) => b.classList.toggle('bad', !r.ok && r.brokenAt >= 0 && i >= r.brokenAt));
      out.className = 'verify-out ' + (r.ok ? 'ok' : 'bad');
      out.textContent = r.ok ? '✓ chain intact · signature valid' : `✗ ${r.reason}. every later hash breaks too.`;
      if (!r.ok) { const c = $('.chain', el); c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake'); buzz([30, 30, 30]); }
    };
    el.addEventListener('click', async e => {
      const a = e.target.dataset.a; if (!a) return;
      if (a === 'verify') show(tampered || p);
      if (a === 'tamper') {
        if (tampered) { tampered = null; e.target.textContent = 'try tampering'; return show(p); }
        tampered = structuredClone(p);
        const i = tampered.chain.findIndex(l => l.record.type === 'round');
        const k = i >= 0 ? i : 1;
        if (i >= 0) tampered.chain[k].record.r = 0.12; else tampered.chain[k].record.method = 'edited';
        e.target.textContent = 'undo tamper';
        out.className = 'verify-out'; out.textContent = `changed record ${k + 1}${i >= 0 ? ' (r → 0.12)' : ''}. hit verify.`;
      }
      if (a === 'dl') download(`nopeek-evidence-${Date.now()}.json`, JSON.stringify(p, null, 2), 'application/json');
    });
  }

  function complaintCard() {
    const sus = S.suspect, now = new Date();
    const el = card(`<h6>police complaint · draft</h6>
      <div class="fields">
        <input data-f="name" placeholder="your name" aria-label="Your name">
        <input data-f="phone" placeholder="phone" aria-label="Phone" inputmode="tel">
        <input data-f="hostel" placeholder="hostel / PG" aria-label="Hostel or PG">
        <input data-f="room" placeholder="room no." aria-label="Room number">
        <input data-f="station" placeholder="police station" aria-label="Police station">
        <input data-f="city" placeholder="city" value="Chennai" aria-label="City">
      </div>
      <textarea class="complaint" aria-label="Complaint text"></textarea>
      <div class="btn-row"><button class="btn btn-xs btn-lime" data-a="copy">copy</button><button class="btn btn-xs" data-a="dl">complaint.txt</button></div>
      <p class="note">Draft only, not legal advice. Check every line before filing. Legal sections to be confirmed by police or a lawyer.</p>`);
    const ta = $('textarea', el), f = k => $(`[data-f="${k}"]`, el).value.trim() || `[${k}]`;
    const date = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }), time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    const fill = () => ta.value =
`To
The Station House Officer,
${f('station')}, ${f('city')}

Subject: Complaint regarding a hidden camera found at ${f('hostel')}, room ${f('room')}

Respected Sir/Madam,

I, ${f('name')}, a resident of ${f('hostel')}, room ${f('room')}, wish to report a hidden camera I found in my room on ${date} at about ${time}.

${sus ? `Using the NoPeek scanner, a WiFi device (MAC ${sus.d.mac}) reacted to ${tally(sus)} random movement/light tests with a consistent ${lagOf(sus)} second delay (match scores ${sus.rounds.map(r => r.r.toFixed(2)).join(' and ')}). Its signal was strongest at the shelf, where I then found a camera lens inside a phone charger.` : 'Using the NoPeek lens scan, I found a camera lens hidden in my room.'} I have not touched or unplugged the device.

A signed evidence pack (SHA-256 hash chain, ${S.pack ? S.pack.signature.alg + ' key ' + S.pack.signature.fingerprint : 'signature pending'}) is attached.

I request you to register an FIR, seize the device and investigate. The facts may attract provisions on voyeurism (Bharatiya Nyaya Sanhita, Section 77) and violation of privacy (Information Technology Act, Section 66E), to be confirmed by the police.

Yours faithfully,
${f('name')}
${f('phone')}
${date}`;
    fill();
    $$('input', el).forEach(i => i.addEventListener('input', fill));
    el.addEventListener('click', async e => {
      const a = e.target.dataset.a; if (!a) return;
      if (a === 'copy') { try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); } e.target.textContent = 'copied ✓'; setTimeout(() => (e.target.textContent = 'copy'), 1400); }
      if (a === 'dl') download('nopeek-complaint.txt', ta.value, 'text/plain');
    });
  }

  function contactsCard() {
    const people = [['Amma', true], ['Priya (roommate)', true], ['college women\'s cell', false], ['Appa', false]];
    const el = card(`<h6>alert people you trust</h6>
      <div class="contacts">${people.map(([n, on]) => `<button class="ct" aria-pressed="${on}">${esc(n)}</button>`).join('')}<button class="ct ct-warden" aria-pressed="false">Warden</button></div>
      <div class="warn" hidden>Heads up: in past cases (Hyderabad, Chennai) wardens or owners were involved. Your call, always.</div>
      <form class="add-ct"><input placeholder="+ add someone" aria-label="Add a contact"><button class="btn btn-xs">add</button></form>
      <p class="note">Message: "I found a hidden camera in my room. I'm safe. Evidence is saved. Please call me."</p>
      <button class="btn btn-ink btn-block" data-a="send">review &amp; send</button>`);
    const wrap = $('.contacts', el);
    wrap.addEventListener('click', e => {
      const b = e.target.closest('.ct'); if (!b) return;
      b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); buzz(8);
      $('.warn', el).hidden = $('.ct-warden', el).getAttribute('aria-pressed') !== 'true';
    });
    $('.add-ct', el).addEventListener('submit', e => {
      e.preventDefault(); const i = $('input', e.target), n = i.value.trim(); if (!n) return;
      const b = document.createElement('button'); b.className = 'ct'; b.setAttribute('aria-pressed', 'true'); b.textContent = n;
      wrap.insertBefore(b, $('.ct-warden', el)); i.value = '';
    });
    $('[data-a="send"]', el).onclick = async () => {
      const names = $$('.ct[aria-pressed="true"]', el).map(b => b.textContent);
      if (!names.length) return toast('pick at least one person');
      const ok = await confirmModal('send alerts?', `To: ${names.join(', ')}. Nothing is sent until you tap send.`);
      if (!ok) return;
      toast(`sent to ${names.length} ${names.length > 1 ? 'people' : 'person'} (demo: no real messages left this page)`);
      await say(`Alert sent to ${esc(names.join(', '))}. ${names.includes('Warden') ? '' : 'The warden was not told. '}Evidence stays on this phone. Nothing goes public.`, 700);
    };
  }

  function sosCard() {
    card(`<h6>if you need help now</h6>
      <div class="sos"><a class="btn btn-coral btn-sm" href="tel:112">call 112</a><a class="btn btn-sm btn-lime" href="tel:181">181 women helpline</a></div>
      <a class="btn btn-ghost btn-sm" href="https://www.google.com/maps/search/police+station+near+me" target="_blank" rel="noopener">police stations near me ↗</a>`);
  }

  /* ---------- side panel: serial log + chart ---------- */
  const lines = [];
  function term(cls, text) { lines.push(`<span class="${cls}">${esc(text)}</span>`); if (lines.length > 40) lines.shift(); }
  let tn = 0;
  function termTick(bins) {
    if (++tn % 5) return;
    const ms = tn * 100;
    term('t', `T,${ms},6`);
    for (const d of sim.devices) {
      const b = bins[d.id];
      const cls = S.suspect && d.id === S.suspect.d.id ? 'hot' : d.id === S.youId ? 'you' : '';
      term(cls, `D,${ms},6,${d.mac},${b.up},${b.down},${b.pkts},${b.rssi}`);
    }
    if (isVisible($('#term'))) $('#term').innerHTML = lines.slice(-14).join('\n');
  }

  function dpr() { return Math.min(2, devicePixelRatio || 1); }
  function sizeCanvas(c) {
    if (!c.dataset.h) { c.dataset.h = c.getAttribute('height'); c.style.height = c.dataset.h + 'px'; }   // setting .height rewrites the attribute
    const w = Math.round(c.clientWidth * dpr()), h = Math.round(c.dataset.h * dpr());
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return c.getContext('2d');
  }
  function isVisible(el) { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }

  function legend() {
    $('#hoodLegend').innerHTML = sim.devices.map(d => {
      const hot = S.suspect && d.id === S.suspect.d.id, label = d.id === S.youId ? 'you' : d.vendor;
      return `<span class="${hot ? 'hot' : ''}" style="--c:${d.color}"><i></i>${esc(label)} · ${d.mac.slice(-5)}</span>`;
    }).join('');
  }
  let legendKey = '';
  function drawHood() {
    const c = $('#hoodChart'); if (!isVisible(c)) return;
    const key = (S.youId || '') + (S.suspect ? S.suspect.d.id : ''); if (key !== legendKey) { legendKey = key; legend(); }
    const x = sizeCanvas(c), W = c.width, H = c.height, n = 150;
    x.clearRect(0, 0, W, H);
    const a = actHist.slice(-n), off = n - a.length, bw = W / n;
    x.fillStyle = 'rgba(215,255,59,.13)';
    a.forEach((v, i) => { if (v > 0.5) x.fillRect((i + off) * bw, 0, bw + 0.5, H); });
    x.strokeStyle = 'rgba(255,255,255,.06)'; x.lineWidth = 1;
    for (let g = 1; g < 4; g++) { x.beginPath(); x.moveTo(0, H * g / 4); x.lineTo(W, H * g / 4); x.stroke(); }
    const lo = Math.log1p(100), hi = Math.log1p(80000);
    for (const d of sim.devices) {
      const s = hist[d.id].slice(-n), o = n - s.length, hot = S.suspect && d.id === S.suspect.d.id;
      x.strokeStyle = d.color; x.globalAlpha = S.suspect && !hot ? 0.35 : 0.9; x.lineWidth = (hot ? 2.6 : 1.3) * dpr();
      x.beginPath();
      s.forEach((b, i) => { const y = H - 4 - clamp((Math.log1p(b.up) - lo) / (hi - lo)) * (H - 10); i ? x.lineTo((i + o) * bw, y) : x.moveTo((i + o) * bw, y); });
      x.stroke();
    }
    x.globalAlpha = 1;
  }

  /* ---------- utils ---------- */
  function download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200); }
  function confirmModal(title, body) {
    return new Promise(res => {
      const m = $('#modal'); $('#modalTitle').textContent = title; $('#modalBody').textContent = body; m.hidden = false; $('#modalYes').focus();
      const done = v => { m.hidden = true; $('#modalYes').onclick = $('#modalNo').onclick = null; res(v); };
      $('#modalYes').onclick = () => done(true); $('#modalNo').onclick = () => done(false);
      m.onclick = e => { if (e.target === m) done(false); };
    });
  }
  window.NoPeekToast = toast;

  function restart() {
    Lens.stop(); setFlash(false);
    resetState();
    $('#chat').innerHTML = ''; $('#selfProg').style.width = '0';
    $('#callChoice').hidden = false; $('#callPause').hidden = true; $('#callResult').textContent = ''; $('#paused').disabled = false; $('#paused').textContent = 'they paused it';
    $('#toLens').disabled = true; $('#findTip').innerHTML = 'Drag <b>you</b> around the room. The sensor is locked on the suspect and reads its signal 10×/s.';
    $('#heat').textContent = 'cold'; $('#heat').style.color = '';
    go('home');
  }

  $('#startScan').onclick = startScan;
  $('#restart').onclick = () => { buzz(10); restart(); };
  const clock = () => { const d = new Date(); $('#clock').textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };
  clock(); setInterval(clock, 15000);
  term('cmd', '> nopeek sniffer v0.1 · promiscuous · listen-only');
  setInterval(tick, 100);
})();
