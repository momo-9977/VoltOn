(() => {
  'use strict';
  if (window.VoltPlus) return;
  const lang = () => localStorage.volton_lang || 'fr',
    t = (en, fr, ar) => ({ en, fr, ar })[lang()] || fr;
  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const money = (x) =>
    Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
  const token = () => window.getAuthToken?.() || localStorage.volton_token,
    cur = () => localStorage.volton_currency || 'USDT',
    refresh = () => window.refreshUserWalletsOnly?.();
  function toast(m) {
    let el = document.getElementById('vp-notice');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vp-notice';
      document.body.append(el);
    }
    el.textContent = m;
    el.hidden = false;
    clearTimeout(el.timer);
    el.timer = setTimeout(() => (el.hidden = true), 4000);
  }
  async function api(path, b) {
    const is = b instanceof FormData;
    const r = await fetch('/api/' + path, {
      method: b ? 'POST' : 'GET',
      cache: 'no-store',
      headers: {
        ...(token() ? { Authorization: 'Bearer ' + token() } : {}),
        ...(is || !b ? {} : { 'Content-Type': 'application/json' }),
      },
      body: b ? (is ? b : JSON.stringify(b)) : undefined,
    });
    const v = await r.json();
    if (!r.ok || v.error) throw Error(v.error || 'HTTP ' + r.status);
    return v;
  }
  async function copy(v) {
    try {
      await navigator.clipboard.writeText(v);
      toast(t('Copied', 'Copié', 'تم النسخ'));
    } catch {
      prompt('Copy', v);
    }
  }
  let promptInstall;
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    promptInstall = e;
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/volt-app.js').catch(() => {});
  async function install() {
    if (promptInstall) {
      await promptInstall.prompt();
      promptInstall = null;
    } else
      toast(
        t(
          'Browser menu → Add to Home Screen',
          'Menu du navigateur → Sur l’écran d’accueil',
          'قائمة المتصفح ← إضافة إلى الشاشة الرئيسية',
        ),
      );
  }
  const read = () => {
    try {
      return JSON.parse(localStorage.volton_betslip || localStorage.betslip || '[]');
    } catch {
      return [];
    }
  };
  function write(arr) {
    for (const key of ['betslip', 'volton_betslip']) localStorage.setItem(key, JSON.stringify(arr));
    window.renderHomeBetSlip?.();
    window.dispatchEvent(new Event('vp-slip'));
  }
  let placing = false;
  async function place() {
    if (!token()) return window.openAuthModal?.('login');
    const stake = Number(
        (document.querySelector('#betslip-stake') || document.querySelector('#vp-stake'))?.value,
      ),
      selections = read();
    if (!selections.length || !(stake > 0))
      return toast(t('Check your slip', 'Vérifiez votre coupon', 'راجع القسيمة'));
    if (placing) return;
    placing = true;
    try {
      const v = await api('sports/bet', { stake, selections, currency: cur() });
      write([]);
      refresh();
      toast(t('Ticket accepted', 'Pari enregistré', 'تم تسجيل الرهان') + ' #' + v.ticket_id);
    } catch (e) {
      toast(e.message);
    } finally {
      placing = false;
    }
  }
  const hero = (name, sub, kind = 'Wallet') =>
    `<header class="vp-hero"><small>VOLT<span>ON</span>　/　${esc(kind)}</small><h1>${name}</h1><p>${sub}</p></header>`;
  const row = (name, value) => `<div class="vp-line"><span>${name}</span><b>${value}</b></div>`;
  const input = (name, label, props = 'required') => `<label>${label}<input name="${name}" ${props}></label>`;
  const select = (name, label, list, selected) =>
    `<label>${label}<select name="${name}">${list.map((x) => `<option value="${esc(x)}" ${selected === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
  const submit = (x) => `<button class="vp-main" type="submit">${x}</button>`;
  const tabs = (key, list, active) =>
    `<div class="vp-tabs">${list.map(([k, label]) => `<button data-${key}="${esc(k)}" class="${active === k ? 'on' : ''}">${esc(label)}</button>`).join('')}</div>`;
  const form = (f) => Object.fromEntries(new FormData(f));
  const handle = (fn) => async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    if (f.dataset.busy) return;
    f.dataset.busy = '1';
    try {
      await fn(f);
    } catch (e) {
      toast(e.message==='REFRESH_BANK_RATE'?t('Rate changed. Refresh the bank list.','Taux modifié. Actualisez la liste.','تغيّر السعر، حدّث لائحة البنوك.'): e.message==='QUOTE_UNAVAILABLE'?noRate():e.message);
    } finally {
      delete f.dataset.busy;
    }
  };
  function countdown(el, p, end, fn) {
    const until = Date.now() + new Date(p[end]).getTime() - new Date(p.server_time).getTime();
    const tick = () => {
      if (!el.isConnected) return;
      const n = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      el.textContent = [Math.floor(n / 60), n % 60].map((k) => ('0' + k).slice(-2)).join(':');
      if (n > 0) setTimeout(tick, 250);
      else fn().catch((e) => toast(e.message));
    };
    tick();
  }
  async function sports({ root, $, listen }) {
    const kinds = [
      ['all', t('All sports', 'Tous les sports', 'كل الرياضات')],
      ['football', t('Football', 'Football', 'كرة القدم')],
      ['basketball', t('Basketball', 'Basketball', 'كرة السلة')],
      ['tennis', t('Tennis', 'Tennis', 'التنس')],
    ];
    const init = window.__NEXOBET_ROUTE?.filter || new URLSearchParams(location.search).get('filter');
    let sport = kinds.some(([k]) => k === init) ? init : 'all',
      when = init === 'live' ? 'live' : 'all',
      league = '',
      matches = [],
      limits = {};
    const live = t('Live', 'En direct', 'مباشر');
    root.innerHTML =
      hero(t('Sportsbook', 'Paris sportifs', 'الرهانات الرياضية'), '<span id="vp-total"></span>', 'Sports') +
      `<div id="vp-kinds"></div><div class="vp-layout"><div><div class="vp-pair"><input id="vp-query" type="search" placeholder="${t('Team or league', 'Équipe ou ligue', 'الفريق أو الدوري')}"><input type="date" id="vp-day"></div><div id="vp-times"></div><div id="vp-leagues"></div><div id="vp-rows"></div></div><section class="vp-box vp-coupon"><div class="vp-line"><h2>${t('Bet slip', 'Mon coupon', 'قسيمة الرهان')}</h2><button id="vp-clear">${t('Clear', 'Vider', 'مسح')}</button></div><div id="vp-picks"></div><label>${t('Stake', 'Mise', 'المبلغ')} · <span id="vp-cur"></span><input id="vp-stake" type="number" step="any" min="0" value="5"></label><div id="vp-win"></div><button id="vp-submit" class="vp-main">${t('Place bet', 'Parier', 'تأكيد الرهان')}</button><p id="vp-limit"></p></section></div>`;
    const main = document.getElementById('betslip-stake'),
      local = $('#vp-stake');
    if (main) {
      local.value = main.value;
      listen(main, 'input', () => {
        local.value = main.value;
        ticket();
      });
    }
    local.oninput = () => {
      if (main) main.value = local.value;
      window.renderHomeBetSlip?.();
      ticket();
    };
    function ticket() {
      const items = read(),
        odds = items.length ? +items.reduce((n, r) => n * Number(r.odds), 1).toFixed(2) : 0;
      $('#vp-picks').innerHTML =
        items
          .map(
            (p, i) =>
              `<div class="vp-pick"><button data-remove="${i}">×</button><small>${esc(p.match_name)}</small>${row(esc(p.selection_name), money(p.odds))}</div>`,
          )
          .join('') ||
        '<p>' + t('Choose odds to start', 'Sélectionnez une cote', 'اختر أحد الاحتمالات لإضافته') + '</p>';
      $('#vp-cur').textContent = cur();
      $('#vp-win').innerHTML =
        row(t('Total odds', 'Cote totale', 'مجموع الأودز'), money(odds)) +
        row(
          t('Possible return', 'Gain potentiel', 'العائد المحتمل'),
          money(+(odds * Number(local.value)).toFixed(4)) + ' ' + esc(cur()),
        );
      $('#vp-submit').disabled = !items.length;
      $('#vp-limit').textContent = limits.max_bet
        ? t('Max stake / payout', 'Mise / gain maximum', 'حد الرهان / العائد') +
          ' · USD ' +
          limits.max_bet +
          ' / ' +
          limits.max_payout
        : '';
    }
    function draw() {
      if (!root.isConnected) return;
      const picks = read(),
        q = $('#vp-query').value.toLowerCase(),
        day = $('#vp-day').value;
      $('#vp-kinds').innerHTML = tabs('kind', kinds, sport);
      $('#vp-times').innerHTML = tabs(
        'when',
        [
          ['all', t('All', 'Tout', 'الكل')],
          ['live', '● ' + live],
          ['later', t('Upcoming', 'À venir', 'القادمة')],
        ],
        when,
      );
      const names =
        sport === 'all' || sport === 'football'
          ? ['Premier League', 'La Liga', 'Serie A', 'Bundesliga', 'Ligue 1']
          : [];
      const shown = matches.filter((m) => sport === 'all' || m.sport === sport);
      const leagues = [...new Set([...names, ...shown.map((m) => m.league)])];
      $('#vp-leagues').innerHTML = tabs(
        'league',
        [['', t('All leagues', 'Toutes les ligues', 'كل الدوريات')], ...leagues.map((x) => [x, x])],
        league,
      );
      let count = 0;
      $('#vp-rows').innerHTML =
        leagues
          .filter((l) => !league || l === league)
          .map((l) => {
            const list = shown.filter((m) => {
              const d = new Date(m.start_time);
              return (
                m.league === l &&
                (when === 'all' || !!m.is_live === (when === 'live')) &&
                (!day || d.toLocaleDateString('sv-SE') === day) &&
                [m.league, m.home_team, m.away_team].join(' ').toLowerCase().includes(q)
              );
            });
            count += list.length;
            if (!list.length) return '';
            return `<details open class="vp-box"><summary>${esc(l)}　·　${list.length}</summary>${list
              .map((m) => {
                const locked = m.vo_event && (m.is_live || Date.parse(m.start_time) <= Date.now());
                const sel = picks.find((p) => p.match_id === m.id);
                return `<article class="vp-event"><div><small>${m.is_live ? '● ' + live + ' ' + esc(m.score) : new Date(m.start_time).toLocaleString(lang(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small><b>${esc(m.home_team)}</b><b>${esc(m.away_team)}</b></div><div class="vp-odds">${[
                  '1',
                  'X',
                  '2',
                ]
                  .map((p) => {
                    const val = m['odd_' + p.toLowerCase()];
                    return val > 1
                      ? `<button ${locked ? 'disabled' : ''} data-match="${m.id}" data-pick="${p}" class="${sel?.pick === p ? 'on' : ''}">${p} <b>${money(val)}</b></button>`
                      : '';
                  })
                  .join('')}</div></article>`;
              })
              .join('')}</details>`;
          })
          .join('') ||
        '<p class="vp-box">' + t('No matching events', 'Aucun match', 'لا توجد مباريات مطابقة') + '</p>';
      $('#vp-total').textContent = count + ' ' + t('events', 'matchs', 'مباراة');
      ticket();
    }
    root.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      if (d.kind) {
        sport = d.kind;
        league = '';
      }
      if (d.when) when = d.when;
      if (d.league != null) league = d.league;
      if (b.id === 'vp-clear') write([]);
      if (b.id === 'vp-submit') return place();
      if (d.remove != null) write(read().filter((_, i) => i !== +d.remove));
      if (d.match) {
        const m = matches.find((m) => m.id === +d.match),
          p = d.pick,
          items = read(),
          next = items.filter((x) => x.match_id !== m.id);
        if (!items.some((x) => x.match_id === m.id && x.pick === p))
          next.push({
            match_id: m.id,
            pick: p,
            odds: Number(m['odd_' + p.toLowerCase()]),
            match_name: m.home_team + ' vs ' + m.away_team,
            selection_name: p === '1' ? m.home_team : p === '2' ? m.away_team : t('Draw', 'Nul', 'تعادل'),
          });
        write(next);
      }
      draw();
    };
    $('#vp-day').onchange = $('#vp-query').oninput = draw;
    listen(window, 'vp-slip', draw);
    listen(window, 'storage', draw);
    async function load() {
      const v = await api('sports/matches');
      matches = v.matches.sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
      limits = v.limits;
      draw();
    }
    await load();
    const timer = setInterval(() => {
      if (!root.isConnected) return clearInterval(timer);
      load().catch(() => {});
    }, 30000);
  }

  const amount = (symbol = '') =>
    input(
      'amount',
      t('Amount', 'Montant', 'المبلغ') + ' ' + esc(symbol),
      'type="number" min=".00000001" step="any" required',
    );
  const fxDate = ts => esc(new Date(ts).toLocaleString(({fr:'fr-FR',ar:'ar-MA',en:'en-GB'})[lang()]||'fr-FR',
    {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}));
  const fxLine = (rate,ts) => `<p dir="ltr">1 USD ≈ ${money(rate)} MAD · ${fxDate(ts)}<br><small><a href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer" style="color:inherit">Rates By Exchange Rate API</a> · ${t('Daily reference','Référence quotidienne','سعر مرجعي يومي')}</small></p>`;
  const noRate = () => t('Rate unavailable. Refresh later.','Cours indisponible. Réessayez plus tard.','السعر غير متوفر. حدّث الصفحة لاحقاً.');
  async function exchange(ctx) {
    const { root, $ } = ctx;
    const state = await api('wallet/exchange/pending'),
      me = await api('me');
    if (me.mad_wallet) me.wallets.push(me.mad_wallet);
    const names = me.wallets.map(w=>w.currency);
    const preferred = new URLSearchParams(location.search).get('from')==='MAD'?'MAD':cur();
    const src = names.includes(preferred)?preferred:names[0];
    const dest = src==='MAD'?'USDT':'MAD';
    const dst = names.includes(dest)?dest:names.find(x=>x!==src);
    const title = hero(
      t('Exchange', 'Échanger', 'تبديل العملات'),
      t(
        'This swap adds 1× the net amount to any existing wagering requirement before withdrawal.',
        'Le montant net s’ajoute une fois au montant déjà requis pour le retrait.',
        'كيضاف شرط لعب مرة على صافي التحويل فوق شرط الإيداع اللي باقي قبل السحب.',
      ) +
        ' · ' +
        state.fee_percent +
        '%',
      'Swap',
    );
    function pending(p) {
      refresh();
      root.innerHTML =
        title +
        `<section class="vp-box"><h2>${money(p.amount)} ${esc(p.src)} → ${money(p.received)} ${esc(p.dst)}</h2><strong class="vp-clock"></strong><p>${t('Processing. You may leave this page.', 'En cours. Vous pouvez quitter la page.', 'العملية قيد التنفيذ، يمكنك مغادرة الصفحة.')}</p></section>`;
      countdown($('.vp-clock'), p, 'due', async () => {
        const s = await api('wallet/exchange/pending');
        if (!root.isConnected) return;
        if (s.pending)
          return setTimeout(() => {
            if (root.isConnected) pending(s.pending);
          }, 800);
        toast(t('Credited', 'Solde crédité', 'تمت إضافة المبلغ'));
        refresh();
        await exchange(ctx);
      });
    }
    if (state.pending) return pending(state.pending);
    root.innerHTML =
      title +
      `<div class="vp-split"><form class="vp-box"><div class="vp-pair">${select('from', t('From', 'De', 'من'), names, src)}<button type="button" id="vp-invert">⇄</button>${select('to', t('To', 'Vers', 'إلى'), names, dst)}</div>${amount()}<p id="vp-funds"></p><div id="vp-quote"></div>${submit(t('Confirm exchange', 'Confirmer', 'تأكيد الصرف') + ' · 10s')}</form><section class="vp-box"><h2>${t('Balances', 'Soldes', 'الأرصدة')}</h2>${me.wallets.map((w) => row(esc(w.currency), money(w.balance))).join('')}</section></div>`;
    const f = $('form'),
      btn = $('.vp-main');
    let seq = 0,
      quote,
      delay,
      id;
    function prepare() {
      const v = form(f),
        n = ++seq;
      clearTimeout(delay);
      f.elements.amount.step=v.from==='MAD'?'0.01':'any';
      f.elements.amount.min=v.from==='MAD'?'0.01':'0.00000001';
      btn.disabled = true;
      quote = null;
      $('#vp-funds').textContent =
        t('Available', 'Disponible', 'المتاح') +
        ' · ' +
        money(me.wallets.find((w) => w.currency === v.from)?.balance) +
        ' ' +
        v.from;
      $('#vp-quote').textContent = '';
      if (!+v.amount || v.from === v.to) return;
      delay = setTimeout(async () => {
        try {
          const q = await api('wallet/exchange/quote?' + new URLSearchParams(v));
          if (seq !== n) return;
          quote = q;
          id = crypto.randomUUID();
          $('#vp-quote').innerHTML =
            (q.fx_at ? fxLine(q.mad_per_usd,q.fx_at) + `<small dir="ltr"><a style="color:inherit" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">CoinGecko</a> · ${fxDate(q.crypto_at)}</small>` : '') +
            row('1 ' + esc(v.from), Number(q.exchange_rate.toPrecision(10)) + ' ' + esc(v.to)) +
            row(
              t('Fee + rounding', 'Frais + arrondi', 'الرسوم والتقريب') + ' · ' + q.fee_percent + '%',
              money(q.fee_amount) + ' ' + esc(v.to),
            ) +
            row(t('You receive', 'Vous recevez', 'تستلم'), money(q.received_amount) + ' ' + esc(v.to));
          btn.disabled = false;
          if(q.fx_at)delay=setTimeout(()=>{
            if(n!==seq || !root.isConnected || f.dataset.busy) return;
            btn.disabled=true;
            quote=null;
            $('#vp-quote').innerHTML='<button type="button" id="vp-refresh-rate">'+t('Refresh price','Actualiser le cours','تحديث السعر')+'</button>';
            $('#vp-refresh-rate').onclick=prepare;
          },60000);
        } catch (e) {
          if (n === seq)
            $('#vp-quote').textContent =
              e.message === 'QUOTE_UNAVAILABLE'
                ? noRate()
                : e.message;
        }
      }, 400);
    }
    f.oninput = e=>{
      const {from,to}=f.elements;
      if (from.value===to.value && names.length>1 && [from,to].includes(e.target)){
        const other=e.target===from?to:from;
        other.value=names.find(c=>c!==e.target.value && (c==='MAD'||c==='USDT')) || names.find(c=>c!==e.target.value);
      }
      prepare();
    };
    $('#vp-invert').onclick = () => {
      const { from, to } = f.elements;
      [from.value, to.value] = [to.value, from.value];
      prepare();
    };
    prepare();
    f.onsubmit = handle(async () => {
      if (!quote) return;
      btn.disabled = true;
      try {
        pending(await api('wallet/exchange', { ...form(f), expected: quote.received_amount, expected_rate:quote.exchange_rate, expected_fee:quote.fee_percent, id }));
      } catch (e) {
        btn.disabled = false;
        if (['QUOTE_CHANGED','QUOTE_UNAVAILABLE'].includes(e.message)) {
          prepare();
          return toast(e.message==='QUOTE_CHANGED'?t('Price changed. Check again.','Le cours a changé. Vérifiez à nouveau.','تغيّر السعر. راجع المبلغ من جديد.'):noRate());
        }
        throw e;
      }
    });
  }
  async function vault(ctx) {
    const { root, $ } = ctx,
      me = await api('me');
    let action = 'deposit',
      currency = me.wallets.some((w) => w.currency === cur()) ? cur() : me.wallets[0]?.currency;
    function draw() {
      const w = me.wallets.find((w) => w.currency === currency),
        out = action === 'withdraw';
      root.innerHTML =
        hero(
          t('Vault', 'Coffre-fort', 'الصندوق'),
          t(
            'A verified email is required for withdrawals.',
            'E-mail vérifié requis pour les retraits.',
            'السحب يتطلب بريداً إلكترونياً موثّقاً.',
          ),
          currency,
        ) +
        tabs(
          'action',
          [
            ['deposit', t('Move to vault', 'Vers le coffre', 'إلى الصندوق')],
            ['withdraw', t('Move to wallet', 'Vers le portefeuille', 'إلى المحفظة')],
          ],
          action,
        ) +
        `<div class="vp-split"><form class="vp-box">${select(
          'currency',
          t('Currency', 'Devise', 'العملة'),
          me.wallets.map((x) => x.currency),
          currency,
        )}${amount()}<div id="vp-code"></div>${submit(out ? t('Send email code', 'Envoyer le code', 'إرسال الكود') : t('Confirm', 'Confirmer', 'تأكيد'))}</form><div class="vp-box">${row(t('Wallet', 'Portefeuille', 'المحفظة'), money(w?.balance))}${row(t('Vault', 'Coffre', 'الصندوق'), money(w?.vault_balance))}</div></div>`;
      root.querySelectorAll('[data-action]').forEach(
        (btn) =>
          (btn.onclick = () => {
            action = btn.dataset.action;
            draw();
          }),
      );
      const f = $('form');
      f.elements.currency.onchange = (e) => {
        currency = e.target.value;
        draw();
      };
      f.onsubmit = handle(async () => {
        const v = { ...form(f), action };
        if (out && !v.code) {
          await api('wallet/vault/code', v);
          f.elements.amount.readOnly = true;
          $('#vp-code').innerHTML = input(
            'code',
            t('Code valid for 5 min', 'Code valable 5 min', 'الكود صالح 5 دقائق'),
            'inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}"',
          );
          $('.vp-main').textContent = t('Confirm', 'Confirmer', 'تأكيد');
          return;
        }
        await api('wallet/vault', v);
        refresh();
        toast(t('Completed', 'Terminé', 'تم التحويل'));
        await vault(ctx);
      });
    }
    draw();
  }
  async function deposit(ctx) {
    const { root, $ } = ctx,
      [o, me] = await Promise.all([api('wallet/checkout'), api('me')]);
    let mode = o.session || (!o.crypto.length && o.banks.length) ? 'bank' : 'crypto';
    const title = hero(
      t('Deposit', 'Dépôt', 'إيداع'),
      t(
        'Payment requests are verified before credit.',
        'Chaque paiement est vérifié avant crédit.',
        'تتم مراجعة الطلب قبل إضافة الرصيد.',
      ),
    );
    const proof = (bank) =>
      input(
        'screenshot',
        t('Receipt', 'Reçu', 'الوصل'),
        'type="file" accept="image/png,image/jpeg,image/webp" ' +
          (o.policy[bank ? 'bank_required' : 'crypto_required'] ? 'required' : ''),
      );
    const bonus = `<label>${t('Offer', 'Offre', 'العرض')}<select name="bonus_id"><option value="">—</option>${(me.availableDepositBonuses || []).map((b) => `<option value="${b.id}">${esc(b.title)}</option>`).join('')}</select></label>`;
    async function finish(path, fd) {
      const r = await api('wallet/deposit/' + path, fd);
      root.innerHTML =
        title +
        `<div class="vp-box"><h2>${t('Pending review', 'En attente de vérification', 'قيد المراجعة')} #${r.deposit_id}</h2><button id="vp-go">${t('Transactions', 'Transactions', 'المعاملات')}</button></div>`;
      $('#vp-go').onclick = () => location.assign('/transactions');
    }
    function checkout(s) {
      const b = s.bank;
      root.innerHTML =
        title +
        `<div class="vp-split"><div class="vp-box"><small>02 / 03 · ${esc(b.method_name || b.bank_name)}</small><h2>${t('Bank transfer', 'Virement bancaire', 'التحويل البنكي')}</h2>${row(t('Bank', 'Banque', 'البنك'), esc(b.bank_name))}${row('MAD', money(s.mad))}${row('≈ USD', money(+s.usd.toFixed(2)))}${b.credit_currency==='MAD'?fxLine(s.rate,b.fx_at):''}${row(t('Credit after approval','Crédit après validation','الرصيد بعد الموافقة'),b.credit_currency==='MAD'?money(s.mad)+' MAD':money(s.usd)+' USDT')}${row(t('Recipient', 'Bénéficiaire', 'المستفيد'), esc(b.beneficiary_name))}<p>RIB</p><button type="button" id="rib" dir="ltr">${esc(b.rib_number)} ⧉</button><p>${esc(b.vo_instructions)}</p></div><form class="vp-box"><small>03 / 03</small><strong class="vp-clock">15:00</strong><p>${t('Submit before the timer ends.', 'Envoyez avant la fin du délai.', 'أرسل الطلب قبل انتهاء المهلة.')}</p>${input('reference', t('Reference', 'Référence', 'مرجع التحويل'), 'maxlength="100"')}${proof(true)}${submit(t('Submit for review', 'Soumettre', 'إرسال للمراجعة'))}<button type="button" id="vp-cancel">${t('Cancel', 'Annuler', 'إلغاء')}</button></form></div>`;
      $('#rib').onclick = () => copy(b.rib_number);
      $('#vp-cancel').onclick = handle(async () => {
        await api('wallet/checkout/cancel', { id: s.id });
        await deposit(ctx);
      });
      countdown($('.vp-clock'), s, 'expires', async () => {
        toast(t('Expired', 'Délai expiré', 'انتهت المهلة'));
        await deposit(ctx);
      });
      $('form').onsubmit = handle(async (f) => {
        const fd = new FormData(f);
        fd.set('session_id', s.id);
        await finish('fiat', fd);
      });
    }
    function draw() {
      const bank = mode === 'bank',
        items = bank ? o.banks : o.crypto;
      root.innerHTML =
        title +
        tabs(
          'mode',
          [
            ['crypto', t('Crypto', 'Crypto', 'عملات رقمية')],
            ['bank', t('Bank transfer', 'Banque', 'البنك')],
          ],
          mode,
        ) +
        `<div class="vp-split"><section class="vp-box"><button type="button" id="dp-reload">↻ ${t('Refresh', 'Actualiser', 'تحديث')}</button><small>01 / 03</small><h2>${t('Choose a method', 'Choisir un moyen', 'اختر طريقة الدفع')}</h2><div class="vp-cards">${items.map((m, i) => `<button data-i="${i}">${m.vo_image ? `<img src="${esc(m.vo_image)}" alt="">` : `<b style="--h:${(i * 77 + 163) % 360}">${esc((m.currency || m.logo_text || m.bank_name).slice(0, 2))}</b>`}${esc(m.currency || m.bank_name)}<small>${bank ? (o.rate ? money(m.min_mad) + ' – ' + money(m.max_mad) + ' MAD' : 'MAD · —') : esc(m.name)}</small></button>`).join('') || t('No active method', 'Aucune méthode active', 'لا توجد وسيلة مفعلة')}</div></section><form id="vp-payment" class="vp-box"><p>${t('Select a method to continue', 'Sélectionnez un moyen pour continuer', 'اختر وسيلة للمتابعة')}</p></form></div>`;
      $('#dp-reload').onclick = handle(async () => {
        const latest = await api('wallet/checkout');
        Object.assign(o, latest);
        if (o.session) checkout(o.session);
        else draw();
      });
      root.querySelectorAll('[data-mode]').forEach(
        (b) =>
          (b.onclick = () => {
            mode = b.dataset.mode;
            draw();
          }),
      );
      root.querySelectorAll('[data-i]').forEach(
        (b) =>
          (b.onclick = () => {
            root.querySelectorAll('[data-i]').forEach((x) => x.classList.toggle('on', x === b));
            const m = items[+b.dataset.i],
              f = $('#vp-payment');
            if(bank && !o.rate) {
              f.textContent=noRate();
              f.onsubmit = e=>e.preventDefault();
              return;
            }
            if (!bank && !m.networks.length) {
              f.innerHTML = t(
                'No receiving address active',
                'Aucune adresse active',
                'عنوان الاستلام غير مفعّل',
              );
              return;
            }
            f.innerHTML = `<h2>${esc(m.bank_name || m.name)}</h2>${bank ? '' : `<label>${t('Network', 'Réseau', 'الشبكة')}<select name="network">${m.networks.map((n) => `<option value="${esc(n)}">${esc({ TRON: 'TRON · TRC20', 'BNB SmartChain': 'BNB Smart Chain · BEP20', Ethereum: 'Ethereum · ERC20', Solana: 'Solana · SPL', Polygon: 'Polygon · PoS' }[n] || n)}</option>`).join('')}</select></label><section class="dp-address"><small>${t('Deposit address', 'Adresse de dépôt', 'عنوان الإيداع')}</small><code id="vp-address" dir="ltr"></code><button type="button" id="dp-copy">⧉ ${t('Copy address', 'Copier l’adresse', 'نسخ العنوان')}</button></section><p id="dp-network"></p>`}${amount(bank ? 'MAD' : m.currency)}${bank ? fxLine(o.rate,o.fx_at) + '<small>'+ t('Credit after approval in MAD. To play, exchange first. Deposit and swap wagering requirements add up.','Crédit en MAD après validation. Échange requis avant de jouer. Les conditions de mise du dépôt et de l’échange se cumulent.','بعد الموافقة كيتزاد الرصيد فمحفظة MAD. خاصك تصرفو قبل اللعب. شرط اللعب ديال الإيداع والتحويل كيتجمعو.') +'</small>':(o.rate?fxLine(o.rate,o.fx_at):'')}<p id="vp-equiv"></p>${bank ? input('phone', t('Phone', 'Téléphone', 'الهاتف'), 'type="tel" required') : input('tx_id', 'TX ID') + proof(false)}${bonus}${submit(bank ? t('Continue', 'Continuer', 'متابعة') : t('Submit', 'Envoyer', 'إرسال'))}`;
            if (bank) Object.assign(f.elements.amount, { min: m.min_mad, max: m.max_mad, step: '.01' });
            function update() {
              const v = form(f),
                usd = bank ? Number(v.amount)/o.rate : Number(v.amount)*m.rate;
              $('#vp-equiv').textContent = bank
                ? money(v.amount)+' MAD ≈ '+money(+usd.toFixed(2))+' USD'
                : '≈ '+money(usd)+' USD' + (o.rate ? ' · ≈ '+money(+(usd*o.rate).toFixed(2))+' MAD' : '');
              if (!bank) {
                const addr = m.addresses[v.network];
                const chain = f.elements.network.selectedOptions[0].textContent;
                $('#vp-address').textContent = addr;
                $('#dp-copy').onclick = () => copy(addr);
                $('#dp-network').textContent = t(
                  `Send only ${m.currency} via ${chain}.`,
                  `Envoyez uniquement ${m.currency} via ${chain}.`,
                  `أرسل ${m.currency} فقط عبر شبكة ${chain}.`,
                );
              }
            }
            f.oninput = f.onchange = update;
            update();
            if (matchMedia('(max-width: 900px)').matches)
              f.scrollIntoView({ block: 'start', behavior: 'smooth' });
            f.onsubmit = handle(async () => {
              const v = form(f);
              if (bank)
                return checkout(
                  await api('wallet/checkout', {
                    bank_id: m.id,
                    method_id: m.method_id,
                    mad: v.amount, rate:o.rate,
                    phone: v.phone.replace(/\s/g, ''),
                    bonus_id: v.bonus_id,
                  }),
                );
              const fd = new FormData(f);
              fd.set('currency', m.currency);
              await finish('crypto', fd);
            });
          }),
      );
    }
    if (o.session) checkout(o.session);
    else draw();
  }

  async function community(ctx) {
    const { root, $, page } = ctx,
      ref = page === 'referrals',
      me = (await api('me')).user;
    const title = hero(
      ref
        ? t('Refer a friend', 'Inviter un ami', 'دعوة صديق')
        : t('Partner program', 'Espace partenaires', 'برنامج الشركاء'),
      ref
        ? t(
            'Share your personal link and follow registrations.',
            'Partagez votre lien et suivez les inscriptions.',
            'شارك رابطك وتابع التسجيلات.',
          )
        : t(
            'Build campaigns and track performance.',
            'Créez des campagnes et suivez vos résultats.',
            'أنشئ حملات وتابع أداءها.',
          ),
      ref ? 'Friends' : 'Partners',
    );
    if (!ref && me.partner_status !== 'approved') {
      root.innerHTML =
        title +
        `<div class="vp-split"><div class="vp-box"><small>01</small><h2>${t('Application', 'Candidature', 'طلب الشراكة')}</h2>${me.partner_status === 'pending' ? t('Pending review', 'En attente', 'قيد المراجعة') : '<button class="vp-main">' + t('Apply now', 'Envoyer la demande', 'إرسال الطلب') + '</button>'}</div><div class="vp-box"><small>02</small><h2>${t('Campaign links', 'Liens de campagne', 'روابط الحملات')}</h2><p>${t('After approval, create a separate link for each audience.', 'Après validation, créez un lien par audience.', 'بعد القبول، أنشئ رابطاً لكل حملة وتابع النقرات والتسجيلات.')}</p></div></div>`;
      if ($('button'))
        $('button').onclick = handle(async () => {
          await api('partners/request', {});
          await community(ctx);
        });
      return;
    }
    const v = await api(ref ? 'referral/stats' : 'partners/dashboard'),
      list = ref ? (await api('referral/list')).referrals : v.players;
    const balance = ref ? v.claimable : v.partner.balance;
    const btn = (url) => `<button data-copy="${esc(url)}" dir="ltr">${esc(url)}　⧉</button>`;
    root.innerHTML =
      title +
      `<div class="vp-split"><section class="vp-box"><h2>${ref ? t('Invitation', 'Invitation', 'الدعوة') : t('Campaigns', 'Campagnes', 'الحملات')}</h2>${ref ? btn(location.origin + '/?ref=' + encodeURIComponent(v.referral_code || me.referral_code)) : `<form>${input('campaign_name', t('Campaign name', 'Nom de la campagne', 'اسم الحملة'))}${submit(t('Create link', 'Créer un lien', 'إنشاء الرابط'))}</form>${v.links.map((r) => `<p>${esc(r.campaign_name)}</p>${btn(location.origin + '/r/' + encodeURIComponent(r.slug))}`).join('')}`}</section><section class="vp-box"><small>USDT</small><h1>${money(balance)}</h1>${row(t('Commission', 'Commission', 'العمولة'), money(ref ? v.commission_rate : v.partner.commission_rate) + '%')}${row(t('Registrations', 'Inscriptions', 'التسجيلات'), ref ? v.invited_count : v.summary.signups)}${ref ? row(t('Depositors', 'Déposants', 'المودعون'), v.active_depositors_count) : row(t('Clicks', 'Clics', 'النقرات'), v.summary.clicks)}<button class="vp-main" id="vp-claim" ${balance > 0 ? '' : 'disabled'}>${t('Transfer to wallet', 'Vers le portefeuille', 'تحويل إلى المحفظة')}</button></section></div><section class="vp-box"><h2>${t('Registrations', 'Inscriptions', 'التسجيلات')}</h2>${list.map((p) => row(esc(p.username), esc((p.created_at || '').slice(0, 10)))).join('') || '—'}</section>`;
    root.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy)));
    $('#vp-claim').onclick = handle(async () => {
      await api(ref ? 'referral/claim' : 'partners/claim', {});
      refresh();
      await community(ctx);
    });
    if ($('form'))
      $('form').onsubmit = handle(async (f) => {
        await api('partners/links', form(f));
        await community(ctx);
      });
  }
  function mount(page) {
    const root = document.getElementById('vp-page');
    if (!root) return;
    root.dir = lang() === 'ar' ? 'rtl' : 'ltr';
    const clean = [],
      ctx = {
        page,
        root,
        $: (q) => root.querySelector(q),
        listen(el, name, fn) {
          el.addEventListener(name, fn);
          clean.push(() => el.removeEventListener(name, fn));
        },
      };
    window.__voltonCleanupSubpage = () => clean.forEach((f) => f());
    if (!token() && page !== 'sports') {
      root.innerHTML = '<button class="vp-main">' + t('Sign in', 'Connexion', 'تسجيل الدخول') + '</button>';
      root.firstChild.onclick = () => window.openAuthModal?.('login');
      return;
    }
    const render = { sports, exchange, deposit, vault }[page] || community;
    render(ctx).catch((e) => {
      root.innerHTML =
        '<p>' + esc(e.message) + '</p><button>' + t('Retry', 'Réessayer', 'إعادة المحاولة') + '</button>';
      root.querySelector('button').onclick = () => mount(page);
    });
  }
  window.VoltPlus = { t, place, install, copy, mount, api };
})();
