'use strict';
// Shared rules. All amounts are integer cents. The server supplies crypto.randomInt.
(function () {
  const games = [
    ['volt-riviera', 'Riviera Spin', 'roulette', '#ffc86c'],
    ['volt-nova', 'Nova Drop', 'crash', '#4de8ff'],
    ['volt-limbo-arc', 'Limbo Arc', 'crash', '#ffac59'],
    ['volt-sprint', 'Chick Sprint', 'crash', '#c1f94f'],
    ['volt-jelly', 'Jelly Pulse', 'slots', '#ff94e1'],
  ].map(([slug, name, category, color], i) => ({ slug, name, category, color, i }));
  const defaults = { rtp: 9600, min: 10, max: 5000, cap: 1000000, buy: true, enabled: true };
  function check(ok) {
    if (!ok) throw Object.assign(Error('INVALID'), { codeForUser: 'INVALID', status: 400 });
  }
  const seq = (n) => Array.from({ length: n }, (_, i) => i);
  const red = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
  const wheel = [
    0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9,
    22, 18, 29, 7, 28, 12, 35, 3, 26,
  ];
  function covers(k, n) {
    if (k < 37) return n === k;
    if (n === 0) return false;
    return [
      red.includes(n),
      !red.includes(n),
      n % 2 === 1,
      n % 2 === 0,
      n <= 18,
      n >= 19,
      n <= 12,
      n > 12 && n <= 24,
      n >= 25,
    ][k - 37];
  }
  const size = (k) => (k < 37 ? 1 : k <= 42 ? 18 : 12);
  // Binomial landing probability C(rows,k)/2^rows. Scale gross multipliers to the specified return.
  function bins(rows, risk, rtp) {
    const w = seq(rows + 1).map((k) => {
      const x = (Math.abs(k - rows / 2) * 2) / rows;
      return [0.62 + 3 * x * x, 0.3 + 14 * x ** 4, 0.09 + 65 * x ** 6][risk];
    });
    let comb = 1,
      total = 0;
    w.forEach((v, i) => {
      total += comb * v;
      comb = (comb * (rows - i)) / (i + 1);
    });
    return w.map((v) => (v * 2 ** rows * rtp) / (10000 * total));
  }
  const lanes = 12;
  function ladder(stake, risk, rtp) {
    const chance = [0.88, 0.8, 0.7][risk];
    return seq(lanes).map((i) => Math.ceil((stake * rtp) / 10000 / chance ** (i + 1)));
  }
  // The number of winning cascades is drawn first. A board only represents that award.
  const weights = [300, 100, 40, 8];
  function pulse(draw, rtp, free) {
    // The base ticket pays 90% of the target. The 1% chance of ten full-rate spins adds the other 10%.
    let t = draw(free ? 10000000 : 100000000);
    for (let j = 0; j < weights.length; j++) if ((t -= (free ? 1 : 9) * rtp * weights[j]) < 0) return j + 1;
    return 0;
  }
  function quote(i, cfg, stake, o) {
    check(Number.isSafeInteger(stake) && stake >= cfg.min && stake <= cfg.max && stake % 10 === 0);
    check(o && typeof o === 'object' && !Array.isArray(o));
    let cost = stake,
      top = 0,
      opt;
    const rate = cfg.rtp / 10000;
    const { picks, rows, risk, balls, target, buy } = o;
    switch (i) {
      case 0: {
        check(
          Array.isArray(picks) &&
            picks.length > 0 &&
            picks.length <= 10 &&
            picks.every((k) => Number.isInteger(k) && k >= 0 && k <= 45) &&
            new Set(picks).size === picks.length,
        );
        cost *= picks.length;
        top =
          Math.max(
            ...wheel.map((n) => picks.reduce((v, k) => v + (covers(k, n) ? (37 * rate) / size(k) : 0), 0)),
          ) * stake;
        opt = { picks };
        break;
      }
      case 1:
        check([8, 12, 16].includes(rows) && [0, 1, 2].includes(risk) && [1, 3, 5].includes(balls));
        cost *= balls;
        top = cost * bins(rows, risk, cfg.rtp)[0];
        opt = { rows, risk, balls };
        break;
      case 2:
        check(Number.isInteger(target) && target >= 110 && target <= 10000);
        top = (stake * target) / 100;
        opt = { target };
        break;
      case 3:
        check([0, 1, 2].includes(risk));
        top = ladder(stake, risk, cfg.rtp)[lanes - 1];
        opt = { risk };
        break;
      case 4:
        check(typeof buy === 'boolean' && (!buy || cfg.buy));
        if (buy) cost *= 10;
        top = stake * (buy ? 150 : 165);
        opt = { buy };
        break;
      default:
        check(false);
    }
    check(cost <= cfg.max && Math.ceil(top - 1e-8) <= cfg.cap);
    return { cost, opt };
  }
  function play(draw, i, cfg, stake, options, prev, action = 'play') {
    let r;
    if (prev?.open) {
      check(i === 3 && (action === 'step' || action === 'collect'));
      r = { ...prev, cost: 0 };
      if (action === 'collect') return { ...r, paid: r.offer, open: false, collected: true };
    } else {
      check(action === 'play' && cfg.enabled);
      const { cost, opt } = quote(i, cfg, stake, options);
      r = { stake, opt, cost, paid: 0, open: false, rtp: cfg.rtp };
    }
    const rate = r.rtp / 10000,
      o = r.opt;
    const round = (v) =>
      Math.floor(v) + (draw(100000000) < Math.round((v - Math.floor(v)) * 100000000) ? 1 : 0);
    switch (i) {
      case 0: {
        r.number = draw(37);
        r.paid = round(
          stake * o.picks.reduce((sum, k) => sum + (covers(k, r.number) ? (37 * rate) / size(k) : 0), 0),
        );
        break;
      }
      case 1: {
        const mult = bins(o.rows, o.risk, r.rtp);
        r.paths = seq(o.balls).map(() => seq(o.rows).map(() => draw(2)));
        r.paid = round(stake * r.paths.reduce((v, path) => v + mult[path.reduce((x, y) => x + y, 0)], 0));
        break;
      }
      case 2: {
        // Exact Bernoulli for target. Draw a conditional visual multiplier on the corresponding side.
        const hit = draw(100 * o.target) < r.rtp;
        const p = (100 * rate) / o.target,
          u = (draw(100000000) + 0.5) / 100000000;
        r.value = Math.min(99999, Math.max(100, Math.floor((100 * rate) / (hit ? p * u : p + (1 - p) * u))));
        check(r.value >= o.target === hit);
        if (hit) r.paid = round((stake * o.target) / 100);
        break;
      }
      case 3: {
        const table = ladder(r.stake, o.risk, r.rtp);
        const next = table[r.step || 0];
        // First expected offer is RTP * stake. Later steps preserve the expected value of the current offer.
        const ok = r.step ? draw(next) < r.offer : draw(10000 * next) < r.rtp * r.stake;
        r.step = (r.step || 0) + 1;
        r.offer = ok ? next : 0;
        r.open = ok && r.step < lanes;
        if (!r.open) r.paid = r.offer;
        break;
      }
      case 4: {
        const trigger = o.buy || draw(100) === 0;
        r.spins = o.buy ? [] : [pulse(draw, r.rtp, false)];
        if (trigger) for (let j = 0; j < 10; j++) r.spins.push(pulse(draw, r.rtp, true));
        r.paid = stake * r.spins.reduce((a, k) => a + 2 ** k - 1, 0);
        r.seed = draw(2147483646) + 1;
        break;
      }
    }
    check(Number.isSafeInteger(r.paid) && r.paid >= 0 && (prev?.open || r.paid <= cfg.cap));
    return r;
  }
  const api = { games, defaults, red, wheel, covers, size, bins, ladder, lanes, quote, play, weights };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.VoltRules = api;
})();
