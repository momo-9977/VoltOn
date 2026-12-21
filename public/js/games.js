const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '💎', '👑', '⚡', '🌟']; // 🌟 = Scatter (Free Spins)
let selectedMinesTiles = [];
let minesRoundFinished = false;
let isGameBusy = false;

function gTr(key, fallback) {
  if (typeof window.t === 'function') {
    const val = window.t(key);
    if (val && val !== key) return val;
  }
  return fallback;
}

function openGameArena(slug) {
  if(['volt-mines','sweet-volt','volt-riviera','volt-nova','volt-limbo-arc','volt-sprint','volt-jelly'].includes(slug)){location.assign('/game/'+slug+'?play='+(state.token?'real':'demo'));return;}
  if (!state.token) {
    openAuthModal('login');
    return;
  }

  isGameBusy = false;
  minesRoundFinished = false;
  selectedMinesTiles = [];

  const gamesList = state.bootstrap?.games || [];
  const game = gamesList.find((g) => g.slug === slug) || {
    slug,
    name: slug.toUpperCase(),
    category: 'slots'
  };

  const titleEl = document.getElementById('game-modal-title');
  if (titleEl) {
    titleEl.textContent = `${game.icon || '🎮'} ${game.name} — ${gTr('provably_fair', 'Provably Fair')}`;
  }

  const body = document.getElementById('game-arena-body');
  if (!body) return;

  const cur = state.activeCurrency || 'USDT';

  if (game.slug === 'volt-crash' || game.slug === 'chicken-volt-2') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:24px;text-align:center;margin-bottom:14px;">
        <div style="font-size:13px;color:var(--text-secondary);">${gTr('multiplier', 'Multiplicateur')} Crash</div>
        <div id="crash-display" style="font-size:48px;font-weight:900;color:var(--accent);margin:8px 0;">1.00x</div>
        <div id="crash-status" style="font-size:13px;color:var(--text-secondary);">🚀 ${gTr('placing_bets', 'Prêt au décollage')}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="crash-bet" step="0.1" min="0.1" value="1" />
        </div>
        <div>
          <label>${gTr('auto_cashout', 'Retrait automatique')} (Ex: 2.00x)</label>
          <input type="number" id="crash-target" step="0.1" min="1.01" value="2.00" />
        </div>
      </div>
      <button class="btn btn-accent btn-block" id="btn-play-crash" onclick="playCrashGame()">🚀 ${gTr('bet', 'Lancer le vol')}</button>
    `;
  } else if (game.slug === 'volt-mines') {
    let tilesHtml = '';
    for (let i = 0; i < 25; i++) {
      tilesHtml += `<div class="mine-tile" id="mtile-${i}" onclick="toggleMineTile(${i})">❓</div>`;
    }
    body.innerHTML = `
      <p style="font-size:13px;color:var(--text-secondary);text-align:center;">${gTr('pick_tile', 'Sélectionnez les cases sûres puis validez votre tour !')}</p>
      <div class="mines-grid">${tilesHtml}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="mines-bet" step="0.1" min="0.1" value="1" />
        </div>
        <div>
          <label>${gTr('mines_count', 'Nombre de mines')} (1 - 24)</label>
          <input type="number" id="mines-count" min="1" max="24" value="3" />
        </div>
      </div>
      <div style="display:flex;gap:10px;">
        <button class="btn btn-accent btn-block" id="btn-play-mines" onclick="playMinesGame()">💎 ${gTr('cashout', 'Révéler & Encaisser')}</button>
        <button class="btn btn-dark" id="btn-reset-mines" style="display:none;" onclick="resetMinesBoard()">🔄</button>
      </div>
    `;
  } else if (game.slug === 'volt-dice') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:24px;text-align:center;margin-bottom:14px;">
        <div style="font-size:13px;color:var(--text-secondary);">${gTr('result', 'Résultat du lancer')} (0.00 - 100.00)</div>
        <div id="dice-result" style="font-size:46px;font-weight:900;color:var(--accent);margin:6px 0;">50.00</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="dice-bet" step="0.1" min="0.1" value="1" />
        </div>
        <div>
          <label>${gTr('roll_under', 'Lancer sous')} (${gTr('win_chance', 'Chance %')})</label>
          <input type="number" id="dice-target" min="2" max="98" value="50" />
        </div>
      </div>
      <button class="btn btn-accent btn-block" id="btn-play-dice" onclick="playDiceGame()">🎲 ${gTr('bet', 'Lancer le dé')}</button>
    `;
  } else if (game.slug === 'volt-plinko') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:22px;text-align:center;margin-bottom:14px;">
        <div style="font-size:38px;">🔺</div>
        <div id="plinko-result" style="font-size:24px;font-weight:900;color:var(--accent);margin-top:8px;">${gTr('drop_ball', 'Prêt à lâcher la bille')}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="plinko-bet" step="0.1" min="0.1" value="1" />
        </div>
        <div>
          <label>${gTr('risk_level', 'Niveau de risque')}</label>
          <select id="plinko-risk">
            <option value="low">${gTr('risk_low', 'Faible (Low)')}</option>
            <option value="medium" selected>${gTr('risk_medium', 'Moyen (Medium)')}</option>
            <option value="high">${gTr('risk_high', 'Élevé (High - 29x)')}</option>
          </select>
        </div>
      </div>
      <button class="btn btn-accent btn-block" id="btn-play-plinko" onclick="playPlinkoGame()">🟢 ${gTr('drop_ball', 'Lâcher la bille')}</button>
    `;
  } else if (game.category === 'roulette') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:22px;text-align:center;margin-bottom:14px;">
        <div id="roulette-result" style="font-size:34px;font-weight:900;color:var(--accent);">🎡 ${gTr('placing_bets', 'Faites vos jeux')}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="roulette-bet" step="0.1" min="0.1" value="1" />
        </div>
        <div>
          <label>${gTr('action', 'Choix')}</label>
          <select id="roulette-choice">
            <option value="red">🔴 ${gTr('red', 'Rouge')} (2x)</option>
            <option value="black">⚫ ${gTr('black', 'Noir')} (2x)</option>
            <option value="green">🟢 ${gTr('green', 'Zéro Vert')} (36x)</option>
          </select>
        </div>
      </div>
      <button class="btn btn-accent btn-block" id="btn-play-roulette" onclick="playRouletteGame()">🎡 ${gTr('spin', 'Tourner la roue')}</button>
    `;
  } else {
    // 5x3 Slots Engine (supports active Free Spins)
    const fsReward = (state.activeRewards || []).find(
      (r) => r.reward_type === 'free_spins' && r.game_slug === game.slug && Number(r.free_spins_left) > 0
    );
    let cells = '';
    for (let i = 0; i < 15; i++) {
      cells += `<div class="slot-cell" id="scell-${i}">${SLOT_SYMBOLS[i % SLOT_SYMBOLS.length]}</div>`;
    }
    body.innerHTML = `
      ${fsReward ? `<div id="slot-fs-banner" style="background:rgba(198,241,53,0.15);border:1px solid var(--accent);padding:10px;border-radius:10px;margin-bottom:10px;text-align:center;font-weight:700;color:var(--accent);">🎁 ${gTr('free_spins_left', 'Free Spins disponibles')}: ${fsReward.free_spins_left}</div>` : ''}
      <div class="slot-grid" id="slot-grid">${cells}</div>
      <div id="slot-status" style="text-align:center;font-weight:800;font-size:15px;margin-bottom:12px;color:var(--accent);">3x = Gain • 3 🌟 = 5 Free Spins !</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;">
        <div>
          <label>${gTr('bet_amount', 'Mise')} (${cur})</label>
          <input type="number" id="slot-bet" step="0.1" min="0.1" value="0.50" />
        </div>
        <button class="btn btn-accent" id="btn-slot-spin" style="margin-top:20px;" onclick="playSlotGame('${game.slug}', false)">🎰 ${gTr('spin', 'SPIN')}</button>
        <button class="btn btn-dark" id="btn-slot-bonus" style="margin-top:20px;border-color:var(--accent);color:var(--accent);" onclick="playSlotGame('${game.slug}', true)">⚡ ${gTr('bonus_buy', 'Achat Bonus')} (50x)</button>
      </div>
    `;
  }

  openModal('game-modal');
}

