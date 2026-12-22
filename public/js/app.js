const state = {
  token: localStorage.getItem('volton_token') || null,
  user: null,
  wallets: [],
  activeRewards: [],
  availableDepositBonuses: [],
  activeCurrency: localStorage.getItem('volton_active_cur') || 'USDT',
  bootstrap: {
    settings: {},
    games: [],
    promotions: [],
    sponsors: [],
    cryptos: [],
    fiatMethods: [],
    fiatBanks: [],
    recentWins: []
  },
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

const DEFAULT_FIAT_BANKS = [
  { bank_name: 'CIH Bank', beneficiary_name: 'NEXOBET DIGITAL', rib_number: '230 780 000000000000' }
];

function getSafeLang() {
  if (typeof window.currentLang === 'string' && window.currentLang) {
    return window.currentLang;
  }
  return localStorage.getItem('volton_lang') || 'fr';
}

function tr(key) {
  if (typeof window.t === 'function') {
    return window.t(key);
  }
  return key;
}

function applyLangSafe(lang) {
  if (typeof window.applyLanguage === 'function') {
    window.applyLanguage(lang);
  } else if (typeof window.applyI18nBundle === 'function') {
    window.applyI18nBundle(lang);
  }
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function setHtml(id, val) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = val;
}

function setDisplay(id, val) {
  const el = document.getElementById(id);
  if (el) el.style.display = val;
}

function escHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function copyText(text, successMsg = 'Copié !') {
  const clean = String(text || '').trim();
  if (!clean) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(clean);
    } else {
      const ta = document.createElement('textarea');
      ta.value = clean;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast(successMsg);
  } catch (e) {
    showToast('Impossible de copier automatiquement.');
  }
}

async function api(url, method = 'GET', body = null, isFormData = false) {
  try {
    const headers = {};
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (!isFormData && body) headers['Content-Type'] = 'application/json';

    const res = await fetch(url, {
      method,
      headers,
      body: isFormData ? body : (body ? JSON.stringify(body) : null)
    });

    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      return { error: `Erreur serveur (${res.status})` };
    }

    if (!res.ok && data && !data.error) {
      return { error: data.message || `Erreur serveur (${res.status})` };
    }

    return data;
  } catch (err) {
    return { error: 'Erreur réseau' };
  }
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 3600);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('open');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  if (!sb) return;
  if (window.innerWidth <= 860) sb.classList.toggle('mobile-open');
  else sb.classList.toggle('collapsed');
}

function toggleSubmenu(id) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('open');
}

function toggleProfileMenu() {
  const el = document.getElementById('profile-menu');
  if (el) el.classList.toggle('open');
}

function toggleDrawer(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('open');
  if (id === 'chat-drawer') loadChatMessages();
  if (id === 'betslip-drawer' && typeof renderBetSlip === 'function') renderBetSlip();
}

function formatMoney(usdAmount, rawCryptoAmount = null, currencyCode = 'USDT') {
  const disp = (state.user && state.user.display_currency) || 'USD';
  const fx = DISPLAY_FX[disp] || DISPLAY_FX.USD;
  if (disp === 'AUCUN') {
    if (rawCryptoAmount !== null) {
      return `${Number(rawCryptoAmount || 0).toFixed(4)} ${currencyCode}`;
    }
    return `$${Number(usdAmount || 0).toFixed(2)}`;
  }
  const rate = fx.rate || 1;
  return `${fx.symbol}${(Number(usdAmount || 0) * rate).toFixed(2)}`;
}

// ================= INITIALIZATION =================
async function initApp() {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const ref = urlParams.get('ref');
    if (ref) localStorage.setItem('volton_ref', ref);

    const lang = getSafeLang();
    const langSel = document.getElementById('sidebar-lang-select');
    if (langSel) langSel.value = lang;
    applyLangSafe(lang);

    /* standalone pages render themselves: no redirect here */

    const boot = await api('/api/public/bootstrap');
    if (boot && !boot.error) {
      state.bootstrap = Object.assign({}, state.bootstrap, boot);
      const tgEl = document.getElementById('sidebar-telegram');
      if (tgEl && boot.settings?.telegram_url) tgEl.href = boot.settings.telegram_url;
      if (boot.sponsors && boot.sponsors.length > 0) {
        setDisplay('sidebar-sponsoring', 'flex');
      }
      if (state.currentView === 'home') {
        /* standalone pages render themselves: no redirect here */
      }
    }

    if (state.token) {
      await loadUserState();
    } else {
      updateAuthUI();
    }
  } catch (e) {
    console.error('initApp error:', e);
    /* standalone pages render themselves: no redirect here */
  }
}

async function loadUserState() {
  const res = await api('/api/me');
  if (!res || res.error || !res.user) {
    state.token = null;
    state.user = null;
    state.wallets = [];
    state.activeRewards = [];
    state.availableDepositBonuses = [];
    localStorage.removeItem('volton_token');
    updateAuthUI();
    return;
  }

  state.user = res.user;
  state.wallets = res.wallets || [];
  state.activeRewards = res.activeRewards || [];
  state.availableDepositBonuses = res.availableDepositBonuses || [];

  const curLang = getSafeLang();
  if (res.user.language && res.user.language !== curLang) {
    const langSel = document.getElementById('sidebar-lang-select');
    if (langSel) langSel.value = res.user.language;
    applyLangSafe(res.user.language);
  }

  updateAuthUI();
}

function updateAuthUI() {
  const loggedIn = !!state.user;
  setDisplay('guest-controls', loggedIn ? 'none' : 'flex');
  setDisplay('auth-controls', loggedIn ? 'flex' : 'none');
  setDisplay('auth-sidebar-links', loggedIn ? 'block' : 'none');
  setDisplay('auth-mybets-link', loggedIn ? 'block' : 'none');

  if (loggedIn) {
    setText('menu-username', state.user.username || '');
    setText('menu-vip-tier', state.user.vip_tier || 'Bronze');
    const barEl = document.getElementById('menu-vip-bar');
    if (barEl) barEl.style.width = `${Math.min(100, Math.max(0, Number(state.user.vip_pct || 5)))}%`;
    setText('menu-vip-pct', `${Math.round(state.user.vip_pct || 0)}% vers le niveau suivant`);

    const activeWallet =
      state.wallets.find((w) => w.currency === (localStorage.volton_currency||state.activeCurrency)) ||
      state.wallets[0] || { currency: 'USDT', balance: 0, bonus_balance: 0, usd_rate: 1 };

    state.activeCurrency = activeWallet.currency;
    localStorage.setItem('volton_active_cur', activeWallet.currency);
    setText('active-currency-badge', activeWallet.currency);

    const activeRaw = Number(activeWallet.balance || 0);
    setText('vp-bonus', Number(activeWallet.bonus_balance||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:8,useGrouping:false}));
    const activeUsd = activeRaw * Number(activeWallet.usd_rate || 1);
    setText('active-balance-display',Number(activeRaw).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:8}));

    const totalUsd = state.wallets.reduce(
      (sum, w) => sum + ((Number(w.balance || 0) + Number(w.bonus_balance || 0)) * Number(w.usd_rate || 1)),
      0
    );
    setText('menu-total-balance', formatMoney(totalUsd, totalUsd, 'USD'));
  }
}

async function changeLanguage(lang) {
  localStorage.setItem('volton_lang', lang);
  applyLangSafe(lang);
  if (state.token) {
    await api('/api/user/settings', 'POST', { language: lang });
  }
  /* language is applied in place by applyLangSafe(); no navigation/reload here */
}

// ================= AUTH HANDLERS =================
function openAuthModal(tab = 'login') {
  switchAuthTab(tab);
  const savedRef = localStorage.getItem('volton_ref');
  const refInput = document.getElementById('reg-ref');
  if (savedRef && refInput) refInput.value = savedRef;
  openModal('auth-modal');
}

function switchAuthTab(tab) {
  const tabLogin = document.getElementById('tab-login');
  const tabReg = document.getElementById('tab-register');
  if (tabLogin) tabLogin.classList.toggle('active', tab === 'login');
  if (tabReg) tabReg.classList.toggle('active', tab === 'register');
  setDisplay('login-form', tab === 'login' ? 'block' : 'none');
  setDisplay('register-form', tab === 'register' ? 'block' : 'none');
  setText('auth-modal-title', tab === 'login' ? 'Connexion à NexoBet' : 'Créer un compte NexoBet');
}

