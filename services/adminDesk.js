'use strict';
const { check } = require('./rewardsHub');
const { settleMatch, syncFreeSportsFeed } = require('./sportsEngine');
const clean = (value, max = 120) =>
  String(value ?? '')
    .trim()
    .slice(0, max);
const url = (v) => {
  const s = clean(v, 2048);
  check(!s || /^(https?:\/\/|\/(?![\/\\])|#)/i.test(s), 'INVALID_LINK');
  return s;
};
async function saveRow(db, table, id, fields) {
  const keys = Object.keys(fields),
    values = Object.values(fields);
  const params = keys.map((k, i) => '$' + (i + 1));
  if (id) {
    const saved = await db.run(
      'UPDATE ' +
        table +
        ' SET ' +
        keys.map((k, i) => k + '=' + params[i]).join(',') +
        ' WHERE id=$' +
        (keys.length + 1),
      [...values, id],
    );
    check(saved.changes, 'NOT_FOUND');
    return { success: true, id };
  }
  const r = await db.run(
    'INSERT INTO ' + table + ' (' + keys.join(',') + ') VALUES (' + params.join(',') + ') RETURNING id',
    values,
  );
  return { success: true, id: r.lastID };
}
async function cms(db, { entity, action, data: d }) {
  check(d && typeof d === 'object', 'MISSING_DATA');
  if (entity === 'links') {
    for (const [k, v] of Object.entries(d)) {
      check(
        [
          'whatsapp_url',
          'telegram_url',
          'twitter_url',
          'instagram_url',
          'app_download_url',
          'platform_name',
          'logo_url',
          'banner_url',
          'banner_link',
        ].includes(k),
        'INVALID_SETTING',
      );
      await db.run(
        'INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        [k, k === 'platform_name' ? clean(v) : url(v)],
      );
    }
    return { success: true };
  }
  const promo = entity === 'promotion',
    table = promo ? 'promotions_cms' : 'sponsors_cms';
  check((promo || entity === 'sponsor') && ['delete', 'update', 'create'].includes(action), 'INVALID_ACTION');
  const id = action === 'create' ? 0 : Number(d.id);
  if (action !== 'create') check(Number.isSafeInteger(id) && id > 0, 'INVALID_ID');
  if (action === 'delete') {
    check((await db.run('DELETE FROM ' + table + ' WHERE id=$1', [id])).changes, 'NOT_FOUND');
    return { success: true };
  }
  const fields = {};
  if (promo) {
    check(clean(d.title) && clean(d.category), 'TITLE_REQUIRED');
    Object.assign(fields, {
      title: clean(d.title, 220),
      category: clean(d.category),
      description: clean(d.description, 6000),
      prize_pool: clean(d.prize_pool),
      image_url: url(d.image_url),
    });
    for (const key of ['badge', 'subtitle', 'cta_text']) if (d[key] != null) fields[key] = clean(d[key], 360);
    if (d.cta_link != null) fields.cta_link = url(d.cta_link);
    if (d.promo_code != null) {
      const code = clean(d.promo_code, 48).toUpperCase();
      if (code)
        check(
          await db.get('SELECT id FROM promo_codes WHERE upper(code)=$1 AND is_active=1 AND direct_only=0', [
            code,
          ]),
          'INVALID_PROMO_CODE',
        );
      fields.promo_code = code;
    }
  } else {
    check(clean(d.name), 'NAME_REQUIRED');
    Object.assign(fields, {
      name: clean(d.name),
      subtitle: clean(d.subtitle, 240),
      logo_url: d.logo_url === '🏆' ? '🏆' : url(d.logo_url),
    });
    if (d.link_url != null) fields.link_url = url(d.link_url);
  }
  if (d.is_active != null) fields.is_active = Number(d.is_active) ? 1 : 0;
  return saveRow(db, table, id, fields);
}
async function sports(db, b) {
  const action = b.action || 'create';
  if (action === 'limits') {
    for (const key of ['max_bet', 'max_payout']) {
      if (b[key] == null) continue;
      const value = Number(b[key]);
      check(Number.isFinite(value) && value > 0 && value <= 1e9, 'INVALID_LIMIT');
      await db.run(
        'INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        ['sports_' + key, String(value)],
      );
    }
    return { success: true };
  }
  if (action === 'sync') {
    check(false,'USE_SPORTS_FEED');
    return { success: true };
  }
  check(['create', 'update', 'delete', 'settle'].includes(action), 'INVALID_ACTION');
  let id = action === 'create' ? 0 : Number(b.match_id ?? b.id),
    m;
  if (action !== 'create') {
    check(Number.isSafeInteger(id) && id > 0, 'INVALID_MATCH_ID');
    m = await db.get('SELECT * FROM sports_matches WHERE id=$1 FOR UPDATE', [id]);
    check(m && m.status === 'upcoming', 'MATCH_CLOSED');
    if (action === 'settle') {
      let winner = b.winner,
        score;
      if (b.score_home != null || b.score_away != null) {
        const h = b.score_home,
          a = b.score_away;
        check(
          [h, a].every((x) => Number.isInteger(x) && x >= 0 && x <= 9999),
          'INVALID_SCORE',
        );
        winner = h === a ? 'X' : h > a ? '1' : '2';
        score = h + ' - ' + a;
      }
      check(
        ['1', 'X', '2', 'VOID'].includes(winner) && !(winner === 'X' && Number(m.odd_x) <= 1),
        'INVALID_RESULT',
      );
      return settleMatch(db, id, winner, score);
    }
    const pending = await db.get(
      `SELECT id FROM sports_bets WHERE status='pending' AND EXISTS(SELECT 1 FROM jsonb_array_elements(selections_json::jsonb) s WHERE COALESCE(s->>'match_id',s->>'matchId',s->>'id')=$1) LIMIT 1`,
      [String(id)],
    );
    if (action === 'delete') {
      check(!pending, 'يوجد رهان معلّق، احسم النتيجة أو ألغِ المباراة مع استرجاع الرهان');
      await db.run('DELETE FROM sports_matches WHERE id=$1', [id]);
      return { success: true };
    }
    if (pending)
      check(
        ['home_team', 'away_team', 'sport'].every((k) => m[k] === clean(b[k])) &&
          Boolean(+m.odd_x) === Boolean(+b.odd_x),
        'MATCH_HAS_BETS',
      );
  }
  const home_team = clean(b.home_team),
    away_team = clean(b.away_team),
    sport = clean(b.sport),
    league = clean(b.league);
  check(home_team && away_team && home_team !== away_team && league && sport, 'INVALID_TEAMS');
  const odd_1 = Number(b.odd_1),
    odd_2 = Number(b.odd_2),
    odd_x = Number(b.odd_x ?? 0);
  const valid = (n) => Number.isFinite(n) && n >= 1.01 && n <= 10000;
  check(valid(odd_1) && valid(odd_2) && (odd_x === 0 || valid(odd_x)), 'INVALID_ODDS');
  const source = clean(b.source || m?.source || 'يدوي');
  if (!id && b.imported === true) {
    const old = await db.get(
      'SELECT * FROM sports_matches WHERE source=$1 AND home_team=$2 AND away_team=$3 AND sport=$4 AND status=$5 LIMIT 1',
      [source, home_team, away_team, sport, 'upcoming'],
    );
    if (old) {
      id = old.id;
      m = old;
    }
  }
  const time = new Date(b.start_time || m?.start_time || Date.now()+3600000);
  check(Number.isFinite(time.getTime()), 'INVALID_DATE');
  const markets = Array.isArray(b.markets)
    ? JSON.stringify(b.markets).slice(0, 20001)
    : m?.markets_json || '[]';
  check(markets.length <= 20000, 'TOO_MANY_MARKETS');
  return saveRow(db, 'sports_matches', id, {
    home_team,
    away_team,
    sport,
    league,
    source,
    start_time: time.toISOString(),
    odd_1,
    odd_2,
    odd_x,
    is_live: Number(b.is_live) ? 1 : 0,
    score: clean(
      b.score ||
        (b.score_home != null && b.score_away != null
          ? Number(b.score_home) + ' - ' + Number(b.score_away)
          : m?.score) ||
        '0 - 0',
    ),
    markets_json: markets,
  });
}
module.exports = { sports, cms };
