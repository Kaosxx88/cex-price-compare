// Animated "constellation" background: drifting points joined by faint lines, turning red near the mouse.
// Purely decorative; never blocks clicks. Works in real screen pixels, so it fills the window and looks
// the same at any browser zoom. Change the numbers in S to tune it.
(function () {
  const c = document.getElementById("bg");
  if (!c) return;
  const x = c.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const S = {
    amount: 14,  // points per 100,000 px² of screen
    link: 130,   // how close (px) two points must be to join
    reach: 180,  // how far (px) the mouse effect reaches
    speed: 0.5,  // drift speed
    size: 1.8,   // point size (px)
    glow: 55,    // brightness of the white parts, %
    red: 85,     // strength of the red parts, %
  };

  // The ratio at load is "100% zoom". Zooming changes devicePixelRatio; drawing at the load ratio keeps
  // the background's own scale fixed while the canvas grows or shrinks to cover the whole window.
  const base = window.devicePixelRatio || 1;
  let W = 0, H = 0, zoom = 1, pts = [];
  const m = { x: 0, y: 0, on: false };

  function size() {
    const d = window.devicePixelRatio || 1;
    zoom = d / base;
    const oldW = W, oldH = H;
    c.width = Math.round(innerWidth * d);
    c.height = Math.round(innerHeight * d);
    W = c.width / base; H = c.height / base;
    x.setTransform(base, 0, 0, base, 0, 0);
    if (oldW) for (const p of pts) { p.x *= W / oldW; p.y *= H / oldH; } // spread existing points over the new size
    const want = Math.min(900, Math.round((W * H) / 100000 * S.amount));
    while (pts.length < want) pts.push({ x: Math.random() * W, y: Math.random() * H, vx: Math.random() - 0.5, vy: Math.random() - 0.5 });
    pts.length = want;
  }

  const white = (a) => `rgba(255,255,255,${(a * S.glow) / 100})`;
  const red = (a) => `rgba(255,40,60,${Math.min(1, (a * S.red) / 100)})`;
  const near = (px, py) => (m.on ? Math.hypot(px - m.x, py - m.y) : Infinity);

  function frame() {
    x.clearRect(0, 0, W, H);
    if (!still) for (const p of pts) {
      p.x += p.vx * S.speed; p.y += p.vy * S.speed;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;
    }
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      for (let j = i + 1; j < pts.length; j++) {
        const b = pts[j], dx = a.x - b.x, dy = a.y - b.y;
        if (Math.abs(dx) > S.link || Math.abs(dy) > S.link) continue;
        const d = Math.hypot(dx, dy);
        if (d < S.link) { x.strokeStyle = white(0.3 * (1 - d / S.link)); x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke(); }
      }
      const dm = near(a.x, a.y);
      if (dm < S.reach) { x.strokeStyle = red(1 - dm / S.reach); x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(m.x, m.y); x.stroke(); }
      x.fillStyle = dm < S.reach ? red(1) : white(1);
      x.beginPath(); x.arc(a.x, a.y, S.size, 0, 7); x.fill();
    }
    if (!still) requestAnimationFrame(frame); // browsers pause this while the tab is hidden
  }

  addEventListener("resize", () => { size(); if (still) frame(); }); // zooming fires this too
  addEventListener("pointermove", (e) => { m.x = e.clientX * zoom; m.y = e.clientY * zoom; m.on = true; });
  document.documentElement.addEventListener("pointerleave", () => { m.on = false; });
  try { localStorage.removeItem("cex-bg"); } catch {} // settings from the old test panel
  size();
  if (still) frame(); else requestAnimationFrame(frame);
})();
