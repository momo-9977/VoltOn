'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const query = new URLSearchParams(location.search),
    account = query.get('play') === 'real';
  const getToken = () => localStorage.getItem('volton_token') || localStorage.getItem('token') || '';
  const session = account ? getToken() : '';
  let lang = query.get('lang') || localStorage.getItem('volton_lang') || 'fr';
  const strings = {
    manual: ['Manuel', 'Manual', 'يدوي'],
    auto: ['Auto', 'Auto', 'تلقائي'],
    stake: ['Mise', 'Stake', 'المبلغ'],
    mines: ['Mines', 'Mines', 'الألغام'],
    rounds: ['Tours', 'Rounds', 'الجولات'],
    tiles: ['Cases par tour', 'Tiles per round', 'الخانات في الجولة'],
    stopWin: ['Arrêt au gain net', 'Stop at profit', 'حد الربح الصافي'],
    stopLoss: ['Arrêt à la perte nette', 'Stop at loss', 'حد الخسارة الصافية'],
    now: ['Actuel', 'Current', 'الحالي'],
    next: ['Suivant', 'Next', 'التالي'],
    random: ['Au hasard', 'Random', 'عشوائي'],
    rules: ['Comment jouer', 'How to play', 'طريقة اللعب'],
    explain: [
      'Choisissez la mise et le nombre de mines. Chaque diamant augmente le gain possible. Une mine termine la partie et vous perdez la mise. Encaissez après un diamant ou annulez avant la première case. La dernière case sûre ou le plafond déclenche un encaissement automatique.',
      'Choose a stake and mine count. Diamonds increase the available payout. Hitting a mine loses the stake. Cash out after a diamond or cancel before the first pick. The last safe tile or the payout cap pays automatically.',
      'اختَر المبلغ وعدد الألغام. كل ألماسة ترفع المبلغ الممكن، واللغم ينهي الجولة بخسارة المبلغ. يمكنك التحصيل بعد أول ألماسة أو الإلغاء قبل أول اختيار. يتم التحصيل تلقائياً عند بلوغ السقف أو فتح آخر خانة آمنة.',
    ],
    howAuto: [
      'Auto : marquez des cases ou choisissez un nombre de cases aléatoires. Chaque tour encaisse après les cases choisies. Les seuils facultatifs sont en USDT. Arrêter termine le tour déjà envoyé. Les gains sont arrondis au centime inférieur.',
      'Auto: mark tiles or choose a number of random tiles. Each round pays out after the selected tiles. Optional limits are in USDT. Stop lets the submitted round finish. Payouts round down to cents.',
      'في الوضع التلقائي حدّد الخانات أو اختر عددها للاختيار العشوائي. يتم التحصيل عند اجتيازها. الحدود الاختيارية بوحدة USDT. عند الإيقاف تكتمل الجولة المرسلة فقط. يتم تقريب العائد للأسفل لأقرب جزء من مئة.',
    ],
    refill: ['Réinitialiser la démo', 'Reset demo', 'إعادة ضبط التجربة'],
    demo: ['Démo', 'Demo', 'تجريبي'],
    account: ['Compte', 'Account', 'الحساب'],
    bet: ['Jouer', 'Play', 'العب'],
    cash: ['Encaisser', 'Cash out', 'تحصيل'],
    cancel: ['Annuler la mise', 'Cancel stake', 'إلغاء الجولة'],
    begin: ['Lancer Auto', 'Start Auto', 'ابدأ تلقائياً'],
    stop: ['Arrêter', 'Stop', 'إيقاف'],
    stopWait: ['Arrêt…', 'Stopping…', 'جارٍ الإيقاف…'],
    win: ['Gain', 'Payout', 'العائد'],
    lost: ['Mine touchée', 'Mine hit', 'انفجر اللغم'],
    again: ['Rejouer', 'Play again', 'العب مجدداً'],
    pick: ['Choisissez une case', 'Pick a tile', 'اختر خانة'],
    plan: [
      'Sélectionnez vos cases ou laissez le tirage au hasard',
      'Select your tiles or use random picks',
      'حدّد الخانات أو اترك الاختيار عشوائياً',
    ],
    clear: ['Effacer le parcours', 'Clear path', 'مسح الاختيار'],
    rnd: ['Sélection aléatoire', 'Random picks', 'اختيار عشوائي'],
    OFFLINE: [
      'Connexion interrompue. Actualisez la partie.',
      'Connection interrupted. Refresh the round.',
      'انقطع الاتصال، حدّث الجولة.',
    ],
    STALE: [
      'La partie a changé. État actualisé.',
      'Round changed. State refreshed.',
      'تغيّرت الجولة. تم تحديث الحالة.',
    ],
    ACCOUNT: [
      'Connectez-vous pour jouer avec votre compte.',
      'Sign in to use your account.',
      'سجّل الدخول لاستعمال رصيد الحساب.',
    ],
    INVALID: [
      'Vérifiez les montants et les limites.',
      'Check the amounts and limits.',
      'تحقق من المبالغ والحدود.',
    ],
    DISABLED: ['Jeu indisponible', 'Game unavailable', 'اللعبة غير متاحة'],
    FUNDS: ['Solde insuffisant', 'Insufficient balance', 'رصيد غير كافٍ'],
    SLOW: ['Patientez quelques secondes.', 'Wait a few seconds.', 'انتظر بضع ثوانٍ.'],
    sync: ['Actualiser', 'Refresh', 'تحديث'],
    max: ['Gain maximum', 'Maximum payout', 'أقصى عائد'],
    music: ['Son', 'Sound', 'الصوت'],
    diamond: ['Diamant', 'Diamond', 'ألماسة'],
    tile: ['Case', 'Tile', 'خانة'],
    restored: ['Partie reprise', 'Round resumed', 'تم استئناف الجولة'],
    net: ['Résultat net', 'Net result', 'الصافي'],
    refund: ['Mise remboursée', 'Stake refunded', 'تم إرجاع المبلغ'],
    virtual: ['Crédits virtuels du compte', 'Virtual account credits', 'رصيد الحساب الافتراضي'],
    practice: ['Démo indépendante du compte', 'Demo balance is separate', 'الرصيد التجريبي منفصل عن الحساب'],
  };
  const t = (k) => (strings[k] || strings.OFFLINE)[lang === 'ar' ? 2 : lang === 'en' ? 1 : 0];
  const money = (c) => (c / 100).toFixed(2);
  const mult = (v, s) => (s ? (v / s).toFixed(2) + '×' : '—');
  const cents = (id) => Math.round(Number($(id).value) * 100);
  const post = () => {
    if (parent !== window)
      parent.postMessage(
        { type: account ? 'BALANCE_SYNC' : 'DEMO_BALANCE_UPDATE', balance: data.balance / 100 },
        location.origin,
      );
  };
  let data = { balance: 0, cfg: null, round: null, history: [] },
    ready = false,
    busy = false,
    auto = false,
    batch = null,
    path = [],
    demoBoard = [],
    timer,
    context;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const active = () => data.round?.status === 'open';
  const mines = () => Number($('mines').value);
  const sound = () => localStorage.getItem('vm-sound') === '1';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function unlock() {
    try {
      if (!sound()) return;
      context ??= new AudioContext();
      if (context.state === 'suspended') context.resume().catch(() => {});
    } catch {}
  }
  function play(kind) {
    if (!sound() || !context) return;
    const notes = {
      gem: [610, 925],
      win: [520, 659, 784, 1046],
      hit: [145, 72],
      tap: [385],
      start: [294, 440],
    }[kind];
    notes.forEach((freq, i) => {
      const osc = context.createOscillator(),
        gain = context.createGain(),
        when = context.currentTime + 0.073 * i;
      osc.type = kind === 'hit' ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(freq, when);
      if (kind === 'hit') osc.frequency.exponentialRampToValueAtTime(28, when + 0.35);
      gain.gain.setValueAtTime(0.001, when);
      gain.gain.exponentialRampToValueAtTime(kind === 'hit' ? 0.035 : 0.075, when + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + (kind === 'tap' ? 0.11 : 0.42));
      osc.connect(gain).connect(context.destination);
      osc.start(when);
      osc.stop(when + 0.45);
    });
  }
  function translate() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-i]').forEach((el) => (el.textContent = t(el.dataset.i)));
    $('mode').textContent = t(account ? 'account' : 'demo');
    for (const [el, key] of [
      ['sound', 'music'],
      ['info', 'rules'],
      ['more', 'mines'],
      ['less', 'mines'],
    ])
      $(el).title = t(key);
    $('sound').setAttribute('aria-label', t('music'));
    $('info').setAttribute('aria-label', t('rules'));
    $('sound').setAttribute('aria-pressed', String(sound()));
  }
  const stars = $('dust'),
    ctx = stars.getContext('2d');
  let particles = [],
    last = 0;
  const points = Array.from({ length: 72 }, () => [
    Math.random(),
    Math.random(),
    Math.random() * 6.28,
    Math.random() * 1.6 + 0.3,
  ]);
  function size() {
    stars.width = innerWidth;
    stars.height = innerHeight;
  }
  function animate(ms) {
    if (ms - last > 33 || reduced) {
      last = ms;
      ctx.clearRect(0, 0, stars.width, stars.height);
      if (!particles.length) stars.classList.remove('celebrating');
      for (const [x, y, p, s] of particles.length ? [] : points) {
        ctx.fillStyle = 'rgba(176,232,255,' + (0.48 + 0.42 * Math.sin(ms * 0.0017 + p)) + ')';
        ctx.beginPath();
        ctx.arc(
          x * stars.width,
          (y * stars.height - ms * 0.002 * s + stars.height * 100) % stars.height,
          s,
          0,
          7,
        );
        ctx.fill();
      }
      particles = particles.filter((q) => q.until > ms);
      for (const q of particles) {
        const age = ms - q.born;
        ctx.fillStyle = q.color;
        ctx.fillRect(q.x + age * q.vx, q.y + age * q.vy + 0.00045 * age * age, 4, 6);
      }
    }
    if (!reduced) requestAnimationFrame(animate);
  }
  size();
  animate(0);
  window.addEventListener('resize', size);
  function burst() {
    if (reduced) return;
    stars.classList.add('celebrating');
    const rect = $('grid').getBoundingClientRect(),
      born = performance.now();
    for (let i = 0; i < 58; i++) {
      particles.push({
        born,
        until: born + 950,
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        vx: (Math.random() - 0.5) * 0.96,
        vy: Math.random() * 0.8 - 0.73,
        color: ['#67f9e6', '#fbcd6c', '#c877ff'][i % 3],
      });
    }
  }
  function randomTiles(n, skip = []) {
    const a = Array.from({ length: 25 }, (_, i) => i).filter((i) => !skip.includes(i));
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(Math.random() * (a.length - i));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a.slice(0, n);
  }
  function demo(action, p) {
    let r = data.round;
    if (action === 'start') {
      if (data.balance < p.stake) throw Error('FUNDS');
      demoBoard = randomTiles(p.mines);
      data.balance -= p.stake;
      r = data.round = {
        id: (r?.id || 0) + 1,
        stake: p.stake,
        mines: p.mines,
        picks: [],
        status: 'open',
        paid: 0,
        rtp: data.cfg.rtp,
        cap: data.cfg.cap,
      };
    }
    const value = () => minePayout(r.stake, r.mines, r.picks.length, r.rtp, r.cap);
    for (const tile of p.auto || (action === 'pick' ? [p.tile] : [])) {
      r.picks.push(tile);
      if (demoBoard.includes(tile)) {
        r.status = 'lost';
        break;
      }
      if (r.picks.length === 25 - r.mines || value() === r.cap) {
        r.status = 'won';
        break;
      }
    }
    if (action === 'cashout' || (p.auto && r.status === 'open')) r.status = 'won';
    if (action === 'cancel') {
      r.status = 'cancelled';
      r.paid = r.stake;
    }
    if (r.status === 'won') r.paid = value();
    if (r.status !== 'open') {
      r.board = demoBoard;
      data.balance += r.paid;
      if (r.status !== 'cancelled') data.history = [{ ...r }, ...data.history].slice(0, 10);
    }
    sessionStorage.setItem('vm-demo', JSON.stringify({ data, demoBoard }));
    return data;
  }
  async function call(action, p) {
    if (!account && action !== 'demo') return demo(action, p);
    if (account && (!session || getToken() !== session)) throw Error('ACCOUNT');
    const headers = account ? { Authorization: 'Bearer ' + session } : {};
    if (p) headers['Content-Type'] = 'application/json';
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/volt-mines/' + action, {
        method: p ? 'POST' : 'GET',
        headers,
        cache: 'no-store',
        body: p ? JSON.stringify(p) : undefined,
        signal: controller.signal,
      });
      const v = await response.json();
      if (!response.ok) throw Error(response.status === 401 ? 'ACCOUNT' : v.error || 'OFFLINE');
      return v;
    } finally {
      clearTimeout(timeout);
    }
  }
  function feedback(message = '') {
    $('feedback').textContent = message;
  }
  function setMines(n) {
    $('mines').value = String(Math.max(1, Math.min(24, n)));
    $('target').max = 25 - mines();
    $('target').value = Math.min(25 - mines(), Math.max(1, Number($('target').value) || 1));
    path = [];
  }
  function dismiss() {
    clearTimeout(timer);
    $('result').hidden = true;
    $('grid').classList.remove('shake');
  }
  function showResult(r) {
    dismiss();
    if (r.status === 'cancelled') {
      feedback(t('refund'));
      return;
    }
    const win = r.status === 'won';
    if (win) {
      burst();
      play('win');
    } else {
      play('hit');
      $('grid').classList.add('shake');
    }
    const el = $('result');
    el.className = win ? '' : 'lost';
    el.replaceChildren(t(win ? 'win' : 'lost'));
    if (win) {
      const b = document.createElement('b');
      b.dir = 'ltr';
      b.textContent = money(r.paid) + ' USDT';
      el.append(b, mult(r.paid, r.stake));
    }
    el.hidden = false;
    timer = setTimeout(dismiss, batch ? 650 : 1650);
  }
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==parent||event.data?.type!=='VOLTON_USDT_REFRESH')return;
    if(!account||!session||getToken()!==session||!data?.cfg||busy)return;
    const {cents}=event.data;
    if(!Number.isSafeInteger(cents)||cents<0)return;
    data.balance=cents;
    $('balance').textContent=money(cents) + ' USDT';
  });
  function render() {
    const r = data.round,
      live = active(),
      cfg = live ? r : data.cfg,
      locked = live || busy || !!batch || !ready;
    const stake = live ? r.stake : Math.max(0, cents('stake') || 0),
      n = live ? r.mines : mines(),
      count = live ? r.picks.length : 0;
    const value = (k) =>
      cfg && stake && Number.isSafeInteger(stake) && k <= 25 - n
        ? minePayout(stake, n, k, cfg.rtp, cfg.cap)
        : 0;
    const now = value(count),
      next = value(count + 1);
    $('balance').textContent = ready ? money(data.balance) + ' USDT' : '—';
    $('safe').textContent = count + ' / ' + (25 - n);
    $('danger').textContent = n;
    $('current').textContent = mult(now, stake);
    $('future').textContent = mult(next, stake);
    $('value').textContent = money(now) + ' USDT';
    $('nextValue').textContent = money(next) + ' USDT';
    $('manual').classList.toggle('on', !auto);
    $('auto').classList.toggle('on', auto);
    $('autobox').hidden = !auto;
    $('clear').textContent = path.length ? t('clear') + ' · ' + path.length : t('rnd');
    $('target').disabled = !!path.length || locked;
    for (const el of document.querySelectorAll(
      '.config button,.config input,select,.modes button,#autobox input:not(#target),#clear',
    ))
      el.disabled = locked;
    for (const el of $('presets').children) el.classList.toggle('on', Number(el.textContent) === n);
    $('less').disabled = locked || n === 1;
    $('more').disabled = locked || n === 24;
    $('random').hidden = !live;
    $('random').disabled = busy;
    $('primary').className = batch ? 'stop' : live && !count ? 'cancel' : '';
    $('primary').disabled = batch ? batch.stop : busy || (!data.cfg && ready && !live);
    $('primary').textContent = batch
      ? batch.stop
        ? t('stopWait')
        : t('stop') + ' · ' + batch.left
      : !ready
        ? t('sync')
        : live
          ? count
            ? t('cash') + ' · ' + money(now)
            : t('cancel')
          : auto
            ? t('begin')
            : t(r ? 'again' : 'bet');
    $('hint').textContent = live
      ? t('pick')
      : batch
        ? t('net') + ' ' + money(batch.net) + ' USDT'
        : auto
          ? t('plan')
          : t(account ? 'virtual' : 'practice');
    const reveal = r && (r.status === 'won' || r.status === 'lost') && (!!batch || showPrevious);
    if (reveal) {
      $('safe').textContent = r.picks.length - (r.status === 'lost' ? 1 : 0) + ' / ' + (25 - r.mines);
      $('danger').textContent = r.mines;
    }
    for (const [i, el] of Array.from($('grid').children).entries()) {
      const picked = (live || reveal) && r.picks.includes(i),
        shown = picked || reveal,
        bomb = shown && r.board?.includes(i);
      const css =
        'tile' +
        (shown ? ' shown' : '') +
        (picked ? ' picked' : '') +
        (bomb && picked ? ' hit' : '') +
        (!shown && auto && path.includes(i) ? ' selected' : '');
      if (el.className !== css || el.dataset.item !== (bomb ? 'bomb' : shown ? 'gem' : '')) {
        el.className = css;
        el.replaceChildren();
        el.dataset.item = bomb ? 'bomb' : shown ? 'gem' : '';
        if (shown) {
          const icon = document.createElement('i');
          icon.className = el.dataset.item;
          el.append(icon);
        }
      }
      el.disabled = !ready || busy || !!batch || (live ? !!picked : !auto);
      el.setAttribute('aria-label', t(bomb ? 'mines' : shown ? 'diamond' : 'tile') + ' ' + (i + 1));
      el.setAttribute('aria-pressed', String(Boolean(picked || (auto && path.includes(i)))));
    }
    $('history').replaceChildren(
      ...data.history.map((item) => {
        const el = document.createElement('b');
        el.textContent = mult(item.paid, item.stake);
        if (!item.paid) el.className = 'negative';
        return el;
      }),
    );
    $('refill').hidden = account || live || !!batch || busy || !ready;
    $('limits').textContent = cfg
      ? (data.cfg ? money(data.cfg.min) + ' – ' + money(data.cfg.max) + ' USDT · ' : '') +
        t('max') +
        ' ' +
        money(cfg.cap) +
        ' USDT · RTP ' +
        cfg.rtp / 100 +
        '%'
      : '';
    $('proof').textContent = r?.commitment
      ? '#' + r.id + ' · SHA-256 ' + r.commitment + (r.salt ? ' · ' + r.salt + ':' + r.board.join(',') : '')
      : '';
  }
  let showPrevious = false;
  async function init() {
    if (busy) return;
    busy = true;
    feedback();
    render();
    try {
      const result = await call(account ? 'state' : 'demo');
      if (account) data = result;
      else {
        let saved;
        try {
          saved = JSON.parse(sessionStorage.getItem('vm-demo'));
        } catch {}
        if (saved?.data) {
          data = saved.data;
          demoBoard = saved.demoBoard;
        } else data.balance = 100000;
        data.cfg = result.cfg;
      }
      ready = true;
      if (data.cfg) {
        $('stake').min = money(data.cfg.min);
        $('stake').max = money(data.cfg.max);
        $('stake').value = money(Math.min(data.cfg.max, Math.max(data.cfg.min, cents('stake') || 100)));
      }
      if (active()) {
        auto = false;
        setMines(data.round.mines);
        $('stake').value = money(data.round.stake);
        feedback(t('restored'));
      } else if (!data.cfg) feedback(t('DISABLED'));
      post();
    } catch (e) {
      ready = false;
      feedback(t(e.message));
    } finally {
      busy = false;
      render();
    }
  }
  function validate() {
    const stake = cents('stake'),
      cfg = data.cfg;
    if (!cfg) throw Error('DISABLED');
    if (
      !Number.isSafeInteger(stake) ||
      stake < cfg.min ||
      stake > cfg.max ||
      Math.abs(Number($('stake').value) * 100 - stake) > 1e-6
    )
      throw Error('INVALID');
    if (stake > data.balance) throw Error('FUNDS');
    return stake;
  }
  async function send(action, tile) {
    if (busy || !ready) return false;
    busy = true;
    feedback();
    dismiss();
    render();
    try {
      let payload;
      if (action === 'start') {
        const stake = validate();
        payload = { key: crypto.randomUUID(), previous: data.round?.id || 0, mines: mines(), stake };
        if (batch) payload.auto = path.length ? [...path] : randomTiles(Number($('target').value));
      } else payload = { id: data.round.id, step: data.round.picks.length, tile };
      data = await call(action, payload);
      post();
      if (!active()) {
        showPrevious = true;
        showResult(data.round);
      } else play(action === 'start' ? 'start' : 'gem');
      return true;
    } catch (e) {
      const msg = t(e.message);
      if (account) {
        try {
          data = await call('state');
          showPrevious = !active();
          if (active()) {
            auto = false;
            setMines(data.round.mines);
            $('stake').value = money(data.round.stake);
          }
          post();
        } catch {
          ready = false;
        }
      }
      feedback(msg);
      return false;
    } finally {
      busy = false;
      render();
    }
  }
  async function runAuto() {
    const count = Number($('runs').value),
      target = Number($('target').value),
      win = cents('profit'),
      loss = cents('loss');
    try {
      validate();
    } catch (e) {
      feedback(t(e.message));
      return;
    }
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 100 ||
      !Number.isInteger(target) ||
      target < 1 ||
      target > 25 - mines() ||
      ![win, loss].every((n) => Number.isSafeInteger(n) && n >= 0)
    ) {
      feedback(t('INVALID'));
      return;
    }
    batch = { left: count, stop: false, net: 0 };
    let failed = false;
    try {
      while (batch.left > 0 && !batch.stop && !document.hidden) {
        if (loss && batch.net - cents('stake') < -loss) break;
        if (!(await send('start'))) {
          failed = true;
          break;
        }
        batch.left--;
        batch.net += data.round.paid - data.round.stake;
        render();
        if ((win && batch.net >= win) || (loss && batch.net <= -loss) || !batch.left || batch.stop) break;
        await sleep(1200);
      }
    } finally {
      if (!failed) feedback(t('net') + ' ' + money(batch.net) + ' USDT');
      batch = null;
      render();
    }
  }
  $('primary').onclick = () => {
    unlock();
    if (batch) {
      batch.stop = true;
      render();
      return;
    }
    if (busy) return;
    if (!ready) {
      init();
      return;
    }
    if (active()) send(data.round.picks.length ? 'cashout' : 'cancel');
    else if (auto) runAuto();
    else send('start');
  };
  $('random').onclick = () => {
    unlock();
    if (active() && !busy) send('pick', randomTiles(1, data.round.picks)[0]);
  };
  function edit() {
    showPrevious = false;
    dismiss();
    feedback();
    render();
  }
  for (let i = 0; i < 25; i++) {
    const button = document.createElement('button');
    button.className = 'tile';
    button.onclick = () => {
      unlock();
      if (active()) {
        send('pick', i);
        return;
      }
      if (auto && !batch && !busy) {
        if (path.includes(i)) path = path.filter((x) => x !== i);
        else if (path.length < 25 - mines()) path.push(i);
        if (path.length) $('target').value = path.length;
        play('tap');
        edit();
      }
    };
    $('grid').append(button);
  }
  for (let i = 1; i <= 24; i++) $('mines').add(new Option(i, i));
  setMines(3);
  $('manual').onclick = () => {
    auto = false;
    edit();
  };
  $('auto').onclick = () => {
    auto = true;
    edit();
  };
  $('clear').onclick = () => {
    const n = Number($('target').value);
    if (!Number.isInteger(n) || n < 1 || n > 25 - mines()) {
      feedback(t('INVALID'));
      return;
    }
    path = path.length ? [] : randomTiles(n);
    edit();
  };
  $('mines').onchange = () => {
    setMines(mines());
    edit();
  };
  $('more').onclick = () => {
    setMines(mines() + 1);
    edit();
  };
  $('less').onclick = () => {
    setMines(mines() - 1);
    edit();
  };
  for (const el of $('presets').children)
    el.onclick = () => {
      setMines(Number(el.textContent));
      edit();
    };
  $('stake').oninput = edit;
  function scale(k) {
    if (!data.cfg) return;
    $('stake').value = money(
      Math.min(data.cfg.max, Math.max(data.cfg.min, Math.floor(cents('stake') * k) || data.cfg.min)),
    );
    edit();
  }
  $('half').onclick = () => scale(0.5);
  $('double').onclick = () => scale(2);
  $('sound').onclick = () => {
    localStorage.setItem('vm-sound', sound() ? '0' : '1');
    unlock();
    play('gem');
    translate();
  };
  $('info').onclick = () => {
    $('rules').showModal();
    if (batch) batch.stop = true;
  };
  $('close').onclick = () => $('rules').close();
  $('refill').onclick = () => {
    if (!account && !active() && !busy && !batch) {
      sessionStorage.removeItem('vm-demo');
      data = { ...data, balance: 100000, round: null, history: [] };
      $('rules').close();
      post();
      edit();
    }
  };
  window.addEventListener('message', (e) => {
    if (e.source !== parent || e.origin !== location.origin || e.data?.type !== 'NEXOBET_INIT') return;
    if (e.data.lang && lang !== e.data.lang) {
      lang = e.data.lang;
      translate();
      render();
    }
    if (account && e.data.token !== undefined && e.data.token !== session && getToken() !== session)
      location.reload();
  });
  addEventListener('storage', (e) => {
    if (account && getToken() !== session) location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && batch) batch.stop = true;
  });
  window.addEventListener('pagehide', () => {
    if (batch) batch.stop = true;
  });
  translate();
  init();
  setTimeout(
    () => {
      $('intro').style.opacity = 0;
      setTimeout(() => $('intro').remove(), 420);
    },
    reduced ? 0 : 1000,
  );
})();
