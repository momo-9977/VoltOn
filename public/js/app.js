const state = {
  token: localStorage.getItem('volton_token') || null,
  user: null,
  wallets: [],
  activeRewards: [],
  availableDepositBonuses: [],
  activeCurrency: localStorage.getItem('volton_active_cur') || 'USDT',
  bootstrap: { settings: {}, games: [], promotions: [], sponsors: [], cryptos: [], fiatMethods: [], fiatBanks: [], recentWins: [] },
  currentView: 'home',
  chatRoom: 'Global',
  fiatDepositStep: 1,
  fiatDepositDraft: {}
};

const DISPLAY_FX = {
  USD: { symbol: '$', rate: 1 },
  MAD: { symbol: 'DH ', rate: 10.0 },
  ARS: { symbol: 'ARS ', rate: 1050.0 },
  EUR: { symbol: '€', rate: 0.92 },
  AUCUN: { symbol: '', rate: null }
};

async function api(url, method = 'GET', body = null, isFormData = false) {
  const headers = {};
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  if (!isFormData && body) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers,
    body: isFormData ? body : (body ? JSON.stringify(body) : null)
  });
  return res.json();
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 3600);
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  if (window.innerWidth <= 860) sb.classList.toggle('mobile-open');
  else sb.classList.toggle('collapsed');
}
function toggleSubmenu(id) { document.getElementById(id).classList.toggle('open'); }
function toggleProfileMenu() { document.getElementById('profile-menu').classList.toggle('open'); }
function toggleDrawer(id) {
  document.getElementById(id).classList.toggle('open');
  if (id === 'chat-drawer') loadChatMessages();
  if (id === 'betslip-drawer') renderBetSlip();
}

function formatMoney(usdAmount, rawCryptoAmount = null, currencyCode = 'USDT') {
  const disp = (state.user && state.user.display_currency) || 'USD';
  const fx = DISPLAY_FX[disp] || DISPLAY_FX.USD;
  if (disp === 'AUCUN' && rawCryptoAmount !== null) {
    return `${Number(rawCryptoAmount).toFixed(4)} ${currencyCode}`;
  }
  return `${fx.symbol}${(Number(usdAmount) * fx.rate).toFixed(2)}`;
}

// ================= INITIALIZATION =================
async function initApp() {
  const urlParams = new URLSearchParams(window.location.search);
  const ref = urlParams.get('ref');
  if (ref) localStorage.setItem('volton_ref', ref);

  document.getElementById('sidebar-lang-select').value = currentLang;
  applyLanguage(currentLang);

  const boot = await api('/api/public/bootstrap');
  if (boot && !boot.error) {
    state.bootstrap = boot;
    if (boot.settings.telegram_url) document.getElementById('sidebar-telegram').href = boot.settings.telegram_url;
    if (boot.sponsors && boot.sponsors.length > 0) {
      document.getElementById('sidebar-sponsoring').style.display = 'flex';
    }
  }

  if (state.token) {
    await loadUserState();
  } else {
    updateAuthUI();
  }

  navigate('home');
}

async function loadUserState() {
  const res = await api('/api/me');
  if (!res || res.error) {
    state.token = null;
    localStorage.removeItem('volton_token');
    updateAuthUI();
    return;
  }
  state.user = res.user;
  state.wallets = res.wallets;
  state.activeRewards = res.activeRewards;
  state.availableDepositBonuses = res.availableDepositBonuses;

  if (res.user.language && res.user.language !== currentLang) {
    document.getElementById('sidebar-lang-select').value = res.user.language;
    applyLanguage(res.user.language);
  }
  updateAuthUI();
}

function updateAuthUI() {
  const loggedIn = !!state.user;
  document.getElementById('guest-controls').style.display = loggedIn ? 'none' : 'flex';
  document.getElementById('auth-controls').style.display = loggedIn ? 'flex' : 'none';
  document.getElementById('auth-sidebar-links').style.display = loggedIn ? 'block' : 'none';
  document.getElementById('auth-mybets-link').style.display = loggedIn ? 'block' : 'none';

  if (loggedIn) {
    document.getElementById('menu-username').textContent = state.user.username;
    document.getElementById('menu-vip-tier').textContent = state.user.vip_tier;
    document.getElementById('menu-vip-bar').style.width = `${state.user.vip_pct || 5}%`;
    document.getElementById('menu-vip-pct').textContent = `${Math.round(state.user.vip_pct || 0)}% vers le niveau suivant`;

    const activeWallet = state.wallets.find(w => w.currency === state.activeCurrency) || state.wallets[0] || { currency: 'USDT', balance: 0, bonus_balance: 0, usd_rate: 1 };
    state.activeCurrency = activeWallet.currency;
    document.getElementById('active-currency-badge').textContent = activeWallet.currency;

    const activeUsd = (activeWallet.balance + activeWallet.bonus_balance) * (activeWallet.usd_rate || 1);
    document.getElementById('active-balance-display').textContent = formatMoney(activeUsd, activeWallet.balance + activeWallet.bonus_balance, activeWallet.currency);

    const totalUsd = state.wallets.reduce((sum, w) => sum + ((w.balance + w.bonus_balance) * (w.usd_rate || 1)), 0);
    document.getElementById('menu-total-balance').textContent = formatMoney(totalUsd, totalUsd, 'USD');
  }
}

async function changeLanguage(lang) {
  applyLanguage(lang);
  if (state.token) {
    await api('/api/user/settings', 'POST', { language: lang });
  }
  navigate(state.currentView);
}

// ================= AUTH HANDLERS =================
function openAuthModal(tab = 'login') {
  switchAuthTab(tab);
  const savedRef = localStorage.getItem('volton_ref');
  if (savedRef && document.getElementById('reg-ref')) {
    document.getElementById('reg-ref').value = savedRef;
  }
  openModal('auth-modal');
}

function switchAuthTab(tab) {
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-register').classList.toggle('active', tab === 'register');
  document.getElementById('login-form').style.display = tab === 'login' ? 'block' : 'none';
  document.getElementById('register-form').style.display = tab === 'register' ? 'block' : 'none';
  document.getElementById('auth-modal-title').textContent = tab === 'login' ? 'Connexion à VoltOn' : 'Créer un compte VoltOn';
}

async function handleLogin(e) {
  e.preventDefault();
  const identifier = document.getElementById('login-identifier').value;
  const password = document.getElementById('login-password').value;
  const res = await api('/api/auth/login', 'POST', { identifier, password });
  if (!res || res.error) return showToast(res?.error || 'Identifiants invalides');

  state.token = res.token;
  localStorage.setItem('volton_token', res.token);
  closeModal('auth-modal');
  await loadUserState();
  showToast('Bienvenue sur VoltOn ⚡');
  navigate('home');
}

async function handleRegister(e) {
  e.preventDefault();
  const username = document.getElementById('reg-username').value;
  const email = document.getElementById('reg-email').value;
  const password = document.getElementById('reg-password').value;
  const ref = document.getElementById('reg-ref').value;
  const res = await api('/api/auth/register', 'POST', { username, email, password, ref });
  if (!res || res.error) return showToast(res?.error || 'Erreur lors de l\'inscription');

  state.token = res.token;
  localStorage.setItem('volton_token', res.token);
  closeModal('auth-modal');
  await loadUserState();
  showToast(`Compte créé ! Code de vérification e-mail : ${res.verify_code_preview}`);
  navigate('home');
}

function openLogoutConfirmModal() {
  document.getElementById('profile-menu').classList.remove('open');
  openModal('logout-modal');
}

function confirmLogout() {
  closeModal('logout-modal');
  state.token = null;
  state.user = null;
  state.wallets = [];
  localStorage.removeItem('volton_token');
  updateAuthUI();
  showToast('Vous avez été déconnecté.');
  navigate('home');
}

