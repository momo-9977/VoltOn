'use strict';
(() => {
  const $ = (id) => document.getElementById(id),
    E = window.VoltRules,
    params = new URLSearchParams(location.search);
  const offline = !!window.ART || location.protocol === 'file:',
    requested = offline ? location.hash.slice(1) : params.get('slug');
  const game = E.games.find((g) => g.slug === requested);
  const real = !offline && !!game && params.get('play') === 'real';
  const image = (k) => window.ART?.[k] || k + '.webp';
  function get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  }
  function put(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {}
  }
  let lang = (offline ? null : params.get('lang')) || get('volton_lang') || get('vo5lang') || 'fr';
  if (!['ar', 'fr', 'en'].includes(lang)) lang = 'en';
  let currency = params.get('currency') || 'USDT';
  const token = () => get('volton_token') || get('token') || '',
    session = real ? token() : '';
  const t = (k) => window.voltText[k]?.[['en', 'fr', 'ar'].indexOf(lang)] || k;
  const money = (x) => (x / 100).toFixed(2);
  const fmt = (x) => Number(x.toFixed(4)) + '×';
  const langUI = () => {
    document.documentElement.lang = lang;
    $('lang').value = lang;
    document
      .querySelectorAll('p,#rules,#hint,#status')
      .forEach((n) => (n.dir = lang === 'ar' ? 'rtl' : 'ltr'));
    for (const id of ['sound', 'fast', 'help', 'reset']) $(id).title = $(id).ariaLabel = t(id);
  };
  window.addEventListener('hashchange', () => location.reload());
  const go = (slug) => {
    if (offline) location.hash = slug;
    else location.assign('?slug=' + slug + '&play=demo&lang=' + lang);
  };
  $('lang').onchange = () => {
    lang = $('lang').value;
    put('vo5lang', lang);
    langUI();
    if (game) localize();
    else $('lobbytext').textContent = t('lobby');
  };
  langUI();
  if (!game) {
    $('lobby').hidden = false;
    $('lobbytext').textContent = t('lobby');
    for (const k of ['help', 'sound', 'fast']) $(k).hidden = true;
    E.games.forEach((g) => {
      const b = document.createElement('button'),
        a = new Image();
      b.style.animationDelay = g.i * 85 + 'ms';
      a.src = image('cover' + g.i);
      a.alt = g.name;
      b.append(a);
      b.onclick = () => go(g.slug);
      $('cards').append(b);
    });
    return;
  }
  const { i, slug, name, color } = game;
  const imgs = {};
  const assets = [
    'cover' + i,
    ...[
      [],
      [],
      ['art2'],
      ['c0', 'c1', 'c2', 'c3'],
      ['art5', ...Array.from({ length: 9 }, (_, n) => 's' + n)],
    ][i],
  ];
  const loading = Promise.all(
    assets.map(async (k) => {
      let im = new Image();
      imgs[k] = im;
      im.src = image(k);
      await im.decode();
    }),
  );
  document.title = name + ' • VoltOn';
  document.documentElement.style.setProperty('--a', color);
  $('name').textContent = $('title').textContent = name;
  $('intro').hidden = false;
  $('portrait').src = image('cover' + i);
  $('back').hidden = real || parent !== window;
  $('back').onclick = () => (offline ? go('') : location.assign('?lang=' + lang));
  $('enter').disabled = true;
  let sound = get('vo5sound') !== 'off',
    fast = get('vo5fast') === 'on',
    audio;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const speed = () => (reduced ? 0.06 : fast ? 0.38 : 1);
  const activate = () => {
    try {
      audio ??= new AudioContext();
      audio.resume();
    } catch {}
  };
  const tone = (hz, span = 0.13, delay = 0) => {
    if (!audio || !sound) return;
    let o = audio.createOscillator(),
      g = audio.createGain(),
      a = audio.currentTime + delay;
    o.type = 'sine';
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, a);
    g.gain.exponentialRampToValueAtTime(0.055, a + 0.009);
    g.gain.exponentialRampToValueAtTime(0.0001, a + span);
    o.connect(g);
    g.connect(audio.destination);
    o.start(a);
    o.stop(a + span + 0.01);
  };
  function toggle() {
    for (const [id, v] of [
      ['sound', sound],
      ['fast', fast],
    ]) {
      $(id).classList.toggle('on', v);
      $(id).ariaPressed = v;
    }
  }
  toggle();
  $('sound').onclick = () => {
    sound = !sound;
    put('vo5sound', sound ? 'on' : 'off');
    activate();
    toggle();
    tone(600);
  };
  $('fast').onclick = () => {
    fast = !fast;
    put('vo5fast', fast ? 'on' : 'off');
    toggle();
  };
  function message(type) {
    if (window.parent !== window && !offline)
      parent.postMessage({ type, balance: data.balance / 100 }, location.origin);
  }
  let data = { cfg: E.defaults, balance: 100000, id: 0, result: null };
  let stake = 100,
    opts = [{ picks: [37] }, { risk: 1, balls: 1, rows: 12 }, { target: 200 }, { risk: 0 }, { buy: false }][
      i
    ];
  let scene,
    busy = false,
    entered = false,
    fatal = false,
    history = [];
  const cfg = () => (data.result?.open ? { ...data.cfg, rtp: data.result.rtp } : data.cfg);
  const cost = () => {
    try {
      return E.quote(i, cfg(), stake, opts).cost;
    } catch {
      return null;
    }
  };
  const notice = (v) => {
    $('notice').textContent = v;
    $('notice').hidden = !v;
  };
  const status = (k, v = '') => {
    $('status').textContent = t(k);
    $('paid').textContent = v;
  };
  const verifySession = () => {
    if (real && (!session || token() !== session || currency !== 'USDT')) throw Error('ACCOUNT');
  };
  async function api(path, body) {
    verifySession();
    const response = await fetch('/api/volt-five/' + slug + '/' + path, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: {
        ...(real ? { Authorization: 'Bearer ' + session } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(14000),
    });
    const v = await response.json();
    if (!response.ok) throw Error(v.error || 'ACCOUNT');
    return v;
  }
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==parent||event.data?.type!=='VOLTON_USDT_REFRESH')return;
    if(!real||!session||token()!==session||!data?.cfg||busy)return;
    const {cents}=event.data;
    if(!Number.isSafeInteger(cents)||cents<0)return;
    data.balance=cents;
    $('balance').textContent=money(cents);
  });
  function apply() {
    const r = data.result;
    if (r?.open) {
      stake = r.stake;
      opts = { ...r.opt };
    } else stake = Math.min(data.cfg.max, Math.max(data.cfg.min, stake));
    $('stake').value = money(stake);
    scene?.restore(r);
    message(real ? 'BALANCE_SYNC' : 'DEMO_BALANCE_UPDATE');
  }
  function error(e) {
    return Object.hasOwn(window.voltText, e.message) ? e.message : 'OFFLINE';
  }
  function fail(k) {
    fatal = true;
    status(k);
    $('hint').textContent = t(k);
    $('enter').disabled = false;
    $('enter').textContent = t('again');
    if (entered) {
      notice(t(k));
      update();
    }
  }
  function random(n) {
    const a = new Uint32Array(1),
      max = Math.floor(4294967296 / n) * n;
    do {
      crypto.getRandomValues(a);
    } while (a[0] >= max);
    return a[0] % n;
  }
  function dialog(heading, description, button, fn) {
    $('caption').textContent = heading;
    $('rules').textContent = description;
    $('ok').textContent = button || 'OK';
    $('ok').onclick = () => {
      $('dialog').close();
      fn?.();
    };
    $('dialog').showModal();
  }
  $('help').onclick = () => {
    const { rtp, max, cap } = cfg();
    let extra = '';
    if (i === 0) extra = ' · ' + [1, 12, 18].map((k) => fmt((37 * rtp) / 10000 / k)).join(' / ');
    if (i === 1) extra = '\n' + E.bins(opts.rows, opts.risk, rtp).map(fmt).join('   ');
    dialog(
      name,
      t('r' + i) +
        extra +
        '\n\n' +
        t('limits') +
        '  ' +
        money(max) +
        '\n' +
        t('cap') +
        '  ' +
        money(cap) +
        '\n\nRTP  ' +
        (rtp / 100).toFixed(2) +
        '%\n' +
        t('rtp'),
    );
  };
  function buildTable() {
    if (i !== 0) return;
    const table = $('table');
    table.hidden = false;
    table.replaceChildren();
    const labels = ['red', 'black', 'odd', 'even', '1–18', '19–36', '1–12', '13–24', '25–36'];
    for (let k = 0; k < 46; k++) {
      const b = document.createElement('button');
      b.textContent = k < 37 ? k : t(labels[k - 37]);
      b.className = !k ? 'green' : k === 37 || E.red.includes(k) ? 'red' : '';
      if (k === 0) b.style.gridArea = '1/1/4/2';
      else if (k < 37) {
        b.style.gridColumn = Math.ceil(k / 3) + 1;
        b.style.gridRow = 3 - ((k - 1) % 3);
      } else if (k <= 42) {
        b.style.gridRow = 5;
        b.style.gridColumn = 2 + (k - 37) * 2 + ' / span 2';
      } else {
        b.style.gridRow = 4;
        b.style.gridColumn = 2 + (k - 43) * 4 + ' / span 4';
      }
      b.onclick = () => {
        if (busy) return;
        let a = opts.picks;
        if (a.includes(k)) a.splice(a.indexOf(k), 1);
        else if (a.length < 10) a.push(k);
        tone(310);
        update();
      };
      table.append(b);
    }
  }
  function update() {
    const r = data.result,
      open = !!r?.open,
      locked = busy || open || fatal;
    $('balance').textContent = money(data.balance);
    $('rtp').textContent = '';
    $('reset').hidden = real;
    $('reset').disabled = locked;
    $('lang').disabled = busy;
    $('back').disabled = busy;
    for (const n of document.querySelectorAll(
      '#options input,#options select,#options button,#bets button,#stake,#table button',
    ))
      n.disabled = locked;
    $('stake').min = data.cfg.min / 100;
    $('stake').max = data.cfg.max / 100;
    $('limit').textContent = money(cfg().min) + ' – ' + Number(money(cfg().max));
    if (i === 0) {
      Array.from($('table').children).forEach((b, k) => {
        b.classList.toggle('pick', opts.picks.includes(k));
        b.ariaPressed = opts.picks.includes(k);
        b.classList.toggle('land', !busy && r?.number === k);
      });
      $('choices').textContent = t('picks') + '  ' + opts.picks.length + ' / 10';
    }
    if (i === 3) {
      const next = E.ladder(stake, opts.risk, cfg().rtp)[open ? r.step : 0];
      $('offer').textContent = t('next') + '  ' + money(next);
      $('odds').textContent =
        t('chance') +
        '  ' +
        Math.min(100, (100 * (open ? r.offer : (stake * cfg().rtp) / 10000)) / next).toFixed(2) +
        '%';
    }
    const free = i === 4 && real && data.free;
    if (free) {
      stake = free.stake;
      $('stake').value = money(stake);
      for (const id of ['stake', 'plus', 'minus', 'buy']) if ($(id)) $(id).disabled = true;
    }
    const price = cost();
    $('collect').hidden = !open || fatal;
    $('collect').disabled = busy;
    $('collect').textContent = t('collect') + ' ' + money(r?.offer || 0);
    $('play').textContent = fatal
      ? t('again')
      : busy
        ? t('wait')
        : open
          ? t('step')
          : t('a' + i) + (price ? '  ·  ' + money(price) : '');
    if (free && !fatal && !busy)
      $('play').textContent =
        (lang === 'ar' ? 'لفات مجانية' : lang === 'fr' ? 'Tours gratuits' : 'Free spins') + ' · ' + free.left;
    $('play').disabled = !fatal && (busy || (!price && !open) || !data.cfg.enabled);
    if (!busy && !fatal) {
      if (open) status('open', money(r.offer));
      else if (!price) status(i === 0 && !opts.picks.length ? 'empty' : 'INVALID');
      else if (r) status(r.paid ? 'win' : 'lost', money(r.paid));
      else status('ready');
    }
  }
  function optionBox() {
    const box = $('options');
    box.replaceChildren();
    function add(tag, label) {
      const el = document.createElement(tag);
      if (label) el.textContent = t(label);
      box.append(el);
      return el;
    }
    function select(k, values, labels = values) {
      const select = document.createElement('select');
      select.id = k;
      values.forEach((v, n) => select.add(new Option(t(labels[n]), v)));
      select.value = opts[k];
      select.onchange = () => {
        opts[k] = Number(select.value);
        update();
      };
      add('label', k).append(select);
    }
    if (i === 0) {
      add('p').id = 'choices';
      add('button', 'clear').onclick = () => {
        opts.picks = [];
        update();
      };
    }
    if (i === 1 || i === 3) select('risk', [0, 1, 2], ['low', 'mid', 'high']);
    if (i === 1) {
      select('rows', [8, 12, 16]);
      select('balls', [1, 3, 5]);
    }
    if (i === 2) {
      const target = document.createElement('input');
      Object.assign(target, {
        type: 'number',
        id: 'target',
        value: money(opts.target),
        min: 1.1,
        max: 100,
        step: 0.01,
        inputMode: 'decimal',
      });
      target.onchange = () => {
        opts.target = Math.min(10000, Math.max(110, Math.round(Number(target.value) * 100) || 200));
        target.value = money(opts.target);
        update();
      };
      add('label', 'target').append(target);
      for (const k of [2, 5, 10])
        add('button', k + '×').onclick = () => {
          target.value = k;
          target.onchange();
        };
    }
    if (i === 3) {
      add('p').id = 'offer';
      add('b').id = 'odds';
    }
    if (i === 4) {
      add('p', 'h4');
      if (cfg().buy) {
        let buy = add('button', 'buy');
        buy.id = 'buy';
        buy.onclick = () => {
          try {
            E.quote(i, cfg(), stake, { buy: true });
          } catch {
            return status('INVALID');
          }
          dialog(t('bonus'), t('confirm') + '  ' + money(stake * 10), t('confirm'), () => play('play', true));
        };
      }
    }
  }
  function localize() {
    if (fatal) return;
    $('hint').textContent = t('h' + i);
    $('enter').textContent = t('enter') + '  ·  ' + t(real ? 'account' : 'demo');
    $('mode').textContent = t(real ? 'account' : 'demo') + (real ? ' · USDT' : '');
    $('betlabel').textContent = t(i === 0 ? 'per' : i === 1 ? 'ball' : 'bet');
    if (!history.length) $('history').textContent = t('history');
    buildTable();
    optionBox();
    update();
  }
  function change(n) {
    stake = Math.min(cfg().max, Math.max(cfg().min, Math.round(n / 10) * 10 || cfg().min));
    $('stake').value = money(stake);
    update();
  }
  $('stake').onchange = () => change(Number($('stake').value) * 100);
  $('minus').onclick = () => change(stake / 2);
  $('plus').onclick = () => change(stake * 2);
  $('reset').onclick = () => {
    if (real || busy || data.result?.open) return;
    data = { ...data, balance: 100000, result: null, id: 0 };
    history = [];
    apply();
    localize();
  };
  function record(r) {
    const label = [
      () => r.number,
      () => fmt(r.paid / (r.cost || r.stake)),
      () => money(r.value) + '×',
      () => fmt(r.paid / r.stake),
      () => fmt(r.paid / (r.cost || r.stake)),
    ][i]();
    history.unshift({ label, won: r.paid >= (r.cost || r.stake) });
    history = history.slice(0, 12);
    $('history').replaceChildren(
      ...history.map((h) => {
        const span = document.createElement('span');
        span.textContent = h.label;
        span.className = h.won ? 'won' : '';
        return span;
      }),
    );
  }
  async function play(move, buy = false) {
    if (fatal) return location.reload();
    if (busy || !entered) return;
    activate();
    if (real && data.free && buy) return;
    const options = i === 4 ? { buy } : opts;
    let price = 0;
    if (move === 'play') {
      try {
        price = E.quote(i, cfg(), stake, options).cost;
      } catch {
        return status('INVALID');
      }
      if (!real && price > data.balance) return status('FUNDS');
    }
    if (real && i === 4 && data.result?.rewardId && !data.free) {
      const question =
        lang === 'ar'
          ? 'انتهت اللفات المجانية. هل تؤكد خصم المبلغ من رصيدك؟'
          : lang === 'fr'
            ? 'Tours gratuits terminés. Débiter votre solde ?'
            : 'Free spins finished. Charge your balance?';
      if (!window.confirm(question + ' ' + money(price) + ' USDT')) return;
    }
    busy = true;
    notice('');
    update();
    status('wait');
    let failure;
    const start = performance.now();
    try {
      let after;
      if (real) {
        const req = {
          rewardId: data.free?.id,
          previous: data.id,
          key: crypto.randomUUID(),
          currency: 'USDT',
          stake,
          options,
          move,
          rtp: cfg().rtp,
        };
        after = await api('spin', req);
      } else {
        const result = E.play(random, i, cfg(), stake, options, data.result, move);
        after = { ...data, id: data.id + 1, result, balance: data.balance - result.cost + result.paid };
      }
      $('balance').textContent = money(
        after.result.rewardId ? after.balance : after.balance - after.result.paid,
      );
      const r = after.result;
      data = after;
      await scene.play(r, move);
      if (real && performance.now() - start < 500)
        await new Promise((done) => setTimeout(done, 500 - (performance.now() - start)));
      if (!r.open) record(r);
      message(real ? 'BALANCE_SYNC' : 'DEMO_BALANCE_UPDATE');
      if (!data.cfg.enabled && !r.open) fail('DISABLED');
    } catch (e) {
      failure = error(e);
      if (real) {
        try {
          data = await api('state');
          apply();
          optionBox();
        } catch (err) {
          fail(error(err));
        }
      }
    } finally {
      busy = false;
      update();
      if (failure && !fatal) status(failure);
    }
  }
  $('play').onclick = () => play(data.result?.open ? 'step' : 'play');
  $('collect').onclick = () => play('collect');
  $('enter').onclick = () => {
    if (fatal) return location.reload();
    activate();
    entered = true;
    $('intro').hidden = true;
    $('room').hidden = false;
    scene = makeScene({
      canvas: $('view'),
      imgs,
      i,
      t,
      opts: () => opts,
      cfg,
      stake: () => stake,
      tone,
      speed,
      notice,
    });
    scene.restore(data.result);
    tone(380);
    tone(568, 0.2, 0.1);
    update();
  };
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== parent || !e.data) return;
    if (['CURRENCY_CHANGE', 'NEXOBET_INIT'].includes(e.data.type) && e.data.currency)
      currency = e.data.currency;
  });
  async function init() {
    localize();
    try {
      const [v] = await Promise.all([offline ? {} : api(real ? 'state' : 'demo'), loading]);
      data = { ...data, ...v };
      apply();
      localize();
      message('GAME_READY');
      $('enter').disabled = false;
    } catch (e) {
      fail(error(e));
    }
  }
  init();
})();
