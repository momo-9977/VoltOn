const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '💎', '👑', '⚡', '🌟']; // 🌟 = Scatter (Free Spins)
let selectedMinesTiles = [];

function openGameArena(slug) {
  if (!state.token) {
    openAuthModal('login');
    return;
  }
  const game = state.bootstrap.games.find(g => g.slug === slug) || { slug, name: slug.toUpperCase(), category: 'slots' };
  document.getElementById('game-modal-title').textContent = `${game.icon || '🎮'} ${game.name} — Provably Fair`;
  const body = document.getElementById('game-arena-body');

  if (game.slug === 'volt-crash' || game.slug === 'chicken-volt-2') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:24px;text-align:center;margin-bottom:14px;">
        <div style="font-size:13px;color:var(--text-secondary);">Multiplicateur Crash</div>
        <div id="crash-display" style="font-size:48px;font-weight:900;color:var(--accent);margin:8px 0;">1.00x</div>
        <div id="crash-status" style="font-size:13px;color:var(--text-secondary);">Prêt au décollage 🚀</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="crash-bet" step="0.1" value="1" />
        </div>
        <div>
          <label>Retrait automatique (Ex: 2.00x)</label>
          <input type="number" id="crash-target" step="0.1" value="2.00" />
        </div>
      </div>
      <button class="btn btn-accent btn-block" onclick="playCrashGame()">🚀 Lancer le vol</button>
    `;
  } else if (game.slug === 'volt-mines') {
    selectedMinesTiles = [];
    let tilesHtml = '';
    for (let i = 0; i < 25; i++) {
      tilesHtml += `<div class="mine-tile" id="mtile-${i}" onclick="toggleMineTile(${i})">❓</div>`;
    }
    body.innerHTML = `
      <p style="font-size:13px;color:var(--text-secondary);text-align:center;">Sélectionnez les cases sûres puis validez votre tour !</p>
      <div class="mines-grid">${tilesHtml}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="mines-bet" step="0.1" value="1" />
        </div>
        <div>
          <label>Nombre de mines (1 - 24)</label>
          <input type="number" id="mines-count" min="1" max="24" value="3" />
        </div>
      </div>
      <button class="btn btn-accent btn-block" onclick="playMinesGame()">💎 Révéler & Encaisser</button>
    `;
  } else if (game.slug === 'volt-dice') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:24px;text-align:center;margin-bottom:14px;">
        <div style="font-size:13px;color:var(--text-secondary);">Résultat du lancer (0.00 - 100.00)</div>
        <div id="dice-result" style="font-size:46px;font-weight:900;color:var(--accent);margin:6px 0;">50.00</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="dice-bet" step="0.1" value="1" />
        </div>
        <div>
          <label>Lancer sous (Chance %)</label>
          <input type="number" id="dice-target" min="2" max="98" value="50" />
        </div>
      </div>
      <button class="btn btn-accent btn-block" onclick="playDiceGame()">🎲 Lancer le dé</button>
    `;
  } else if (game.slug === 'volt-plinko') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:22px;text-align:center;margin-bottom:14px;">
        <div style="font-size:38px;">🔺</div>
        <div id="plinko-result" style="font-size:28px;font-weight:900;color:var(--accent);margin-top:8px;">Prêt à lâcher la bille</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="plinko-bet" step="0.1" value="1" />
        </div>
        <div>
          <label>Niveau de risque</label>
          <select id="plinko-risk">
            <option value="low">Faible (Low)</option>
            <option value="medium" selected>Moyen (Medium)</option>
            <option value="high">Élevé (High - 29x)</option>
          </select>
        </div>
      </div>
      <button class="btn btn-accent btn-block" onclick="playPlinkoGame()">🟢 Lâcher la bille</button>
    `;
  } else if (game.category === 'roulette') {
    body.innerHTML = `
      <div style="background:#0d0f13;border:1px solid var(--border-color);border-radius:12px;padding:22px;text-align:center;margin-bottom:14px;">
        <div id="roulette-result" style="font-size:36px;font-weight:900;color:var(--accent);">🎡 Faites vos jeux</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="roulette-bet" step="0.1" value="1" />
        </div>
        <div>
          <label>Choix</label>
          <select id="roulette-choice">
            <option value="red">🔴 Rouge (2x)</option>
            <option value="black">⚫ Noir (2x)</option>
            <option value="green">🟢 Zéro Vert (36x)</option>
          </select>
        </div>
      </div>
      <button class="btn btn-accent btn-block" onclick="playRouletteGame()">🎡 Tourner la roue</button>
    `;
  } else {
    // 5x3 Slots Engine (supports active Free Spins!)
    const fsReward = (state.activeRewards || []).find(r => r.reward_type === 'free_spins' && r.game_slug === game.slug && r.free_spins_left > 0);
    let cells = '';
    for (let i = 0; i < 15; i++) {
      cells += `<div class="slot-cell" id="scell-${i}">${SLOT_SYMBOLS[i % SLOT_SYMBOLS.length]}</div>`;
    }
    body.innerHTML = `
      ${fsReward ? `<div style="background:rgba(198,241,53,0.15);border:1px solid var(--accent);padding:10px;border-radius:10px;margin-bottom:10px;text-align:center;font-weight:700;color:var(--accent);">🎁 Vous avez ${fsReward.free_spins_left} Free Spins gratuits sur ce jeu !</div>` : ''}
      <div class="slot-grid" id="slot-grid">${cells}</div>
      <div id="slot-status" style="text-align:center;font-weight:800;font-size:15px;margin-bottom:12px;color:var(--accent);">3 symboles alignés = Gain • 3 🌟 = 5 Free Spins !</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;">
        <div>
          <label>Mise (${state.activeCurrency})</label>
          <input type="number" id="slot-bet" step="0.1" value="0.50" />
        </div>
        <button class="btn btn-accent" style="margin-top:20px;" onclick="playSlotGame('${game.slug}', false)">🎰 SPIN</button>
        <button class="btn btn-dark" style="margin-top:20px;border-color:var(--accent);color:var(--accent);" onclick="playSlotGame('${game.slug}', true)">⚡ Achat Bonus (50x)</button>
      </div>
    `;
  }

  openModal('game-modal');
}

async function playSlotGame(slug, bonusBuy) {
  const bet = parseFloat(document.getElementById('slot-bet').value) || 0.5;
  const statusEl = document.getElementById('slot-status');
  statusEl.textContent = 'Rotation en cours... 🎰';

  const res = await api('/api/games/play/slot', 'POST', {
    game_slug: slug,
    currency: state.activeCurrency,
    bet_amount: bet,
    bonus_buy: bonusBuy
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  // Render 5x3 grid (col-major to row-major display)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 5; col++) {
      const idx = row * 5 + col;
      const cell = document.getElementById(`scell-${idx}`);
      const symIdx = res.grid[col][row];
      cell.textContent = SLOT_SYMBOLS[symIdx];
      const isWin = res.winningLines.some(w => w.row === row && col < w.match);
      cell.classList.toggle('win', isWin);
    }
  }

  let msg = res.payout > 0
    ? `🎉 GAIN : +${res.payout} ${state.activeCurrency} (${res.multiplier}x)${res.randomOrb > 1 ? ` • Orbe ⚡${res.randomOrb}x !` : ''}`
    : 'Pas de gain sur ce tour. Retentez !';
  if (res.awardedFreeSpins > 0) msg += ' 🌟 +5 FREE SPINS GAGNÉS !';
  if (res.usedFreeSpin) msg += ` (Free Spin utilisé • Restant: ${res.freeSpinsRemaining})`;
  statusEl.textContent = msg;
  await loadUserState();
}

async function playCrashGame() {
  const bet = parseFloat(document.getElementById('crash-bet').value);
  const target = parseFloat(document.getElementById('crash-target').value);
  const res = await api('/api/games/play/crash', 'POST', { currency: state.activeCurrency, bet_amount: bet, target_multiplier: target });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  const disp = document.getElementById('crash-display');
  const st = document.getElementById('crash-status');
  disp.textContent = `${res.crashPoint.toFixed(2)}x`;
  disp.style.color = res.won ? 'var(--success)' : 'var(--danger)';
  st.textContent = res.won ? `🎉 Encaissé à ${target}x ! Gain: +${res.payout} ${state.activeCurrency}` : `💥 Crash à ${res.crashPoint.toFixed(2)}x avant votre cible ${target}x`;
  await loadUserState();
}

function toggleMineTile(idx) {
  const el = document.getElementById(`mtile-${idx}`);
  if (selectedMinesTiles.includes(idx)) {
    selectedMinesTiles = selectedMinesTiles.filter(i => i !== idx);
    el.classList.remove('selected');
    el.textContent = '❓';
  } else {
    selectedMinesTiles.push(idx);
    el.classList.add('selected');
    el.textContent = '💎';
  }
}

async function playMinesGame() {
  if (selectedMinesTiles.length === 0) return showToast('Sélectionnez au moins une case !');
  const bet = parseFloat(document.getElementById('mines-bet').value);
  const mines = parseInt(document.getElementById('mines-count').value);
  const res = await api('/api/games/play/mines', 'POST', {
    currency: state.activeCurrency, bet_amount: bet, mines_count: mines, revealed_tiles: selectedMinesTiles
  });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  for (let i = 0; i < 25; i++) {
    const el = document.getElementById(`mtile-${i}`);
    if (res.minePositions.includes(i)) {
      el.textContent = '💣';
      el.classList.add('boom');
    } else {
      el.textContent = '💎';
    }
  }
  showToast(res.hitMine ? '💥 Boum ! Vous avez touché une mine.' : `🎉 Bravo ! Gain +${res.payout} ${state.activeCurrency} (${res.multiplier}x)`);
  await loadUserState();
}

async function playDiceGame() {
  const bet = parseFloat(document.getElementById('dice-bet').value);
  const target = parseFloat(document.getElementById('dice-target').value);
  const res = await api('/api/games/play/dice', 'POST', { currency: state.activeCurrency, bet_amount: bet, target_under: target });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  const el = document.getElementById('dice-result');
  el.textContent = res.roll.toFixed(2);
  el.style.color = res.won ? 'var(--success)' : 'var(--danger)';
  showToast(res.won ? `🎲 Gagné ! +${res.payout} ${state.activeCurrency}` : `🎲 Perdu (${res.roll.toFixed(2)})`);
  await loadUserState();
}

async function playPlinkoGame() {
  const bet = parseFloat(document.getElementById('plinko-bet').value);
  const risk = document.getElementById('plinko-risk').value;
  const res = await api('/api/games/play/plinko', 'POST', { currency: state.activeCurrency, bet_amount: bet, risk });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  document.getElementById('plinko-result').textContent = `Multiplicateur ${res.multiplier}x → +${res.payout} ${state.activeCurrency}`;
  await loadUserState();
}

async function playRouletteGame() {
  const bet = parseFloat(document.getElementById('roulette-bet').value);
  const choice = document.getElementById('roulette-choice').value;
  const res = await api('/api/games/play/roulette', 'POST', { currency: state.activeCurrency, bet_amount: bet, bet_choice: choice });
  if (!res || res.error) return showToast(res?.error || 'Erreur');

  const icon = res.color === 'red' ? '🔴' : res.color === 'black' ? '⚫' : '🟢';
  document.getElementById('roulette-result').textContent = `${icon} Numéro ${res.number} ${res.payout > 0 ? `• Gain +${res.payout}` : '• Perdu'}`;
  await loadUserState();
}