async function playSlotGame(slug, bonusBuy) {
  if (isGameBusy) return;
  const bet = parseFloat(document.getElementById('slot-bet')?.value) || 0;
  if (bet <= 0) return showToast(gTr('insufficient_balance', 'Mise invalide'));

  isGameBusy = true;
  const statusEl = document.getElementById('slot-status');
  if (statusEl) statusEl.textContent = `${gTr('spinning', 'Rotation en cours...')} 🎰`;

  try {
    const res = await api('/api/games/play/slot', 'POST', {
      game_slug: slug,
      currency: state.activeCurrency,
      bet_amount: bet,
      bonus_buy: bonusBuy
    });
    if (!res || res.error) {
      if (statusEl) statusEl.textContent = res?.error || 'Erreur';
      return showToast(res?.error || 'Erreur');
    }

    // Render 5x3 grid (col-major to row-major display)
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 5; col++) {
        const idx = row * 5 + col;
        const cell = document.getElementById(`scell-${idx}`);
        if (!cell) continue;
        const symIdx = res.grid[col][row];
        cell.textContent = SLOT_SYMBOLS[symIdx] || '🍒';
        const isWin = (res.winningLines || []).some((w) => w.row === row && col < w.match);
        cell.classList.toggle('win', isWin);
      }
    }

    let msg = Number(res.payout) > 0
      ? `🎉 ${gTr('you_won', 'GAIN')} : +${res.payout} ${state.activeCurrency} (${res.multiplier}x)${res.randomOrb > 1 ? ` • Orbe ⚡${res.randomOrb}x !` : ''}`
      : gTr('you_lost', 'Pas de gain sur ce tour. Retentez !');
    if (res.awardedFreeSpins > 0) msg += ' 🌟 +5 FREE SPINS !';
    if (res.usedFreeSpin) {
      msg += ` (${gTr('free_spins_left', 'Restant')}: ${res.freeSpinsRemaining})`;
      const fsBanner = document.getElementById('slot-fs-banner');
      if (fsBanner) {
        if (res.freeSpinsRemaining > 0) {
          fsBanner.textContent = `🎁 ${gTr('free_spins_left', 'Free Spins disponibles')}: ${res.freeSpinsRemaining}`;
        } else {
          fsBanner.remove();
        }
      }
    }
    if (statusEl) statusEl.textContent = msg;
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}

