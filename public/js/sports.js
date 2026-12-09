let betSlip = [];
let currentSportFilter = 'football';
let currentMatches = [];

// دالة مساعدة للترجمة مع نص احتياطي في حال عدم وجود المفتاح في i18n.js
function tr(key, fallback) {
  if (typeof window.t === 'function') {
    const val = window.t(key);
    if (val && val !== key) return val;
  }
  return fallback;
}

function escSportHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function renderSportsView(sport = 'football') {
  currentSportFilter = sport;
  const view = document.getElementById('main-view');
  if (!view) return;

  view.innerHTML = `<div class="card"><h3>${tr('loading', 'Chargement...')} (${sport.toUpperCase()})</h3></div>`;

  const res = await api(`/api/sports/matches?sport=${encodeURIComponent(sport)}`);
  currentMatches = res?.matches || [];

  const titleText = sport === 'football'
    ? `⚽ ${tr('football', 'Football')} — ${tr('live_matches', 'En direct')} & ${tr('upcoming_matches', 'À venir')}`
    : `🎾 ${tr('tennis', 'Tennis')} ATP / WTA`;

  view.innerHTML = `
    <div class="hero-banner" style="padding:20px 26px;">
      <div>
        <div class="hero-title">${titleText}</div>
        <p style="color:var(--text-secondary);font-size:13.5px;">${tr('empty_slip', 'Sélectionnez une ou plusieurs cotes pour créer un pari Simple ou Combiné.')}</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn ${sport === 'football' ? 'btn-accent' : 'btn-dark'}" onclick="renderSportsView('football')">⚽ ${tr('football', 'Football')}</button>
        <button class="btn ${sport === 'tennis' ? 'btn-accent' : 'btn-dark'}" onclick="renderSportsView('tennis')">🎾 ${tr('tennis', 'Tennis')}</button>
      </div>
    </div>
    <div id="matches-container"></div>
  `;

  renderMatchesList();
}

