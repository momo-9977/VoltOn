async function syncFreeSportsFeed(db) {
  // التأكد من وجود مباريات كرة قدم وتنس قادمة ومباشرة وتحديثها عند الحاجة
  const existing = await db.get(
    "SELECT COUNT(*) as cnt FROM sports_matches WHERE status IN ('upcoming', 'live')"
  );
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
      start_time: new Date(now - 35 * 60 * 1000).toISOString(),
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
      league: "Ligue 1 McDonald's",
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
      start_time: new Date(now - 55 * 60 * 1000).toISOString(),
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
      "SELECT id FROM sports_matches WHERE home_team = ? AND away_team = ? AND status IN ('upcoming', 'live')",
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

async function settleMatch(db, matchId, winnerSelection, finalScore = null) {
  const id = Number(matchId);
  const result = String(winnerSelection || '').trim().toUpperCase();

  if (!id || !['1', 'X', '2', 'VOID'].includes(result)) {
    throw new Error('نتيجة المباراة غير صالحة (يجب أن تكون 1 أو X أو 2 أو VOID)');
  }

  const match = await db.get('SELECT id, status, score FROM sports_matches WHERE id = ?', [id]);
  if (!match) {
    throw new Error('المباراة غير موجودة');
  }
  if (match.status === 'finished') {
    throw new Error('تمت تسوية هذه المباراة مسبقاً');
  }

  let settledBets = 0;
  let totalPaidOut = 0;

  await db.run('BEGIN TRANSACTION');
  try {
    const nextScore = finalScore ? String(finalScore).trim() : match.score;
    await db.run(
      "UPDATE sports_matches SET status = 'finished', result = ?, score = ?, is_live = 0 WHERE id = ?",
      [result, nextScore, id]
    );

    const openBets = await db.all("SELECT * FROM sports_bets WHERE status = 'pending'");
    for (const bet of openBets) {
      let selections;
      try {
        selections = Array.isArray(bet.selections_json)
          ? bet.selections_json
          : JSON.parse(bet.selections_json || '[]');
      } catch (e) {
        continue;
      }

      if (!Array.isArray(selections) || !selections.length) continue;

      let updated = false;
      for (const sel of selections) {
        const selMatchId = Number(sel.match_id ?? sel.matchId ?? sel.id);
        if (selMatchId === id) {
          const pick = String(sel.pick ?? sel.selection ?? '').trim().toUpperCase();
          if (result === 'VOID') {
            sel.status = 'void';
          } else {
            sel.status = pick === result ? 'won' : 'lost';
          }
          updated = true;
        }
      }

      if (!updated) continue;
      settledBets++;

      await db.run('UPDATE sports_bets SET selections_json = ? WHERE id = ?', [
        JSON.stringify(selections),
        bet.id
      ]);

      const currency = String(bet.currency || 'USDT').toUpperCase();
      const stake = Number(bet.stake || 0);

      if (selections.some((s) => s.status === 'lost')) {
        await db.run("UPDATE sports_bets SET status = 'lost', payout = 0 WHERE id = ?", [bet.id]);
      } else if (selections.every((s) => s.status === 'won' || s.status === 'void')) {
        const activeLegs = selections.filter((s) => s.status === 'won');
        const effectiveOdds = activeLegs.length
          ? activeLegs.reduce((acc, s) => acc * (Number(s.odd ?? s.odds) || 1), 1)
          : 1;

        const finalOdds = activeLegs.length === selections.length ? Number(bet.total_odds || effectiveOdds) : effectiveOdds;
        const winAmount = Number((stake * finalOdds).toFixed(4));
        const isRefundOnly = activeLegs.length === 0;

        await db.run(
          "UPDATE sports_bets SET status = ?, total_odds = ?, payout = ? WHERE id = ?",
          [isRefundOnly ? 'void' : 'won', Number(finalOdds.toFixed(4)), winAmount, bet.id]
        );

        const walletRes = await db.run(
          'UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?',
          [winAmount, bet.user_id, currency]
        );
        if (!walletRes || walletRes.changes === 0) {
          await db.run(
            'INSERT INTO user_wallets (user_id, currency, balance) VALUES (?, ?, ?)',
            [bet.user_id, currency, winAmount]
          );
        }

        totalPaidOut += winAmount;

        await db.run(
          `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
           VALUES (?, ?, ?, ?, 'completed', ?, ?)`,
          [
            bet.user_id,
            isRefundOnly ? 'sports_refund' : 'sports_win',
            currency,
            winAmount,
            `BET-${bet.id}`,
            isRefundOnly
              ? `استرجاع قيمة الرهان الملغى (#${bet.id})`
              : `ربح رهان رياضي (#${bet.id})`
          ]
        );
      }
    }

    await db.run('COMMIT');
    return {
      success: true,
      match_id: id,
      result,
      settled_bets: settledBets,
      total_paid_out: Number(totalPaidOut.toFixed(4))
    };
  } catch (err) {
    await db.run('ROLLBACK').catch(() => {});
    throw err;
  }
}

module.exports = { syncFreeSportsFeed, settleMatch };