async function playCrashGame() {
  if (isGameBusy) return;
  const bet = parseFloat(document.getElementById('crash-bet')?.value) || 0;
  const target = parseFloat(document.getElementById('crash-target')?.value) || 0;
  if (bet <= 0 || target < 1.01) return showToast('Vérifiez la mise et le multiplicateur cible (min 1.01x).');

  isGameBusy = true;
  try {
    const res = await api('/api/games/play/crash', 'POST', {
      currency: state.activeCurrency,
      bet_amount: bet,
      target_multiplier: target
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');

    const disp = document.getElementById('crash-display');
    const st = document.getElementById('crash-status');
    if (disp) {
      disp.textContent = `${Number(res.crashPoint).toFixed(2)}x`;
      disp.style.color = res.won ? 'var(--success)' : 'var(--danger)';
    }
    if (st) {
      st.textContent = res.won
        ? `🎉 ${gTr('cashout', 'Encaissé à')} ${target}x ! +${res.payout} ${state.activeCurrency}`
        : `💥 ${gTr('crashed_at', 'Crash à')} ${Number(res.crashPoint).toFixed(2)}x (< ${target}x)`;
    }
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}

function resetMinesBoard() {
  selectedMinesTiles = [];
  minesRoundFinished = false;
  for (let i = 0; i < 25; i++) {
    const el = document.getElementById(`mtile-${i}`);
    if (el) {
      el.classList.remove('selected', 'boom');
      el.textContent = '❓';
    }
  }
  const resetBtn = document.getElementById('btn-reset-mines');
  if (resetBtn) resetBtn.style.display = 'none';
}

function toggleMineTile(idx) {
  if (isGameBusy) return;
  if (minesRoundFinished) {
    resetMinesBoard();
  }
  const el = document.getElementById(`mtile-${idx}`);
  if (!el) return;

  if (selectedMinesTiles.includes(idx)) {
    selectedMinesTiles = selectedMinesTiles.filter((i) => i !== idx);
    el.classList.remove('selected');
    el.textContent = '❓';
  } else {
    selectedMinesTiles.push(idx);
    el.classList.add('selected');
    el.textContent = '💎';
  }
}

async function playMinesGame() {
  if (isGameBusy) return;
  if (minesRoundFinished) {
    resetMinesBoard();
    return showToast(gTr('pick_tile', 'Sélectionnez vos cases pour le nouveau tour !'));
  }
  if (selectedMinesTiles.length === 0) {
    return showToast(gTr('pick_tile', 'Sélectionnez au moins une case !'));
  }

  const bet = parseFloat(document.getElementById('mines-bet')?.value) || 0;
  const mines = parseInt(document.getElementById('mines-count')?.value, 10) || 3;
  if (bet <= 0 || mines < 1 || mines > 24) {
    return showToast('Mise ou nombre de mines invalide (1 à 24).');
  }

  isGameBusy = true;
  try {
    const res = await api('/api/games/play/mines', 'POST', {
      currency: state.activeCurrency,
      bet_amount: bet,
      mines_count: mines,
      revealed_tiles: selectedMinesTiles
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');

    minesRoundFinished = true;
    for (let i = 0; i < 25; i++) {
      const el = document.getElementById(`mtile-${i}`);
      if (!el) continue;
      if ((res.minePositions || []).includes(i)) {
        el.textContent = '💣';
        el.classList.add('boom');
      } else {
        el.textContent = '💎';
      }
    }

    const resetBtn = document.getElementById('btn-reset-mines');
    if (resetBtn) resetBtn.style.display = 'inline-flex';

    showToast(
      res.hitMine
        ? `💥 ${gTr('hit_mine', 'Boum ! Vous avez touché une mine.')}`
        : `🎉 ${gTr('you_won', 'Bravo !')} +${res.payout} ${state.activeCurrency} (${res.multiplier}x)`
    );
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}

async function playDiceGame() {
  if (isGameBusy) return;
  const bet = parseFloat(document.getElementById('dice-bet')?.value) || 0;
  const target = parseFloat(document.getElementById('dice-target')?.value) || 0;
  if (bet <= 0 || target < 2 || target > 98) {
    return showToast('Mise invalide ou cible hors limites (2 - 98).');
  }

  isGameBusy = true;
  try {
    const res = await api('/api/games/play/dice', 'POST', {
      currency: state.activeCurrency,
      bet_amount: bet,
      target_under: target
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');

    const el = document.getElementById('dice-result');
    if (el) {
      el.textContent = Number(res.roll).toFixed(2);
      el.style.color = res.won ? 'var(--success)' : 'var(--danger)';
    }
    showToast(
      res.won
        ? `🎲 ${gTr('you_won', 'Gagné !')} +${res.payout} ${state.activeCurrency}`
        : `🎲 ${gTr('you_lost', 'Perdu')} (${Number(res.roll).toFixed(2)})`
    );
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}

async function playPlinkoGame() {
  if (isGameBusy) return;
  const bet = parseFloat(document.getElementById('plinko-bet')?.value) || 0;
  const risk = document.getElementById('plinko-risk')?.value || 'medium';
  if (bet <= 0) return showToast('Veuillez entrer une mise valide.');

  isGameBusy = true;
  try {
    const res = await api('/api/games/play/plinko', 'POST', {
      currency: state.activeCurrency,
      bet_amount: bet,
      risk
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');

    const el = document.getElementById('plinko-result');
    if (el) {
      el.textContent = `${gTr('multiplier', 'Multiplicateur')} ${res.multiplier}x → +${res.payout} ${state.activeCurrency}`;
    }
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}

async function playRouletteGame() {
  if (isGameBusy) return;
  const bet = parseFloat(document.getElementById('roulette-bet')?.value) || 0;
  const choice = document.getElementById('roulette-choice')?.value || 'red';
  if (bet <= 0) return showToast('Veuillez entrer une mise valide.');

  isGameBusy = true;
  try {
    const res = await api('/api/games/play/roulette', 'POST', {
      currency: state.activeCurrency,
      bet_amount: bet,
      bet_choice: choice
    });
    if (!res || res.error) return showToast(res?.error || 'Erreur');

    const icon = res.color === 'red' ? '🔴' : res.color === 'black' ? '⚫' : '🟢';
    const el = document.getElementById('roulette-result');
    if (el) {
      el.textContent = `${icon} #${res.number} ${Number(res.payout) > 0 ? `• +${res.payout} ${state.activeCurrency}` : `• ${gTr('status_lost', 'Perdu')}`}`;
    }
    await loadUserState();
  } finally {
    isGameBusy = false;
  }
}