function renderMatchesList() {
  const container = document.getElementById('matches-container');
  if (!container) return;

  if (currentMatches.length === 0) {
    container.innerHTML = `<div class="card">${tr('no_data', 'Aucun match disponible pour le moment.')}</div>`;
    return;
  }

  container.innerHTML = currentMatches.map((m) => {
    const picked1 = betSlip.some((s) => s.match_id === m.id && s.pick === '1');
    const pickedX = betSlip.some((s) => s.match_id === m.id && s.pick === 'X');
    const picked2 = betSlip.some((s) => s.match_id === m.id && s.pick === '2');

    return `
      <div class="match-card">
        <div>
          <div style="font-size:11px;color:var(--accent);font-weight:700;margin-bottom:3px;">
            ${m.is_live ? '<span style="color:var(--danger);">● LIVE</span> • ' : ''}${escSportHtml(m.league)}
          </div>
          <div style="font-weight:800;font-size:15px;">
            ${escSportHtml(m.home_team)} <span style="color:var(--text-secondary);">vs</span> ${escSportHtml(m.away_team)}
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
            Score: ${escSportHtml(m.score || '0 - 0')}
          </div>
        </div>
        <div class="odds-group">
          <button class="odd-btn ${picked1 ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, '1')">
            <div style="font-size:10px;color:var(--text-secondary);">1</div>
            <strong>${Number(m.odd_1).toFixed(2)}</strong>
          </button>
          ${Number(m.odd_x) > 0 ? `
            <button class="odd-btn ${pickedX ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, 'X')">
              <div style="font-size:10px;color:var(--text-secondary);">X</div>
              <strong>${Number(m.odd_x).toFixed(2)}</strong>
            </button>
          ` : ''}
          <button class="odd-btn ${picked2 ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, '2')">
            <div style="font-size:10px;color:var(--text-secondary);">2</div>
            <strong>${Number(m.odd_2).toFixed(2)}</strong>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function toggleBetSelection(matchId, pick) {
  const match = currentMatches.find((m) => m.id === matchId);
  if (!match) return;

  const matchName = `${match.home_team} vs ${match.away_team}`;
  const odd = pick === '1' ? Number(match.odd_1) : pick === 'X' ? Number(match.odd_x) : Number(match.odd_2);

  const existingIdx = betSlip.findIndex((s) => s.match_id === matchId);
  if (existingIdx >= 0) {
    if (betSlip[existingIdx].pick === pick) {
      betSlip.splice(existingIdx, 1);
    } else {
      betSlip[existingIdx] = { match_id: matchId, match_name: matchName, pick, odd };
    }
  } else {
    betSlip.push({ match_id: matchId, match_name: matchName, pick, odd });
  }

  renderBetSlip();
  renderMatchesList();

  if (betSlip.length > 0) {
    const drawer = document.getElementById('betslip-drawer');
    if (drawer) drawer.classList.add('open');
  }
}

function removeBetSelection(index) {
  betSlip.splice(index, 1);
  renderBetSlip();
  renderMatchesList();
}

function clearBetSlip() {
  betSlip = [];
  renderBetSlip();
  renderMatchesList();
}

function renderBetSlip() {
  const countEl = document.getElementById('betslip-count');
  const curEl = document.getElementById('betslip-cur');
  const listEl = document.getElementById('betslip-items');
  const totalOddsEl = document.getElementById('betslip-total-odds');
  const potentialEl = document.getElementById('betslip-potential');
  const stakeInput = document.getElementById('betslip-stake');

  const currency = (typeof state !== 'undefined' && state.activeCurrency) ? state.activeCurrency : 'USDT';
  if (countEl) countEl.textContent = betSlip.length;
  if (curEl) curEl.textContent = currency;
  if (!listEl) return;

  if (betSlip.length === 0) {
    listEl.innerHTML = `<div style="text-align:center;color:var(--text-secondary);font-size:13px;padding:24px 0;">${tr('empty_slip', 'Votre coupon est vide. Cliquez sur une cote pour parier.')}</div>`;
    if (totalOddsEl) totalOddsEl.textContent = '1.00';
    if (potentialEl) potentialEl.textContent = `0.00 ${currency}`;
    return;
  }

  let totalOdds = 1;
  listEl.innerHTML = betSlip.map((s, idx) => {
    totalOdds *= Number(s.odd);
    return `
      <div class="card" style="padding:10px;margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <strong>${escSportHtml(s.match_name)}</strong>
          <span style="cursor:pointer;color:var(--danger);" onclick="removeBetSelection(${idx})">✕</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--accent);margin-top:4px;">
          <span>${tr('match_winner', 'Choix')}: <strong>${escSportHtml(s.pick)}</strong></span>
          <strong>@${Number(s.odd).toFixed(2)}</strong>
        </div>
      </div>
    `;
  }).join('');

  const stake = stakeInput ? (parseFloat(stakeInput.value) || 0) : 0;
  if (totalOddsEl) totalOddsEl.textContent = totalOdds.toFixed(2);
  if (potentialEl) potentialEl.textContent = `${(stake * totalOdds).toFixed(2)} ${currency}`;
}

async function submitSportsBet() {
  if (typeof state !== 'undefined' && !state.token) return openAuthModal('login');
  if (betSlip.length === 0) return showToast(tr('empty_slip', 'Ajoutez au moins une sélection !'));

  const stakeInput = document.getElementById('betslip-stake');
  const stake = stakeInput ? (parseFloat(stakeInput.value) || 0) : 0;
  if (stake <= 0) {
    return showToast(tr('insufficient_balance', 'Veuillez entrer un montant de mise valide.'));
  }

  const res = await api('/api/sports/bet', 'POST', {
    selections: betSlip,
    currency: state.activeCurrency,
    stake
  });

  if (!res || res.error) return showToast(res?.error || 'Erreur lors du pari');

  betSlip = [];
  renderBetSlip();
  renderMatchesList();

  const drawer = document.getElementById('betslip-drawer');
  if (drawer && drawer.classList.contains('open')) {
    toggleDrawer('betslip-drawer');
  }

  showToast(`🎫 ${tr('bet_placed_success', 'Pari sportif enregistré avec succès !')} (#${res.ticket_id})`);
  if (typeof loadUserState === 'function') {
    await loadUserState();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const stakeInput = document.getElementById('betslip-stake');
  if (stakeInput) {
    stakeInput.addEventListener('input', renderBetSlip);
  }
});