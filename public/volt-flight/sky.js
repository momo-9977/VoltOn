'use strict';
/* All scenery and motion are drawn locally. No game state is decided here. */
window.makeSky = function (canvas) {
  const ctx = canvas.getContext('2d'),
    jet = new Image(),
    bg = document.createElement('canvas');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let w = 0,
    h = 0,
    scale = 1,
    seed = 58,
    stars = [],
    last = 0;
  const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  jet.src = 'jet.svg';
  function rebuild() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    scale = Math.min(2, devicePixelRatio || 1);
    if (!w || !h) return;
    canvas.width = bg.width = w * scale;
    canvas.height = bg.height = h * scale;
    const c = bg.getContext('2d');
    c.scale(scale, scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    seed = 750;
    let sky = c.createLinearGradient(0, 0, w * 0.12, h);
    for (const [p, color] of [
      [0, '#050f26'],
      [0.31, '#112b51'],
      [0.59, '#235479'],
      [0.78, '#608ea8'],
      [0.9, '#efaa8b'],
      [1, '#fc9557'],
    ])
      sky.addColorStop(p, color);
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    function glow(x, y, r, color) {
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'transparent');
      c.fillStyle = g;
      c.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    glow(w * 0.75, h * 0.85, h * 0.86, '#f0899038');
    glow(w * 0.25, h * 0.16, h * 0.76, '#10dbd12f');
    // Soft aurora curtains and distant stars
    c.save();
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 180; i++) {
      const t = i / 180;
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(-50, h * (0.3 + t * 0.38));
      c.bezierCurveTo(
        w * 0.24,
        h * (0.35 + t * 0.42),
        w * 0.27,
        h * (0.1 + t * 0.16),
        w * 0.53,
        h * (0.13 + t * 0.1),
      );
      c.bezierCurveTo(
        w * 0.68,
        h * (0.149 + t * 0.06),
        w * 0.71,
        h * (0.1 + t * 0.19),
        w * 1.1,
        h * (-0.4 + t * 0.3),
      );
      c.strokeStyle = 'rgba(17,228,218,' + (0.015 + 0.07 * t * t) + ')';
      c.stroke();
    }
    c.restore();
    for (let i = 0; i < Math.max(135, w * 0.37); i++) {
      const x = rand() * w,
        y = rand() * h * 0.69;
      const br = rand(),
        size = 0.25 + br * br * 1.05;
      c.globalAlpha = (1 - y / h) * (0.25 + rand() * 0.7);
      c.fillStyle = i % 5 ? '#e3fcff' : '#94e7fb';
      c.beginPath();
      c.arc(x, y, size, 0, 7);
      c.fill();
      if (br > 0.953) {
        c.fillRect(x - 3, y - 0.32, 6, 0.64);
        c.fillRect(x - 0.3, y - 3, 0.6, 6);
      }
    }
    c.globalAlpha = 1;
    const mx = w * 0.795,
      my = h * 0.2,
      rad = Math.min(w * 0.07, h * 0.114);
    glow(mx, my, rad * 2.85, '#c9f8ff44');
    c.save();
    c.translate(mx, my);
    c.rotate(-0.32);
    const moon = c.createLinearGradient(-rad, -rad, rad * 0.7, rad);
    moon.addColorStop(0, '#e9feff');
    moon.addColorStop(0.45, '#8cc3d3');
    moon.addColorStop(1, '#457299');
    c.fillStyle = moon;
    c.beginPath();
    c.arc(0, 0, rad, 0, 2 * Math.PI);
    c.fill();
    c.save();
    c.clip();
    for (let i = 0; i < 35; i++) {
      c.fillStyle = i % 3 ? '#40699b18' : '#d3eced25';
      c.fillRect(-rad, (rand() - 0.5) * 2 * rad, 2 * rad, rand() * rad * 0.14);
    }
    c.restore();
    for (let i = 0; i < 8; i++) {
      c.beginPath();
      c.ellipse(0, 0, rad * (1.49 + i * 0.065), rad * (0.18 + 0.014 * i), 0, -0.95, Math.PI + 0.94);
      c.strokeStyle = i === 5 ? '#b6e4ffb0' : '#a3effe4a';
      c.lineWidth = rad * 0.024;
      c.stroke();
    }
    c.restore();
    // Strata of clouds over a mountain range.
    for (let i = 0; i < 68; i++) {
      const x = rand() * w,
        y = h * (0.59 + 0.31 * rand()),
        size = w * (0.017 + rand() * 0.23);
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + size, y - h * 0.009);
      c.lineTo(x + size * 0.31, y + h * 0.008 * rand());
      c.fillStyle = 'rgba(235,231,219,' + (0.035 + rand() * 0.16) + ')';
      c.fill();
    }
    function ridge(level, amp, fill, face, rough) {
      const pts = [];
      function split(a, b, t) {
        if (b[0] - a[0] < 3) {
          pts.push(a);
          return;
        }
        const half = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + (rand() - 0.5) * t];
        split(a, half, t * 0.61);
        split(half, b, t * 0.61);
      }
      let left = [-4, h * level];
      for (let j = 0; j < 10; j++) {
        const right = [
          (w * (j + 1 + (j < 9 ? (rand() - 0.5) * 0.79 : 0))) / 9,
          h * (level - (j % 2 ? -0.01 : amp * (0.27 + rand() * 0.9))),
        ];
        split(left, right, h * rough);
        left = right;
      }
      c.beginPath();
      c.moveTo(-1, h);
      for (const p of pts) c.lineTo(...p);
      c.lineTo(w, h);
      c.closePath();
      c.fillStyle = fill;
      c.fill();
      c.fillStyle = face;
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1],
          q = pts[i];
        if (p[1] <= q[1]) continue;
        c.beginPath();
        c.moveTo(...p);
        c.lineTo(...q);
        c.lineTo(p[0] - w * (0.013 + rand() * 0.038), p[1] + h * 0.12 * rand());
        c.fill();
      }
    }
    ridge(0.892, 0.193, '#4a6081', '#afaac88f', 0.077);
    ridge(0.951, 0.15, '#283f61', '#48628a', 0.092);
    ridge(1.025, 0.119, '#122944', '#244366', 0.078);
    const shade = c.createLinearGradient(0, h * 0.83, 0, h);
    shade.addColorStop(0, '#03112800');
    shade.addColorStop(1, '#041227ad');
    c.fillStyle = shade;
    c.fillRect(0, h * 0.83, w, h);
    // Subtle circuit lights in the valley
    for (let i = 0; i < 110; i++) {
      c.fillStyle = i % 5 ? '#ffca9066' : '#9aeafa88';
      c.fillRect(rand() * w, (0.952 + rand() * 0.04) * h, rand() * 2.4, 0.9);
    }
    stars = Array.from({ length: 60 }, () => [rand(), rand(), rand()]);
  }
  const observer = new ResizeObserver(rebuild);
  observer.observe(canvas);
  rebuild();
  function draw(phase, elapsed, t, trailTime = 0) {
    if (!w || !h || t - last < (reduced.matches ? 95 : 15)) return;
    last = t;
    ctx.drawImage(bg, 0, 0, w, h);
    const time = reduced.matches ? 0 : t / 1000,
      fly = phase === 'fly',
      end = phase === 'end';
    const speed = fly ? Math.min(1, elapsed / 15000) : 0;
    for (const [a, b, l] of stars) {
      const x = ((((a - time * (0.012 + l * 0.019) - speed * 0.7) % 1) + 1) % 1) * w,
        y = b * h * 0.88;
      ctx.fillStyle = 'rgba(220,247,255,' + (0.18 + l * 0.44) + ')';
      ctx.fillRect(x, y, 1.25 + (fly ? l * (4 + speed * 19) : 0), 1);
    }
    const size = Math.min(w * 0.23, h * 0.39, 178),
      baseX = size * 0.65,
      baseY = h * 0.812;
    let f = 1 - Math.exp(-Math.max(0, end ? trailTime : elapsed) / 5300);
    if (!fly && !end) f = 0;
    const x = baseX + f * (w * 0.865 - baseX),
      y = baseY - h * (0.18 * f + 0.48 * f * f) + Math.sin(time * 2.1) * (fly ? 3 : 2);
    const angle = -(0.1 + f * 0.66) + Math.sin(time * 1.35) * 0.032;
    const wing = x - size * 0.39 * Math.cos(angle),
      back = y - size * 0.39 * Math.sin(angle);
    if (end) {
      const p = Math.min(1, Math.max(0, elapsed / 980));
      ctx.save();
      ctx.globalAlpha = 1 - p;
      for (let i = 0; i < 24; i++) {
        const a = i * 2.39996,
          r = h * (0.07 + (i % 7) * 0.03) * p;
        ctx.fillStyle = i % 3 ? '#ffdb9f' : '#4dfde2';
        ctx.fillRect(x + Math.cos(a) * r, y + Math.sin(a) * r, 4, 4);
      }
      ctx.restore();
      return;
    }
    if (f > 0.025) {
      ctx.save();
      const trail = ctx.createLinearGradient(0, 0, wing, 0);
      trail.addColorStop(0, '#39f4dc18');
      trail.addColorStop(0.52, '#5bfadeaa');
      trail.addColorStop(1, '#e0fff9');
      ctx.strokeStyle = trail;
      ctx.lineCap = 'round';
      ctx.shadowColor = '#44ffe5';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(-10, baseY + h * 0.07);
      ctx.quadraticCurveTo(wing * 0.55, baseY + h * 0.07, wing + 4, back);
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.lineTo(wing, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      const fill = ctx.createLinearGradient(0, back, 0, h);
      fill.addColorStop(0, '#32f7c644');
      fill.addColorStop(1, '#32f7c600');
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const len = size * (0.3 + 0.21 * f + Math.cos(time * 29) * 0.036);
    const glow = ctx.createRadialGradient(-size * 0.43, 0, 0, -size * 0.43, 0, size * 0.43);
    glow.addColorStop(0, '#dbfff5');
    glow.addColorStop(0.35, '#46ffe5bb');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(-size, -size * 0.5, size, size);
    ctx.beginPath();
    ctx.moveTo(-size * 0.4, -size * 0.017);
    ctx.lineTo(-size * 0.46 - len, size * 0.046);
    ctx.lineTo(-size * 0.4, size * 0.066);
    ctx.fillStyle = '#8bffed';
    ctx.fill();
    if (jet.complete && jet.naturalWidth) {
      ctx.shadowColor = '#08183688';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 5;
      ctx.drawImage(jet, -size * 0.5, -size * 0.246, size, size * 0.488);
    }
    ctx.restore();
  }
  return draw;
};
