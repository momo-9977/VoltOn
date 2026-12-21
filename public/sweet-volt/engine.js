'use strict';
// The server and the isolated practice game use the same outcome table.
(function () {
  const pays = { 8: 0.5, 9: 1, 10: 2, 11: 4, 12: 5 };
  const tickets = 30000000;
  // Entries are weight (per 1000 at 100% RTP), tumble sizes, bolt multiplier.
  // Weighted sum = .8. Trigger probability 1/48 gives .8*(1+6*2/48)=1.
  const outcomes = [
    [160, [8], 1],
    [50, [9], 1],
    [50, [8, 8], 1],
    [30, [10], 1],
    [30, [9, 9], 1],
    [40, [9, 10], 1],
    [10, [12], 1],
    [10, [9, 11], 1],
    [10, [12], 2],
    [4, [9, 11, 12], 2],
    [2, [9, 11, 12], 5],
  ];
  function profile(random, rtp, free, buy) {
    if (buy) return { trigger: true };
    let n = random(tickets);
    if (!free && (n -= tickets / 48) < 0) return { trigger: true };
    for (const [weight, sizes, bolt] of outcomes) {
      n -= weight * 3 * rtp;
      if (n < 0) return { sizes, bolt };
    }
    return {};
  }
  // Each five-element column runs from top to bottom. Only empty positions are dealt.
  function deal(random, { trigger = false, sizes = [], bolt = 1 }, free) {
    const pick = (a) => a[random(a.length)];
    const regular = [0, 1, 2, 3, 4, 5, 6];
    let columns = Array.from({ length: 6 }, () => []),
      frames = [],
      multiple = 0;
    for (let i = 0; i <= sizes.length; i++) {
      const counts = Array(9).fill(0);
      for (const s of columns.flat()) counts[s]++;
      const added = [],
        spaces = 30 - columns.flat().length;
      const add = (s) => {
        counts[s]++;
        added.push(s);
      };
      const size = sizes[i] || 0;
      let win = -1;
      if (size) {
        const possible = regular.filter((s) => size - counts[s] <= spaces);
        win = pick(possible);
        while (counts[win] < size) add(win);
        multiple += pays[size];
      }
      if (i === 0) {
        if (bolt > 1) add(7);
        const gifts = trigger ? 3 : free ? 0 : random(3);
        for (let k = 0; k < gifts; k++) add(8);
      }
      while (added.length < spaces) add(pick(regular.filter((s) => s !== win && counts[s] < 7)));
      for (let k = added.length - 1; k > 0; k--) {
        const j = random(k + 1);
        [added[k], added[j]] = [added[j], added[k]];
      }
      columns = columns.map((c) => added.splice(0, 5 - c.length).concat(c));
      frames.push({ board: columns.flat(), win, size });
      if (size) columns = columns.map((c) => c.filter((s) => s !== win));
    }
    return { frames, bolt, trigger, multiple: multiple * bolt * (free ? 2 : 1) };
  }
  function play(random, cfg, stake, buy) {
    const spins = [];
    let paid = 0;
    for (let i = 0; i === 0 || (spins[0].trigger && i <= 6); i++) {
      const spin = deal(random, profile(random, cfg.rtp, i > 0, buy && i === 0), i > 0);
      spin.paid = Math.min(cfg.cap - paid, spin.multiple * stake);
      paid += spin.paid;
      spins.push(spin);
    }
    return { spins, paid, stake, cost: cost(stake, buy), buy, cap: cfg.cap };
  }
  function cost(stake, buy) {
    return buy ? (stake * 96) / 10 : stake;
  }
  const api = Object.freeze({ play, pays, cost });
  if (typeof module !== 'undefined') module.exports = api;
  else window.SweetVolt = api;
})();
