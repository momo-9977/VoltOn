'use strict';
window.makeScene = function ({ canvas, imgs, i, t, opts, cfg, stake, tone, speed, notice }) {
  const c = canvas.getContext('2d'),
    E = window.VoltRules,
    TAU = Math.PI * 2,
    A = E.games[i].color;
  let W = 0,
    H = 0,
    now = 0,
    run = true,
    anim,
    last = 0,
    frameID,
    particles = [],
    rotation = 0,
    selected = 0,
    ball = 0,
    drops = [],
    chosen = [],
    limbo = 100,
    arc = 0,
    finish = 0,
    step = 0,
    road = 0,
    jump = 0,
    hit = false,
    impact = 0,
    walking = false,
    grid = [],
    combo = 0;
  const clamp = (x) => Math.max(0, Math.min(1, x)),
    ease = (x) => 1 - (1 - clamp(x)) ** 3;
  function rect(x, y, w, h, color, r = 0) {
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  }
  function dot(x, y, r, color) {
    c.beginPath();
    c.arc(x, y, Math.max(0, r), 0, TAU);
    c.fillStyle = color;
    c.fill();
  }
  function line(x, y, u, v, color, w = 1) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(u, v);
    c.lineWidth = w;
    c.strokeStyle = color;
    c.stroke();
  }
  function text(s, x, y, size, color = 'white', bold = 800) {
    c.font = bold + ' ' + size + 'px "Segoe UI", Arial,sans-serif';
    c.fillStyle = color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(s, x, y);
  }
  function paint(k, x, y, w, h = w, a = 0) {
    const pic = imgs[k];
    if (!pic?.naturalWidth || w <= 0 || h <= 0) return;
    c.save();
    c.translate(x, y);
    c.rotate(a);
    c.drawImage(pic, -w / 2, -h / 2, w, h);
    c.restore();
  }
  function fade(colors, x, y, x1, y1) {
    const g = c.createLinearGradient(x, y, x1, y1);
    colors.forEach((v, k) => g.addColorStop(k / (colors.length - 1), v));
    return g;
  }
  function glow(x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + '00');
    dot(x, y, r, g);
  }
  function burst(x, y, color, count = 14) {
    for (let j = 0; j < count; j++) {
      let a = Math.random() * TAU,
        v = Math.random() * 100 + 38;
      particles.push({
        x,
        y,
        dx: Math.cos(a) * v,
        dy: Math.sin(a) * v - 45,
        start: now,
        hue: j % 3 ? color : '#fff',
        s: 1 + Math.random() * 3,
      });
    }
  }
  function dust() {
    particles = particles.filter((p) => now - p.start < 620);
    for (const p of particles) {
      let u = (now - p.start) / 620;
      c.globalAlpha = 1 - u;
      dot(p.x + p.dx * u, p.y + p.dy * u + 130 * u * u, p.s * (1 - u / 2), p.hue);
    }
    c.globalAlpha = 1;
  }
  function tween(ms, fn) {
    return new Promise((resolve) => {
      anim = { start: performance.now(), ms: ms * speed(), fn, resolve };
    });
  }
  function stars() {
    for (let j = 0; j < 110; j++) {
      let x = (((j * 73.097) % 101) / 101) * W,
        y = (((j * 41.74) % 113) / 113) * H;
      c.globalAlpha = 0.38 + 0.33 * Math.sin(j * 93 + now / 680);
      dot(x, y, j % 4 === 0 ? 1.15 : 0.6, '#c2ddff');
    }
    c.globalAlpha = 1;
  }
  function roulette() {
    rect(0, 0, W, H, fade(['#072327', '#0a5345', '#062b2b'], 0, 0, W, H));
    const u = Math.min(W * 0.475, H * 0.479);
    for (let d = 1; d < 6; d++) {
      c.beginPath();
      c.arc(W / 2, H / 2, u * (d * 0.14 + 1) + Math.sin(now / 1600 + d) * 3, 0, TAU);
      c.strokeStyle = '#d7eaa41b';
      c.lineWidth = 1;
      c.stroke();
    }
    c.save();
    c.translate(W / 2, H / 2);
    c.scale(u / 200, u / 200);
    const gold = fade(
      ['#6e3b19', '#ffdf94', '#9a5124', '#562511', '#ffde96', '#885027'],
      -150,
      -160,
      155,
      160,
    );
    c.shadowColor = '#000d';
    c.shadowBlur = 18;
    dot(0, 0, 201, gold);
    c.shadowBlur = 0;
    dot(0, 0, 194, '#110f15');
    dot(0, 0, 191, '#492415');
    dot(0, 0, 187, '#070f18');
    c.save();
    c.rotate(rotation);
    const seg = TAU / 37;
    for (let k = 0; k < 37; k++) {
      const n = E.wheel[k];
      c.save();
      c.rotate(k * seg);
      c.beginPath();
      c.arc(0, 0, 165, -Math.PI / 2 - seg / 2, -Math.PI / 2 + seg / 2);
      c.arc(0, 0, 101, -Math.PI / 2 + seg / 2, -Math.PI / 2 - seg / 2, true);
      c.closePath();
      c.fillStyle = n === 0 ? '#059365' : E.red.includes(n) ? '#d32c45' : '#101c2b';
      c.fill();
      c.lineWidth = 1;
      c.strokeStyle = '#fcc57d';
      c.stroke();
      text(n, 0, -149, 16);
      rect(-9, -131, 18, 24, '#0005', 3);
      c.restore();
    }
    dot(0, 0, 105, gold);
    dot(0, 0, 97, '#201116');
    dot(0, 0, 93, fade(['#965225', '#260f0b', '#643323', '#190d0c'], -90, -85, 92, 85));
    for (let k = 0; k < 4; k++) {
      c.rotate(Math.PI / 2);
      rect(-4, -79, 8, 68, gold, 4);
      dot(0, -71, 11, gold);
      dot(-2, -74, 4, '#ffe699');
    }
    dot(0, 0, 41, '#120e12');
    dot(0, 0, 37, gold);
    dot(0, 0, 32, '#0a2427');
    c.restore();
    text(ball ? 'V' : selected, 0, 2, 32, '#ffde95', 900);
    const a = rotation + E.wheel.indexOf(selected) * seg + (ball ? ball.turn : 0),
      dist = ball ? ball.dist : 118;
    const x = Math.sin(a) * dist,
      y = -Math.cos(a) * dist;
    if (ball)
      for (let j = 1; j <= 12; j++) {
        const a1 = a + j * Math.min(0.04, Math.abs(ball.turn) * 0.02);
        c.globalAlpha = (12 - j) * 0.038;
        dot(Math.sin(a1) * dist, -Math.cos(a1) * dist, 9 - j * 0.58, '#ffeba9');
      }
    c.globalAlpha = 1;
    c.shadowBlur = 6;
    c.shadowColor = '#000';
    dot(x, y, 9, '#dfddd3');
    c.shadowBlur = 0;
    dot(x - 2, y - 2, 6, '#fff');
    c.restore();
    if (W > u * 2 + 220) {
      const cols = [W / 2 - u - (W / 2 - u) / 2, W / 2 + u + (W / 2 - u) / 2];
      for (let j = 0; j < 2; j++) {
        text(j ? '37' : '0', cols[j], H * 0.47, Math.min(28, W * 0.036), A);
        text(j ? t('pockets') : t('zero'), cols[j], H * 0.47 + 25, 11, '#accec0');
      }
    }
  }
  function nova() {
    const { rows, risk } = opts(),
      mult = E.bins(rows, risk, cfg().rtp);
    rect(0, 0, W, H, fade(['#080f28', '#120c2b', '#060a1a'], 0, 0, 0, H));
    glow(W * 0.24, H * 0.45, W * 0.5, '#3738d332');
    glow(W * 0.8, H * 0.72, W * 0.5, '#c834c42b');
    stars();
    const dx = Math.min((W - 10) / (rows + 1), (H * 1.35) / (rows + 1)),
      dy = Math.min(dx * 0.85, (H - 54) / (rows + 0.75));
    const base = H - 32 - rows * dy,
      mid = W / 2;
    const xy = (j, r) => [mid + dx * (r - j / 2), base + j * dy];
    for (let j = 0; j < rows; j++)
      for (let k = -1; k <= j + 1; k++) {
        const [x, y] = xy(j, k);
        glow(x, y, dx * 0.32, '#556afa35');
        const light = drops.some((d) => d.j === j && d.k === k && d.f < 0.55);
        if (light) glow(x, y, dx * 0.6, '#20f5ffbb');
        dot(x, y, dx * 0.094, light ? '#fff' : '#4782c4');
        dot(x - 0.4, y - 0.65, dx * 0.065, light ? A : '#ceecff');
      }
    for (let k = 0; k <= rows; k++) {
      const [x, y] = xy(rows, k),
        weight = (Math.abs(k - rows / 2) * 2) / rows;
      const col =
        weight > 0.78 ? '#fe5482' : weight > 0.5 ? '#ffae50' : weight > 0.24 ? '#4ae3de' : '#648ef4';
      const active = chosen.includes(k),
        h = active ? 5 : 0;
      if (active) glow(x, y + 9, dx, col + '99');
      rect(x - dx * 0.47, y - h, dx * 0.94, 25, active ? 'white' : col, Math.min(6, dx * 0.14));
      const m = mult[k],
        txt = (m >= 10 ? m.toFixed(1) : m.toFixed(2)).replace(/\.?0+$/, '');
      text(
        txt + (dx > 42 ? '×' : ''),
        x,
        y + 13 - h,
        Math.min(13, dx / (txt.length * 0.67 + 0.2)),
        '#080d20',
      );
    }
    for (const d of drops) {
      if (d.j >= rows) continue;
      let x, y;
      if (d.j < 0) {
        x = mid;
        y = base - 12 - 24 * (1 - d.f * d.f);
      } else {
        const p = xy(d.j, d.k);
        x = p[0] + d.f * dx * (d.path[d.j] - 0.5);
        y = p[1] - dx * 0.23 + dy * (d.f - 1.5 * d.f * (1 - d.f));
      }
      d.trail ??= [];
      d.trail.push([x, y, now]);
      d.trail = d.trail.filter((n) => now - n[2] < 105);
      for (const [bx, by, ts] of d.trail) {
        const f = 1 - (now - ts) / 105;
        c.globalAlpha = 0.56 * f;
        dot(bx, by, f * dx * 0.145, '#ff37db');
      }
      c.globalAlpha = 1;
      glow(x, y, 18, '#ff26d9b3');
      dot(x, y, Math.max(4, dx * 0.14), '#ff40b6');
      dot(x - 1, y - 1, dx * 0.075, '#ffdaee');
    }
    if (!drops.length) {
      glow(mid, base - 18, 20, '#fa24ba99');
      dot(mid, base - 18, Math.max(4, dx * 0.135), '#ff63cd');
      dot(mid - 1, base - 20, dx * 0.075, 'white');
    }
  }
  function limboScene() {
    const s = Math.max(W, H),
      target = opts().target;
    paint('art2', W / 2, H * 0.54, s, s);
    rect(0, 0, W, H, fade(['#100a32f3', '#160c30d6', '#120b27ae'], 0, 0, 0, H));
    stars();
    const r = Math.min(H * 0.41, W * 0.4),
      x = W / 2,
      y = H * 0.51;
    const from = Math.PI * 0.72,
      len = Math.PI * 1.56;
    glow(x, y, r * 1.4, finish < 0 ? '#ff354541' : finish > 0 ? '#45ffa347' : '#bd58ff34');
    for (let j = 0; j <= 90; j++) {
      let a = from + (len * j) / 90,
        h = j % 5 ? 1 : 2;
      line(
        x + r * Math.cos(a),
        y + r * Math.sin(a),
        x + (r - 6 * h) * Math.cos(a),
        y + (r - 6 * h) * Math.sin(a),
        j / 90 <= arc ? A : '#ffffff51',
        h,
      );
    }
    let a = from + len * arc;
    c.beginPath();
    c.arc(x, y, r * 0.87, from, a);
    c.lineWidth = 6;
    c.lineCap = 'round';
    c.strokeStyle = fade(['#b546ff', '#ff7635', '#fff8a0'], x - r, y + r, x + r, y - r);
    c.shadowBlur = 14;
    c.shadowColor = '#ff8030';
    c.stroke();
    c.shadowBlur = 0;
    c.save();
    c.translate(x + Math.cos(a) * r * 0.87, y + Math.sin(a) * r * 0.87);
    c.rotate(a);
    c.beginPath();
    c.moveTo(14, 0);
    c.lineTo(-8, -9);
    c.lineTo(-4, 0);
    c.lineTo(-8, 9);
    c.closePath();
    c.fillStyle = '#fff';
    c.fill();
    c.restore();
    text(
      t('target') + '  ' + (target / 100).toFixed(2) + '×',
      x,
      y - r * 0.37,
      Math.max(12, r * 0.096),
      '#dfd1ff',
    );
    const amount = (limbo / 100).toFixed(2) + '×';
    text(
      amount,
      x,
      y + 0.03 * r,
      Math.min(r * 0.42, (r * 2.7) / amount.length),
      finish < 0 ? '#ff8590' : finish > 0 ? '#7ffaca' : 'white',
      900,
    );
    const chance = (cfg().rtp / target).toFixed(2);
    text(t('chance') + '   ' + chance + '%', x, y + r * 0.52, Math.max(12, r * 0.087), A);
  }
  function street() {
    const scale = Math.min(122, W / 4.5, H * 0.32),
      y = H * 0.58,
      ox = W * 0.27 - road * scale;
    rect(0, 0, W, H, fade(['#07172b', '#264359', '#112138'], 0, 0, 0, H));
    const risk = opts().risk,
      table = E.ladder(stake(), risk, cfg().rtp);
    c.save();
    if (hit && impact < 1) c.translate(Math.sin(impact * 53) * 6 * (1 - impact), 0);
    for (let k = -4; k <= E.lanes + 9; k++) {
      const x = ox + k * scale;
      if (x < -scale || x > W + scale) continue;
      if (k <= 0 || k > 12) {
        rect(x - scale * 0.5 - 1, 0, scale + 1, H, '#295563');
        for (let j = 0; j < 8; j++)
          rect(x - scale * 0.5 + 1, (j * H) / 7 + 1, scale - 3, H / 7 - 3, '#346472', 3);
        if (!k || k === 13) {
          rect(x + (k === 0 ? 0.45 : -0.5) * scale, 0, scale * 0.055, H, '#e8d389');
          for (const sy of [H * 0.24, H * 0.91]) {
            const tx = x - scale * 0.19,
              rr = scale * 0.28;
            dot(tx + 3, sy + 6, rr * 1.2, '#04152477');
            dot(tx, sy, rr, '#064044');
            for (let leaf = 0; leaf < 6; leaf++) {
              let a = (leaf * TAU) / 6 + 0.15 * Math.sin(now * 0.001);
              dot(
                tx + rr * 0.64 * Math.cos(a),
                sy + rr * 0.64 * Math.sin(a),
                rr * 0.53,
                leaf < 3 ? '#0e6e55' : '#22975d',
              );
            }
            dot(tx, sy - rr * 0.2, rr * 0.65, '#35b368');
            dot(tx - rr * 0.15, sy - rr * 0.5, rr * 0.32, '#8ace60');
          }
          const sx = x + scale * 0.19,
            sy = H * 0.36;
          rect(sx - 2, sy, 4, scale * 0.32, '#b6d6cf');
          c.save();
          c.translate(sx, sy);
          c.rotate(Math.PI / 4);
          rect(-scale * 0.155, -scale * 0.155, scale * 0.31, scale * 0.31, '#ffa62d', 3);
          rect(-scale * 0.128, -scale * 0.128, scale * 0.256, scale * 0.256, '#1e293c', 2);
          rect(-scale * 0.108, -scale * 0.108, scale * 0.216, scale * 0.216, '#ffa62d', 2);
          c.restore();
          text('!', sx, sy + 1, scale * 0.194, '#172534');
        }
        continue;
      }
      for (let z = -2; z < H / 35; z++) rect(x + scale * 0.488, z * 35, 2, 17, '#c7e0e64b');
      for (let j = 0; j < 4; j++)
        rect(x + scale * (j * 0.214 - 0.42), y - scale * 0.33, scale * 0.14, scale * 0.66, '#cde0e930', 3);
      const passed = k <= step - (hit ? 1 : 0);
      dot(x, y, scale * 0.35, '#092138cc');
      dot(x, y, scale * 0.31, passed ? '#2b916a' : k === step + 1 ? '#d6f482' : '#416387');
      dot(x, y, scale * 0.28, passed ? '#136a4b' : '#13283d');
      text(passed ? '✓' : k, x, y, scale * 0.2, passed ? '#beffcc' : '#a9ccdb');
      const by = y + scale * 0.54;
      rect(x - scale * 0.45, by, scale * 0.9, 24, k === step && hit ? '#b3374e' : '#08162add', 7);
      text(
        (table[k - 1] / stake()).toFixed(2) + '×',
        x,
        by + 12,
        Math.min(14, scale * 0.178),
        passed ? '#94ff9c' : k === step + 1 ? A : 'white',
      );
      let cy = ((now * (0.12 + (k % 3) * 0.045) + k * 211) % (H + scale * 2.7)) - scale * 1.35;
      if (k <= step + 1 || (Math.abs(cy - y) < scale * 1.15 && walking)) cy = -2 * scale;
      if (hit && k === step) cy = y + scale * (-1.6 + impact * 3.25);
      if (cy > -1.5 * scale && cy < H + scale) {
        glow(x, cy + scale * 0.69, scale * 0.56, '#fff5a645');
        paint('c' + (k % 2 ? 2 : 3), x, cy, scale * 0.74, scale * 1.23);
      }
    }
    const x = ox + step * scale;
    dot(x, y + scale * 0.25, scale * 0.22, '#0005');
    const lift = jump * scale * 0.53;
    const size = scale * 0.88 * (hit ? 1 - impact * 0.35 : 1);
    paint(
      jump > 0 ? 'c1' : 'c0',
      x,
      y - scale * 0.14 - lift + Math.sin(now / 200) * 1.5 - (hit ? Math.sin(impact * Math.PI) * scale : 0),
      size,
      size,
      hit ? impact * 4.85 : -jump * 0.17,
    );
    c.restore();
    rect(0, 0, W, 36, '#041329ac');
    text(t('lane') + '  ' + Math.floor(step) + ' / 12', W / 2, 18, 13, A);
  }

  let seed = 1;
  function rand(n) {
    seed = (seed * 16807) % 2147483647;
    return seed % n;
  }
  function fresh(k) {
    const colors = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let j = 7; j > 0; j--) {
      let v = rand(j + 1);
      [colors[j], colors[v]] = [colors[v], colors[j]];
    }
    const w = 3 + rand(3),
      offset = rand(8 - w),
      row = 1 + rand(4);
    const counts = Array.from({ length: 7 }, (_, x) => (x < offset || x >= offset + w ? 0 : 1 + rand(3)));
    counts[offset] = 2;
    counts[offset + 1] = 2;
    let board = [];
    // Non-winning cells cannot merge into an unintended group on a later drop.
    for (let x = 0; x < 7; x++) {
      let col = [];
      for (let y = 0; y < 7; y++) {
        const win = !!k && y >= row && y < row + counts[x];
        const excluded = [col[y - 1]?.s, board[x - 1]?.[y]?.s];
        const pool = colors.slice(k ? 2 : 0).filter((s) => !excluded.includes(s));
        col.push({ x, y, s: win ? colors[0] : pool[rand(pool.length)], win, from: y - 8 });
      }
      board.push(col);
    }
    // Remaining boards keep every survivor in its column, in order.
    let frames = [board.flat()];
    for (let v = 1; v <= k; v++) {
      const next = [];
      for (let x = 0; x < 7; x++) {
        const keep = board[x].filter((q) => !q.win);
        const n = 7 - keep.length;
        let col = [];
        for (let y = 0; y < 7; y++) {
          if (y < n)
            col.push({
              x,
              y,
              from: y - n - 1,
              s: v === k ? colors[(x + y) % 2] : colors[v % 2],
              win: v !== k,
            });
          else col.push({ ...keep[y - n], y, from: keep[y - n].y });
        }
        next.push(col);
      }
      board = next;
      frames.push(board.flat());
    }
    // Regenerate rare boards where survivors after the first drop form an extra cluster.
    if (k && frames.some(extra)) return null;
    return frames;
  }
  function extra(cells) {
    const visited = new Set();
    for (const q of cells) {
      if (visited.has(q) || q.win) continue;
      let list = [q];
      visited.add(q);
      for (const v of list) {
        for (const [x, y] of [
          [v.x - 1, v.y],
          [v.x + 1, v.y],
          [v.x, v.y - 1],
          [v.x, v.y + 1],
        ]) {
          if (x < 0 || x > 6 || y < 0 || y > 6) continue;
          const a = cells[7 * x + y];
          if (!visited.has(a) && a.s === q.s) {
            list.push(a);
            visited.add(a);
          }
        }
      }
      if (list.length >= 5) return true;
    }
    return false;
  }
  function boards(k) {
    for (let n = 0; n < 100; n++) {
      const f = fresh(k);
      if (f) return f;
    }
    throw Error('board');
  }
  let banner = null;
  let fall = 1,
    pop = 0,
    leave = 0,
    gifts = 0;
  function jelly() {
    const side = Math.min(W - 14, H - 16),
      d = side / 7,
      ox = (W - side) / 2,
      oy = (H - side) / 2,
      s = Math.max(W, H);
    paint('art5', W / 2, H / 2, s, s);
    rect(0, 0, W, H, '#38105738');
    rect(ox - 6, oy - 6, side + 12, side + 12, fade(['#ffe7a1', '#fff', '#f795ed'], 0, oy, 0, oy + side), 18);
    rect(ox - 3, oy - 3, side + 6, side + 6, '#3f277d', 15);
    c.save();
    c.beginPath();
    c.roundRect(ox, oy, side, side, 12);
    c.clip();
    for (let x = 0; x < 7; x++)
      for (let y = 0; y < 7; y++)
        rect(ox + x * d, oy + y * d, d - 1, d - 1, (x + y) % 2 ? '#7ac1fb70' : '#bfe3ff80', 5);
    for (const q of grid) {
      const x = ox + (q.x + 0.5) * d;
      const phase=clamp((fall-(6-q.y)*.095-q.x*.006)/.394);
      const flight=Math.min(1,phase/.78);
      const bounce=Math.sin(Math.PI*clamp((phase-.78)/.22));
      const moving=q.from!==q.y,exit=clamp((leave-(6-q.y)*.062-q.x*.009)/.57);
      const y=oy+(q.from+(q.y-q.from)*(.22*flight+.78*flight**2)+.5-(moving?.105*bounce:0)+8*exit**2)*d;
      const squash=moving?.115*bounce-.055*Math.sin(Math.PI*flight):0;
      let scale =
        q.win && pop ? Math.max(0, 1 + Math.sin(pop * Math.PI) * 0.24 - clamp((pop - 0.54) / 0.43)) : 1;
      if (q.win && pop) {
        rect(x - d * 0.49, y - d * 0.49, d * 0.98, d * 0.98, '#fff164aa', 9);
        glow(x, y, d * 0.84, '#fff950e0');
      }
      paint(
        's' + q.s,
        x,
        y,
        d*.98*scale*(1+squash),
        d*.98*scale*(1-squash),
        (q.win ? pop * 0.32 : 0) + Math.sin(now / 450 + q.x + q.y) * 0.022,
      );
    }
    c.restore();
    if (combo && pop > 0.21) {
      c.shadowBlur = 7;
      c.shadowColor = '#50116f';
      text('×' + combo, W / 2, H / 2 - 10 * pop, d * 0.98, '#ffffa4', 1000);
      c.shadowBlur = 0;
    }
    if (gifts) {
      rect(0, 0, W, H, '#3c1153cc');
      for (let j = -1; j < 2; j++) {
        let size = d * 1.7 * ease(gifts * 2);
        paint('s8', W / 2 + j * d * 1.8, H / 2 + Math.sin(gifts * 10 + j) * 7, size, size);
      }
    }
  }
  function loop(ts) {
    if (!run) return;
    frameID = requestAnimationFrame(loop);
    if (!anim && !particles.length && ts - last < 32) return;
    last = now = ts;
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    if (!W || !H) return;
    const ratio = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) {
      canvas.width = Math.round(W * ratio);
      canvas.height = Math.round(H * ratio);
    }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (anim) {
      const a = anim,
        u = clamp((ts - a.start) / a.ms);
      a.fn(u);
      if (u === 1) {
        anim = null;
        a.resolve();
      }
    }
    c.save();
    [roulette, nova, limboScene, street, jelly][i]();
    if (banner) {
      const f = clamp((ts - banner.time) / 1400);
      if (f >= 1) banner = null;
      else {
        const x = W / 2,
          y = H * 0.24 + 12 * (1 - ease(f * 5)),
          w = Math.min(W * 0.75, 210);
        c.globalAlpha = clamp((1 - f) * 4) * ease(f * 8);
        rect(x - w / 2 - 1, y - 25, w + 2, 50, A, 17);
        rect(x - w / 2, y - 24, w, 48, '#091025ed', 16);
        text(t('win') + '  ' + ((banner.value * ease(f * 3)) / 100).toFixed(2), x, y, 18, A);
        c.globalAlpha = 1;
      }
    }
    dust();
    c.restore();
  }
  function restore(r) {
    banner = null;
    chosen = [];
    if (i === 3) {
      step = r?.open ? r.step : 0;
      road = Math.max(0, step - 1);
      hit = false;
      jump = 0;
      impact = 0;
    }
    if (i === 4) grid = boards(0)[0];
  }
  async function play(r, move) {
    banner = null;
    if (i === 0) {
      const start = rotation,
        prev = selected;
      selected = r.number;
      const offset = ((E.wheel.indexOf(prev) - E.wheel.indexOf(selected)) * TAU) / 37;
      let tick = -1;
      await tween(3780, (u) => {
        rotation = start + TAU * 2 * (1 - (1 - u) ** 2);
        ball = {
          turn: (TAU * 8 + offset) * (1 - u) ** 2.1,
          dist:
            118 +
            59 * ease(u * 11) -
            59 * ease((u - 0.55) * 2.3) +
            7 * Math.sin(u * 83) * (u > 0.53 ? 1 - u : 0),
        };
        if (Math.floor(ball.turn * 3) !== tick) {
          tone(670 - 235 * u, 0.04);
          tick = Math.floor(ball.turn * 3);
        }
      });
      ball = 0;
      rotation %= TAU;
    } else if (i === 1) {
      chosen = [];
      drops = r.paths.map((path) => ({ path, j: -1, k: 0, f: 0 }));
      const rows = r.opt.rows;
      await tween(153 * (rows + 1) + 220 * (drops.length - 1), (u) => {
        drops.forEach((d, k) => {
          const j =
            clamp((u * (153 * (rows + 1) + 220 * (drops.length - 1)) - k * 220) / (153 * (rows + 1))) *
              (rows + 1) -
            1;
          if (Math.floor(j) !== d.j) {
            d.j = Math.floor(j);
            d.k = d.path.slice(0, d.j).reduce((a, b) => a + b, 0);
            tone(260 + d.k * 40, 0.065);
            if (d.j === rows) {
              chosen.push(d.k);
              tone(720, 0.18);
            }
          }
          d.f = j - d.j;
        });
      });
      drops = [];
    } else if (i === 2) {
      finish = 0;
      let previous = 0;
      await tween(1750, (u) => {
        arc = ease(u) * Math.min(1, 0.18 + Math.log2(r.value / 100) * 0.18);
        limbo = Math.round(100 * Math.pow(r.value / 100, ease(u)));
        if (Math.floor(u * 19) > previous) {
          tone(240 + arc * 600, 0.067);
          previous++;
        }
      });
      finish = r.paid ? 1 : -1;
    } else if (i === 3) {
      if (move === 'collect') {
        burst(W * 0.42, H * 0.53, A, 35);
        await tween(550, () => {});
        return;
      }
      if (move === 'play') restore(null);
      const old = step;
      walking = true;
      tone(480);
      await tween(570, (u) => {
        step = old + ease(u);
        road = Math.max(0, step - 1);
        jump = Math.sin(u * Math.PI);
      });
      step = r.step;
      jump = 0;
      walking = false;
      if (!r.offer) {
        hit = true;
        tone(98, 0.42);
        burst(W * 0.3 + Math.min(122, W / 4.5, H * 0.32), H * 0.58, '#ff9c52', 26);
        await tween(700, (u) => (impact = u));
      } else tone(720);
    } else {
      seed = r.seed;
      let total = 0;
      for (const [j, k] of r.spins.entries()) {
        const free = j > 0 || r.opt.buy;
        if ((r.opt.buy && j === 0) || (!r.opt.buy && j === 1)) {
          notice('10 ' + t('free'));
          tone(770, 0.6);
          await tween(1300, (u) => (gifts = u));
          gifts = 0;
        }
        if (free) notice(t('free') + '  ' + (r.spins.length - j) + '   ·   ' + (total / 100).toFixed(2));
        const all = boards(k);
        await tween(495, (u) => (leave = u));
        leave = 0;
        for (const [index, frame] of all.entries()) {
          grid = frame;
          let sounds = 0;
          await tween(index ? 1260 : 2200, (u) => {
            fall = u;
            if (sounds<7 && u > .31 + sounds*.095) {
              tone(210 + sounds * 37, 0.074);
              sounds++;
            }
          });
          if (index === k) break;
          combo = 2 ** index;
          total += r.stake * combo;
          tone(430 + combo * 55, 0.29);
          let burstDone = false;
          await tween(600, (u) => {
            pop = u;
            if (u > 0.57 && !burstDone) {
              burstDone = true;
              const side = Math.min(W - 14, H - 16);
              for (const q of grid.filter((g) => g.win))
                burst(W / 2 + ((q.x - 3) * side) / 7, H / 2 + ((q.y - 3) * side) / 7, '#ffe783', 6);
            }
          });
          pop = 0;
        }
      }
      notice('');
    }
    if (r.paid > (r.cost || r.stake) && r.paid) {
      banner = { time: performance.now(), value: r.paid };
      burst(W * 0.5, H * 0.47, A, 36);
      tone(550, 0.27);
      tone(830, 0.25, 0.11);
    } else if (!r.open && !r.paid) tone(146, 0.25);
  }
  restore(null);
  frameID = requestAnimationFrame(loop);
  return {
    play,
    restore,
    stop() {
      run = false;
      cancelAnimationFrame(frameID);
    },
  };
};
