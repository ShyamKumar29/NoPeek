/* Landing-page micro-interactions. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // scroll reveal + count-up
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in'); io.unobserve(e.target);
    $$('[data-count]', e.target).forEach(countUp);
  }), { threshold: 0.12 });
  $$('.reveal').forEach(el => io.observe(el));
  function countUp(el) {
    const to = +el.dataset.count, t0 = performance.now(), dur = reduce ? 0 : 1300;
    const step = t => { const p = dur ? Math.min(1, (t - t0) / dur) : 1; el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))).toLocaleString('en-IN'); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  // logo eye follows the cursor and blinks
  const eye = $('.logo-eye'), pupil = $('.eye-pupil');
  addEventListener('pointermove', e => {
    const r = eye.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const a = Math.atan2(dy, dx), d = Math.min(1, Math.hypot(dx, dy) / 300);
    pupil.style.transform = `translate(${Math.cos(a) * 9 * d}px,${Math.sin(a) * 5 * d}px)`;
  }, { passive: true });
  (function blink() { setTimeout(() => { eye.classList.add('blink'); setTimeout(() => { eye.classList.remove('blink'); blink(); }, 140); }, 2500 + Math.random() * 3500); })();

  // draggable stickers
  $$('[data-drag]').forEach(el => {
    let sx, sy, ox = 0, oy = 0, base = getComputedStyle(el).transform;
    base = base === 'none' ? '' : base;
    el.addEventListener('pointerdown', e => {
      el.setPointerCapture(e.pointerId); el.classList.add('dragging'); sx = e.clientX - ox; sy = e.clientY - oy;
      $('.drag-hint') && ($('.drag-hint').style.opacity = 0);
    });
    el.addEventListener('pointermove', e => {
      if (!el.classList.contains('dragging')) return;
      ox = e.clientX - sx; oy = e.clientY - sy;
      el.style.transform = `translate(${ox}px,${oy}px) ${base} rotate(${Math.max(-12, Math.min(12, ox / 20))}deg)`;
    });
    const up = () => { el.classList.remove('dragging'); el.style.transform = `translate(${ox}px,${oy}px) ${base}`; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });

  // magnetic buttons (mouse only)
  if (!reduce && matchMedia('(pointer:fine)').matches) $$('.magnetic').forEach(b => {
    b.addEventListener('pointermove', e => { const r = b.getBoundingClientRect(); b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.18}px,${(e.clientY - r.top - r.height / 2) * 0.25}px)`; });
    b.addEventListener('pointerleave', () => (b.style.transform = ''));
  });

  // Guard demo: the door sensor is the stimulus
  let events = 0, matches = 0;
  const bars = $('#gdBars'), door = $('#door');
  $('#doorBtn').addEventListener('click', () => {
    events++;
    door.classList.add('shut'); setTimeout(() => door.classList.remove('shut'), 900);
    const camH = 70 + Math.random() * 25, ev = document.createElement('div');
    ev.className = 'gd-ev';
    ev.innerHTML = `<i style="height:0;background:var(--coral)"></i><i style="height:0;background:#999"></i><i style="height:0;background:#6f8cff"></i>`;
    bars.appendChild(ev);
    while (bars.children.length > 8) bars.firstChild.remove();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const [a, b, c] = ev.children;
      a.style.height = camH + '%'; b.style.height = 8 + Math.random() * 12 + '%'; c.style.height = (Math.random() < 0.3 ? 40 : 6) + Math.random() * 10 + '%';
    }));
    matches++;
    $('#gdCount').textContent = `door events: ${events} · matches: ${matches}`;
    if (matches >= 3) { $('#gdN').textContent = matches; $('#gdAlert').hidden = false; $('#doorBtn').textContent = 'close it again'; }
    try { navigator.vibrate && navigator.vibrate(20); } catch {}
  });
})();
