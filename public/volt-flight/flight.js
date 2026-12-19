'use strict';
(() => {
  const $ = (s) => document.querySelector(s),
    $$ = (s) => [...document.querySelectorAll(s)];
  const query = new URLSearchParams(location.search);
  const account = query.get('play') === 'real',
    demo = !account;
  let lang = query.get('lang') || localStorage.getItem('volton_lang') || 'fr';
  const strings = {
    live: ['Mises en direct', 'Live bets', 'الرهانات المباشرة'],
    mine: ['Mes mises', 'My bets', 'رهاناتي'],
    account: ['Compte', 'Account', 'رصيد الحساب'],
    demo: ['Démo', 'Demo', 'تجريبي'],
    sim: ['Simulation', 'Simulation', 'محاكاة'],
    real: ['réelles', 'account', 'فعلية'],
    virtual: ['simulées', 'simulated', 'محاكاة'],
    who: ['Joueur', 'Player', 'اللاعب'],
    stake: ['Mise', 'Stake', 'الرهان'],
    out: ['Sortie', 'Exit', 'الخروج'],
    return: ['Gain', 'Payout', 'العائد'],
    wait: ['Décollage dans', 'Takeoff in', 'الإقلاع بعد'],
    fly: ['En vol', 'In flight', 'في الجو'],
    end: ['Fin du vol', 'Flight ended', 'انتهت الرحلة'],
    ready: ['Miser', 'Bet', 'راهن'],
    cancel: ['Annuler', 'Cancel', 'إلغاء'],
    cashout: ['Cash Out', 'Cash Out', 'سحب الربح'],
    won: ['Encaissé', 'Collected', 'تم السحب'],
    lost: ['Perdu', 'Lost', 'خسارة'],
    refund: ['Remboursé', 'Refunded', 'تم الإرجاع'],
    closed: ['Vol suivant', 'Next flight', 'الرحلة المقبلة'],
    sync: ['Connexion…', 'Connecting…', 'جاري الاتصال…'],
    rules: ['Comment jouer', 'How to play', 'طريقة اللعب'],
    sound: ['Son', 'Sound', 'الصوت'],
    history: ['Derniers vols', 'Flight history', 'الرحلات السابقة'],
    ghost: ['Masqué', 'Hidden', 'مخفي'],
    round: ['Vol', 'Flight', 'الرحلة'],
    empty: ['Aucune mise', 'No bets yet', 'لا توجد رهانات بعد'],
    self: ['Vous', 'You', 'أنت'],
    never: ['Aucun vol terminé', 'No completed flights', 'لا توجد رحلات مكتملة'],
    off: ['Hors connexion', 'Offline', 'انقطع الاتصال'],
    void: ['Vol annulé', 'Flight cancelled', 'أُلغيت الرحلة'],
    FUNDS: ['Solde USDT insuffisant', 'Insufficient USDT', 'رصيد USDT غير كافٍ'],
    INVALID: ['Vérifiez la mise et la cible.', 'Check stake and target.', 'تأكد من المبلغ والمضاعف'],
    ACCOUNT: ['Connexion requise', 'Sign in to use your wallet', 'سجّل الدخول لاستعمال رصيدك'],
    DISABLED: ['Jeu désactivé', 'Game disabled', 'اللعبة متوقفة'],
    LATE: ['Délai dépassé', 'Window closed', 'انتهت المهلة'],
    DONE: ['Mise déjà traitée', 'Bet already handled', 'تمت معالجة الرهان'],
    SLOW: ['Patientez quelques secondes', 'Please wait a few seconds', 'انتظر بضع ثوانٍ'],
    UNAVAILABLE: ['Synchronisation en cours…', 'Synchronizing…', 'جاري التحديث…'],
    unknown: [
      'Réponse interrompue. Vérifiez vos mises.',
      'No confirmation. Check your bets.',
      'لم يصل التأكيد، راجع رهاناتك',
    ],
    r1: [
      'Choisissez une mise par piste avant le décollage. Une annulation rend la mise et ferme cette piste pour le vol.',
      'Place one bet per lane before takeoff. Cancelling refunds the stake and closes that lane for the flight.',
      'يمكنك وضع رهان في كل خانة قبل الإقلاع. الإلغاء يرجع المبلغ ويغلق الخانة لهذه الرحلة.',
    ],
    r2: [
      'Encaissez avant la fin du vol. Le serveur fixe le multiplicateur à réception. Une cible Auto doit être strictement inférieure au résultat. Sans sortie, la mise est perdue.',
      'Cash out before the flight ends. The server determines the multiplier when processing the request. Auto targets must be strictly below the final result. Otherwise an uncollected stake is lost.',
      'اسحب قبل نهاية الرحلة. يعتمد المضاعف على لحظة معالجة الخادم للطلب. يجب أن يكون هدف السحب التلقائي أقل من نتيجة الرحلة. تخسر مبلغ الرهان إذا لم تسحب في الوقت المناسب.',
    ],
    r3: [
      'Gain = mise × multiplicateur, arrondi au centime inférieur, plafonné à',
      'Payout = stake × multiplier, rounded down to cents, capped at',
      'العائد = الرهان × المضاعف مع التقريب للأسفل لأقرب جزء من مئة، والحد الأقصى',
    ],
    r4: [
      'Les entrées SIM sont fictives. Seules les mises du mode Compte modifient votre solde USDT. La démo est locale et indépendante.',
      'SIM entries are simulated. Only Account bets affect your USDT wallet. Demo credits are local and separate.',
      'الأسماء بعلامة SIM محاكاة. رهانات وضع الحساب تؤثر على رصيد USDT. رصيد الوضع التجريبي محلي ومنفصل.',
    ],
    r5: [
      'Un vol interrompu par une longue panne du serveur peut être annulé. Les mises encore ouvertes sont alors remboursées.',
      'A prolonged server interruption can void a flight. Unsettled stakes are then refunded.',
      'قد تُلغى الرحلة بعد انقطاع طويل للخادم، وتُرد الرهانات المفتوحة.',
    ],
    r6: [
      'Les mises du compte restent actives après fermeture. Seule une cible Auto peut encaisser en votre absence.',
      'Account bets stay active if you leave. Only automatic cash out can collect while you are away.',
      'رهانات الحساب تبقى فعالة حتى لو أغلقت الصفحة، ولا يمكن السحب في غيابك إلا بهدف تلقائي.',
    ],
    reset: ['Réinitialiser la démo', 'Reset demo', 'إعادة ضبط التجربة'],
  };
  const t = (k) => strings[k]?.[lang === 'ar' ? 2 : lang === 'en' ? 1 : 0] || k;
  const fmt = (c) => (c / 100).toFixed(2),
    mult = (x) => fmt(x) + '×';
  const read = (v) =>
    /^\d{1,6}([.,]\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v.trim().replace(',', '.')) * 100) : NaN;
  const tell = (type, balance) => {
    if (parent !== window) parent.postMessage({ type, balance }, location.origin);
  };
  const jet = window.makeSky($('#sky'));
  const token = () =>
    localStorage.getItem('volton_token') ||
    localStorage.getItem('token') ||
    localStorage.getItem('auth_token') ||
    localStorage.getItem('jwt') ||
    '';
  const decks = [1, 2].map((lane) => {
    const card = $('#deck').content.firstElementChild.cloneNode(true),
      get = (s) => card.querySelector(s);
    get('.lane').textContent = lane === 1 ? 'A' : 'B';
    $('#decks').append(card);
    const d = {
      lane,
      card,
      stake: get('.step input'),
      check: get('.autoToggle'),
      target: get('.target input'),
      button: get('.action'),
      label: get('.action span'),
      value: get('.action small'),
      busy: false,
    };
    d.target.value = lane === 1 ? '2.00' : '3.00';
    for (const btn of card.querySelectorAll('[data-step]'))
      btn.onclick = () => {
        if (!s) return;
        const step = btn.dataset.step,
          val = read(d.stake.value) || s.min;
        const next =
          step === 'half'
            ? Math.floor(val / 2)
            : step === 'double'
              ? val * 2
              : step === '1'
                ? val + 100
                : step === '-1'
                  ? val - 100
                  : Number(step) * 100;
        d.stake.value = fmt(Math.max(s.min, Math.min(s.max, next)));
        renderDeck(d);
      };
    for (const inp of [d.stake, d.target]) {
      inp.onchange = () => {
        const val = read(inp.value);
        if (Number.isSafeInteger(val)) inp.value = fmt(val);
      };
      inp.oninput = () => renderDeck(d);
    }
    d.check.onchange = () => renderDeck(d);
    d.button.onclick = () => act(d);
    return d;
  });
  let s = null,
    personal = false,
    pending = 0,
    sent = 0,
    seen = 0,
    anchor = 0,
    lastSync = 0,
    oldBalance,
    offline = true,
    fault = '',
    loopTimer,
    flashTimer,
    ctx,
    muted = localStorage.getItem('vf.audio') !== '1',
    previousStage = '',
    lastFrame = 0,
    feedKey = '',
    simRows = [],
    simRound = 0;
  let practice;
  try {
    practice = JSON.parse(sessionStorage.getItem('vf.demo.v1'));
  } catch {}
  if (!practice || !Array.isArray(practice.past) || !Array.isArray(practice.mine))
    practice = { credits: 100000, mine: [], past: [], round: 0 };
  const save = () => sessionStorage.setItem('vf.demo.v1', JSON.stringify(practice));
  function translate() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    for (const n of $$('[data-t]')) n.textContent = t(n.dataset.t);
    for (const [id, name] of [
      ['help', 'rules'],
      ['sound', 'sound'],
      ['history', 'history'],
    ]) {
      const el = $('#' + id);
      el.title = t(name);
      el.setAttribute('aria-label', t(name));
    }
    decks.forEach((d) => d.stake.setAttribute('aria-label', t('stake') + ' ' + d.lane));
    $('#mode').textContent = t(account ? 'account' : 'demo');
    feedKey = '';
    if (s) {
      history();
      renderFeed();
    }
  }
  function notify(text) {
    $('#flash').textContent = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => ($('#flash').textContent = ''), 3000);
  }
  function arm() {
    try {
      if (!muted && window.AudioContext) {
        ctx ??= new AudioContext();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      }
    } catch {}
  }
  function sound(type) {
    if (!ctx || muted || ctx.state !== 'running' || document.hidden) return;
    const notes = {
      wait: [510, 690],
      fly: [155, 360, 610],
      end: [286, 155, 89],
      won: [659, 831, 988],
      bet: [440, 660],
      cancel: [360, 230],
    };
    for (const [i, n] of (notes[type] || []).entries()) {
      const osc = ctx.createOscillator(),
        gain = ctx.createGain(),
        at = ctx.currentTime + i * 0.075;
      osc.type = type === 'end' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(n, at);
      osc.frequency.exponentialRampToValueAtTime(
        n * (type === 'end' ? 0.45 : type === 'fly' ? 1.8 : 1.01),
        at + 0.24,
      );
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.052, at + 0.013);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    }
  }
  document.addEventListener('pointerdown', arm, { passive: true });
  $('#sound').setAttribute('aria-pressed', String(!muted));
  $('#sound').onclick = () => {
    muted = !muted;
    localStorage.setItem('vf.audio', muted ? '1' : '0');
    $('#sound').setAttribute('aria-pressed', String(!muted));
    arm();
    sound('wait');
  };
  const now = () => performance.now() + anchor;
  const factor = () =>
    !s
      ? 100
      : s.stage === 'end'
        ? s.crash || 100
        : Math.floor(100 * Math.exp(s.k * Math.max(0, Math.min(70000, now() - s.launch))));
  const payout = (stake, x) => Math.min(s.cap, Math.floor((stake * x) / 100));
  function currentPhase() {
    if (!s || offline || performance.now() - lastSync > 3400) return 'off';
    if (s.stage === 'wait' && now() >= s.launch) return 'sync';
    return s.stage;
  }
  const byLane = (d) => s?.mine.find((b) => b.lane === d.lane);
  function renderDeck(d) {
    const b = byLane(d),
      phase = currentPhase(),
      locked = !!b || d.busy;
    if (b) {
      d.stake.value = fmt(b.stake);
      d.check.checked = !!b.target;
      if (b.target) d.target.value = fmt(b.target);
    }
    d.stake.disabled = d.check.disabled = locked;
    d.target.disabled = locked || !d.check.checked;
    for (const btn of d.card.querySelectorAll('[data-step]')) btn.disabled = locked;
    let label = 'closed',
      mode = '',
      sub = '';
    if (d.busy || phase === 'sync') label = 'sync';
    else if (phase === 'off') label = fault || 'off';
    else if (b && b.status !== 'open') {
      label = b.status;
      sub = b.paid ? '+' + fmt(b.paid) + ' USDT' : '−' + fmt(b.stake) + ' USDT';
    } else if (b && phase === 'wait') {
      label = mode = 'cancel';
      sub = fmt(b.stake) + ' USDT';
    } else if (b && phase === 'fly') {
      label = mode = 'cashout';
      sub = fmt(payout(b.stake, factor())) + ' USDT';
    } else if (b) label = 'sync';
    else if (phase === 'wait' && s.enabled) {
      label = 'ready';
      mode = 'bet';
      const val = read(d.stake.value);
      sub = Number.isFinite(val) ? fmt(val) + ' USDT' : '—';
    }
    d.button.disabled = !mode;
    d.button.dataset.mode = mode || label;
    d.label.textContent = t(label);
    d.value.textContent = sub;
  }
  function chip(h) {
    const n = document.createElement('span');
    n.className = 'chip' + (h.x >= 500 ? ' high' : h.x >= 200 ? ' mid' : '');
    n.dir = 'ltr';
    n.textContent = h.x ? mult(h.x) : '—';
    n.title = 'VF #' + h.id;
    return n;
  }
  function history() {
    const box = $('#chips');
    box.replaceChildren(...s.history.map(chip));
    if (!s.history.length) box.textContent = t('never');
  }
  function modal(kind) {
    $('#modal h2').textContent = t(kind);
    const box = $('#detail');
    box.replaceChildren();
    if (kind === 'history' && s?.history.length) {
      for (const h of s.history) {
        const n = chip(h);
        n.textContent = '#' + h.id + '   ' + n.textContent;
        box.append(n);
      }
    } else if (kind === 'history') box.textContent = t('never');
    else {
      for (const message of [
        t('r1'),
        t('r2'),
        s
          ? t('stake') +
            '    ' +
            fmt(s.min) +
            ' – ' +
            fmt(s.max) +
            ' USDT. ' +
            t('r3') +
            ' ' +
            fmt(s.cap) +
            ' USDT.'
          : '',
        t('r4'),
        t('r5'),
        t('r6'),
      ]) {
        const p = document.createElement('p');
        p.textContent = message;
        box.append(p);
      }
      if (demo && !practice.mine.some((b) => b.status === 'open')) {
        const btn = document.createElement('button');
        btn.className = 'chip high';
        btn.textContent = t('reset');
        btn.onclick = () => {
          if (!practice.mine.some((b) => b.status === 'open')) {
            sessionStorage.removeItem('vf.demo.v1');
            location.reload();
          }
        };
        box.append(btn);
      }
    }
    $('#modal').showModal();
  }
  $('#history').onclick = () => modal('history');
  $('#help').onclick = () => modal('rules');
  $('#close').onclick = () => $('#modal').close();
  $('#sim').checked = localStorage.getItem('vf.sim') !== '0';
  $('#sim').onchange = () => {
    localStorage.setItem('vf.sim', $('#sim').checked ? '1' : '0');
    renderFeed();
  };
  for (const id of ['all', 'personal'])
    $('#' + id).onclick = () => {
      personal = id === 'personal';
      $('#all').classList.toggle('selected', !personal);
      $('#personal').classList.toggle('selected', personal);
      $('#feed').scrollTop = 0;
      renderFeed();
    };
  // A deterministic visual simulation with separate counts. Never enters the wallet API.
  const names =
    'سلمى|ياسين|نوال|أمين|أيوب|مها|مروان|لينا|إلياس|أنس|ريم|آدم|نورة|يوسف|هبة|ميّ|علي|ليلى|زيد|أروى|ريان|هشام|ماهر|ريان_أطلس|Amira|Hana|Mila|Élodie|Alejo|Sandro|Mika|Aiko|Camilo|Marina|Kenji|Alba|Bora|Luka|Riko|Maxime|Yun|Pedro|Hamza|Arjun|Selin|Jules|Sofía|Kai|Tiago|Niko|Inez|İpek|Nadia|Leandro|Nora|Haruto|Vera|Minh|Dani|Yara|Khalil|Otto|Asha|Omar|Emre|Sora|Luca|Noé|Yuki|Nina|Basma|Rami|Nour|Avery|Mateo|Noor|Tomás|İrem|Amal|YaraSky|Sana|Léa|Dima|Rafa|Andrei|Taiga|Jin|Lucía|Kenza|Noa|Selma|Leo|Mouna|Ismaël|Alya|Inès|Max|Isa|Milo|Malik|Adil|Lara|Adam|Joon|Kian|Ayşe|Zoé|Sami'.split(
      '|',
    );
  let configured = 0;
  async function syncSimCount() {
    try {
      if (document.hidden) return;
      const response = await fetch('/api/public/games/volt-flight', {
        cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(7000)
      });
      if (!response.ok) return;
      const value = Number((await response.json()).game?.simulated_players);
      if (Number.isSafeInteger(value) && value >= 0 && value !== configured) {
        configured = value;
        feedKey = '';
        renderFeed();
      }
    } catch {} // Retain last verified count on a transient network failure.
  }
  function bots() {
    if (!$('#sim').checked) return [];
    if (simRound !== s.id) {
      simRound = s.id;
      let seed = (s.id * 2654435761) >>> 0;
      const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
      const pool = [...names];
      simRows = Array.from({ length: 100 }, (_, i) => {
        const nick = pool.splice(Math.floor(rand() * pool.length), 1)[0];
        return {
          sim: true,
          name: nick + (rand() < 0.45 ? Math.floor(10 + rand() * 90) : ''),
          lane: 1,
          stake: [25, 50, 75, 100, 125, 200, 250, 300, 450, 500, 1000, 1250, 1500, 2000][
            Math.floor(rand() * 14)
          ],
          target: Math.floor(105 + Math.pow(rand(), 2) * 670),
          join: i === 0 ? 0 : rand() * 0.92,
        };
      });
    }
    const count = Math.min(100, configured),
      clock = now(),
      x = factor();
    return simRows
      .slice(0, count)
      .filter((b) => s.stage !== 'wait' || clock >= s.launch - s.wait + b.join * s.wait)
      .map((b) => {
        const win = s.stage === 'end' ? b.target < s.crash : s.stage === 'fly' && b.target <= x;
        return {
          ...b,
          status: s.voided ? 'refund' : win ? 'won' : s.stage === 'end' ? 'lost' : 'open',
          at: win ? b.target : null,
          paid: win ? payout(b.stake, b.target) : 0,
        };
      });
  }
  function renderFeed() {
    if (!s) return;
    const f = $('#feed'),
      sim = personal ? [] : bots(),
      rows = [];
    const live = [
      ...(demo ? s.mine.map((b) => ({ ...b, name: t('self'), me: true, practice: true })) : []),
      ...s.players,
    ];
    if (personal) rows.push(...s.mine, ...s.past.filter((b) => b.round !== s.id));
    else
      for (let i = 0; i < Math.max(live.length, sim.length); i++) {
        if (live[i]) rows.push(live[i]);
        if (sim[i]) rows.push(sim[i]);
      }
    const key = lang + personal + s.id + '/' + s.count + '/' + JSON.stringify(rows);
    if (key === feedKey) return;
    feedKey = key;
    $('#summary').style.display = personal ? 'none' : 'flex';
    $('#counts').textContent = s.count + ' ' + t('real') + ' · ' + configured + ' ' + t('virtual');
    $('#who').textContent = t(personal ? 'round' : 'who');
    const nodes = rows.map((b) => {
      const row = document.createElement('div');
      row.className = 'row' + (b.me ? ' self' : '') + (b.status === 'won' ? ' win' : '');
      const nick = document.createElement('span');
      nick.className = 'nickname';
      if (personal) nick.textContent = '#' + b.round + ' · ' + (b.lane === 1 ? 'A' : 'B');
      else {
        const name = b.name || t('ghost');
        const avatar = document.createElement('span');
        avatar.className = 'avatar';
        avatar.textContent = Array.from(name)[0].toUpperCase();
        avatar.style.setProperty('--h', (name.codePointAt(0) * 47) % 360);
        const n = document.createElement('bdi');
        n.textContent = name;
        nick.append(avatar, n);
        if (b.sim || b.me) {
          const tag = document.createElement('span');
          tag.className = b.sim ? 'sim' : 'selfmark';
          tag.textContent = b.sim ? 'SIM' : b.practice ? t('demo') : t('self');
          nick.append(tag);
        }
        nick.title = name + (b.sim ? ' · ' + t('sim') : '');
      }
      row.append(nick);
      for (const v of [
        fmt(b.stake),
        b.at ? mult(b.at) : '—',
        b.status === 'open' ? '…' : b.status === 'refund' ? '↩ ' + fmt(b.stake) : fmt(b.paid),
      ]) {
        const n = document.createElement('bdi');
        n.dir = 'ltr';
        n.className = 'result';
        n.textContent = v;
        n.title = v;
        row.append(n);
      }
      return row;
    });
    if (!nodes.length) {
      const p = document.createElement('p');
      p.textContent = t('empty');
      nodes.push(p);
    }
    f.replaceChildren(...nodes);
  }
  function practiceWin(b, x) {
    b.at = x;
    b.status = 'won';
    b.paid = payout(b.stake, x);
    practice.credits += b.paid;
  }
  function demoState() {
    const old = practice.round !== s.id;
    const result = old
      ? s.history.find((h) => h.id === practice.round)
      : s.stage === 'end'
        ? { x: s.crash }
        : null;
    for (const b of practice.mine) {
      if (b.status !== 'open') continue;
      if (old || result) {
        if (!result?.x) {
          b.status = 'refund';
          practice.credits += b.stake;
          b.paid = b.stake;
        } else if (b.target && b.target < result.x) practiceWin(b, b.target);
        else b.status = 'lost';
      } else if (
        b.target &&
        s.stage === 'fly' &&
        b.target <= Math.floor(100 * Math.exp(s.k * (s.now - s.launch)))
      )
        practiceWin(b, b.target);
    }
    if (old) {
      practice.past = [...practice.mine, ...practice.past].slice(0, 20);
      practice.mine = [];
      practice.round = s.id;
    }
    s.mine = practice.mine;
    s.past = practice.past;
    s.balance = practice.credits / 100;
    save();
  }
  function demoAction(d, mode, p) {
    const b = byLane(d);
    if (mode === 'bet') {
      if (b || currentPhase() !== 'wait') throw Error('LATE');
      if (p.stake > practice.credits) throw Error('FUNDS');
      practice.credits -= p.stake;
      practice.mine.push({ ...p, status: 'open', paid: 0 });
    } else {
      if (!b || b.status !== 'open') throw Error('DONE');
      if (mode === 'cancel' && currentPhase() === 'wait') {
        b.status = 'refund';
        b.paid = b.stake;
        practice.credits += b.stake;
      } else if (mode === 'cashout' && currentPhase() === 'fly')
        practiceWin(b, b.target ? Math.min(b.target, factor()) : factor());
      else throw Error('LATE');
    }
    demoState();
    render();
  }
  async function api(action, body) {
    const headers = {};
    if (account && token()) headers.Authorization = 'Bearer ' + token();
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch('/api/volt-flight/' + action, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: account ? 'same-origin' : 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(4800),
    });
    const data = await res.json();
    if (!res.ok)
      throw Error(
        res.status === 401 || data.error === 'ACCOUNT_UNAVAILABLE' ? 'ACCOUNT' : data.error || 'UNAVAILABLE',
      );
    return data;
  }
  async function act(d) {
    const mode = d.button.dataset.mode;
    if (!s || d.busy || d.button.disabled || !['bet', 'cancel', 'cashout'].includes(mode)) return;
    const p = { round: s.id, lane: d.lane };
    if (mode === 'bet') {
      p.stake = read(d.stake.value);
      p.target = d.check.checked ? read(d.target.value) : null;
      if (
        !Number.isSafeInteger(p.stake) ||
        p.stake < s.min ||
        p.stake > s.max ||
        (d.check.checked &&
          (!Number.isSafeInteger(p.target) ||
            p.target < 101 ||
            p.target > 99999 ||
            p.target * p.stake > s.cap * 100))
      ) {
        notify(t('INVALID') + ' · ' + fmt(s.min) + ' – ' + fmt(s.max) + ' USDT');
        return;
      }
    }
    d.busy = true;
    renderDeck(d);
    arm();
    try {
      if (demo) demoAction(d, mode, p);
      else {
        const result = await api(mode, p);
        if (s.id === p.round) {
          s.mine = s.mine.filter((b) => b.lane !== p.lane);
          s.mine.push(result.bet);
          if (result.balance != null) s.balance = result.balance;
        }
        tell('BALANCE_SYNC');
      }
      sound(mode === 'cashout' ? 'won' : mode);
      if (mode === 'cashout' && byLane(d)?.paid) notify('+' + fmt(byLane(d).paid) + ' USDT');
    } catch (err) {
      notify(t(strings[err.message] ? err.message : 'unknown'));
    } finally {
      d.busy = false;
      if (account) {
        seen = sent;
        await poll(true);
      }
      renderDeck(d);
    }
  }
  function render() {
    $('#rid').textContent = 'VF • ' + String(s.id).padStart(5, '0');
    $('#bal').textContent = s.balance.toFixed(2) + ' USDT';
    if (oldBalance !== s.balance) {
      if (demo) tell('DEMO_BALANCE_UPDATE', s.balance);
      else if (oldBalance != null) tell('BALANCE_SYNC');
      oldBalance = s.balance;
    }
    for (const d of decks) renderDeck(d);
    renderFeed();
  }
  function schedule(ms) {
    clearTimeout(loopTimer);
    loopTimer = setTimeout(() => poll(), ms);
  }
  async function poll(force = false) {
    if (pending && !force) return;
    const id = ++sent,
      begin = performance.now();
    pending++;
    try {
      const data = await api(account ? 'state' : 'demo');
      if (id <= seen) return;
      seen = id;
      offline = false;
      fault = '';
      lastSync = performance.now();
      anchor = data.now - (begin + lastSync) / 2;
      const old = s;
      s = data;
      if (demo) demoState();
      if (!old || old.id !== s.id || old.history[0]?.id !== s.history[0]?.id) history();
      if (!old) for (const d of decks) d.stake.value = fmt(Math.max(s.min, Math.min(s.max, 100)));
      for (const b of s.mine)
        if (
          b.status === 'won' &&
          old?.id === s.id &&
          old.mine.find((a) => a.lane === b.lane)?.status === 'open'
        ) {
          notify('+' + fmt(b.paid) + ' USDT');
          sound('won');
        }
      render();
    } catch (e) {
      if (id <= seen) return;
      offline = true;
      fault = strings[e.message] ? e.message : 'off';
      if (s) for (const d of decks) renderDeck(d);
      if (!s) $('#phase').textContent = t(fault);
    } finally {
      pending--;
      if (!pending) schedule(offline ? 1800 : document.hidden ? 2500 : s?.stage === 'fly' ? 360 : 640);
    }
  }
  function animation(ts) {
    requestAnimationFrame(animation);
    const stage = currentPhase(),
      ell = s ? now() - s.launch : 0;
    if (stage !== previousStage) {
      if (previousStage && previousStage !== 'off') sound(stage);
      previousStage = stage;
      $('#stage').dataset.phase = stage;
      for (const d of decks) renderDeck(d);
      if (stage === 'sync') poll();
    }
    if (ts - lastFrame > 65) {
      lastFrame = ts;
      $('#phase').textContent = t(stage === 'off' ? fault || 'sync' : s?.voided ? 'void' : stage);
      const left = Math.max(0, -ell);
      if (stage === 'fly') $('#display').classList.toggle('long', factor() >= 10000);
      else $('#display').classList.remove('long');
      $('#display').textContent =
        stage === 'wait'
          ? (left / 1000).toFixed(1) + 's'
          : stage === 'fly'
            ? mult(factor())
            : stage === 'end' && s.crash
              ? mult(s.crash)
              : '—';
      $('#track').style.visibility = stage === 'wait' ? 'visible' : 'hidden';
      $('#track i').style.transform = 'scaleX(' + Math.min(1, left / (s?.wait || 1)) + ')';
      if (stage === 'fly')
        for (const d of decks)
          if (d.button.dataset.mode === 'cashout' && byLane(d))
            d.value.textContent = fmt(payout(byLane(d).stake, factor())) + ' USDT';
    }
    jet(
      stage,
      stage === 'end' ? Math.max(0, ell - Math.log((s.crash || 100) / 100) / s.k) : ell,
      ts,
      Math.log((s?.crash || 100) / 100) / (s?.k || 1),
    );
  }
  window.addEventListener('message', (e) => {
    if (
      e.origin !== location.origin ||
      e.source !== parent ||
      e.data?.type !== 'NEXOBET_INIT' ||
      e.data.slug !== 'volt-flight'
    )
      return;
    if (e.data.lang && e.data.lang !== lang) {
      lang = e.data.lang;
      translate();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });
  window.addEventListener('online', () => poll());
  window.addEventListener('offline', () => {
    offline = true;
    fault = 'off';
  });
  window.addEventListener('storage', (e) => {
    if (['volton_token', 'token'].includes(e.key) && account) location.reload();
  });
  translate();
  syncSimCount();
  setInterval(syncSimCount, 15000);
  tell('GAME_READY');
  poll();
  requestAnimationFrame(animation);
  setTimeout(() => {
    $('#splash').style.opacity = '0';
    setTimeout(() => $('#splash').remove(), 300);
  }, 820);
})();
