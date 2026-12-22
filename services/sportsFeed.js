'use strict';
const { settleMatch } = require('./sportsEngine');
const leagues = {
  soccer_epl: 'Premier League',
  soccer_spain_la_liga: 'La Liga',
  soccer_italy_serie_a: 'Serie A',
  soccer_germany_bundesliga: 'Bundesliga',
  soccer_france_ligue_one: 'Ligue 1',
};
function fail(error) {
  throw Object.assign(Error(error), { error, status: 400 });
}
function usable(e, key) {
  return (
    e?.sport_key === key &&
    typeof e.id === 'string' &&
    /^[\w-]{5,100}$/.test(e.id) &&
    e.home_team !== e.away_team &&
    [e.home_team, e.away_team].every(
      (v) => typeof v === 'string' && v.trim() && v.length < 110 && !/[<>\x00-\x1f]/.test(v),
    ) &&
    Number.isFinite(Date.parse(e.commence_time))
  );
}
function market(e) {
  for (const book of Array.isArray(e.bookmakers) ? e.bookmakers : []) {
    const outs = book?.markets?.find?.((m) => m.key === 'h2h')?.outcomes;
    if (!Array.isArray(outs) || outs.length !== 3) continue;
    const odds = [e.home_team, 'Draw', e.away_team].map((n) => outs.find((o) => o?.name === n)?.price);
    if (odds.every((v) => Number.isFinite(v) && v > 1 && v <= 1000))
      return { odds, book: String(book.key).slice(0, 64) };
  }
}
async function ingest(db, key, type, events) {
  if (!Object.hasOwn(leagues, key) || !Array.isArray(events) || !['odds', 'scores'].includes(type))
    fail('BAD_FEED');
  let updated = 0,
    settled = 0;
  for (const e of events.slice(0, 400)) {
    if (!usable(e, key)) continue;
    await db.transaction(async () => {
      const m = await db.get('SELECT * FROM sports_matches WHERE vo_league=$1 AND vo_event=$2 FOR UPDATE', [
        key,
        e.id,
      ]);
      if (
        m &&
        (m.status !== 'upcoming' ||
          m.home_team !== e.home_team ||
          m.away_team !== e.away_team ||
          m.sport !== 'football')
      )
        return;
      const at = Date.parse(e.commence_time);
      if (type === 'odds') {
        const offer = market(e);
        if (!offer || at <= Date.now() || (m && Date.parse(m.start_time) <= Date.now())) return;
        if (
          !m &&
          (await db.get(
            "SELECT id FROM sports_matches WHERE status='upcoming' AND home_team=$1 AND away_team=$2 AND left(start_time,10)=$3",
            [e.home_team, e.away_team, e.commence_time.slice(0, 10)],
          ))
        )
          return;
        await db.run(
          `INSERT INTO sports_matches(sport,league,home_team,away_team,odd_1,odd_x,odd_2,start_time,source,vo_event,vo_league,vo_book)
 VALUES('football',$1,$2,$3,$4,$5,$6,$7,'The Odds API',$8,$9,$10)
 ON CONFLICT(vo_league,vo_event) DO UPDATE SET odd_1=EXCLUDED.odd_1,odd_x=EXCLUDED.odd_x,odd_2=EXCLUDED.odd_2,start_time=EXCLUDED.start_time,vo_book=EXCLUDED.vo_book`,
          [
            leagues[key],
            e.home_team,
            e.away_team,
            ...offer.odds,
            new Date(at).toISOString(),
            e.id,
            key,
            offer.book,
          ],
        );
        updated++;
      } else {
        if (
          !m ||
          at > Date.now() ||
          Date.parse(m.start_time) !== at ||
          !Array.isArray(e.scores) ||
          e.scores.length !== 2
        )
          return;
        const goals = [m.home_team, m.away_team].map((n) => e.scores.find((v) => v?.name === n)?.score);
        if (!goals.every((g) => /^\d{1,2}$/.test(String(g)))) return;
        const [a, b] = goals.map(Number),
          score = a + ' - ' + b;
        if (e.completed === true) {
          await settleMatch(db, m.id, a === b ? 'X' : a > b ? '1' : '2', score);
          settled++;
        } else if (e.completed === false) {
          await db.run('UPDATE sports_matches SET is_live=1,score=$1 WHERE id=$2', [score, m.id]);
          updated++;
        }
      }
    });
  }
  return { updated, settled };
}
async function sync(db, key, type) {
  if (!process.env.ODDS_API_KEY?.trim()) fail('ODDS_API_KEY_REQUIRED');
  if (!Object.hasOwn(leagues, key) || !['scores', 'odds'].includes(type)) fail('SELECT_LEAGUE');
  const params =
    type === 'odds'
      ? 'regions=eu&markets=h2h&oddsFormat=decimal&dateFormat=iso'
      : 'daysFrom=3&dateFormat=iso';
  try {
    const response = await fetch(`https://api.the-odds-api.com/v4/sports/${key}/${type}?${params}`, {
      headers: { 'x-api-key': process.env.ODDS_API_KEY.trim() },
      signal: AbortSignal.timeout(9000),
      redirect: 'error',
    });
    if (!response.ok) fail('ODDS_HTTP_' + response.status);
    const result = await ingest(db, key, type, await response.json());
    const remaining = response.headers?.get?.('x-requests-remaining');
    const quota = /^\d+(?:\.\d+)?$/.test(remaining || '') ? ' · المتبقي من الحصة ' + remaining : '';
    await db.run('UPDATE vo_preferences SET feed_status=$1 WHERE id=1', [
      new Date().toISOString() +
        ' · ' +
        leagues[key] +
        ' · ' +
        type +
        ' · ' +
        result.updated +
        ' / ' +
        result.settled + quota,
    ]);
    return result;
  } catch (e) {
    const reason = e.error || 'FEED_UNAVAILABLE';
    await db.run('UPDATE vo_preferences SET feed_status=$1 WHERE id=1', [leagues[key] + ' · ' + reason]);
    fail(reason);
  }
}
async function tick(db) {
  if (!process.env.ODDS_API_KEY?.trim()) return;
  for (const type of ['scores', 'odds']) {
    const [flag, stamp, delay] =
      type === 'scores'
        ? ['auto_scores', 'last_check', '24 hours']
        : ['auto_import', 'last_import', '24 hours'];
    const cfg = await db.get(
      `UPDATE vo_preferences SET ${stamp}=now() WHERE id=1 AND ${flag} AND (${stamp} IS NULL OR ${stamp}<now()-interval '${delay}') RETURNING leagues`,
    );
    for (const key of cfg?.leagues || []) {
      if (
        type === 'scores' &&
        !(await db.get(
          "SELECT id FROM sports_matches WHERE vo_league=$1 AND status='upcoming' AND start_time<=$2 AND start_time>=$3 LIMIT 1",
          [key, new Date().toISOString(), new Date(Date.now() - 259200000).toISOString()],
        ))
      )
        continue;
      try {
        await sync(db, key, type);
      } catch {
        console.warn('[VoltOn sports] feed unavailable', key, type);
      }
    }
  }
}
module.exports = { leagues, sync, tick, ingest };
