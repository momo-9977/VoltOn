'use strict';
(() => {
  const $ = (id) => document.getElementById(id),
    params = new URLSearchParams(location.search);
  const real = params.get('play') === 'real',
    token = () => localStorage.getItem('volton_token') || localStorage.getItem('token') || '',
    session = real ? token() : '';
  let currency = params.get('currency') || 'USDT';
  let lang = params.get('lang') || localStorage.getItem('volton_lang') || 'fr';
  const dict = {
    start: ['Play', 'Jouer', 'العب'],
    demo: ['Practice', 'Démo', 'تجريبي'],
    account: ['Account', 'Compte', 'الحساب'],
    intro: [
      'Match 8 or more anywhere on the board',
      'Réunissez 8 symboles identiques ou plus',
      'جمع 8 رموز متشابهة أو أكثر في أي مكان',
    ],
    ready: [
      '8+ matching sweets pay anywhere',
      '8 symboles identiques ou plus, partout sur la grille',
      '8 رموز متطابقة أو أكثر في أي مكان',
    ],
    buy: ['Buy bonus', 'Bonus', 'شراء بونص'],
    multi: ['Multiplier', 'Multiplicateur', 'المضاعف'],
    credit: ['Balance', 'Solde', 'الرصيد'],
    bet: ['Bet', 'Mise', 'الرهان'],
    win: ['Win', 'Gain', 'الربح'],
    info: ['How to play', 'Règles du jeu', 'طريقة اللعب'],
    sound: ['Sound', 'Son', 'الصوت'],
    replay: ['Replay last round', 'Revoir le dernier tour', 'إعادة عرض آخر جولة'],
    spin: ['Spin', 'Lancer', 'تدوير'],
    motion: ['Animate the sweets', 'Animer les bonbons', 'تحريك الحلويات'],
    turbo: ['Turbo', 'Turbo', 'سريع'],
    auto: ['Auto spins', 'Tours auto', 'دورات تلقائية'],
    trigger: [
      '3 gifts unlock 6 free spins at ×2',
      '3 cadeaux donnent 6 tours gratuits à ×2',
      '3 هدايا تمنحك 6 دورات مجانية بمضاعف ×2',
    ],
    free: ['Free spins', 'Tours gratuits', 'دورات مجانية'],
    cancel: ['Stop', 'Arrêter', 'إيقاف'],
    confirm: ['Confirm', 'Confirmer', 'تأكيد'],
    last: ['Last win', 'Dernier gain', 'آخر ربح'],
    cost: ['Total cost', 'Coût total', 'التكلفة الإجمالية'],
    FUNDS: ['Insufficient balance', 'Solde insuffisant', 'الرصيد غير كافٍ'],
    INVALID: ['Check your bet and limits', 'Vérifiez votre mise et les limites', 'راجع مبلغ الرهان والحدود'],
    SLOW: ['Wait a moment', 'Patientez un instant', 'انتظر قليلاً'],
    STALE: [
      'Balance refreshed. Check the last round.',
      'Solde actualisé. Vérifiez le dernier tour.',
      'تم تحديث الرصيد. راجع آخر جولة.',
    ],
    ACCOUNT: ['Sign in and select USDT', 'Connectez-vous et choisissez USDT', 'سجّل الدخول واختر USDT'],
    DISABLED: ['Game unavailable', 'Jeu indisponible', 'اللعبة غير متاحة'],
    OFFLINE: [
      'Reconnect to check the round',
      'Reconnectez-vous pour vérifier le tour',
      'أعد الاتصال للتحقق من الجولة',
    ],
    retry: ['Reload', 'Actualiser', 'تحديث'],
    limit: ['Round win limit', 'Gain maximal par partie', 'الحد الأقصى للربح في الجولة'],
    match: ['Count', 'Nombre', 'العدد'],
    pay: ['Payout', 'Gain', 'الجائزة'],
    rule: [
      'All seven sweets pay equally. Winning sweets disappear and new ones drop in. A lightning token multiplies the total of that spin.',
      'Les sept friandises paient pareil. Les symboles gagnants disparaissent et sont remplacés. Un éclair multiplie le gain du tour.',
      'الحلويات السبع لها نفس الجوائز. تختفي الرموز الرابحة وتهبط رموز جديدة. يضاعف البرق مجموع ربح الدورة.',
    ],
    rule2: [
      'Free spins cannot retrigger. The full round settles at once. Replay is free. Theoretical RTP before the win limit',
      'Les tours gratuits ne se redéclenchent pas. La partie est réglée en une fois. La rediffusion est gratuite. TRJ théorique avant plafonnement',
      'الدورات المجانية لا تمنح دورات إضافية. تُحتسب الجولة دفعة واحدة. إعادة العرض مجانية. العائد النظري قبل سقف الأرباح',
    ],
    again: ['Replay', 'Revoir', 'إعادة العرض'],
    running: ['Spinning…', 'En cours…', 'جاري الدوران…'],
    done: ['Round total', 'Gain total', 'مجموع الجولة'],
    empty: ['No win', 'Aucun gain', 'بدون ربح'],
    reset: ['Reset demo', 'Réinitialiser la démo', 'إعادة ضبط التجربة'],
    close: ['Close', 'Fermer', 'إغلاق'],
  };
  const t = (k) => dict[k]?.[lang === 'fr' ? 1 : lang === 'ar' ? 2 : 0] || dict.OFFLINE[0];
  const money = (v) => (v / 100).toFixed(2);
  const tell = (s) => {
    $('message').textContent = s;
  };
  const mode = () => t(real ? 'account' : 'demo') + (real ? ' · USDT' : '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let fast = false,
    audioOn = localStorage.getItem('sv-sound') !== '0',
    ac;
  let data = null,
    stake = 100,
    busy = false,
    running = false,
    remaining = 0,
    failed = false,
    entered = false;
  function tone(note, duration = 0.12, delay = 0) {
    if (!audioOn || !ac) return;
    const o = ac.createOscillator(),
      g = ac.createGain(),
      a = ac.currentTime + delay;
    o.type = 'sine';
    o.frequency.value = note;
    g.gain.setValueAtTime(0.0001, a);
    g.gain.exponentialRampToValueAtTime(0.072, a + 0.009);
    g.gain.exponentialRampToValueAtTime(0.0001, a + duration);
    o.connect(g).connect(ac.destination);
    o.start(a);
    o.stop(a + duration + 0.02);
  }
  function chime(notes) {
    notes.forEach((n, i) => tone(n, 0.28, i * 0.067));
  }
  function audio() {
    try {
      ac ??= new AudioContext();
      ac.resume();
    } catch {}
  }
  function message(type) {
    if (parent !== window) parent.postMessage({ type, balance: data?.balance / 100 }, location.origin);
  }
  function localize() {
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll('[data-i]')) el.textContent = t(el.dataset.i);
    for (const id of ['spin', 'info', 'sound', 'turbo', 'replay', 'close'])
      $(id).title = $(id).ariaLabel = t(id);
    $('introText').textContent = t('intro');
    $('introMode').textContent = $('mode').textContent = mode();
    if (data && !busy) {
      tell(t('ready'));
      refresh();
    }
  }
  function refresh() {
    if (!data) return;
    const { balance, cfg } = data;
    const free = real && data.free;
    if (free) stake = free.stake;
    const freeText = lang === 'ar' ? 'لفات مجانية' : lang === 'fr' ? 'Tours gratuits' : 'Free spins';
    $('introMode').textContent = $('mode').textContent = free ? freeText + ' · ' + free.left : mode();
    $('balance').textContent = money(balance);
    $('stake').textContent = money(stake);
    $('win').textContent = money(data.result?.paid || 0);
    $('price').textContent = money(SweetVolt.cost(stake, true));
    $('buy').hidden = !cfg.buy || !!free;
    for (const id of ['buy', 'spin', 'auto', 'bet', 'minus', 'plus', 'replay'])
      $(id).disabled = busy || running || failed;
    $('minus').disabled ||= stake <= cfg.min;
    $('plus').disabled ||= stake >= cfg.max;
    $('replay').disabled ||= !data.result;
    $('spin').classList.toggle('running', busy);
    $('auto').classList.toggle('active', running);
    $('auto').textContent = running ? t('cancel') + ' ' + remaining : 'AUTO';
    if (running) $('auto').disabled = !remaining;
    if (free) {
      for (const id of ['buy', 'auto', 'bet', 'minus', 'plus']) $(id).disabled = true;
      $('auto').textContent = 'FREE × ' + free.left;
    }
    $('turbo').classList.toggle('active', fast);
    $('turbo').setAttribute('aria-pressed', String(fast));
    $('sound').classList.toggle('off', !audioOn);
  }
  function random(n) {
    const buf = new Uint32Array(1);
    do {
      crypto.getRandomValues(buf);
    } while (buf[0] >= 4294967296 - (4294967296 % n));
    return buf[0] % n;
  }
  async function api(path, payload) {
    if (real && (!session || session !== token())) throw Error('ACCOUNT');
    const abort = new AbortController(),
      timer = setTimeout(() => abort.abort(), 12000);
    try {
      const response = await fetch('/api/sweet-volt/' + path, {
        cache: 'no-store',
        signal: abort.signal,
        method: payload ? 'POST' : 'GET',
        headers: {
          ...(real ? { Authorization: 'Bearer ' + session } : {}),
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
        },
        body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok)
        throw Error(dict[body.error] ? body.error : response.status === 401 ? 'ACCOUNT' : 'OFFLINE');
      return body;
    } finally {
      clearTimeout(timer);
    }
  }
  async function load() {
    data = real ? await api('state') : { ...(await api('demo')), balance: 100000, id: 0, result: null };
    if (data.result) stake = data.result.stake;
    stake = Math.max(data.cfg.min, Math.min(data.cfg.max, stake));
    message(real ? 'BALANCE_SYNC' : 'DEMO_BALANCE_UPDATE');
  }
  function show(title, ...nodes) {
    $('title').textContent = title;
    $('body').dir = lang === 'ar' ? 'rtl' : 'ltr';
    $('body').replaceChildren(...nodes);
    $('popup').showModal();
  }
  function elem(type, text, cls = '') {
    const el = document.createElement(type);
    el.className = cls;
    el.textContent = text;
    return el;
  }
  const para = (s) => elem('p', s);
  function button(label, fn, cls = 'go') {
    const el = elem('button', label, cls);
    el.onclick = () => {
      $('popup').close();
      fn();
    };
    return el;
  }
  $('close').onclick = () => $('popup').close();
  $('info').onclick = () => {
    const table = elem('table', '');
    for (const row of [
      [t('match'), ...Object.keys(SweetVolt.pays)],
      [t('pay'), ...Object.values(SweetVolt.pays).map((n) => n + '×')],
    ]) {
      const tr = table.insertRow();
      for (const s of row) tr.insertCell().textContent = s;
    }
    show(
      t('info'),
      para(t('ready')),
      table,
      para(t('rule')),
      para(t('trigger')),
      para(t('rule2') + ' ' + data.cfg.rtp / 100 + '%'),
      para(t('limit') + ' · ' + money(data.cfg.cap)),
    );
  };
  function steps() {
    return [...new Set([data.cfg.min, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, data.cfg.max])]
      .filter((n) => n >= data.cfg.min && n <= data.cfg.max)
      .sort((a, b) => a - b);
  }
  function setBet(n) {
    if (busy || running) return;
    if (!Number.isInteger(n) || n % 10 || n < data.cfg.min || n > data.cfg.max) {
      tell(t('INVALID'));
      return;
    }
    stake = n;
    tone(670);
    refresh();
    tell(t('ready'));
  }
  $('plus').onclick = () => setBet(steps().find((n) => n > stake));
  $('minus').onclick = () =>
    setBet(
      steps()
        .reverse()
        .find((n) => n < stake),
    );
  $('bet').onclick = () => {
    const choices = elem('div', '', 'choices');
    for (const n of steps()) choices.append(button(money(n), () => setBet(n), ''));
    const input = elem('input', '');
    input.type = 'number';
    input.step = '0.10';
    input.min = money(data.cfg.min);
    input.max = money(data.cfg.max);
    input.value = money(stake);
    input.ariaLabel = t('bet');
    show(
      t('bet'),
      choices,
      input,
      button(t('confirm'), () => setBet(Math.round(Number(input.value) * 100))),
    );
  };
  $('sound').onclick = () => {
    audioOn = !audioOn;
    localStorage.setItem('sv-sound', audioOn ? '1' : '0');
    audio();
    chime([520, 780]);
    refresh();
  };
  $('turbo').onclick = () => {
    fast = !fast;
    tone(760);
    refresh();
  };
  $('buy').onclick = () => {
    const cost = SweetVolt.cost(stake, true);
    if (cost > data.cfg.max)
      return show(
        t('buy'),
        para(t('INVALID')),
        para(t('bet') + ' ≤ ' + money(Math.floor(data.cfg.max / 96) * 10)),
      );
    show(
      t('buy'),
      para(mode()),
      para(t('trigger')),
      para(t('cost') + ' · ' + money(cost)),
      button(t('confirm'), () => run(true)),
    );
  };
  $('auto').onclick = () => {
    if (running) {
      remaining = 0;
      refresh();
      return;
    }
    const choices = elem('div', '', 'choices');
    for (const n of [5, 10, 20])
      choices.append(button(n + ' × ' + money(stake) + ' = ' + money(stake * n), () => run(false, n), ''));
    show(t('auto'), para(mode() + ' · ' + t('cost')), choices);
  };
  // Use one visual clock for all columns. Limit the step after a slow paint or
  // tab switch so a single delayed frame can't skip the whole drop.
  function timeline(ms, paint) {
    return new Promise((resolve) => {
      let time = 0,
        last;
      function frame(now) {
        if (last !== undefined) time += Math.min(50, now - last);
        last = now;
        paint(Math.min(1, time / ms));
        if (time < ms) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }
  const sprites = [];
  function candy(s, bolt) {
    const el = elem('div', '', 'tile');
    const img = sprites[s].cloneNode();
    img.alt = '';
    img.draggable = false;
    el.append(img);
    if (s === 7) el.append(elem('i', '×' + bolt));
    return el;
  }
  function pose(el, dy, angle = 0, squash = 0) {
    el.style.transform =
      'translate3d(0,' +
      (dy * 100).toFixed(3) +
      '%,0) rotate(' +
      angle.toFixed(2) +
      'deg) scale(' +
      (1 + squash) +
      ',' +
      (1 - squash) +
      ')';
  }
  async function draw(board, bolt = 1, prior = null) {
    const grid = $('grid'),
      old = Array.from(grid.children);
    const clearing = old.length > 0 && !prior;
    const next = [],
      tracks = [],
      notes = new Map();
    let end = 0;
    const speed = fast ? 0.32 : 1;
    const settle = 166;
    function track(el, col, row, start, flight, dy, out = false) {
      const impact = start + flight;
      const stop = impact + (out ? 0 : settle);
      end = Math.max(stop, end);
      const twist = ((col + row) % 2 ? 1 : -1) * (3 + ((col * 5 + row) % 4));
      tracks.push({ el, start, flight, impact, stop, dy, out, twist });
      if (!out) {
        pose(el, -dy);
        notes.set(col, Math.min(notes.get(col) ?? Infinity, impact));
      }
      el.style.willChange = 'transform';
    }
    for (let col = 0; col < 6; col++) {
      const kept = [];
      for (let row = 0; row < 5; row++) {
        const k = col * 5 + row;
        if (prior && prior.board[k] !== prior.win) kept.push({ el: old[k], row });
        if (clearing && !reduce) {
          // The bottom candy leaves first. Higher rows travel farther.
          const d = 5.12 - row;
          track(old[k], col, row, col * 63 + (4 - row) * 46, 176 * Math.sqrt(d), d, true);
        }
      }
      const gaps = 5 - kept.length;
      for (let row = 0; row < 5; row++) {
        const i = col * 5 + row,
          existing = kept[row - gaps];
        const el = existing?.el || candy(board[i], bolt);
        el.style.top = row * 20 + '%';
        el.style.left = (col * 100) / 6 + '%';
        next.push(el);
        if (reduce) continue;
        if (prior) {
          // Survivors keep their DOM nodes and start exactly at the old row.
          // Fresh sweets queue just above the rim, one for each hole.
          const d = existing ? row - existing.row : gaps + 0.08 + (gaps - 1 - row) * 0.12;
          if (d > 0) track(el, col, row, col * 34 + (existing ? 0 : 45), 194 * Math.sqrt(d), d);
        } else {
          const d = row + 1.08;
          const start = (clearing ? 650 : 15) + col * 64 + (4 - row) * 119;
          track(el, col, row, start, 100 * d + 42, d);
        }
      }
    }
    if (reduce) {
      grid.replaceChildren(...next);
      await sleep(fast ? 130 : 350);
      return;
    }
    if (clearing) grid.append(...next);
    else grid.replaceChildren(...next);
    await timeline(end * speed, (progress) => {
      const time = progress * end;
      for (const [col, at] of notes)
        if (time >= at) {
          tone([392, 440, 494, 523, 587, 659][col], 0.085);
          notes.delete(col);
        }
      for (const item of tracks) {
        const { el, start, flight, impact, stop, dy, out, twist } = item;
        if (item.done || time < start) continue;
        if (time >= stop) {
          if (out) el.remove();
          else {
            el.style.transform = '';
            el.style.willChange = '';
          }
          item.done = true;
        } else if (time < impact) {
          const u = (time - start) / flight;
          const p = out || prior ? u * (0.22 + 0.78 * u) : u * (0.81 + 0.19 * u);
          pose(el, dy * (out ? p : p - 1), twist * Math.sin(Math.PI * u), -0.036 * Math.sin(Math.PI * u));
        } else {
          // Elastic compression, short rebound, then an exact zero offset.
          const u = (time - impact) / settle;
          const bounce = Math.sin(Math.PI * u);
          pose(
            el,
            0.035 * Math.sin(3 * Math.PI * u) * (1 - u) - 0.09 * bounce * bounce,
            0,
            0.112 * Math.sin(2 * Math.PI * u) * (1 - u),
          );
        }
      }
    });
  }
  async function burst(hits) {
    if (reduce) {
      for (const el of hits) el.style.opacity = '0';
      await sleep(125);
      return;
    }
    const sprays = hits.map((el) => {
      const splash = elem('div', '', 'splash');
      splash.style.left = el.style.left;
      splash.style.top = el.style.top;
      for (let n = 0; n < 7; n++) {
        const dot = elem('b', '');
        const a = (n * 360) / 7;
        dot.style.setProperty('--angle', a + 'deg');
        splash.append(dot);
      }
      $('effects').append(splash);
      return splash;
    });
    await timeline(fast ? 155 : 455, (u) => {
      const pop = Math.min(1, u * 3.4);
      for (const el of hits) {
        el.style.transform = 'scale(' + (1 - pop * pop) + ')';
        el.style.opacity = String(1 - pop ** 4);
      }
      for (const splash of sprays) {
        splash.style.transform = 'scale(' + (0.2 + 1.07 * (1 - (1 - u) ** 3)) + ') rotate(' + u * 29 + 'deg)';
        splash.style.opacity = String(Math.min(1, (1 - u) * 1.6));
      }
    });
    for (const splash of sprays) splash.remove();
    await sleep(fast ? 32 : 125);
  }
  function confetti() {
    if (reduce) return;
    for (let i = 0; i < 48; i++) {
      const el = elem('i', '');
      el.style.background = ['#ffe24b', '#ff5187', '#3bf3ed', 'white'][i % 4];
      el.style.left = random(100) + '%';
      el.style.top = '12%';
      $('effects').append(el);
      el.animate(
        [
          { transform: 'translate(0,0)' },
          { transform: 'translate(' + (random(240) - 120) + 'px,55vh) rotate(470deg)', opacity: 0 },
        ],
        { duration: 680 + random(520), easing: 'ease-in', fill: 'both' },
      ).onfinish = () => el.remove();
    }
  }
  async function present(result, replay) {
    let total = 0;
    for (const [i, s] of result.spins.entries()) {
      document.body.classList.toggle('bonus', i > 0);
      const prefix = (replay ? '↻ ' : '') + (i ? t('free') + ' ' + i + '/6 · ' : '');
      $('mult').textContent = '×' + s.bolt * (i ? 2 : 1);
      tell(prefix + t('running'));
      let prev = null;
      for (const f of s.frames) {
        await draw(f.board, s.bolt, prev);
        if (f.win !== -1 || s.trigger) {
          const symbol = s.trigger ? 8 : f.win;
          const hits = [...$('grid').children].filter((el, k) => f.board[k] === symbol);
          for (const el of hits) {
            el.classList.add('hit');
            if (!reduce)
              el.animate(
                [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
                { duration: fast ? 175 : 350 },
              );
          }
          tell(
            prefix +
              (s.trigger
                ? t('trigger')
                : f.size +
                  ' ×  ' +
                  ['🍓', '🍬', '⭐', '🟢', '🍩', '💜', '🍦'][symbol] +
                  '   ·   ' +
                  SweetVolt.pays[f.size] +
                  '× ' +
                  t('bet')),
          );
          chime(s.trigger ? [522, 659, 784, 988, 1046] : [659, 784, 988]);
          if (s.trigger) confetti();
          await sleep(s.trigger ? (fast ? 650 : 1700) : fast ? 170 : 520);
          if (!s.trigger) await burst(hits);
        }
        prev = f;
      }
      total += s.paid;
      $('win').textContent = money(total);
      if (s.paid) {
        $('prize').hidden = false;
        $('prize').textContent = '+' + money(s.paid);
        tell(prefix + t('win') + ' · ' + money(s.paid));
        if (s.paid >= 5 * result.stake) confetti();
        chime([523, 659, 784, 1046]);
        await sleep(fast ? 330 : 950);
        $('prize').hidden = true;
      } else if (!s.trigger) {
        tell(prefix + t('empty'));
        await sleep(fast ? 60 : 220);
      }
    }
    tell((replay ? t('again') + ' · ' : '') + (total ? t('done') + '  ' + money(total) : t('empty')));
    if (result.spins.length > 1 && total) {
      confetti();
      chime([392, 523, 659, 784, 1046]);
      await sleep(fast ? 650 : 1500);
    }
  }
  async function run(buy = false, count = 1, replay = false) {
    if (busy || running || failed || !entered) return;
    if (real && data.free && (buy || count > 1)) return;
    if (!replay && real && data.result?.rewardId && !data.free) {
      const total = money(count * SweetVolt.cost(stake, buy));
      const question =
        lang === 'ar'
          ? 'انتهت اللفات المجانية. هل تؤكد خصم المبلغ من رصيدك؟'
          : lang === 'fr'
            ? 'Tours gratuits terminés. Débiter votre solde ?'
            : 'Free spins finished. Charge your balance?';
      if (!window.confirm(question + ' ' + total + ' USDT')) return;
    }
    running = count > 1;
    remaining = count;
    busy = true;
    audio();
    try {
      while (remaining > 0) {
        remaining--;
        refresh();
        const cost = SweetVolt.cost(stake, buy);
        if (!replay) {
          if (real && currency !== 'USDT') throw Error('ACCOUNT');
          if (document.hidden) break;
          if (!real && cost > data.balance) throw Error('FUNDS');
          tone(320);
          tell(t('running'));
          if (real) {
            const req = {
              rewardId: data.free?.id,
              previous: data.id,
              key: crypto.randomUUID(),
              stake,
              buy,
              currency: 'USDT',
            };
            data = await api('spin', req);
            if (data.free || data.result.rewardId) remaining = 0;
          } else {
            const result = SweetVolt.play(random, data.cfg, stake, buy);
            data = { ...data, id: data.id + 1, result, balance: data.balance + result.paid - cost };
          }
          message(real ? 'BALANCE_SYNC' : 'DEMO_BALANCE_UPDATE');
          $('balance').textContent = money(
            data.result.rewardId ? data.balance : data.balance - data.result.paid,
          );
        }
        $('win').textContent = '0.00';
        if (replay) $('stake').textContent = money(data.result.stake);
        await present(data.result, replay);
        refresh();
        if (remaining) await sleep(fast ? 350 : 740);
      }
    } catch (err) {
      const k = Object.hasOwn(dict, err.message) ? err.message : 'OFFLINE';
      tell(t(k));
      if (real) {
        try {
          await load();
          if (k === 'OFFLINE') tell(t('STALE'));
        } catch {
          failed = true;
          show(
            t('OFFLINE'),
            button(t('retry'), () => location.reload()),
          );
        }
      } else if (k === 'FUNDS')
        show(
          t(k),
          button(t('reset'), () => location.reload()),
        );
    } finally {
      document.body.classList.remove('bonus');
      running = false;
      busy = false;
      remaining = 0;
      refresh();
    }
  }
  $('spin').onclick = () => run();
  $('replay').onclick = () => run(false, 1, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) remaining = 0;
  });
  window.addEventListener('keydown', (e) => {
    if (
      e.code === 'Space' &&
      !e.repeat &&
      entered &&
      !$('popup').open &&
      document.activeElement === document.body
    ) {
      e.preventDefault();
      run();
    }
  });
  window.addEventListener('message', (e) => {
    if (e.source !== parent || e.origin !== location.origin || !e.data) return;
    if (['NEXOBET_INIT', 'CURRENCY_CHANGE'].includes(e.data.type) && e.data.currency) {
      currency = e.data.currency;
      if (real && currency !== 'USDT') {
        remaining = 0;
        tell(t('ACCOUNT'));
      }
    }
    if (['fr', 'ar', 'en'].includes(e.data.lang) && e.data.lang !== lang) {
      lang = e.data.lang;
      localize();
    }
  });
  window.addEventListener('storage', () => {
    if (real && session !== token()) location.reload();
  });
  async function init() {
    localize();
    try {
      await Promise.all([
        load(),
        ...Array.from({ length: 9 }, (_, n) => {
          const img = new Image();
          img.src = n + '.webp';
          sprites[n] = img;
          return img.decode();
        }),
      ]);
      $('motionChoice').hidden = !reduce;
      $('motion').checked = !reduce;
      refresh();
      tell(data.result ? t('last') + ' · ' + money(data.result.paid) : t('ready'));
      $('enter').textContent = t('start');
      $('enter').onclick = async () => {
        if (entered) return;
        reduce = !$('motion').checked;
        busy = true;
        refresh();
        audio();
        chime([523, 659, 784, 1046]);
        entered = true;
        $('intro').hidden = true;
        message('GAME_READY');
        try {
          await draw([
            0, 1, 2, 3, 5, 4, 3, 6, 8, 2, 5, 2, 0, 1, 4, 1, 6, 4, 5, 0, 2, 8, 3, 0, 6, 4, 5, 1, 2, 3,
          ]);
        } finally {
          busy = false;
          refresh();
        }
      };
    } catch (e) {
      $('introText').textContent = t(e.message in dict ? e.message : 'OFFLINE');
      $('enter').textContent = t('retry');
      $('enter').onclick = () => location.reload();
    }
    $('enter').disabled = false;
  }
  init();
})();