// ================= NAVIGATION & VIEWS =================
function filterCasino(category) {
  navigate('home', category);
}

async function navigate(viewName, param = null) {
  state.currentView = viewName;
  const view = document.getElementById('main-view');

  if (viewName === 'home') {
    let games = state.bootstrap.games || [];
    if (param === 'popular') games = games.filter(g => g.is_popular);
    else if (param === 'new') games = games.filter(g => g.is_new);
    else if (param === 'bonus_buy') games = games.filter(g => g.has_bonus_buy);
    else if (param && param !== 'recent') games = games.filter(g => g.category === param);

    const wins = state.bootstrap.recentWins || [];
    view.innerHTML = `
      <div class="hero-banner">
        <div>
          <div class="hero-title" data-i18n="hero_headline">${t('hero_headline')}</div>
          <p style="color:var(--text-secondary);font-size:14px;max-width:560px;margin-bottom:16px;" data-i18n="hero_sub">${t('hero_sub')}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${state.user
              ? `<button class="btn btn-accent" onclick="openWalletModal('deposit')">⚡ ${t('deposit')}</button>
                 <button class="btn btn-dark" onclick="navigate('sports', 'football')">⚽ ${t('sports')}</button>`
              : `<button class="btn btn-accent" onclick="openAuthModal('register')">⚡ ${t('register')}</button>
                 <button class="btn btn-dark" onclick="openAuthModal('login')">${t('login')}</button>`
            }
          </div>
        </div>
        <div style="font-size:74px;">⚡🎰</div>
      </div>

      ${wins.length > 0 ? `
        <div style="font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:8px;">🔥 DERNIERS GAINS EN DIRECT</div>
        <div class="wins-ticker">
          ${wins.map(w => `
            <div class="win-chip">
              <div style="font-weight:800;color:var(--accent);">${w.game_name}</div>
              <div style="color:var(--text-secondary);">${w.username}</div>
              <div style="color:var(--success);font-weight:700;">+${Number(w.payout).toFixed(2)} ${w.currency}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <h3>🎰 ${param ? param.toUpperCase() : 'Jeux VoltOn Originals & Slots'}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-dark" onclick="navigate('home')">Tout</button>
          <button class="btn btn-sm btn-dark" onclick="navigate('home','slots')">Slots</button>
          <button class="btn btn-sm btn-dark" onclick="navigate('home','crash')">Crash</button>
          <button class="btn btn-sm btn-dark" onclick="navigate('home','roulette')">Roulette</button>
        </div>
      </div>

      <div class="games-grid">
        ${games.map(g => `
          <div class="game-card" onclick="openGameArena('${g.slug}')">
            <div class="game-cover" style="background:${g.image_color};">
              ${g.is_new ? '<span class="game-badge">NOUVEAU</span>' : (g.has_bonus_buy ? '<span class="game-badge">BONUS BUY</span>' : '')}
              <span>${g.icon}</span>
            </div>
            <div class="game-info">
              <div class="game-title">${g.name}</div>
              <div class="game-meta">
                <span>${g.provider}</span>
                <span style="color:var(--success);">● ${g.players_online}</span>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } else if (viewName === 'sports') {
    await renderSportsView(param || 'football');
  } else if (viewName === 'promotions') {
    const promos = state.bootstrap.promotions || [];
    view.innerHTML = `
      <h2 style="margin-bottom:16px;">🏆 Promotions & Tirages au Sort VoltOn</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;">
        ${promos.map(p => `
          <div class="card" style="border-color:rgba(198,241,53,0.3);">
            <span style="background:var(--accent);color:#000;font-size:10px;font-weight:900;padding:3px 8px;border-radius:6px;">${p.badge}</span>
            <h3 style="margin:10px 0 4px;">${p.title}</h3>
            <div style="font-size:22px;font-weight:900;color:var(--accent);margin-bottom:6px;">${p.prize_pool}</div>
            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">${p.subtitle}</p>
            <p style="font-size:12px;color:var(--text-primary);">${p.description}</p>
          </div>
        `).join('')}
      </div>
    `;
  } else if (viewName === 'rewards') {
    if (!state.token) return openAuthModal('login');
    await loadUserState();
    view.innerHTML = `
      <h2 style="margin-bottom:16px;">🎁 ${t('rewards')} & Code de Réduction</h2>
      <div class="card">
        <label>Entrer un code promo / code de réduction (Ex: VOLT5SPINS)</label>
        <div style="display:flex;gap:10px;margin-top:6px;">
          <input type="text" id="promo-code-input" placeholder="Entrez votre code ici..." />
          <button class="btn btn-accent" onclick="claimPromoCode()">${t('claim')}</button>
        </div>
      </div>
      <h3 style="margin:16px 0 10px;">Récompenses disponibles (${state.activeRewards.length})</h3>
      ${state.activeRewards.length === 0 ? '<div class="card" style="color:var(--text-secondary);">Aucune récompense active pour le moment.</div>' : state.activeRewards.map(r => `
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;border-color:var(--accent);">
          <div>
            <strong style="color:var(--accent);font-size:15px;">${r.title}</strong>
            <div style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">
              ${r.reward_type === 'free_spins'
                ? `Tours restants: <strong>${r.free_spins_left}</strong> • Jeu: <strong>${r.game_slug}</strong>`
                : `Montant Bonus: <strong>$${r.bonus_amount}</strong> • Mise requise: <strong>$${r.wagering_progress.toFixed(2)} / $${r.wagering_required.toFixed(2)}</strong> (x${r.wagering_multiplier})`}
              • Gain Max Retirable: <strong>$${r.max_win_cap}</strong>
            </div>
            <div style="font-size:11px;color:var(--warning);margin-top:3px;">Expire le : ${new Date(r.expires_at).toLocaleString()}</div>
          </div>
          ${r.reward_type === 'free_spins' ? `<button class="btn btn-accent btn-sm" onclick="openGameArena('${r.game_slug}')">🎰 Jouer maintenant</button>` : ''}
        </div>
      `).join('')}
    `;
  } else if (viewName === 'elite-club') {
    const tiers = [
      { name: 'Bronze I - III', xp: '100 - 1,500 XP', perks: 'Rakeback Instantané, Bonus Hebdomadaire, Tournois Bronze' },
      { name: 'Argent I - III', xp: '1,500 - 24,000 XP', perks: 'Bonus de montée de niveau, Bonus Mensuel, Reload quotidien' },
      { name: 'Or I - III', xp: '24,000 - 240,000 XP', perks: 'Rakeback boosté, Retraits prioritaires, Cadeaux exclusifs' },
      { name: 'Platine I - VI', xp: '240,000 - 24M XP', perks: 'Hôte VIP dédié, Bonus sur mesure, Limites élevées' },
      { name: 'Diamant', xp: '24,000,000+ XP', perks: 'Avantages illimités, Voyages VIP, Cashback maximal' }
    ];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">👑 VoltOn Elite Club VIP</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;">
        ${tiers.map(tier => `
          <div class="card">
            <h3 style="color:var(--accent);margin-bottom:4px;">${tier.name}</h3>
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">Requis: ${tier.xp}</div>
            <p style="font-size:13px;">${tier.perks}</p>
          </div>
        `).join('')}
      </div>
    `;
  } else if (viewName === 'referrals') {
    if (!state.token) return openAuthModal('login');
    const refData = await api('/api/referral/stats');
    const link = `${window.location.origin}/?ref=${refData.referral_code}`;
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">👥 Parrainez & Gagnez</h2>
      <div class="card">
        <label>Votre lien d'invitation personnel</label>
        <div style="display:flex;gap:8px;margin-top:6px;">
          <input type="text" readonly value="${link}" id="my-ref-link" />
          <button class="btn btn-accent" onclick="navigator.clipboard.writeText(document.getElementById('my-ref-link').value);showToast('Lien copié !')">Copier</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;">
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Prêt à réclamer</div>
          <div style="font-size:26px;font-weight:900;color:var(--accent);margin:6px 0;">$${refData.claimable}</div>
          <button class="btn btn-accent btn-sm" onclick="claimReferralRewards()">Récupérer</button>
        </div>
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Total gagné</div>
          <div style="font-size:26px;font-weight:900;margin:6px 0;">$${refData.total_earned}</div>
        </div>
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Amis parrainés</div>
          <div style="font-size:26px;font-weight:900;margin:6px 0;">${refData.invited_count}</div>
        </div>
      </div>
    `;
  } else if (viewName === 'transactions') {
    if (!state.token) return openAuthModal('login');
    const res = await api('/api/transactions');
    const txs = res?.transactions || [];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">📜 ${t('transactions')}</h2>
      <div class="card table-wrap">
        <table>
          <thead>
            <tr><th>Réf</th><th>Type</th><th>Devise</th><th>Montant</th><th>Détails</th><th>Statut</th><th>Date</th></tr>
          </thead>
          <tbody>
            ${txs.map(tx => `
              <tr>
                <td><strong>${tx.reference_id}</strong></td>
                <td>${tx.type}</td>
                <td>${tx.currency}</td>
                <td style="color:${tx.amount >= 0 ? 'var(--success)' : 'var(--danger)'};font-weight:700;">${tx.amount}</td>
                <td>${tx.details}</td>
                <td><span style="color:var(--accent);">${tx.status}</span></td>
                <td>${new Date(tx.created_at).toLocaleString()}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else if (viewName === 'my-bets') {
    if (!state.token) return openAuthModal('login');
    const res = await api('/api/my-bets');
    const cBets = res?.casinoBets || [];
    const sBets = res?.sportsBets || [];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">🎲 ${t('my_bets')}</h2>
      <h3 style="margin-bottom:10px;">Paris Sportifs (${sBets.length})</h3>
      ${sBets.map(b => `
        <div class="card">
          <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
            <strong>Ticket #${b.id} (${b.bet_type.toUpperCase()})</strong>
            <span style="color:${b.status === 'won' ? 'var(--success)' : b.status === 'lost' ? 'var(--danger)' : 'var(--warning)'};font-weight:800;">${b.status.toUpperCase()}</span>
          </div>
          ${b.selections.map(s => `<div style="font-size:12.5px;color:var(--text-secondary);">• ${s.match_name} — Choix: <strong>${s.pick}</strong> (@${s.odd})</div>`).join('')}
          <div style="margin-top:8px;font-size:13px;">Mise: <strong>${b.stake} ${b.currency}</strong> • Cote: <strong>${b.total_odds}</strong> • Gain potentiel: <strong style="color:var(--accent);">${b.potential_win} ${b.currency}</strong></div>
        </div>
      `).join('')}

      <h3 style="margin:18px 0 10px;">Mises Casino (${cBets.length})</h3>
      <div class="card table-wrap">
        <table>
          <thead><tr><th>Jeu</th><th>Mise</th><th>Multiplicateur</th><th>Paiement</th><th>Date</th></tr></thead>
          <tbody>
            ${cBets.map(c => `
              <tr>
                <td><strong>${c.game_name}</strong></td>
                <td>${c.bet_amount} ${c.currency}</td>
                <td>${c.multiplier}x</td>
                <td style="color:${c.payout > 0 ? 'var(--success)' : 'var(--text-secondary)'};">${c.payout} ${c.currency}</td>
                <td>${new Date(c.created_at).toLocaleString()}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else if (viewName === 'sponsors') {
    const sponsors = state.bootstrap.sponsors || [];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">🤝 ${t('sponsoring')}</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;">
        ${sponsors.map(s => `
          <div class="card">
            <div style="font-size:32px;margin-bottom:8px;">${s.logo_url}</div>
            <h3>${s.name}</h3>
            <p style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${s.subtitle}</p>
          </div>
        `).join('')}
      </div>
    `;
  }
}

// ================= CURRENCY & DISPLAY CURRENCY MODAL =================
function openCurrencyModal() {
  document.getElementById('profile-menu').classList.remove('open');
  document.getElementById('display-currency-select').value = (state.user && state.user.display_currency) || 'USD';
  renderCurrencyList();
  openModal('currency-modal');
}

function renderCurrencyList() {
  const q = (document.getElementById('currency-search').value || '').toLowerCase();
  const hideZero = document.getElementById('hide-zero-toggle').checked;
  const list = document.getElementById('currency-list');

  const filtered = state.wallets.filter(w => {
    if (q && !w.currency.toLowerCase().includes(q) && !w.name.toLowerCase().includes(q)) return false;
    if (hideZero && (w.balance + w.bonus_balance) <= 0) return false;
    return true;
  });

  list.innerHTML = filtered.map(w => {
    const isSelected = w.currency === state.activeCurrency;
    const totalUsd = (w.balance + w.bonus_balance) * (w.usd_rate || 1);
    return `
      <div onclick="selectActiveCurrency('${w.currency}')" style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:${isSelected ? 'rgba(198,241,53,0.12)' : 'var(--bg-input)'};border:1px solid ${isSelected ? 'var(--accent)' : 'var(--border-color)'};border-radius:10px;cursor:pointer;">
        <div>
          <strong>${w.currency}</strong> <span style="font-size:12px;color:var(--text-secondary);">(${w.name})</span>
          <div style="font-size:11px;color:var(--text-secondary);">Solde: ${Number(w.balance).toFixed(4)} • Bonus: ${Number(w.bonus_balance).toFixed(4)}</div>
        </div>
        <div style="text-align:end;">
          <strong style="color:var(--accent);">${formatMoney(totalUsd, w.balance + w.bonus_balance, w.currency)}</strong>
        </div>
      </div>
    `;
  }).join('');
}

function selectActiveCurrency(cur) {
  state.activeCurrency = cur;
  localStorage.setItem('volton_active_cur', cur);
  updateAuthUI();
  closeModal('currency-modal');
}

async function updateDisplayCurrency(val) {
  if (state.user) {
    state.user.display_currency = val;
    await api('/api/user/settings', 'POST', { display_currency: val });
    updateAuthUI();
    renderCurrencyList();
  }
}

// ================= WALLET MODAL (DEPOSIT, BUY, TIP, EXCHANGE) =================
function openWalletModal(tab = 'deposit') {
  document.getElementById('profile-menu').classList.remove('open');
  state.fiatDepositStep = 1;
  switchWalletTab(tab);
  openModal('wallet-modal');
}

function switchWalletTab(tab) {
  ['deposit', 'buy', 'tip', 'exchange'].forEach(tName => {
    document.getElementById(`wtab-${tName}`).classList.toggle('active', tName === tab);
  });
  const body = document.getElementById('wallet-modal-body');

  if (tab === 'deposit') {
    body.innerHTML = `
      <div class="tabs">
        <button class="tab-btn active" id="dep-sub-fiat" onclick="renderDepositSubtab('fiat')">💵 ${t('fiat_currency')}</button>
        <button class="tab-btn" id="dep-sub-crypto" onclick="renderDepositSubtab('crypto')">🪙 ${t('crypto_currency')}</button>
      </div>
      <div id="deposit-sub-body"></div>
    `;
    renderDepositSubtab('fiat');
  } else if (tab === 'buy') {
    body.innerHTML = `
      <div class="card">
        <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">Achetez instantanément des cryptos via Visa / Mastercard / Apple Pay.</p>
        <div style="margin-bottom:12px;">
          <label>Montant en USD ($)</label>
          <input type="number" id="buy-usd" value="50" />
        </div>
        <div style="margin-bottom:12px;">
          <label>Crypto à recevoir</label>
          <select id="buy-crypto">
            ${state.bootstrap.cryptos.map(c => `<option value="${c.currency}">${c.currency} — ${c.name}</option>`).join('')}
          </select>
        </div>
        <button class="btn btn-accent btn-block" onclick="showToast('Redirection vers la passerelle sécurisée MoonPay / Banxa...')">Continuer l'achat</button>
      </div>
    `;
  } else if (tab === 'tip') {
    const minTip = state.bootstrap.settings.min_tip_usd || 10;
    body.innerHTML = `
      <form onsubmit="submitTip(event)">
        <div style="background:rgba(198,241,53,0.1);border:1px solid var(--accent);padding:10px;border-radius:8px;font-size:12.5px;margin-bottom:12px;">
          Montant minimum de transfert (Pourboire) : <strong>$${minTip} USD</strong>
        </div>
        <div style="margin-bottom:12px;">
          <label>Nom d'utilisateur du destinataire</label>
          <input type="text" id="tip-username" required placeholder="Ex: AtlasKing" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
          <div>
            <label>Devise</label>
            <select id="tip-currency">
              ${state.bootstrap.cryptos.map(c => `<option value="${c.currency}">${c.currency}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Montant</label>
            <input type="number" step="0.01" id="tip-amount" required value="10" />
          </div>
        </div>
        <button type="submit" class="btn btn-accent btn-block">🎁 Envoyer le pourboire</button>
      </form>
    `;
  } else if (tab === 'exchange') {
    body.innerHTML = `
      <form onsubmit="submitExchange(event)">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>De (Source)</label>
            <select id="ex-from">
              ${state.bootstrap.cryptos.map(c => `<option value="${c.currency}">${c.currency}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Vers (Cible)</label>
            <select id="ex-to">
              ${state.bootstrap.cryptos.map((c, i) => `<option value="${c.currency}" ${i===1?'selected':''}>${c.currency}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-bottom:14px;">
          <label>Montant à échanger</label>
          <input type="number" step="0.0001" id="ex-amount" required placeholder="0.00" />
        </div>
        <button type="submit" class="btn btn-accent btn-block">🔄 Échanger instantanément (0% frais)</button>
      </form>
    `;
  }
}

function renderDepositSubtab(sub) {
  document.getElementById('dep-sub-fiat').classList.toggle('active', sub === 'fiat');
  document.getElementById('dep-sub-crypto').classList.toggle('active', sub === 'crypto');
  const container = document.getElementById('deposit-sub-body');

  if (sub === 'fiat') {
    const methods = state.bootstrap.fiatMethods || [];
    const bonuses = state.availableDepositBonuses || [];
    if (state.fiatDepositStep === 1) {
      container.innerHTML = `
        <div style="margin-bottom:12px;">
          <label>Devise fiduciaire</label>
          <select id="fiat-cur">
            <option value="MAD">MAD — Dirham Marocain</option>
            <option value="TND">TND — Dinar Tunisien</option>
            <option value="DZD">DZD — Dinar Algérien</option>
            <option value="USD">USD — Dollar Américain</option>
          </select>
        </div>
        <div style="margin-bottom:12px;">
          <label>Méthode de paiement</label>
          <select id="fiat-method">
            ${methods.map(m => `<option value="${m.name}">${m.name} (Min: ${m.min_amount} - Max: ${m.max_amount})</option>`).join('')}
          </select>
        </div>
        <div style="margin-bottom:12px;">
          <label>Montant du dépôt</label>
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px;">
            <button type="button" class="btn btn-dark btn-sm" onclick="document.getElementById('fiat-amount').value=100">100</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="document.getElementById('fiat-amount').value=200">200</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="document.getElementById('fiat-amount').value=500">500</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="document.getElementById('fiat-amount').value=1000">1000</button>
          </div>
          <input type="number" id="fiat-amount" value="200" required />
        </div>
        <div style="margin-bottom:12px;">
          <label>Numéro de téléphone</label>
          <input type="text" id="fiat-phone" value="${state.user?.phone || ''}" placeholder="+212 6XX XXX XXX" required />
        </div>
        <div style="margin-bottom:14px;">
          <label>Sélectionner un Bonus de dépôt</label>
          <select id="fiat-bonus">
            <option value="">Je ne veux pas de bonus</option>
            ${bonuses.map(b => `<option value="${b.id}">${b.title} (${b.bonus_percent > 0 ? '+'+b.bonus_percent+'%' : '$'+b.bonus_amount})</option>`).join('')}
          </select>
        </div>
        <button class="btn btn-accent btn-block" onclick="goToFiatStep2()">Continuer →</button>
      `;
    } else {
      const banks = state.bootstrap.fiatBanks || [];
      const firstBank = banks[0] || { bank_name: 'CIH Bank', beneficiary_name: 'VOLTON DIGITAL', rib_number: '230 780 000000000000' };
      container.innerHTML = `
        <form onsubmit="submitFiatDeposit(event)">
          <div class="card" style="background:var(--bg-input);border-color:var(--accent);">
            <div style="margin-bottom:10px;">
              <label>Choisir la banque destinataire</label>
              <select id="fiat-bank-select" onchange="updateSelectedBankDetails()">
                ${banks.map((b, i) => `<option value="${i}">${b.bank_name}</option>`).join('')}
              </select>
            </div>
            <div style="font-size:12.5px;margin-bottom:6px;">
              <span style="color:var(--text-secondary);">Nom du compte bénéficiaire :</span><br/>
              <strong id="bank-ben-name" style="color:var(--accent);">${firstBank.beneficiary_name}</strong>
            </div>
            <div style="font-size:12.5px;">
              <span style="color:var(--text-secondary);">Numéro de compte bénéficiaire (RIB) :</span><br/>
              <strong id="bank-ben-rib" style="font-family:monospace;font-size:14px;">${firstBank.rib_number}</strong>
              <button type="button" class="btn btn-dark btn-sm" style="margin-inline-start:8px;" onclick="navigator.clipboard.writeText(document.getElementById('bank-ben-rib').textContent);showToast('RIB copié !')">Copier RIB</button>
            </div>
          </div>

          <div style="margin-bottom:10px;">
            <label>Votre nom complet (Compte émetteur)</label>
            <input type="text" id="fiat-sender-name" required placeholder="Nom et Prénom" />
          </div>
          <div style="margin-bottom:10px;">
            <label>Votre numéro de compte / RIB (Optionnel)</label>
            <input type="text" id="fiat-sender-rib" placeholder="Votre RIB" />
          </div>
          <div style="margin-bottom:14px;">
            <label>Importer une capture d'écran du reçu (Max 20 Mo)</label>
            <input type="file" id="fiat-screenshot" accept="image/*" required />
          </div>
          <div style="display:flex;gap:10px;">
            <button type="button" class="btn btn-dark" onclick="state.fiatDepositStep=1;renderDepositSubtab('fiat')">← Retour</button>
            <button type="submit" class="btn btn-accent btn-block">Soumettre le dépôt</button>
          </div>
        </form>
      `;
    }
  } else {
    const cryptos = state.bootstrap.cryptos || [];
    const first = cryptos[0];
    container.innerHTML = `
      <form onsubmit="submitCryptoDeposit(event)">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>Crypto-monnaie</label>
            <select id="crypto-dep-cur" onchange="updateCryptoDepositNetwork()">
              ${cryptos.map(c => `<option value="${c.currency}">${c.currency} — ${c.name}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Réseau (Network)</label>
            <select id="crypto-dep-net" onchange="updateCryptoDepositAddress()">
              ${(first?.networks || ['TRON']).map(n => `<option value="${n}">${n}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="card" style="background:var(--bg-input);text-align:center;">
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">Adresse de dépôt officielle VoltOn</div>
          <div id="crypto-dep-addr" style="font-family:monospace;font-size:13px;word-break:break-all;color:var(--accent);font-weight:700;margin-bottom:8px;">
            ${first?.addresses?.[first.networks[0]] || ''}
          </div>
          <button type="button" class="btn btn-dark btn-sm" onclick="navigator.clipboard.writeText(document.getElementById('crypto-dep-addr').textContent.trim());showToast('Adresse copiée !')">📋 Copier l'adresse</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>Montant envoyé</label>
            <input type="number" step="0.0001" id="crypto-dep-amt" required placeholder="50" />
          </div>
          <div>
            <label>Hash / TxID de transaction</label>
            <input type="text" id="crypto-dep-txid" required placeholder="0x... ou hash TRON" />
          </div>
        </div>
        <button type="submit" class="btn btn-accent btn-block">J'ai effectué le transfert</button>
      </form>
    `;
  }
}

function goToFiatStep2() {
  state.fiatDepositDraft = {
    currency: document.getElementById('fiat-cur').value,
    method_name: document.getElementById('fiat-method').value,
    amount: document.getElementById('fiat-amount').value,
    phone: document.getElementById('fiat-phone').value,
    bonus_id: document.getElementById('fiat-bonus').value
  };
  state.fiatDepositStep = 2;
  renderDepositSubtab('fiat');
}

function updateSelectedBankDetails() {
  const idx = document.getElementById('fiat-bank-select').value;
  const bank = state.bootstrap.fiatBanks[idx];
  if (bank) {
    document.getElementById('bank-ben-name').textContent = bank.beneficiary_name;
    document.getElementById('bank-ben-rib').textContent = bank.rib_number;
  }
}

async function submitFiatDeposit(e) {
  e.preventDefault();
  const idx = document.getElementById('fiat-bank-select').value;
  const bank = state.bootstrap.fiatBanks[idx];
  const fd = new FormData();
  fd.append('currency', state.fiatDepositDraft.currency);
  fd.append('method_name', state.fiatDepositDraft.method_name);
  fd.append('amount', state.fiatDepositDraft.amount);
  fd.append('phone', state.fiatDepositDraft.phone);
  fd.append('bonus_id', state.fiatDepositDraft.bonus_id);
  fd.append('bank_selected', bank ? bank.bank_name : 'Bank Transfer');
  fd.append('sender_name', document.getElementById('fiat-sender-name').value);
  fd.append('sender_rib', document.getElementById('fiat-sender-rib').value);
  const fileInput = document.getElementById('fiat-screenshot');
  if (fileInput.files[0]) fd.append('screenshot', fileInput.files[0]);

  const res = await api('/api/wallet/deposit/fiat', 'POST', fd, true);
  if (!res || res.error) return showToast(res?.error || 'Erreur lors du dépôt');
  closeModal('wallet-modal');
  showToast('✅ Demande de dépôt envoyée avec succès !');
}

function updateCryptoDepositNetwork() {
  const cur = document.getElementById('crypto-dep-cur').value;
  const c = state.bootstrap.cryptos.find(x => x.currency === cur);
  const netSel = document.getElementById('crypto-dep-net');
  netSel.innerHTML = (c?.networks || []).map(n => `<option value="${n}">${n}</option>`).join('');
  updateCryptoDepositAddress();
}

function updateCryptoDepositAddress() {
  const cur = document.getElementById('crypto-dep-cur').value;
  const net = document.getElementById('crypto-dep-net').value;
  const c = state.bootstrap.cryptos.find(x => x.currency === cur);
  document.getElementById('crypto-dep-addr').textContent = c?.addresses?.[net] || '';
}

async function submitCryptoDeposit(e) {
  e.preventDefault();
  const res = await api('/api/wallet/deposit/crypto', 'POST', {
    currency: document.getElementById('crypto-dep-cur').value,
    network: document.getElementById('crypto-dep-net').value,
    amount: document.getElementById('crypto-dep-amt').value,
    tx_id: document.getElementById('crypto-dep-txid').value
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  closeModal('wallet-modal');
  showToast('✅ Dépôt crypto soumis pour validation !');
}

async function submitTip(e) {
  e.preventDefault();
  const res = await api('/api/wallet/tip', 'POST', {
    recipient_username: document.getElementById('tip-username').value,
    currency: document.getElementById('tip-currency').value,
    amount: document.getElementById('tip-amount').value
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur lors du transfert');
  closeModal('wallet-modal');
  await loadUserState();
  showToast('🎁 Pourboire envoyé avec succès !');
}

async function submitExchange(e) {
  e.preventDefault();
  const res = await api('/api/wallet/exchange', 'POST', {
    from_currency: document.getElementById('ex-from').value,
    to_currency: document.getElementById('ex-to').value,
    amount: document.getElementById('ex-amount').value
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur lors de l\'échange');
  closeModal('wallet-modal');
  await loadUserState();
  showToast(`🔄 Échange réussi : +${res.received_amount}`);
}

// ================= WITHDRAW MODAL (WAGER & EMAIL LOCKED) =================
async function openWithdrawModal() {
  document.getElementById('profile-menu').classList.remove('open');
  openModal('withdraw-modal');
  const body = document.getElementById('withdraw-modal-body');
  body.innerHTML = '<p>Vérification de votre éligibilité au retrait...</p>';

  const elig = await api('/api/wallet/withdraw/eligibility');
  if (!elig) return;

  // 1. Check Email Verification
  if (!elig.email_verified) {
    body.innerHTML = `
      <div style="text-align:center;padding:20px;">
        <div style="font-size:46px;margin-bottom:10px;">📧</div>
        <h3 style="color:var(--warning);margin-bottom:8px;">Vérification E-mail Requise</h3>
        <p style="color:var(--text-secondary);font-size:14px;margin-bottom:16px;" data-i18n="email_verify_required">${t('email_verify_required')}</p>
        <button class="btn btn-accent" onclick="closeModal('withdraw-modal');openSettingsModal();">Aller dans Paramètres pour vérifier</button>
      </div>
    `;
    return;
  }

  // 2. Check 100% Deposit Wagering Requirement BEFORE showing address/IBAN form
  if (!elig.wager_unlocked) {
    const pct = elig.deposit_wager_required > 0 ? Math.min(100, Math.round((elig.deposit_wagered / elig.deposit_wager_required) * 100)) : 0;
    body.innerHTML = `
      <div style="text-align:center;padding:22px;background:var(--bg-input);border:1px solid var(--warning);border-radius:14px;">
        <div style="font-size:48px;margin-bottom:10px;">🔒</div>
        <h3 style="color:var(--warning);margin-bottom:8px;" data-i18n="wager_lock_title">${t('wager_lock_title')}</h3>
        <p style="color:var(--text-secondary);font-size:14px;max-width:460px;margin:0 auto 16px;" data-i18n="wager_lock_msg">
          ${t('wager_lock_msg')}
        </p>
        <div style="max-width:400px;margin:0 auto 14px;">
          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">
            <span>Progression de mise</span>
            <strong style="color:var(--accent);">$${Number(elig.deposit_wagered).toFixed(2)} / $${Number(elig.deposit_wager_required).toFixed(2)} (${pct}%)</strong>
          </div>
          <div class="progress-bar" style="height:10px;"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div style="font-size:12px;color:var(--danger);margin-top:8px;">
            Montant restant à jouer : <strong>$${Number(elig.remaining_wager).toFixed(2)} USD</strong>
          </div>
        </div>
        <button class="btn btn-accent" onclick="closeModal('withdraw-modal');navigate('home');">🎰 Jouer maintenant</button>
      </div>
    `;
    return;
  }

  // Unlocked! Render Fiat (USD only) & Crypto Withdrawal tabs
  body.innerHTML = `
    <div class="tabs">
      <button class="tab-btn active" id="wdr-tab-crypto" onclick="renderWithdrawSubtab('crypto')">🪙 ${t('crypto_currency')}</button>
      <button class="tab-btn" id="wdr-tab-fiat" onclick="renderWithdrawSubtab('fiat')">💵 ${t('fiat_currency')} (USD)</button>
    </div>
    <div id="withdraw-sub-body"></div>
  `;
  renderWithdrawSubtab('crypto');
}

function renderWithdrawSubtab(sub) {
  document.getElementById('wdr-tab-crypto').classList.toggle('active', sub === 'crypto');
  document.getElementById('wdr-tab-fiat').classList.toggle('active', sub === 'fiat');
  const box = document.getElementById('withdraw-sub-body');

  if (sub === 'fiat') {
    box.innerHTML = `
      <form onsubmit="submitWithdraw(event, 'fiat')">
        <div style="margin-bottom:12px;">
          <label>Devise de retrait fiduciaire</label>
          <input type="text" value="USD ($)" readonly />
        </div>
        <div style="margin-bottom:12px;">
          <label>Méthode de retrait</label>
          <select id="wdr-fiat-method">
            <option value="VoltOn Vault">VoltOn Vault (Illimité ∞ • Instantané)</option>
            <option value="Bank Transfer">Virement Bancaire (Bank Transfer)</option>
            <option value="Bank to Bank">Bank to Bank</option>
          </select>
        </div>
        <div style="margin-bottom:12px;">
          <label>Montant (USD)</label>
          <input type="number" step="0.01" id="wdr-fiat-amount" required placeholder="50.00" />
        </div>
        <div style="margin-bottom:12px;">
          <label>IBAN / Numéro de compte</label>
          <input type="text" id="wdr-fiat-iban" required placeholder="IBAN ou identifiant Vault" />
        </div>
        <div style="margin-bottom:14px;">
          <label>Nom du titulaire du compte</label>
          <input type="text" id="wdr-fiat-holder" required placeholder="Nom complet" />
        </div>
        <button type="submit" class="btn btn-accent btn-block">Confirmer le retrait USD</button>
      </form>
    `;
  } else {
    const cryptos = state.bootstrap.cryptos || [];
    const first = cryptos[0];
    box.innerHTML = `
      <form onsubmit="submitWithdraw(event, 'crypto')">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>Crypto-monnaie</label>
            <select id="wdr-crypto-cur" onchange="updateWithdrawCryptoMeta()">
              ${cryptos.map(c => `<option value="${c.currency}">${c.currency}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Réseau</label>
            <select id="wdr-crypto-net">
              ${(first?.networks || ['TRON']).map(n => `<option value="${n}">${n}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <label>Adresse de réception</label>
          <div style="display:flex;gap:8px;">
            <input type="text" id="wdr-crypto-addr" required placeholder="Collez votre adresse portefeuille..." />
            <button type="button" class="btn btn-dark" onclick="pasteWithdrawAddress()">📋 Coller</button>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <label>Montant à retirer</label>
          <input type="number" step="0.0001" id="wdr-crypto-amt" required placeholder="0.00" />
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:6px;">
            <button type="button" class="btn btn-dark btn-sm" onclick="setWithdrawPct(0)">min</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="setWithdrawPct(0.25)">25%</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="setWithdrawPct(0.5)">50%</button>
            <button type="button" class="btn btn-dark btn-sm" onclick="setWithdrawPct(1)">Max</button>
          </div>
        </div>
        <div class="card" style="background:var(--bg-input);font-size:12.5px;">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <span style="color:var(--text-secondary);">Retrait minimum :</span>
            <strong id="wdr-min-display">${first?.min_withdraw || 10} ${first?.currency || 'USDT'}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <span style="color:var(--text-secondary);">Frais de transaction :</span>
            <strong id="wdr-fee-display" style="color:var(--success);">${(first?.withdraw_fee || 0) === 0 ? t('free_fee') : `${first.withdraw_fee} ${first.currency}`}</strong>
          </div>
        </div>
        <button type="submit" class="btn btn-accent btn-block">Retirer maintenant</button>
      </form>
    `;
  }
}

function updateWithdrawCryptoMeta() {
  const cur = document.getElementById('wdr-crypto-cur').value;
  const c = state.bootstrap.cryptos.find(x => x.currency === cur);
  if (!c) return;
  document.getElementById('wdr-crypto-net').innerHTML = c.networks.map(n => `<option value="${n}">${n}</option>`).join('');
  document.getElementById('wdr-min-display').textContent = `${c.min_withdraw} ${c.currency}`;
  const feeEl = document.getElementById('wdr-fee-display');
  if (Number(c.withdraw_fee) === 0) {
    feeEl.textContent = t('free_fee');
    feeEl.style.color = 'var(--success)';
  } else {
    feeEl.textContent = `${c.withdraw_fee} ${c.currency}`;
    feeEl.style.color = 'var(--text-primary)';
  }
}

async function pasteWithdrawAddress() {
  try {
    const txt = await navigator.clipboard.readText();
    document.getElementById('wdr-crypto-addr').value = txt;
  } catch (e) {
    showToast('Utilisez Ctrl+V pour coller votre adresse.');
  }
}

function setWithdrawPct(pct) {
  const cur = document.getElementById('wdr-crypto-cur').value;
  const c = state.bootstrap.cryptos.find(x => x.currency === cur);
  const w = state.wallets.find(x => x.currency === cur);
  if (pct === 0 && c) document.getElementById('wdr-crypto-amt').value = c.min_withdraw;
  else if (w) document.getElementById('wdr-crypto-amt').value = (w.balance * pct).toFixed(4);
}

async function submitWithdraw(e, type) {
  e.preventDefault();
  const payload = type === 'fiat'
    ? {
        method_type: 'fiat',
        method_name: document.getElementById('wdr-fiat-method').value,
        currency: 'USD',
        amount: document.getElementById('wdr-fiat-amount').value,
        destination: document.getElementById('wdr-fiat-iban').value,
        account_holder: document.getElementById('wdr-fiat-holder').value
      }
    : {
        method_type: 'crypto',
        method_name: document.getElementById('wdr-crypto-cur').value,
        currency: document.getElementById('wdr-crypto-cur').value,
        network: document.getElementById('wdr-crypto-net').value,
        amount: document.getElementById('wdr-crypto-amt').value,
        destination: document.getElementById('wdr-crypto-addr').value
      };

  const res = await api('/api/wallet/withdraw', 'POST', payload);
  if (!res || res.error) return showToast(res?.error || 'Erreur lors du retrait');
  closeModal('withdraw-modal');
  await loadUserState();
  showToast(res.moved_to_vault ? '🔐 Transféré vers VoltOn Vault !' : '💸 Demande de retrait enregistrée !');
}

// ================= VAULT MODAL (COFFRE-FORT) =================
function openVaultModal() {
  document.getElementById('profile-menu').classList.remove('open');
  const w = state.wallets.find(x => x.currency === state.activeCurrency) || state.wallets[0];
  document.getElementById('vault-modal-body').innerHTML = `
    <div class="card" style="background:var(--bg-input);text-align:center;">
      <div style="font-size:12px;color:var(--text-secondary);">Solde dans votre Coffre-fort (${w.currency})</div>
      <div style="font-size:28px;font-weight:900;color:var(--accent);margin:6px 0;">${Number(w.vault_balance).toFixed(4)} ${w.currency}</div>
      <div style="font-size:12px;color:var(--text-secondary);">Disponible : ${Number(w.balance).toFixed(4)} ${w.currency}</div>
    </div>
    <div style="margin-bottom:12px;">
      <label>Montant (${w.currency})</label>
      <input type="number" step="0.0001" id="vault-amount" placeholder="0.00" />
    </div>
    <div style="display:flex;gap:10px;">
      <button class="btn btn-accent btn-block" onclick="vaultAction('deposit', '${w.currency}')">Déposer dans le coffre</button>
      <button class="btn btn-dark btn-block" onclick="vaultAction('withdraw', '${w.currency}')">Retirer du coffre</button>
    </div>
  `;
  openModal('vault-modal');
}

async function vaultAction(action, currency) {
  const amount = document.getElementById('vault-amount').value;
  const res = await api('/api/wallet/vault', 'POST', { action, currency, amount });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  await loadUserState();
  openVaultModal();
  showToast('🔐 Coffre-fort mis à jour !');
}

// ================= SETTINGS & STATS MODALS =================
function openSettingsModal() {
  document.getElementById('profile-menu').classList.remove('open');
  switchSettingsTab('general');
  openModal('settings-modal');
}

function switchSettingsTab(tab) {
  document.getElementById('stab-general').classList.toggle('active', tab === 'general');
  document.getElementById('stab-security').classList.toggle('active', tab === 'security');
  const body = document.getElementById('settings-modal-body');

  if (tab === 'general') {
    body.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px;">
        <div>
          <label>Langue préférée</label>
          <select onchange="changeLanguage(this.value)">
            <option value="fr" ${currentLang==='fr'?'selected':''}>Français</option>
            <option value="ar" ${currentLang==='ar'?'selected':''}>العربية</option>
            <option value="en" ${currentLang==='en'?'selected':''}>English</option>
          </select>
        </div>
        <div>
          <label>Mode Fantôme (Masquer le pseudo)</label>
          <select onchange="api('/api/user/settings','POST',{ghost_mode:this.value==='1'}).then(loadUserState)">
            <option value="0" ${!state.user.ghost_mode?'selected':''}>Désactivé (Public)</option>
            <option value="1" ${state.user.ghost_mode?'selected':''}>Activé (Masqué)</option>
          </select>
        </div>
      </div>

      <div class="card" style="background:var(--bg-input);">
        <label>Nom d'utilisateur (Modifiable 1 seule fois)</label>
        <div style="display:flex;gap:8px;">
          <input type="text" id="set-username" value="${state.user.username}" ${state.user.username_changed ? 'disabled' : ''} />
          ${!state.user.username_changed ? `<button class="btn btn-dark" onclick="updateUsernameOnce()">Modifier</button>` : '<span style="font-size:12px;color:var(--text-secondary);align-self:center;">Déjà modifié</span>'}
        </div>
      </div>

      <div class="card" style="background:var(--bg-input);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <div>
            <strong>Adresse E-mail : ${state.user.email}</strong>
            <div style="font-size:12px;color:${state.user.email_verified ? 'var(--success)' : 'var(--warning)'};">
              ${state.user.email_verified ? '✅ Vérifiée à 100%' : '⚠️ Non vérifiée (Requise pour retirer)'}
            </div>
          </div>
          ${!state.user.email_verified ? `<button class="btn btn-accent btn-sm" onclick="requestEmailCode()">Envoyer le code</button>` : ''}
        </div>
        ${!state.user.email_verified ? `
          <div style="display:flex;gap:8px;margin-top:8px;">
            <input type="text" id="email-verify-code" placeholder="Entrez le code à 6 chiffres" />
            <button class="btn btn-dark btn-sm" onclick="confirmEmailCode()">Vérifier</button>
          </div>
        ` : ''}
      </div>

      <div class="card" style="background:var(--bg-input);">
        <label>Numéro de téléphone</label>
        <div style="display:flex;gap:8px;">
          <input type="text" id="set-phone" value="${state.user.phone || ''}" placeholder="+212 6XX XXX XXX" />
          <button class="btn btn-dark" onclick="savePhoneNumber()">Vérifier & Enregistrer</button>
        </div>
      </div>
    `;
  } else {
    body.innerHTML = `
      <form onsubmit="updatePassword(event)">
        <div style="margin-bottom:12px;">
          <label>Nouveau mot de passe</label>
          <input type="password" id="sec-new-pass" required placeholder="Minimum 6 caractères" />
        </div>
        <button type="submit" class="btn btn-accent">Mettre à jour le mot de passe</button>
      </form>
      <hr style="border-color:var(--border-color);margin:16px 0;" />
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div>
          <strong>Authentification à deux facteurs (2FA)</strong>
          <div style="font-size:12px;color:var(--text-secondary);">Protégez votre compte lors de la connexion et des retraits.</div>
        </div>
        <button class="btn ${state.user.two_fa_enabled ? 'btn-danger' : 'btn-accent'} btn-sm" onclick="toggle2FA()">
          ${state.user.two_fa_enabled ? 'Désactiver 2FA' : 'Activer 2FA'}
        </button>
      </div>
    `;
  }
}

async function updateUsernameOnce() {
  const val = document.getElementById('set-username').value;
  const res = await api('/api/user/settings', 'POST', { new_username: val });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  await loadUserState();
  switchSettingsTab('general');
  showToast('Nom d\'utilisateur mis à jour !');
}

async function requestEmailCode() {
  const res = await api('/api/user/verify-email/request', 'POST');
  if (res?.code) {
    document.getElementById('email-verify-code').value = res.code;
    showToast(`Code envoyé à votre e-mail : ${res.code}`);
  }
}

async function confirmEmailCode() {
  const code = document.getElementById('email-verify-code').value;
  const res = await api('/api/user/verify-email/confirm', 'POST', { code });
  if (!res || res.error) return showToast('Code invalide');
  await loadUserState();
  switchSettingsTab('general');
  showToast('✅ Adresse e-mail vérifiée à 100% !');
}

async function savePhoneNumber() {
  const phone = document.getElementById('set-phone').value;
  await api('/api/user/settings', 'POST', { phone });
  await loadUserState();
  showToast('✅ Numéro de téléphone vérifié !');
}

async function updatePassword(e) {
  e.preventDefault();
  const new_password = document.getElementById('sec-new-pass').value;
  const res = await api('/api/user/security', 'POST', { new_password });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  showToast('✅ Mot de passe mis à jour !');
}

async function toggle2FA() {
  await api('/api/user/security', 'POST', { two_fa_enabled: !state.user.two_fa_enabled });
  await loadUserState();
  switchSettingsTab('security');
  showToast('Statut 2FA mis à jour !');
}

async function openStatsModal() {
  document.getElementById('profile-menu').classList.remove('open');
  openModal('stats-modal');
  const s = await api('/api/stats');
  document.getElementById('stats-modal-body').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:14px;">
      <div class="card" style="background:var(--bg-input);">
        <h4 style="color:var(--accent);margin-bottom:8px;">🎰 Statistiques Casino</h4>
        <div>Total des paris : <strong>${s.casino.total}</strong></div>
        <div style="color:var(--success);">Victoires : <strong>${s.casino.wins}</strong></div>
        <div style="color:var(--danger);">Défaites : <strong>${s.casino.losses}</strong></div>
        <div>Total misé : <strong>$${s.casino.wagered}</strong></div>
      </div>
      <div class="card" style="background:var(--bg-input);">
        <h4 style="color:var(--accent);margin-bottom:8px;">⚽ Statistiques Sports</h4>
        <div>Total des paris : <strong>${s.sports.total}</strong></div>
        <div style="color:var(--success);">Victoires : <strong>${s.sports.wins}</strong></div>
        <div style="color:var(--danger);">Défaites : <strong>${s.sports.losses}</strong></div>
        <div>Total misé : <strong>$${s.sports.wagered}</strong></div>
      </div>
    </div>
  `;
}

// ================= AFFILIATE / PARTNERS FLOW =================
function handleAffiliateClick() {
  document.getElementById('profile-menu').classList.remove('open');
  if (!state.user) return openAuthModal('login');
  if (state.user.partner_status === 'approved') {
    window.location.href = '/partners-dashboard.html';
    return;
  }
  if (state.user.partner_status === 'pending') {
    document.getElementById('affiliate-modal-text').textContent = t('partner_pending_msg');
    document.getElementById('affiliate-modal-actions').innerHTML = `<button class="btn btn-dark btn-block" onclick="closeModal('affiliate-modal')">OK</button>`;
  } else {
    document.getElementById('affiliate-modal-text').textContent = t('partner_confirm_msg');
    document.getElementById('affiliate-modal-actions').innerHTML = `
      <button class="btn btn-dark btn-block" onclick="closeModal('affiliate-modal')">${t('cancel')}</button>
      <button class="btn btn-accent btn-block" onclick="submitPartnerRequest()">${t('yes_confirm')}</button>
    `;
  }
  openModal('affiliate-modal');
}

async function submitPartnerRequest() {
  const res = await api('/api/partners/request', 'POST');
  if (res?.status === 'approved') {
    window.location.href = '/partners-dashboard.html';
  } else {
    await loadUserState();
    closeModal('affiliate-modal');
    showToast('📩 Demande envoyée à l\'administration VoltOn !');
  }
}

// ================= PROMO CLAIM, CHAT, SEARCH & HELPERS =================
async function claimPromoCode() {
  const code = document.getElementById('promo-code-input').value;
  const res = await api('/api/rewards/claim', 'POST', { code });
  if (!res || res.error) return showToast(res?.error || 'Code invalide');

  document.getElementById('generic-modal-title').textContent = '🎉 Félicitations !';
  document.getElementById('generic-modal-body').innerHTML = `
    <div style="text-align:center;padding:12px;">
      <div style="font-size:48px;margin-bottom:10px;">🎁</div>
      <h3 style="color:var(--accent);margin-bottom:6px;">${res.reward.title}</h3>
      <p style="font-size:13px;color:var(--text-secondary);margin-bottom:14px;">
        Condition de mise : <strong>x${res.reward.wagering_multiplier}</strong> • Gain Max Retirable : <strong>$${res.reward.max_win_cap}</strong>
      </p>
      <button class="btn btn-accent btn-block" onclick="closeModal('generic-modal');navigate('rewards');">Super !</button>
    </div>
  `;
  openModal('generic-modal');
  await loadUserState();
}

async function claimReferralRewards() {
  const res = await api('/api/referral/claim', 'POST');
  if (!res || res.error) return showToast(res?.error || 'Aucun gain disponible');
  await loadUserState();
  navigate('referrals');
  showToast(`💰 $${res.claimed.toFixed(2)} transférés vers votre solde principal !`);
}

function switchChatRoom(room) {
  state.chatRoom = room;
  document.getElementById('chat-room-global').className = `btn btn-sm ${room === 'Global' ? 'btn-accent' : 'btn-dark'}`;
  document.getElementById('chat-room-sport').className = `btn btn-sm ${room === 'Sport' ? 'btn-accent' : 'btn-dark'}`;
  loadChatMessages();
}

async function loadChatMessages() {
  const res = await api(`/api/chat?room=${state.chatRoom}`);
  const box = document.getElementById('chat-messages-list');
  box.innerHTML = (res?.messages || []).map(m => `
    <div class="chat-msg ${m.is_rain ? 'rain' : ''}">
      <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:2px;">
        <strong style="color:var(--accent);">${m.username}</strong>
        <span style="color:var(--text-secondary);">${m.vip_tier}</span>
      </div>
      <div>${m.message}</div>
    </div>
  `).join('');
  box.scrollTop = box.scrollHeight;
}

async function sendChatMessage(e) {
  e.preventDefault();
  if (!state.token) return openAuthModal('login');
  const inp = document.getElementById('chat-input');
  const msg = inp.value;
  if (!msg.trim()) return;
  inp.value = '';
  await api('/api/chat', 'POST', { room: state.chatRoom, message: msg });
  loadChatMessages();
}

function openRainModal() {
  if (!state.token) return openAuthModal('login');
  document.getElementById('generic-modal-title').textContent = '🌧️ Faire pleuvoir (Rain USDT)';
  document.getElementById('generic-modal-body').innerHTML = `
    <div style="margin-bottom:12px;">
      <label>Montant total (USDT)</label>
      <input type="number" id="rain-amt" value="10" />
    </div>
    <div style="margin-bottom:14px;">
      <label>Nombre de joueurs bénéficiaires (1 - 53)</label>
      <input type="number" id="rain-users" min="1" max="53" value="10" />
    </div>
    <button class="btn btn-accent btn-block" onclick="sendRain()">🌧️ Lancer la pluie</button>
  `;
  openModal('generic-modal');
}

async function sendRain() {
  const rain_amount = document.getElementById('rain-amt').value;
  const rain_users = document.getElementById('rain-users').value;
  const res = await api('/api/chat', 'POST', { room: state.chatRoom, is_rain: true, rain_amount, rain_users });
  if (!res || res.error) return showToast(res?.error || 'Solde insuffisant');
  closeModal('generic-modal');
  loadChatMessages();
  loadUserState();
}

function openSearchModal() {
  document.getElementById('generic-modal-title').textContent = '🔍 Explorer les jeux VoltOn';
  document.getElementById('generic-modal-body').innerHTML = `
    <input type="text" placeholder="Rechercher un jeu..." oninput="filterSearchModal(this.value)" style="margin-bottom:12px;" />
    <div id="search-modal-results" style="display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;"></div>
  `;
  filterSearchModal('');
  openModal('generic-modal');
}

function filterSearchModal(q) {
  const games = (state.bootstrap.games || []).filter(g => g.name.toLowerCase().includes(q.toLowerCase()));
  document.getElementById('search-modal-results').innerHTML = games.map(g => `
    <div onclick="closeModal('generic-modal');openGameArena('${g.slug}')" style="display:flex;justify-content:space-between;padding:10px;background:var(--bg-input);border-radius:8px;cursor:pointer;">
      <span>${g.icon} <strong>${g.name}</strong></span>
      <span style="color:var(--accent);font-size:12px;">Jouer →</span>
    </div>
  `).join('');
}

function openEliteBenefitsModal() {
  document.getElementById('generic-modal-title').textContent = '🎁 Avantages du Club Élite';
  document.getElementById('generic-modal-body').innerHTML = `
    <div class="card" style="background:var(--bg-input);"><strong>⚡ Rakeback Instantané</strong><p style="font-size:12px;color:var(--text-secondary);">Récupérez un pourcentage sur chaque mise instantanément.</p></div>
    <div class="card" style="background:var(--bg-input);"><strong>📅 Bonus Hebdomadaire & Mensuel</strong><p style="font-size:12px;color:var(--text-secondary);">Distribué automatiquement selon votre volume de jeu.</p></div>
  `;
  openModal('generic-modal');
}

function openSupportModal() {
  document.getElementById('generic-modal-title').textContent = '🎧 Assistance en direct 24/7';
  document.getElementById('generic-modal-body').innerHTML = `
    <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">Notre équipe support VoltOn est disponible 24h/24 sur Telegram et WhatsApp.</p>
    <a href="${state.bootstrap.settings.telegram_url || '#'}" target="_blank" class="btn btn-accent btn-block" style="margin-bottom:8px;">✈️ Contacter sur Telegram</a>
    <a href="${state.bootstrap.settings.whatsapp_url || '#'}" target="_blank" class="btn btn-dark btn-block">💬 Chaîne WhatsApp Officielle</a>
  `;
  openModal('generic-modal');
}

window.addEventListener('DOMContentLoaded', initApp);
