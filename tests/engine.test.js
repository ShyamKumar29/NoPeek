// Run: node tests/engine.test.js
// Full scan on the simulator: only the camera should come out "camera likely".
const assert = require('assert');
const NP = require('../js/engine.js');

function runScan(seed) {
  const rng = NP.mulberry32(seed);
  const sim = new NP.RoomSim(seed);
  const hist = {}; sim.devices.forEach(d => (hist[d.id] = []));
  const push = bins => { for (const id in bins) { hist[id].push(bins[id].up); if (hist[id].length > 300) hist[id].shift(); } };

  for (let i = 0; i < 120; i++) push(sim.step(0));                       // ambient
  const rounds = [];
  for (const mode of ['wave', 'flash']) {
    for (let i = 0; i < 15; i++) push(sim.step(0));                      // get-ready lead
    const pat = NP.makePattern(rng);
    const stim = [], series = {}; sim.devices.forEach(d => (series[d.id] = []));
    let act = 0;
    for (let i = 0; i < pat.total; i++) {
      const target = NP.segAt(pat, i).type === 'move' ? 1 : 0;
      act = mode === 'flash' ? target : Math.max(0, Math.min(1, act + (target - act) * 0.35 + (target ? NP.gauss(rng) * 0.08 : 0)));
      const bins = sim.step(act); push(bins);
      stim.push(act); for (const id in bins) series[id].push(bins[id].up);
    }
    rounds.push({ stim, series });
  }
  const out = {};
  for (const d of sim.devices) {
    if (d.id === 'you') continue;
    const rs = rounds.map(rd => {
      const s = NP.zscore(rd.stim), x = NP.prep(rd.series[d.id]);
      const m = NP.matchScore(s, x);
      return { ...m, p: NP.significance(s, x, m.r, 200, rng) };
    });
    const vs = NP.videoShape(hist[d.id].slice(-200));
    out[d.id] = { rounds: rs, vs, dec: NP.decide(d, rs, vs, d.rssi) };
  }
  return out;
}

for (const seed of [1, 7, 42, 99, 2026]) {
  const r = runScan(seed);
  const brief = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v.dec.level} r=${v.rounds.map(x => x.r.toFixed(2)).join('/')} lag=${v.rounds.map(x => x.lag).join('/')} vs=${v.vs.score}`]));
  console.log(seed, brief);
  assert.strictEqual(r.cam.dec.level, 'orange', 'camera must be flagged');
  assert.strictEqual(r.vid.dec.level, 'yellow', 'unreactive video device must be "check this"');
  for (const id of ['lap', 'ap', 'roo']) assert.strictEqual(r[id].dec.level, 'grey', id + ' must be grey');
  assert.strictEqual(r.lap.dec.label, 'uploading');
}
// no movement at all -> nothing matches
assert.strictEqual(NP.pearson([1, 1, 1, 1], [1, 2, 3, 4]), 0);
console.log('ok');
