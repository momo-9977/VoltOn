let betSlip = [];
let currentSportFilter = 'football';

async function renderSportsView(sport = 'football') {
  currentSportFilter = sport;
  const view = document.getElementById('main-view');
  view.innerHTML = `<div class="card"><h3>Chargement des matchs ${sport.toUpperCase()}...</h3></div>`;

  const res = await api(`/api/sports/matches?sport=${sport}`);
  const matches = res?.matches || [];

  view.innerHTML = `
    <div class="hero-banner" style="padding:20px 26px;">
      <div>
        <div class="hero-title">${sport === 'football' ? '⚽ Football En Direct & À Venir' : '🎾 Tennis ATP / WTA'}</div>
        <p style="color:var(--text-secondary);font-size:13.5px;">Sélectionnez une ou plusieurs cotes pour créer un pari Simple ou Combiné (Double Play).</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn ${sport === 'football' ? 'btn-accent' : 'btn-dark'}" onclick="renderSportsView('football')">⚽ Football</button>
        <button class="btn ${sport === 'tennis' ? 'btn-accent' : 'btn-dark'}" onclick="renderSportsView('tennis')">🎾 Tennis</button>
      </div>
    </div>
    <div id="matches-container">
      ${matches.length === 0 ? '<div class="card">Aucun match disponible pour le moment.</div>' : matches.map(m => {
        const picked1 = betSlip.some(s => s.match_id === m.id && s.pick === '1');
        const pickedX = betSlip.some(s => s.match_id === m.id && s.pick === 'X');
        const picked2 = betSlip.some(s => s.match_id === m.id && s.pick === '2');
        return `
          <div class="match-card">
            <div>
              <div style="font-size:11px;color:var(--accent);font-weight:700;margin-bottom:3px;">
                ${m.is_live ? '<span style="color:var(--danger);">● LIVE</span> • ' : ''}${m.league}
              </div>
              <div style="font-weight:800;font-size:15px;">${m.home_team} <span style="color:var(--text-secondary);">vs</span> ${m.away_team}</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">Score: ${m.score}</div>
            </div>
            <div class="odds-group">
              <button class="odd-btn ${picked1 ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, '${m.home_team.replace(/'/g, "\'")} vs ${m.away_team.replace(/'/g, "\'")}', '1', ${m.odd_1})">
                <div style="font-size:10px;color:var(--text-secondary);">1</div>
                <strong>${Number(m.odd_1).toFixed(2)}</strong>
              </button>
              ${m.odd_x > 0 ? `
                <button class="odd-btn ${pickedX ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, '${m.home_team.replace(/'/g, "\'")} vs ${m.away_team.replace(/'/g, "\'")}', 'X', ${m.odd_x})">
                  <div style="font-size:10px;color:var(--text-secondary);">X</div>
                  <strong>${Number(m.odd_x).toFixed(2)}</strong>
                </button>
              ` : ''}
              <button class="odd-btn ${picked2 ? 'picked' : ''}" onclick="toggleBetSelection(${m.id}, '${m.home_team.replace(/'/g, "\'")} vs ${m.away_team.replace(/'/g, "\'")}', '2', ${m.odd_2})">
                <div style="font-size:10px;color:var(--text-secondary);">2</div>
                <strong>${Number(m.odd_2).toFixed(2)}</strong>
              </button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function toggleBetSelection(matchId, matchName, pick, odd) {
  const existingIdx = betSlip.findIndex(s => s.match_id === matchId);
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
  renderSportsView(currentSportFilter);
  if (betSlip.length > 0) {
    document.getElementById('betslip-drawer').classList.add('open');
  }
}

function renderBetSlip() {
  document.getElementById('betslip-count').textContent = betSlip.length;
  document.getElementById('betslip-cur').textContent = state.activeCurrency || 'USDT';
  const listEl = document.getElementById('betslip-items');
  if (betSlip.length === 0) {
    listEl.innerHTML = '<div style="text-align:center;color:var(--text-secondary);font-size:13px;padding:24px 0;">Votre coupon est vide. Cliquez sur une cote pour parier.</div>';
    document.getElementById('betslip-total-odds').textContent = '1.00';
    document.getElementById('betslip-potential').textContent = '0.00';
    return;
  }

  let totalOdds = 1;
  listEl.innerHTML = betSlip.map((s, idx) => {
    totalOdds *= s.odd;
    return `
      <div class="card" style="padding:10px;margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <strong>${s.match_name}</strong>
          <span style="cursor:pointer;color:var(--danger);" onclick="betSlip.splice(${idx},1);renderBetSlip();renderSportsView(currentSportFilter);">✕</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--accent);margin-top:4px;">
          <span>Choix: <strong>${s.pick}</strong></span>
          <strong>@${Number(s.odd).toFixed(2)}</strong>
        </div>
      </div>
    `;
  }).join('');

  const stake = parseFloat(document.getElementById('betslip-stake').value) || 0;
  document.getElementById('betslip-total-odds').textContent = totalOdds.toFixed(2);
  document.getElementById('betslip-potential').textContent = `${(stake * totalOdds).toFixed(2)} ${state.activeCurrency}`;
}

async function submitSportsBet() {
  if (!state.token) return openAuthModal('login');
  if (betSlip.length === 0) return showToast('Ajoutez au moins une sélection !');
  const stake = parseFloat(document.getElementById('betslip-stake').value) || 0;
  const res = await api('/api/sports/bet', 'POST', {
    selections: betSlip,
    currency: state.activeCurrency,
    stake
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur lors du pari');

  betSlip = [];
  renderBetSlip();
  toggleDrawer('betslip-drawer');
  showToast(`🎫 Pari sportif #${res.ticket_id} enregistré avec succès !`);
  await loadUserState();
}