async function handleLogin(e) {
  e.preventDefault();
  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const identifier = document.getElementById('login-identifier')?.value.trim() || '';
    const password = document.getElementById('login-password')?.value || '';
    const res = await api('/api/auth/login', 'POST', { identifier, password });
    if (!res || res.error) return showToast(res?.error || 'Identifiants invalides');

    state.token = res.token;
    localStorage.setItem('volton_token', res.token);
    closeModal('auth-modal');
    await loadUserState();
    showToast('Bienvenue sur NexoBet ⚡');
    navigate('home');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const username = document.getElementById('reg-username')?.value.trim() || '';
    const email = document.getElementById('reg-email')?.value.trim() || '';
    const password = document.getElementById('reg-password')?.value || '';
    const ref = document.getElementById('reg-ref')?.value.trim() || '';

    const res = await api('/api/auth/register', 'POST', { username, email, password, ref });
    if (!res || res.error) return showToast(res?.error || "Erreur lors de l'inscription");

    state.token = res.token;
    localStorage.setItem('volton_token', res.token);
    closeModal('auth-modal');
    await loadUserState();
    showToast(`Compte créé ! Code de vérification e-mail : ${res.verify_code_preview || ''}`);
    navigate('home');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openLogoutConfirmModal() {
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  openModal('logout-modal');
}

function confirmLogout() {
  closeModal('logout-modal');
  state.token = null;
  state.user = null;
  state.wallets = [];
  state.activeRewards = [];
  state.availableDepositBonuses = [];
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
  if (!view) return;

  if (viewName === 'home') {
    let games = state.bootstrap.games || [];
    if (param === 'popular') games = games.filter((g) => g.is_popular);
    else if (param === 'new') games = games.filter((g) => g.is_new);
    else if (param === 'bonus_buy') games = games.filter((g) => g.has_bonus_buy);
    else if (param && param !== 'recent') games = games.filter((g) => g.category === param);

    const wins = state.bootstrap.recentWins || [];

    view.innerHTML = `
      <div class="hero-banner">
        <div>
          <div class="hero-title" data-i18n="hero_headline">${tr('hero_headline')}</div>
          <p style="color:var(--text-secondary);font-size:14px;max-width:560px;margin-bottom:16px;" data-i18n="hero_sub">${tr('hero_sub')}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${state.user
              ? `<button class="btn btn-accent" onclick="openWalletModal('deposit')">⚡ ${tr('deposit')}</button>
                 <button class="btn btn-dark" onclick="navigate('sports', 'football')">⚽ ${tr('sports')}</button>`
              : `<button class="btn btn-accent" onclick="openAuthModal('register')">⚡ ${tr('register')}</button>
                 <button class="btn btn-dark" onclick="openAuthModal('login')">${tr('login')}</button>`}
          </div>
        </div>
        <div style="font-size:74px;">⚡🎰</div>
      </div>
      ${wins.length > 0 ? `
        <div style="font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:8px;">🔥 DERNIERS GAINS EN DIRECT</div>
        <div class="wins-ticker">
          ${wins.map((w) => `
            <div class="win-chip">
              <div style="font-weight:800;color:var(--accent);">${escHtml(w.game_name)}</div>
              <div style="color:var(--text-secondary);">${escHtml(w.username)}</div>
              <div style="color:var(--success);font-weight:700;">+${Number(w.payout || 0).toFixed(2)} ${escHtml(w.currency)}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
        <h3>🎰 ${param ? escHtml(String(param).toUpperCase()) : 'Jeux NexoBet Originals & Slots'}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-sm ${!param ? 'btn-accent' : 'btn-dark'}" onclick="navigate('home')">Tout</button>
          <button class="btn btn-sm ${param === 'slots' ? 'btn-accent' : 'btn-dark'}" onclick="navigate('home','slots')">Slots</button>
          <button class="btn btn-sm ${param === 'crash' ? 'btn-accent' : 'btn-dark'}" onclick="navigate('home','crash')">Crash</button>
          <button class="btn btn-sm ${param === 'roulette' ? 'btn-accent' : 'btn-dark'}" onclick="navigate('home','roulette')">Roulette</button>
        </div>
      </div>
      ${games.some(g => ['volt-flight','volt-mines','sweet-volt','volt-riviera','volt-nova','volt-limbo-arc','volt-sprint','volt-jelly'].includes(g.slug)) ? '<p style="font-size:12px;color:var(--text-secondary,#aab9c9);margin:6px 0 10px;">'+escHtml(({fr:'VOLT FLIGHT / VOLT MINES / SWEET VOLT : les compteurs incluent les joueurs simulés.',en:'VOLT FLIGHT / VOLT MINES / SWEET VOLT: counts include simulated players.',ar:'VOLT FLIGHT / VOLT MINES / SWEET VOLT: العدادات تشمل اللاعبين الافتراضيين.'})[localStorage.getItem('volton_lang') || 'fr'] || 'VOLT FLIGHT / VOLT MINES / SWEET VOLT: counts include simulated players.')+'</p>' : ''}
      ${games.length === 0
        ? '<div class="card" style="color:var(--text-secondary);text-align:center;">Aucun jeu disponible dans cette catégorie pour le moment.</div>'
        : `<div class="games-grid">
            ${games.map((g) => `
              <div class="game-card" onclick="openGameArena('${escHtml(g.slug)}')">
                <div class="game-cover" style="background:${escHtml(g.image_color || '#1b202b')};">
                  ${g.is_new ? '<span class="game-badge">NOUVEAU</span>' : (g.has_bonus_buy ? '<span class="game-badge">BONUS BUY</span>' : '')}
                  <span>${escHtml(g.icon || '🎮')}</span>
                </div>
                <div class="game-info">
                  <div class="game-title">${escHtml(g.name)}</div>
                  <div class="game-meta">
                    <span>${escHtml(g.provider || 'NexoBet')}</span>
                    <span style="color:var(--success);">● ${['volt-flight','volt-mines','sweet-volt','volt-riviera','volt-nova','volt-limbo-arc','volt-sprint','volt-jelly'].includes(g.slug) ? Math.max(0, Math.trunc(Number(g.display_players ?? (Math.max(0, Math.trunc(Number(g.players_online) || 0)) + Math.max(0, Math.trunc(Number(g.simulated_players) || 0)))) || 0)) : Number(g.players_online || 12)}</span>
                  </div>
                </div>
              </div>
            `).join('')}
          </div>`}
    `;
  } else if (viewName === 'sports') {
    if (typeof renderSportsView === 'function') {
      await renderSportsView(param || 'football');
    } else {
      view.innerHTML = '<div class="card" style="color:var(--text-secondary);">Chargement de la section Paris Sportifs...</div>';
    }
  } else if (viewName === 'promotions') {
    const promos = state.bootstrap.promotions || [];
    view.innerHTML = `
      <h2 style="margin-bottom:16px;">🏆 Promotions & Tirages au Sort NexoBet</h2>
      ${promos.length === 0
        ? '<div class="card" style="color:var(--text-secondary);">Aucune promotion active pour le moment.</div>'
        : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;">
            ${promos.map((p) => `
              <div class="card" style="border-color:rgba(198,241,53,0.3);">
                <span style="background:var(--accent);color:#000;font-size:10px;font-weight:900;padding:3px 8px;border-radius:6px;">${escHtml(p.badge || 'PROMO')}</span>
                <h3 style="margin:10px 0 4px;">${escHtml(p.title)}</h3>
                <div style="font-size:22px;font-weight:900;color:var(--accent);margin-bottom:6px;">${escHtml(p.prize_pool)}</div>
                <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">${escHtml(p.subtitle)}</p>
                <p style="font-size:12px;color:var(--text-primary);">${escHtml(p.description)}</p>
              </div>
            `).join('')}
          </div>`}
    `;
  } else if (viewName === 'rewards') {
    if (!state.token) return openAuthModal('login');
    await loadUserState();
    view.innerHTML = `
      <h2 style="margin-bottom:16px;">🎁 ${tr('rewards')} & Code de Réduction</h2>
      <div class="card">
        <label>Entrer un code promo / code de réduction (Ex: VOLT5SPINS)</label>
        <div style="display:flex;gap:10px;margin-top:6px;">
          <input type="text" id="promo-code-input" placeholder="Entrez votre code ici..." />
          <button class="btn btn-accent" onclick="claimPromoCode()">${tr('claim')}</button>
        </div>
      </div>
      <h3 style="margin:16px 0 10px;">Récompenses disponibles (${state.activeRewards.length})</h3>
      ${state.activeRewards.length === 0
        ? '<div class="card" style="color:var(--text-secondary);">Aucune récompense active pour le moment.</div>'
        : state.activeRewards.map((r) => `
          <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;border-color:var(--accent);">
            <div>
              <strong style="color:var(--accent);font-size:15px;">${escHtml(r.title)}</strong>
              <div style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">
                ${r.reward_type === 'free_spins'
                  ? `Tours restants: <strong>${Number(r.free_spins_left || 0)}</strong> • Jeu: <strong>${escHtml(r.game_slug)}</strong>`
                  : `Montant Bonus: <strong>$${Number(r.bonus_amount || 0)}</strong> • Mise requise: <strong>$${Number(r.wagering_progress || 0).toFixed(2)} / $${Number(r.wagering_required || 0).toFixed(2)}</strong> (x${Number(r.wagering_multiplier || 1)})`}
                • Gain Max Retirable: <strong>$${Number(r.max_win_cap || 0)}</strong>
              </div>
              <div style="font-size:11px;color:var(--warning);margin-top:3px;">Expire le : ${r.expires_at ? new Date(r.expires_at).toLocaleString() : '-'}</div>
            </div>
            ${r.reward_type === 'free_spins'
              ? `<button class="btn btn-accent btn-sm" onclick="openGameArena('${escHtml(r.game_slug)}')">🎰 Jouer maintenant</button>`
              : ''}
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
      <h2 style="margin-bottom:14px;">👑 NexoBet Elite Club VIP</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;">
        ${tiers.map((tier) => `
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
    if (!refData || refData.error) return showToast(refData?.error || 'Erreur');
    const link = `${window.location.origin}/?ref=${encodeURIComponent(refData.referral_code || '')}`;
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">👥 Parrainez & Gagnez</h2>
      <div class="card">
        <label>Votre lien d'invitation personnel</label>
        <div style="display:flex;gap:8px;margin-top:6px;">
          <input type="text" readonly value="${escHtml(link)}" id="my-ref-link" />
          <button class="btn btn-accent" onclick="copyText(document.getElementById('my-ref-link').value, 'Lien copié !')">Copier</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;">
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Prêt à réclamer</div>
          <div style="font-size:26px;font-weight:900;color:var(--accent);margin:6px 0;">$${Number(refData.claimable || 0).toFixed(2)}</div>
          <button class="btn btn-accent btn-sm" onclick="claimReferralRewards()">Récupérer</button>
        </div>
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Total gagné</div>
          <div style="font-size:26px;font-weight:900;margin:6px 0;">$${Number(refData.total_earned || 0).toFixed(2)}</div>
        </div>
        <div class="card">
          <div style="font-size:12px;color:var(--text-secondary);">Amis parrainés</div>
          <div style="font-size:26px;font-weight:900;margin:6px 0;">${Number(refData.invited_count || 0)}</div>
        </div>
      </div>
    `;
  } else if (viewName === 'transactions') {
    if (!state.token) return openAuthModal('login');
    const res = await api('/api/transactions');
    const txs = res?.transactions || [];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">📜 ${tr('transactions')}</h2>
      <div class="card table-wrap">
        <table>
          <thead>
            <tr><th>Réf</th><th>Type</th><th>Devise</th><th>Montant</th><th>Détails</th><th>Statut</th><th>Date</th></tr>
          </thead>
          <tbody>
            ${txs.length === 0
              ? '<tr><td colspan="7" style="text-align:center;color:var(--text-secondary);">Aucune transaction enregistrée.</td></tr>'
              : txs.map((tx) => `
                  <tr>
                    <td><strong>${escHtml(tx.reference_id)}</strong></td>
                    <td>${escHtml(tx.type)}</td>
                    <td>${escHtml(tx.currency)}</td>
                    <td style="color:${Number(tx.amount) >= 0 ? 'var(--success)' : 'var(--danger)'};font-weight:700;">${Number(tx.amount || 0)}</td>
                    <td>${escHtml(tx.details)}</td>
                    <td><span style="color:var(--accent);">${escHtml(tx.status)}</span></td>
                    <td>${tx.created_at ? new Date(tx.created_at).toLocaleString() : '-'}</td>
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
      <h2 style="margin-bottom:14px;">🎲 ${tr('my_bets')}</h2>
      <h3 style="margin-bottom:10px;">Paris Sportifs (${sBets.length})</h3>
      ${sBets.length === 0
        ? '<div class="card" style="color:var(--text-secondary);">Aucun pari sportif pour le moment.</div>'
        : sBets.map((b) => {
            const sels = Array.isArray(b.selections) ? b.selections : [];
            return `
              <div class="card">
                <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                  <strong>Ticket #${escHtml(b.id)} (${escHtml(String(b.bet_type || 'simple').toUpperCase())})</strong>
                  <span style="color:${b.status === 'won' ? 'var(--success)' : b.status === 'lost' ? 'var(--danger)' : 'var(--warning)'};font-weight:800;">${escHtml(String(b.status || '').toUpperCase())}</span>
                </div>
                ${sels.map((s) => `<div style="font-size:12.5px;color:var(--text-secondary);">• ${escHtml(s.match_name)} — Choix: <strong>${escHtml(s.pick)}</strong> (@${escHtml(s.odd)})</div>`).join('')}
                <div style="margin-top:8px;font-size:13px;">Mise: <strong>${escHtml(b.stake)} ${escHtml(b.currency)}</strong> • Cote: <strong>${escHtml(b.total_odds)}</strong> • Gain potentiel: <strong style="color:var(--accent);">${escHtml(b.potential_win)} ${escHtml(b.currency)}</strong></div>
              </div>
            `;
          }).join('')}
      <h3 style="margin:18px 0 10px;">Mises Casino (${cBets.length})</h3>
      <div class="card table-wrap">
        <table>
          <thead><tr><th>Jeu</th><th>Mise</th><th>Multiplicateur</th><th>Paiement</th><th>Date</th></tr></thead>
          <tbody>
            ${cBets.length === 0
              ? '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);">Aucune mise casino pour le moment.</td></tr>'
              : cBets.map((c) => `
                  <tr>
                    <td><strong>${escHtml(c.game_name)}</strong></td>
                    <td>${escHtml(c.bet_amount)} ${escHtml(c.currency)}</td>
                    <td>${escHtml(c.multiplier)}x</td>
                    <td style="color:${Number(c.payout) > 0 ? 'var(--success)' : 'var(--text-secondary)'};">${escHtml(c.payout)} ${escHtml(c.currency)}</td>
                    <td>${c.created_at ? new Date(c.created_at).toLocaleString() : '-'}</td>
                  </tr>
                `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else if (viewName === 'sponsors') {
    const sponsors = state.bootstrap.sponsors || [];
    view.innerHTML = `
      <h2 style="margin-bottom:14px;">🤝 ${tr('sponsoring')}</h2>
      ${sponsors.length === 0
        ? '<div class="card" style="color:var(--text-secondary);">Aucun sponsor affiché actuellement.</div>'
        : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;">
            ${sponsors.map((s) => `
              <div class="card">
                <div style="font-size:32px;margin-bottom:8px;">${escHtml(s.logo_url || '🤝')}</div>
                <h3>${escHtml(s.name)}</h3>
                <p style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${escHtml(s.subtitle)}</p>
              </div>
            `).join('')}
          </div>`}
    `;
  }
}

// ================= CURRENCY & DISPLAY CURRENCY MODAL =================
function openCurrencyModal() {
  if (!state.token) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  const dcSel = document.getElementById('display-currency-select');
  if (dcSel) dcSel.value = (state.user && state.user.display_currency) || 'USD';
  renderCurrencyList();
  openModal('currency-modal');
}

function renderCurrencyList() {
  const q = (document.getElementById('currency-search')?.value || '').toLowerCase();
  const hideZero = Boolean(document.getElementById('hide-zero-toggle')?.checked);
  const list = document.getElementById('currency-list');
  if (!list) return;

  const filtered = (state.wallets || []).filter((w) => {
    if (q && !String(w.currency).toLowerCase().includes(q) && !String(w.name).toLowerCase().includes(q)) return false;
    if (hideZero && (Number(w.balance || 0) + Number(w.bonus_balance || 0)) <= 0) return false;
    return true;
  });

  if (filtered.length === 0) {
    list.innerHTML = '<div style="padding:12px;text-align:center;color:var(--text-secondary);font-size:13px;">Aucune devise trouvée.</div>';
    return;
  }

  list.innerHTML = filtered.map((w) => {
    const isSelected = w.currency === state.activeCurrency;
    const rawTotal = Number(w.balance || 0) + Number(w.bonus_balance || 0);
    const totalUsd = rawTotal * Number(w.usd_rate || 1);
    return `
      <div onclick="selectActiveCurrency('${escHtml(w.currency)}')" style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:${isSelected ? 'rgba(198,241,53,0.12)' : 'var(--bg-input)'};border:1px solid ${isSelected ? 'var(--accent)' : 'var(--border-color)'};border-radius:10px;cursor:pointer;">
        <div>
          <strong>${escHtml(w.currency)}</strong> <span style="font-size:12px;color:var(--text-secondary);">(${escHtml(w.name)})</span>
          <div style="font-size:11px;color:var(--text-secondary);">Solde: ${Number(w.balance || 0).toFixed(4)} • Bonus: ${Number(w.bonus_balance || 0).toFixed(4)}</div>
        </div>
        <div style="text-align:end;">
          <strong style="color:var(--accent);">${formatMoney(totalUsd, rawTotal, w.currency)}</strong>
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
  if (!state.token) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  state.fiatDepositStep = 1;
  switchWalletTab(tab);
  openModal('wallet-modal');
}

function switchWalletTab(tab) {
  ['deposit', 'buy', 'tip', 'exchange'].forEach((tName) => {
    const btn = document.getElementById(`wtab-${tName}`);
    if (btn) btn.classList.toggle('active', tName === tab);
  });

  const body = document.getElementById('wallet-modal-body');
  if (!body) return;

  if (tab === 'deposit') {
    body.innerHTML = `
      <div class="tabs">
        <button class="tab-btn active" id="dep-sub-fiat" onclick="renderDepositSubtab('fiat')">💵 ${tr('fiat_currency')}</button>
        <button class="tab-btn" id="dep-sub-crypto" onclick="renderDepositSubtab('crypto')">🪙 ${tr('crypto_currency')}</button>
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
          <input type="number" id="buy-usd" value="50" min="10" />
        </div>
        <div style="margin-bottom:12px;">
          <label>Crypto à recevoir</label>
          <select id="buy-crypto">
            ${(state.bootstrap.cryptos || []).map((c) => `<option value="${escHtml(c.currency)}">${escHtml(c.currency)} — ${escHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <button class="btn btn-accent btn-block" onclick="showToast('Redirection vers la passerelle sécurisée MoonPay / Banxa...')">Continuer l'achat</button>
      </div>
    `;
  } else if (tab === 'tip') {
    const minTip = state.bootstrap.settings?.min_tip_usd || 10;
    body.innerHTML = `
      <form onsubmit="submitTip(event)">
        <div style="background:rgba(198,241,53,0.1);border:1px solid var(--accent);padding:10px;border-radius:8px;font-size:12.5px;margin-bottom:12px;">
          Montant minimum de transfert (Pourboire) : <strong>$${escHtml(minTip)} USD</strong>
        </div>
        <div style="margin-bottom:12px;">
          <label>Nom d'utilisateur du destinataire</label>
          <input type="text" id="tip-username" required placeholder="Ex: AtlasKing" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
          <div>
            <label>Devise</label>
            <select id="tip-currency">
              ${(state.bootstrap.cryptos || []).map((c) => `<option value="${escHtml(c.currency)}">${escHtml(c.currency)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Montant</label>
            <input type="number" step="0.01" min="0.01" id="tip-amount" required value="10" />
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
              ${(state.bootstrap.cryptos || []).map((c) => `<option value="${escHtml(c.currency)}">${escHtml(c.currency)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Vers (Cible)</label>
            <select id="ex-to">
              ${(state.bootstrap.cryptos || []).map((c, i) => `<option value="${escHtml(c.currency)}" ${i === 1 ? 'selected' : ''}>${escHtml(c.currency)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-bottom:14px;">
          <label>Montant à échanger</label>
          <input type="number" step="0.0001" min="0.0001" id="ex-amount" required placeholder="0.00" />
        </div>
        <button type="submit" class="btn btn-accent btn-block">🔄 Échanger instantanément (0% frais)</button>
      </form>
    `;
  }
}

function getAvailableFiatBanks() {
  return (state.bootstrap.fiatBanks && state.bootstrap.fiatBanks.length > 0)
    ? state.bootstrap.fiatBanks
    : DEFAULT_FIAT_BANKS;
}

function renderDepositSubtab(sub) {
  const subFiat = document.getElementById('dep-sub-fiat');
  const subCrypto = document.getElementById('dep-sub-crypto');
  if (subFiat) subFiat.classList.toggle('active', sub === 'fiat');
  if (subCrypto) subCrypto.classList.toggle('active', sub === 'crypto');

  const container = document.getElementById('deposit-sub-body');
  if (!container) return;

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
            ${methods.length > 0
              ? methods.map((m) => `<option value="${escHtml(m.name)}">${escHtml(m.name)} (Min: ${escHtml(m.min_amount)} - Max: ${escHtml(m.max_amount)})</option>`).join('')
              : '<option value="Virement Bancaire">Virement Bancaire</option>'}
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
          <input type="number" id="fiat-amount" value="200" min="1" required />
        </div>
        <div style="margin-bottom:12px;">
          <label>Numéro de téléphone</label>
          <input type="text" id="fiat-phone" value="${escHtml(state.user?.phone || '')}" placeholder="+212 6XX XXX XXX" required />
        </div>
        <div style="margin-bottom:14px;">
          <label>Sélectionner un Bonus de dépôt</label>
          <select id="fiat-bonus">
            <option value="">Je ne veux pas de bonus</option>
            ${bonuses.map((b) => `<option value="${escHtml(b.id)}">${escHtml(b.title)} (${b.bonus_percent > 0 ? '+' + b.bonus_percent + '%' : '$' + b.bonus_amount})</option>`).join('')}
          </select>
        </div>
        <button class="btn btn-accent btn-block" onclick="goToFiatStep2()">Continuer →</button>
      `;
    } else {
      const banks = getAvailableFiatBanks();
      const firstBank = banks[0];
      container.innerHTML = `
        <form onsubmit="submitFiatDeposit(event)">
          <div class="card" style="background:var(--bg-input);border-color:var(--accent);">
            <div style="margin-bottom:10px;">
              <label>Choisir la banque destinataire</label>
              <select id="fiat-bank-select" onchange="updateSelectedBankDetails()">
                ${banks.map((b, i) => `<option value="${i}">${escHtml(b.bank_name)}</option>`).join('')}
              </select>
            </div>
            <div style="font-size:12.5px;margin-bottom:6px;">
              <span style="color:var(--text-secondary);">Nom du compte bénéficiaire :</span><br/>
              <strong id="bank-ben-name" style="color:var(--accent);">${escHtml(firstBank.beneficiary_name)}</strong>
            </div>
            <div style="font-size:12.5px;">
              <span style="color:var(--text-secondary);">Numéro de compte bénéficiaire (RIB) :</span><br/>
              <strong id="bank-ben-rib" style="font-family:monospace;font-size:14px;">${escHtml(firstBank.rib_number)}</strong>
              <button type="button" class="btn btn-dark btn-sm" style="margin-inline-start:8px;" onclick="copyText(document.getElementById('bank-ben-rib').textContent, 'RIB copié !')">Copier RIB</button>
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
    const firstNet = first?.networks?.[0] || 'TRON';
    container.innerHTML = `
      <form onsubmit="submitCryptoDeposit(event)">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>Crypto-monnaie</label>
            <select id="crypto-dep-cur" onchange="updateCryptoDepositNetwork()">
              ${cryptos.map((c) => `<option value="${escHtml(c.currency)}">${escHtml(c.currency)} — ${escHtml(c.name)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Réseau (Network)</label>
            <select id="crypto-dep-net" onchange="updateCryptoDepositAddress()">
              ${(first?.networks || ['TRON']).map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="card" style="background:var(--bg-input);text-align:center;">
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">Adresse de dépôt officielle NexoBet</div>
          <div id="crypto-dep-addr" style="font-family:monospace;font-size:13px;word-break:break-all;color:var(--accent);font-weight:700;margin-bottom:8px;">
            ${escHtml(first?.addresses?.[firstNet] || 'Adresse non disponible')}
          </div>
          <button type="button" class="btn btn-dark btn-sm" onclick="copyText(document.getElementById('crypto-dep-addr').textContent, 'Adresse copiée !')">📋 Copier l'adresse</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label>Montant envoyé</label>
            <input type="number" step="0.0001" min="0.0001" id="crypto-dep-amt" required placeholder="50" />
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
  const amount = Number(document.getElementById('fiat-amount')?.value || 0);
  const phone = (document.getElementById('fiat-phone')?.value || '').trim();
  if (amount <= 0) return showToast('Veuillez entrer un montant valide.');
  if (!phone) return showToast('Veuillez entrer votre numéro de téléphone.');

  state.fiatDepositDraft = {
    currency: document.getElementById('fiat-cur')?.value || 'MAD',
    method_name: document.getElementById('fiat-method')?.value || '',
    amount,
    phone,
    bonus_id: document.getElementById('fiat-bonus')?.value || ''
  };
  state.fiatDepositStep = 2;
  renderDepositSubtab('fiat');
}

function updateSelectedBankDetails() {
  const idx = Number(document.getElementById('fiat-bank-select')?.value || 0);
  const bank = getAvailableFiatBanks()[idx];
  if (bank) {
    setText('bank-ben-name', bank.beneficiary_name || '');
    setText('bank-ben-rib', bank.rib_number || '');
  }
}

async function submitFiatDeposit(e) {
  e.preventDefault();
  const fileInput = document.getElementById('fiat-screenshot');
  const file = fileInput?.files?.[0];
  if (file && file.size > 20 * 1024 * 1024) {
    return showToast('La taille de la capture dépasse 20 Mo.');
  }

  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const idx = Number(document.getElementById('fiat-bank-select')?.value || 0);
    const bank = getAvailableFiatBanks()[idx];
    const fd = new FormData();
    fd.append('currency', state.fiatDepositDraft.currency || 'MAD');
    fd.append('method_name', state.fiatDepositDraft.method_name || '');
    fd.append('amount', state.fiatDepositDraft.amount || 0);
    fd.append('phone', state.fiatDepositDraft.phone || '');
    fd.append('bonus_id', state.fiatDepositDraft.bonus_id || '');
    fd.append('bank_selected', bank ? bank.bank_name : 'Bank Transfer');
    fd.append('sender_name', document.getElementById('fiat-sender-name')?.value.trim() || '');
    fd.append('sender_rib', document.getElementById('fiat-sender-rib')?.value.trim() || '');
    if (file) {
      fd.append('screenshot', file);
    }

    const res = await api('/api/wallet/deposit/fiat', 'POST', fd, true);
    if (!res || res.error) return showToast(res?.error || 'Erreur lors du dépôt');
    closeModal('wallet-modal');
    showToast('✅ Demande de dépôt envoyée avec succès !');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function updateCryptoDepositNetwork() {
  const cur = document.getElementById('crypto-dep-cur')?.value;
  const c = (state.bootstrap.cryptos || []).find((x) => x.currency === cur);
  const netSel = document.getElementById('crypto-dep-net');
  if (netSel) {
    netSel.innerHTML = (c?.networks || []).map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('');
  }
  updateCryptoDepositAddress();
}

function updateCryptoDepositAddress() {
  const cur = document.getElementById('crypto-dep-cur')?.value;
  const net = document.getElementById('crypto-dep-net')?.value;
  const c = (state.bootstrap.cryptos || []).find((x) => x.currency === cur);
  setText('crypto-dep-addr', c?.addresses?.[net] || 'Adresse non disponible');
}

async function submitCryptoDeposit(e) {
  e.preventDefault();
  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/wallet/deposit/crypto', 'POST', {
      currency: document.getElementById('crypto-dep-cur')?.value,
      network: document.getElementById('crypto-dep-net')?.value,
      amount: document.getElementById('crypto-dep-amt')?.value,
      tx_id: document.getElementById('crypto-dep-txid')?.value.trim()
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');
    closeModal('wallet-modal');
    showToast('✅ Dépôt crypto soumis pour validation !');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function submitTip(e) {
  e.preventDefault();
  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/wallet/tip', 'POST', {
      recipient_username: document.getElementById('tip-username')?.value.trim(),
      currency: document.getElementById('tip-currency')?.value,
      amount: document.getElementById('tip-amount')?.value
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur lors du transfert');
    closeModal('wallet-modal');
    await loadUserState();
    showToast('🎁 Pourboire envoyé avec succès !');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function submitExchange(e) {
  e.preventDefault();
  const from_currency = document.getElementById('ex-from')?.value;
  const to_currency = document.getElementById('ex-to')?.value;
  if (from_currency === to_currency) {
    return showToast('Veuillez choisir deux devises différentes.');
  }

  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/wallet/exchange', 'POST', {
      from_currency,
      to_currency,
      amount: document.getElementById('ex-amount')?.value
    });
    if (!res || res.error) return showToast(res?.error || "Erreur lors de l'échange");
    closeModal('wallet-modal');
    await loadUserState();
    showToast(`🔄 Échange réussi : +${res.received_amount}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ================= WITHDRAW MODAL =================
async function openWithdrawModal() {
  if (!state.token) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  openModal('withdraw-modal');
  const body = document.getElementById('withdraw-modal-body');
  if (!body) return;
  body.innerHTML = '<p style="color:var(--text-secondary);">Vérification de votre éligibilité au retrait...</p>';

  const elig = await api('/api/wallet/withdraw/eligibility');
  if (!elig || elig.error) {
    body.innerHTML = `<p style="color:var(--danger);">${escHtml(elig?.error || 'Impossible de vérifier votre éligibilité.')}</p>`;
    return;
  }

  if (!elig.email_verified) {
    body.innerHTML = `
      <div style="text-align:center;padding:20px;">
        <div style="font-size:46px;margin-bottom:10px;">📧</div>
        <h3 style="color:var(--warning);margin-bottom:8px;">Vérification E-mail Requise</h3>
        <p style="color:var(--text-secondary);font-size:14px;margin-bottom:16px;" data-i18n="email_verify_required">${tr('email_verify_required')}</p>
        <button class="btn btn-accent" onclick="closeModal('withdraw-modal');openSettingsModal();">Aller dans Paramètres pour vérifier</button>
      </div>
    `;
    return;
  }

  if (!elig.wager_unlocked) {
    const pct = elig.deposit_wager_required > 0
      ? Math.min(100, Math.round((Number(elig.deposit_wagered || 0) / Number(elig.deposit_wager_required || 1)) * 100))
      : 0;
    body.innerHTML = `
      <div style="text-align:center;padding:22px;background:var(--bg-input);border:1px solid var(--warning);border-radius:14px;">
        <div style="font-size:48px;margin-bottom:10px;">🔒</div>
        <h3 style="color:var(--warning);margin-bottom:8px;" data-i18n="wager_lock_title">${tr('wager_lock_title')}</h3>
        <p style="color:var(--text-secondary);font-size:14px;max-width:460px;margin:0 auto 16px;" data-i18n="wager_lock_msg">${tr('wager_lock_msg')}</p>
        <div style="max-width:400px;margin:0 auto 14px;">
          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">
            <span>Progression de mise</span>
            <strong style="color:var(--accent);">$${Number(elig.deposit_wagered || 0).toFixed(2)} / $${Number(elig.deposit_wager_required || 0).toFixed(2)} (${pct}%)</strong>
          </div>
          <div class="progress-bar" style="height:10px;"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div style="font-size:12px;color:var(--danger);margin-top:8px;">
            Montant restant à jouer : <strong>$${Number(elig.remaining_wager || 0).toFixed(2)} USD</strong>
          </div>
        </div>
        <button class="btn btn-accent" onclick="closeModal('withdraw-modal');navigate('home');">🎰 Jouer maintenant</button>
      </div>
    `;
    return;
  }

  body.innerHTML = `
    <div class="tabs">
      <button class="tab-btn active" id="wdr-tab-crypto" onclick="renderWithdrawSubtab('crypto')">🪙 ${tr('crypto_currency')}</button>
      <button class="tab-btn" id="wdr-tab-fiat" onclick="renderWithdrawSubtab('fiat')">💵 ${tr('fiat_currency')} (USD)</button>
    </div>
    <div id="withdraw-sub-body"></div>
  `;
  renderWithdrawSubtab('crypto');
}

function renderWithdrawSubtab(sub) {
  const tabC = document.getElementById('wdr-tab-crypto');
  const tabF = document.getElementById('wdr-tab-fiat');
  if (tabC) tabC.classList.toggle('active', sub === 'crypto');
  if (tabF) tabF.classList.toggle('active', sub === 'fiat');

  const box = document.getElementById('withdraw-sub-body');
  if (!box) return;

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
            <option value="NexoBet Vault">NexoBet Vault (Illimité ∞ • Instantané)</option>
            <option value="Bank Transfer">Virement Bancaire (Bank Transfer)</option>
            <option value="Bank to Bank">Bank to Bank</option>
          </select>
        </div>
        <div style="margin-bottom:12px;">
          <label>Montant (USD)</label>
          <input type="number" step="0.01" min="1" id="wdr-fiat-amount" required placeholder="50.00" />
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
              ${cryptos.map((c) => `<option value="${escHtml(c.currency)}">${escHtml(c.currency)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>Réseau</label>
            <select id="wdr-crypto-net">
              ${(first?.networks || ['TRON']).map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('')}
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
          <input type="number" step="0.0001" min="0.0001" id="wdr-crypto-amt" required placeholder="0.00" />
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
            <strong id="wdr-min-display">${escHtml(first?.min_withdraw || 10)} ${escHtml(first?.currency || 'USDT')}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <span style="color:var(--text-secondary);">Frais de transaction :</span>
            <strong id="wdr-fee-display" style="color:var(--success);">${Number(first?.withdraw_fee || 0) === 0 ? tr('free_fee') : `${escHtml(first.withdraw_fee)} ${escHtml(first.currency)}`}</strong>
          </div>
        </div>
        <button type="submit" class="btn btn-accent btn-block">Retirer maintenant</button>
      </form>
    `;
  }
}

function updateWithdrawCryptoMeta() {
  const cur = document.getElementById('wdr-crypto-cur')?.value;
  const c = (state.bootstrap.cryptos || []).find((x) => x.currency === cur);
  if (!c) return;
  const netSel = document.getElementById('wdr-crypto-net');
  if (netSel) netSel.innerHTML = (c.networks || []).map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('');
  setText('wdr-min-display', `${c.min_withdraw} ${c.currency}`);
  const feeEl = document.getElementById('wdr-fee-display');
  if (feeEl) {
    if (Number(c.withdraw_fee) === 0) {
      feeEl.textContent = tr('free_fee');
      feeEl.style.color = 'var(--success)';
    } else {
      feeEl.textContent = `${c.withdraw_fee} ${c.currency}`;
      feeEl.style.color = 'var(--text-primary)';
    }
  }
}

async function pasteWithdrawAddress() {
  try {
    const txt = await navigator.clipboard.readText();
    const inp = document.getElementById('wdr-crypto-addr');
    if (inp) inp.value = txt;
  } catch (e) {
    showToast('Utilisez Ctrl+V pour coller votre adresse.');
  }
}

function setWithdrawPct(pct) {
  const cur = document.getElementById('wdr-crypto-cur')?.value;
  const c = (state.bootstrap.cryptos || []).find((x) => x.currency === cur);
  const w = (state.wallets || []).find((x) => x.currency === cur);
  const amtInp = document.getElementById('wdr-crypto-amt');
  if (!amtInp) return;
  if (pct === 0 && c) amtInp.value = c.min_withdraw;
  else if (w) amtInp.value = (Number(w.balance || 0) * pct).toFixed(4);
}

async function submitWithdraw(e, type) {
  e.preventDefault();
  const btn = e.target?.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const payload = type === 'fiat'
      ? {
          method_type: 'fiat',
          method_name: document.getElementById('wdr-fiat-method')?.value,
          currency: 'USD',
          amount: document.getElementById('wdr-fiat-amount')?.value,
          destination: document.getElementById('wdr-fiat-iban')?.value.trim(),
          account_holder: document.getElementById('wdr-fiat-holder')?.value.trim()
        }
      : {
          method_type: 'crypto',
          method_name: document.getElementById('wdr-crypto-cur')?.value,
          currency: document.getElementById('wdr-crypto-cur')?.value,
          network: document.getElementById('wdr-crypto-net')?.value,
          amount: document.getElementById('wdr-crypto-amt')?.value,
          destination: document.getElementById('wdr-crypto-addr')?.value.trim()
        };

    const res = await api('/api/wallet/withdraw', 'POST', payload);
    if (!res || res.error) return showToast(res?.error || 'Erreur lors du retrait');
    closeModal('withdraw-modal');
    await loadUserState();
    showToast(res.moved_to_vault ? '🔐 Transféré vers NexoBet Vault !' : '💸 Demande de retrait enregistrée !');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ================= VAULT MODAL =================
function openVaultModal() {
  if (!state.token) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  const w = (state.wallets || []).find((x) => x.currency === state.activeCurrency) || state.wallets?.[0] || { currency: 'USDT', vault_balance: 0, balance: 0 };
  setHtml('vault-modal-body', `
    <div class="card" style="background:var(--bg-input);text-align:center;">
      <div style="font-size:12px;color:var(--text-secondary);">Solde dans votre Coffre-fort (${escHtml(w.currency)})</div>
      <div style="font-size:28px;font-weight:900;color:var(--accent);margin:6px 0;">${Number(w.vault_balance || 0).toFixed(4)} ${escHtml(w.currency)}</div>
      <div style="font-size:12px;color:var(--text-secondary);">Disponible : ${Number(w.balance || 0).toFixed(4)} ${escHtml(w.currency)}</div>
    </div>
    <div style="margin-bottom:12px;">
      <label>Montant (${escHtml(w.currency)})</label>
      <input type="number" step="0.0001" min="0.0001" id="vault-amount" placeholder="0.00" />
    </div>
    <div style="display:flex;gap:10px;">
      <button class="btn btn-accent btn-block" onclick="vaultAction('deposit', '${escHtml(w.currency)}')">Déposer dans le coffre</button>
      <button class="btn btn-dark btn-block" onclick="vaultAction('withdraw', '${escHtml(w.currency)}')">Retirer du coffre</button>
    </div>
  `);
  openModal('vault-modal');
}

async function vaultAction(action, currency) {
  const amount = Number(document.getElementById('vault-amount')?.value || 0);
  if (amount <= 0) return showToast('Veuillez entrer un montant valide.');
  const res = await api('/api/wallet/vault', 'POST', { action, currency, amount });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  await loadUserState();
  openVaultModal();
  showToast('🔐 Coffre-fort mis à jour !');
}

// ================= SETTINGS & STATS MODALS =================
function openSettingsModal() {
  if (!state.token || !state.user) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  switchSettingsTab('general');
  openModal('settings-modal');
}

function switchSettingsTab(tab) {
  const stGen = document.getElementById('stab-general');
  const stSec = document.getElementById('stab-security');
  if (stGen) stGen.classList.toggle('active', tab === 'general');
  if (stSec) stSec.classList.toggle('active', tab === 'security');

  const body = document.getElementById('settings-modal-body');
  if (!body || !state.user) return;
  const lang = getSafeLang();

  if (tab === 'general') {
    body.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px;">
        <div>
          <label>Langue préférée</label>
          <select onchange="changeLanguage(this.value)">
            <option value="fr" ${lang === 'fr' ? 'selected' : ''}>Français</option>
            <option value="ar" ${lang === 'ar' ? 'selected' : ''}>العربية</option>
            <option value="en" ${lang === 'en' ? 'selected' : ''}>English</option>
          </select>
        </div>
        <div>
          <label>Mode Fantôme (Masquer le pseudo)</label>
          <select onchange="api('/api/user/settings','POST',{ghost_mode:this.value==='1'}).then(loadUserState)">
            <option value="0" ${!state.user.ghost_mode ? 'selected' : ''}>Désactivé (Public)</option>
            <option value="1" ${state.user.ghost_mode ? 'selected' : ''}>Activé (Masqué)</option>
          </select>
        </div>
      </div>
      <div class="card" style="background:var(--bg-input);">
        <label>Nom d'utilisateur (Modifiable 1 seule fois)</label>
        <div style="display:flex;gap:8px;">
          <input type="text" id="set-username" value="${escHtml(state.user.username)}" ${state.user.username_changed ? 'disabled' : ''} />
          ${!state.user.username_changed
            ? `<button class="btn btn-dark" onclick="updateUsernameOnce()">Modifier</button>`
            : '<span style="font-size:12px;color:var(--text-secondary);align-self:center;">Déjà modifié</span>'}
        </div>
      </div>
      <div class="card" style="background:var(--bg-input);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <div>
            <strong>Adresse E-mail : ${escHtml(state.user.email)}</strong>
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
          <input type="text" id="set-phone" value="${escHtml(state.user.phone || '')}" placeholder="+212 6XX XXX XXX" />
          <button class="btn btn-dark" onclick="savePhoneNumber()">Vérifier & Enregistrer</button>
        </div>
      </div>
    `;
  } else {
    body.innerHTML = `
      <form onsubmit="updatePassword(event)">
        <div style="margin-bottom:12px;">
          <label>Nouveau mot de passe</label>
          <input type="password" id="sec-new-pass" required minlength="6" placeholder="Minimum 6 caractères" />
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
  const val = (document.getElementById('set-username')?.value || '').trim();
  if (!val) return showToast("Veuillez entrer un nom d'utilisateur.");
  const res = await api('/api/user/settings', 'POST', { new_username: val });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  await loadUserState();
  switchSettingsTab('general');
  showToast("Nom d'utilisateur mis à jour !");
}

async function requestEmailCode() {
  const res = await api('/api/user/verify-email/request', 'POST');
  if (!res || res.error) return showToast(res?.error || "Erreur d'envoi du code");
  if (res.code) {
    const inp = document.getElementById('email-verify-code');
    if (inp) inp.value = res.code;
    showToast(`Code envoyé à votre e-mail : ${res.code}`);
  } else {
    showToast('Code envoyé à votre adresse e-mail !');
  }
}

async function confirmEmailCode() {
  const code = (document.getElementById('email-verify-code')?.value || '').trim();
  if (!code) return showToast('Veuillez entrer le code.');
  const res = await api('/api/user/verify-email/confirm', 'POST', { code });
  if (!res || res.error) return showToast(res?.error || 'Code invalide');
  await loadUserState();
  switchSettingsTab('general');
  showToast('✅ Adresse e-mail vérifiée à 100% !');
}

async function savePhoneNumber() {
  const phone = (document.getElementById('set-phone')?.value || '').trim();
  if (!phone) return showToast('Veuillez entrer un numéro de téléphone.');
  const res = await api('/api/user/settings', 'POST', { phone });
  if (res?.error) return showToast(res.error);
  await loadUserState();
  showToast('✅ Numéro de téléphone enregistré !');
}

async function updatePassword(e) {
  e.preventDefault();
  const new_password = document.getElementById('sec-new-pass')?.value || '';
  if (new_password.length < 6) {
    return showToast('Le mot de passe doit contenir au moins 6 caractères.');
  }
  const current_password=prompt('Mot de passe actuel'); if(!current_password)return;
  const res = await api('/api/user/security', 'POST', { new_password,current_password });
  if (!res || res.error) return showToast(res?.error || 'Erreur');
  document.getElementById('sec-new-pass').value = '';
  showToast('✅ Mot de passe mis à jour !');
}

async function toggle2FA() {
  const res = await api('/api/user/security', 'POST', { two_fa_enabled: !state.user.two_fa_enabled });
  if (res?.error) return showToast(res.error);
  await loadUserState();
  switchSettingsTab('security');
  showToast('Statut 2FA mis à jour !');
}

async function openStatsModal() {
  if (!state.token) return openAuthModal('login');
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  setHtml('stats-modal-body', '<p style="color:var(--text-secondary);">Chargement des statistiques...</p>');
  openModal('stats-modal');

  const s = await api('/api/stats');
  if (!s || s.error) {
    setHtml('stats-modal-body', `<p style="color:var(--danger);">${escHtml(s?.error || 'Erreur de chargement')}</p>`);
    return;
  }
  setHtml('stats-modal-body', `
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:14px;">
      <div class="card" style="background:var(--bg-input);">
        <h4 style="color:var(--accent);margin-bottom:8px;">🎰 Statistiques Casino</h4>
        <div>Total des paris : <strong>${Number(s.casino?.total || 0)}</strong></div>
        <div style="color:var(--success);">Victoires : <strong>${Number(s.casino?.wins || 0)}</strong></div>
        <div style="color:var(--danger);">Défaites : <strong>${Number(s.casino?.losses || 0)}</strong></div>
        <div>Total misé : <strong>$${Number(s.casino?.wagered || 0).toFixed(2)}</strong></div>
      </div>
      <div class="card" style="background:var(--bg-input);">
        <h4 style="color:var(--accent);margin-bottom:8px;">⚽ Statistiques Sports</h4>
        <div>Total des paris : <strong>${Number(s.sports?.total || 0)}</strong></div>
        <div style="color:var(--success);">Victoires : <strong>${Number(s.sports?.wins || 0)}</strong></div>
        <div style="color:var(--danger);">Défaites : <strong>${Number(s.sports?.losses || 0)}</strong></div>
        <div>Total misé : <strong>$${Number(s.sports?.wagered || 0).toFixed(2)}</strong></div>
      </div>
    </div>
  `);
}

// ================= AFFILIATE / PARTNERS FLOW =================
function handleAffiliateClick() {
  const pm = document.getElementById('profile-menu');
  if (pm) pm.classList.remove('open');
  if (!state.user) return openAuthModal('login');
  if (state.user.partner_status === 'approved') {
    window.location.href = '/partners-dashboard.html';
    return;
  }
  if (state.user.partner_status === 'pending') {
    setText('affiliate-modal-text', tr('partner_pending_msg'));
    setHtml('affiliate-modal-actions', `<button class="btn btn-dark btn-block" onclick="closeModal('affiliate-modal')">OK</button>`);
  } else {
    setText('affiliate-modal-text', tr('partner_confirm_msg'));
    setHtml('affiliate-modal-actions', `
      <button class="btn btn-dark btn-block" onclick="closeModal('affiliate-modal')">${tr('cancel')}</button>
      <button class="btn btn-accent btn-block" onclick="submitPartnerRequest()">${tr('yes_confirm')}</button>
    `);
  }
  openModal('affiliate-modal');
}

async function submitPartnerRequest() {
  const res = await api('/api/partners/request', 'POST');
  if (res?.error) return showToast(res.error);
  if (res?.status === 'approved') {
    window.location.href = '/partners-dashboard.html';
  } else {
    await loadUserState();
    closeModal('affiliate-modal');
    showToast("📩 Demande envoyée à l'administration NexoBet !");
  }
}

// ================= PROMO CLAIM, CHAT, SEARCH & HELPERS =================
async function claimPromoCode() {
  const code = (document.getElementById('promo-code-input')?.value || '').trim();
  if (!code) return showToast('Veuillez entrer un code promo.');
  const res = await api('/api/rewards/claim', 'POST', { code });
  if (!res || res.error) return showToast(res?.error || 'Code invalide');
  setText('generic-modal-title', '🎉 Félicitations !');
  setHtml('generic-modal-body', `
    <div style="text-align:center;padding:12px;">
      <div style="font-size:48px;margin-bottom:10px;">🎁</div>
      <h3 style="color:var(--accent);margin-bottom:6px;">${escHtml(res.reward?.title || '')}</h3>
      <p style="font-size:13px;color:var(--text-secondary);margin-bottom:14px;">
        Condition de mise : <strong>x${escHtml(res.reward?.wagering_multiplier || 1)}</strong> • Gain Max Retirable : <strong>$${escHtml(res.reward?.max_win_cap || 0)}</strong>
      </p>
      <button class="btn btn-accent btn-block" onclick="closeModal('generic-modal');navigate('rewards');">Super !</button>
    </div>
  `);
  openModal('generic-modal');
  await loadUserState();
}

async function claimReferralRewards() {
  const res = await api('/api/referral/claim', 'POST');
  if (!res || res.error) return showToast(res?.error || 'Aucun gain disponible');
  await loadUserState();
  navigate('referrals');
  showToast(`💰 $${Number(res.claimed || 0).toFixed(2)} transférés vers votre solde principal !`);
}

function switchChatRoom(room) {
  state.chatRoom = room;
  const gBtn = document.getElementById('chat-room-global');
  const sBtn = document.getElementById('chat-room-sport');
  if (gBtn) gBtn.className = `btn btn-sm ${room === 'Global' ? 'btn-accent' : 'btn-dark'}`;
  if (sBtn) sBtn.className = `btn btn-sm ${room === 'Sport' ? 'btn-accent' : 'btn-dark'}`;
  loadChatMessages();
}

async function loadChatMessages() {
  const res = await api(`/api/chat?room=${encodeURIComponent(state.chatRoom)}`);
  const box = document.getElementById('chat-messages-list');
  if (!box) return;
  const msgs = res?.messages || [];
  if (msgs.length === 0) {
    box.innerHTML = '<div style="text-align:center;color:var(--text-secondary);font-size:12px;padding:16px;">Aucun message dans ce salon.</div>';
    return;
  }
  box.innerHTML = msgs.map((m) => `
    <div class="chat-msg ${m.is_rain ? 'rain' : ''}">
      <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:2px;">
        <strong style="color:var(--accent);">${escHtml(m.username)}</strong>
        <span style="color:var(--text-secondary);">${escHtml(m.vip_tier)}</span>
      </div>
      <div>${escHtml(m.message)}</div>
    </div>
  `).join('');
  box.scrollTop = box.scrollHeight;
}

async function sendChatMessage(e) {
  e.preventDefault();
  if (!state.token) return openAuthModal('login');
  const inp = document.getElementById('chat-input');
  if (!inp) return;
  const msg = inp.value;
  if (!msg.trim()) return;
  inp.value = '';
  const res = await api('/api/chat', 'POST', { room: state.chatRoom, message: msg.trim() });
  if (res?.error) showToast(res.error);
  loadChatMessages();
}

function openRainModal() {
  if (!state.token) return openAuthModal('login');
  setText('generic-modal-title', '🌧️ Faire pleuvoir (Rain USDT)');
  setHtml('generic-modal-body', `
    <div style="margin-bottom:12px;">
      <label>Montant total (USDT)</label>
      <input type="number" id="rain-amt" min="1" value="10" />
    </div>
    <div style="margin-bottom:14px;">
      <label>Nombre de joueurs bénéficiaires (1 - 53)</label>
      <input type="number" id="rain-users" min="1" max="53" value="10" />
    </div>
    <button class="btn btn-accent btn-block" onclick="sendRain()">🌧️ Lancer la pluie</button>
  `);
  openModal('generic-modal');
}

async function sendRain() {
  const rain_amount = Number(document.getElementById('rain-amt')?.value || 0);
  const rain_users = Number(document.getElementById('rain-users')?.value || 0);
  if (rain_amount <= 0) return showToast('Montant invalide.');
  if (rain_users < 1 || rain_users > 53) return showToast('Le nombre de joueurs doit être entre 1 et 53.');

  const res = await api('/api/chat', 'POST', { room: state.chatRoom, is_rain: true, rain_amount, rain_users });
  if (!res || res.error) return showToast(res?.error || 'Solde insuffisant');
  closeModal('generic-modal');
  loadChatMessages();
  loadUserState();
}

function openSearchModal() {
  setText('generic-modal-title', '🔍 Explorer les jeux NexoBet');
  setHtml('generic-modal-body', `
    <input type="text" placeholder="Rechercher un jeu..." oninput="filterSearchModal(this.value)" style="margin-bottom:12px;" />
    <div id="search-modal-results" style="display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;"></div>
  `);
  filterSearchModal('');
  openModal('generic-modal');
}

function filterSearchModal(q) {
  const games = (state.bootstrap.games || []).filter((g) => String(g.name || '').toLowerCase().includes(String(q || '').toLowerCase()));
  if (games.length === 0) {
    setHtml('search-modal-results', '<div style="text-align:center;color:var(--text-secondary);padding:12px;">Aucun jeu trouvé.</div>');
    return;
  }
  setHtml('search-modal-results', games.map((g) => `
    <div onclick="closeModal('generic-modal');openGameArena('${escHtml(g.slug)}')" style="display:flex;justify-content:space-between;padding:10px;background:var(--bg-input);border-radius:8px;cursor:pointer;">
      <span>${escHtml(g.icon || '🎮')} <strong>${escHtml(g.name)}</strong></span>
      <span style="color:var(--accent);font-size:12px;">Jouer →</span>
    </div>
  `).join(''));
}

function openEliteBenefitsModal() {
  setText('generic-modal-title', '🎁 Avantages du Club Élite');
  setHtml('generic-modal-body', `
    <div class="card" style="background:var(--bg-input);"><strong>⚡ Rakeback Instantané</strong><p style="font-size:12px;color:var(--text-secondary);">Récupérez un pourcentage sur chaque mise instantanément.</p></div>
    <div class="card" style="background:var(--bg-input);"><strong>📅 Bonus Hebdomadaire & Mensuel</strong><p style="font-size:12px;color:var(--text-secondary);">Distribué automatiquement selon votre volume de jeu.</p></div>
  `);
  openModal('generic-modal');
}

function openSupportModal() {
  setText('generic-modal-title', '🎧 Assistance en direct 24/7');
  setHtml('generic-modal-body', `
    <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">Notre équipe support NexoBet est disponible 24h/24 sur Telegram et WhatsApp.</p>
    <a href="${escHtml(state.bootstrap.settings?.telegram_url || '#')}" target="_blank" class="btn btn-accent btn-block" style="margin-bottom:8px;">✈️ Contacter sur Telegram</a>
    <a href="${escHtml(state.bootstrap.settings?.whatsapp_url || '#')}" target="_blank" class="btn btn-dark btn-block">💬 Chaîne WhatsApp Officielle</a>
  `);
  openModal('generic-modal');
}

// ================= GLOBAL UI LISTENERS =================
document.addEventListener('click', (e) => {
  const pm = document.getElementById('profile-menu');
  if (pm && pm.classList.contains('open') && !e.target.closest('#profile-menu') && !e.target.closest('#auth-controls')) {
    pm.classList.remove('open');
  }
  if (e.target.classList && e.target.classList.contains('modal') && e.target.classList.contains('open')) {
    e.target.classList.remove('open');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal.open').forEach((m) => m.classList.remove('open'));
    const pm = document.getElementById('profile-menu');
    if (pm) pm.classList.remove('open');
  }
});

window.addEventListener('DOMContentLoaded', initApp);
