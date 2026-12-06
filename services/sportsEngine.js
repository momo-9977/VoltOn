async function syncFreeSportsFeed(db) {
  // Ensures realistic upcoming Football & Tennis fixtures exist and settles finished virtual matches
  const existing = await db.get("SELECT COUNT(*) as cnt FROM sports_matches WHERE status = 'upcoming'");
  if (existing && existing.cnt >= 8) return;

  const now = Date.now();
  const sampleMatches = [
    {
      sport: 'football',
      league: 'UEFA Champions League',
      home_team: 'Real Madrid',
      away_team: 'Manchester City',
      odd_1: 2.15,
      odd_x: 3.50,
      odd_2: 3.10,
      start_time: new Date(now + 2 * 3600 * 1000).toISOString(),
      is_live: 1,
      score: '1 - 1'
    },
    {
      sport: 'football',
      league: 'Botola Pro Inwi',
      home_team: 'Wydad AC',
      away_team: 'Raja CA',
      odd_1: 2.30,
      odd_x: 3.05,
      odd_2: 3.20,
      start_time: new Date(now + 4 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0 - 0'
    },
    {
      sport: 'football',
      league: 'LaLiga EA Sports',
      home_team: 'FC Barcelona',
      away_team: 'Atlético Madrid',
      odd_1: 1.85,
      odd_x: 3.70,
      odd_2: 4.10,
      start_time: new Date(now + 5 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0 - 0'
    },
    {
      sport: 'football',
      league: 'Premier League',
      home_team: 'Arsenal',
      away_team: 'Liverpool',
      odd_1: 2.40,
      odd_x: 3.45,
      odd_2: 2.80,
      start_time: new Date(now + 7 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0 - 0'
    },
    {
      sport: 'football',
      league: 'Ligue 1 McDonald\'s',
      home_team: 'Paris Saint-Germain',
      away_team: 'Olympique Marseille',
      odd_1: 1.65,
      odd_x: 4.00,
      odd_2: 4.90,
      start_time: new Date(now + 9 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0 - 0'
    },
    {
      sport: 'tennis',
      league: 'ATP Masters 1000',
      home_team: 'Carlos Alcaraz',
      away_team: 'Jannik Sinner',
      odd_1: 1.92,
      odd_x: 0,
      odd_2: 1.88,
      start_time: new Date(now + 1.5 * 3600 * 1000).toISOString(),
      is_live: 1,
      score: '6-4, 4-5'
    },
    {
      sport: 'tennis',
      league: 'ATP Tour',
      home_team: 'Novak Djokovic',
      away_team: 'Daniil Medvedev',
      odd_1: 1.75,
      odd_x: 0,
      odd_2: 2.08,
      start_time: new Date(now + 3.5 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0-0'
    },
    {
      sport: 'tennis',
      league: 'WTA 1000',
      home_team: 'Iga Świątek',
      away_team: 'Aryna Sabalenka',
      odd_1: 1.82,
      odd_x: 0,
      odd_2: 1.98,
      start_time: new Date(now + 6 * 3600 * 1000).toISOString(),
      is_live: 0,
      score: '0-0'
    }
  ];

  for (const m of sampleMatches) {
    const dup = await db.get(
      "SELECT id FROM sports_matches WHERE home_team = ? AND away_team = ? AND status = 'upcoming'",
      [m.home_team, m.away_team]
    );
    if (!dup) {
      await db.run(
        `INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, start_time, is_live, score, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming')`,
        [m.sport, m.league, m.home_team, m.away_team, m.odd_1, m.odd_x, m.odd_2, m.start_time, m.is_live, m.score]
      );
    }
  }
}

async function settleMatch(db, matchId, winnerSelection) {
  // winnerSelection: '1', 'X', or '2'
  await db.run("UPDATE sports_matches SET status = 'finished', result = ?, is_live = 0 WHERE id = ?", [winnerSelection, matchId]);

  const openBets = await db.all("SELECT * FROM sports_bets WHERE status = 'pending'");
  for (const bet of openBets) {
    const selections = JSON.parse(bet.selections_json);
    let updated = false;
    for (const sel of selections) {
      if (Number(sel.match_id) === Number(matchId)) {
        sel.status = (sel.pick === winnerSelection) ? 'won' : 'lost';
        updated = true;
      }
    }
    if (!updated) continue;

    await db.run("UPDATE sports_bets SET selections_json = ? WHERE id = ?", [JSON.stringify(selections), bet.id]);

    if (selections.some(s => s.status === 'lost')) {
      await db.run("UPDATE sports_bets SET status = 'lost', payout = 0 WHERE id = ?", [bet.id]);
    } else if (selections.every(s => s.status === 'won')) {
      const winAmount = Number((bet.stake * bet.total_odds).toFixed(4));
      await db.run("UPDATE sports_bets SET status = 'won', payout = ? WHERE id = ?", [winAmount, bet.id]);
      await db.run(
        "UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?",
        [winAmount, bet.user_id, bet.currency]
      );
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'sports_win', ?, ?, 'completed', ?, ?)`,
        [bet.user_id, bet.currency, winAmount, `BET-${bet.id}`, `Gain Paris Sportifs (#${bet.id})`]
      );
    }
  }
}

module.exports = { syncFreeSportsFeed, settleMatch };
