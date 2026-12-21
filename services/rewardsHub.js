'use strict';
// Promo amounts are held per reward. Only the unlocked amount reaches the main wallet.
const { quote, defaults } = require('../public/volt-five/engine');
const slots = ['sweet-volt', 'volt-jelly'];
const schema = `
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS direct_only integer NOT NULL DEFAULT 0;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS spin_value numeric(14,2) DEFAULT 0.20;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS spin_value numeric(14,2) DEFAULT 0.20;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS spins_total integer DEFAULT 0;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS held numeric(16,2);
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS released numeric(16,2) DEFAULT 0;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS pct numeric(10,2) DEFAULT 0;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS minimum numeric(16,2) DEFAULT 0;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS deposit_id integer;
ALTER TABLE user_rewards ADD COLUMN IF NOT EXISTS finished_at timestamp;
ALTER TABLE promotions_cms ADD COLUMN IF NOT EXISTS promo_code text DEFAULT '';
ALTER TABLE sports_matches ADD COLUMN IF NOT EXISTS source text DEFAULT '';
ALTER TABLE sports_matches ADD COLUMN IF NOT EXISTS markets_json text DEFAULT '[]';
CREATE INDEX IF NOT EXISTS vo_reward_open ON user_rewards(user_id,status,id);
CREATE UNIQUE INDEX IF NOT EXISTS vo_reward_deposit ON user_rewards(deposit_id) WHERE deposit_id IS NOT NULL;
CREATE OR REPLACE FUNCTION vo_release(rid integer) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE r user_rewards%rowtype; amt numeric;
BEGIN
 SELECT * INTO r FROM user_rewards WHERE id=rid AND status='active' AND held IS NOT NULL AND (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP) FOR UPDATE;
 IF NOT FOUND OR r.free_spins_left>0 OR r.wagering_progress+0.000001<r.wagering_required THEN RETURN; END IF;
 amt:=CASE WHEN r.max_win_cap>0 THEN LEAST(r.held,r.max_win_cap::numeric) ELSE r.held END;
 IF amt>0 THEN
 INSERT INTO user_wallets(user_id,currency,balance) VALUES(r.user_id,'USDT',amt)
 ON CONFLICT(user_id,currency) DO UPDATE SET balance=(user_wallets.balance::numeric+amt)::double precision;
 INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
 VALUES(r.user_id,'bonus','USDT',amt,'completed','REWARD-'||r.id,r.title);
 END IF;
 UPDATE user_rewards SET status='completed',released=amt,held=0,finished_at=CURRENT_TIMESTAMP WHERE id=rid;
END $$;
CREATE OR REPLACE FUNCTION vo_progress() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; left_to_apply numeric; applied numeric;
BEGIN
 IF NEW.currency<>'USDT' OR NEW.bet_amount<=0 OR NEW.bet_amount>1e9 THEN RETURN NEW; END IF;
 left_to_apply:=round(NEW.bet_amount::numeric,6);
 FOR r IN SELECT id,wagering_required,wagering_progress FROM user_rewards
 WHERE user_id=NEW.user_id AND status='active' AND held IS NOT NULL AND free_spins_left=0 AND
 (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP) AND wagering_required>wagering_progress
 ORDER BY id FOR UPDATE LOOP
   EXIT WHEN left_to_apply<=0;
   applied:=LEAST(left_to_apply,r.wagering_required::numeric-r.wagering_progress::numeric);
   UPDATE user_rewards SET wagering_progress=wagering_progress::numeric+applied WHERE id=r.id;
   left_to_apply:=left_to_apply-applied;
   PERFORM vo_release(r.id);
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS vo_paid_round ON casino_bets;
CREATE TRIGGER vo_paid_round AFTER INSERT ON casino_bets FOR EACH ROW WHEN (NEW.bet_amount>0) EXECUTE FUNCTION vo_progress();
`;
async function init(db) {
  await db.transaction(() => db.exec(schema));
}
function check(x, msg = 'INVALID_REWARD') {
  if (!x) throw Object.assign(new Error(msg), { publicError: msg, codeForUser: msg, status: 400 });
}
function amount(x, min = 0, max = 1000000, whole = false) {
  const n = Number(x);
  check(
    x !== '' &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max &&
      (!whole || Number.isSafeInteger(n)) &&
      Math.abs(n * 100 - Math.round(n * 100)) < 1e-6,
  );
  return n;
}
const round = (v) => Number(Number(v).toFixed(2));
async function checkSlot(db, slug, v) {
  check(slots.includes(slug), 'SLOT_UNSUPPORTED');
  const g = await db.get('SELECT * FROM games_catalog WHERE slug=$1 AND is_active=1', [slug]);
  check(
    g &&
      Number(g.max_payout) > 0 &&
      Number(g.rtp) > 0 &&
      Number(g.rtp) <= 100 &&
      v >= g.min_bet &&
      v <= g.max_bet &&
      Math.abs(v * 10 - Math.round(v * 10)) < 1e-6,
    'INVALID_SPIN_VALUE',
  );
  if (slug === 'volt-jelly') {
    try {
      quote(
        4,
        {
          ...defaults,
          rtp: Math.round(g.rtp * 100),
          cap: Math.floor(g.max_payout * 100),
          max: Math.floor(g.max_bet * 100),
        },
        Math.round(v * 100),
        { buy: false },
      );
    } catch {
      check(false, 'INVALID_SPIN_VALUE');
    }
  }
}
async function save(db, b) {
  const action = b.action || 'create';
  if (['delete', 'toggle_active'].includes(action)) {
    const id = amount(b.id, 1, 2147483647, true);
    const change =
      action === 'delete'
        ? await db.run('DELETE FROM promo_codes WHERE id=$1', [id])
        : await db.run('UPDATE promo_codes SET is_active=$2 WHERE id=$1', [id, Number(b.is_active) ? 1 : 0]);
    check(change.changes === 1, 'NOT_FOUND');
    return { success: true };
  }
  check(['create', 'update'].includes(action));
  const code = String(b.code || '')
      .trim()
      .toUpperCase(),
    title = String(b.title || '').trim(),
    kind = b.reward_type;
  check(/^[A-Z0-9_-]{2,48}$/.test(code) && title && title.length <= 120, 'INVALID_CODE_OR_TITLE');
  check(['bonus_cash', 'free_spins', 'deposit_bonus'].includes(kind));
  const spin = kind === 'free_spins',
    dep = kind === 'deposit_bonus',
    aud = b.target_audience || 'all';
  check(['all', 'depositors', 'non_depositors'].includes(aud));
  const val = spin ? amount(b.spin_value ?? 0.2, 0.1, 5000) : 0.2;
  if (spin) await checkSlot(db, b.game_slug, val);
  const values = {
    code,
    title,
    direct_only: Number(b.direct_only) ? 1 : 0,
    reward_type: kind,
    game_slug: spin ? b.game_slug : null,
    spin_value: val,
    free_spins_count: spin ? amount(b.free_spins_count, 1, 10000, true) : 0,
    bonus_amount: kind === 'bonus_cash' ? amount(b.bonus_amount, 0.01) : 0,
    bonus_percent: dep ? amount(b.bonus_percent, 0.01, 1000) : 0,
    min_deposit: dep ? amount(b.min_deposit ?? 0) : 0,
    wagering_multiplier: amount(b.wagering_multiplier ?? 1, 0, 1000),
    max_win_cap: amount(b.max_win_cap ?? 0),
    target_audience: aud,
    duration_hours: amount(b.duration_hours ?? 72, 1, 87600, true),
    max_uses: amount(b.max_uses ?? 100, 1, 10000000, true),
  };
  if (b.description != null) values.description = String(b.description).slice(0, 600);
  const fields = Object.keys(values),
    params = Object.values(values);
  const id = action === 'update' ? amount(b.id, 1, 2147483647, true) : 0;
  check(
    !(await db.get('SELECT id FROM promo_codes WHERE upper(code)=$1 AND id<>$2', [code, id])),
    'CODE_EXISTS',
  );
  if (id) {
    const r = await db.run(
      'UPDATE promo_codes SET ' +
        fields.map((f, j) => f + '=$' + (j + 1)).join(',') +
        ' WHERE id=$' +
        (params.length + 1) +
        ' AND used_count<=$' +
        (fields.indexOf('max_uses') + 1),
      [...params, id],
    );
    check(r.changes, 'CHECK_MAX_USES');
    return { success: true, id };
  }
  const r = await db.run(
    'INSERT INTO promo_codes(' +
      fields.join(',') +
      ') VALUES(' +
      fields.map((_, j) => '$' + (j + 1)).join(',') +
      ') RETURNING id',
    params,
  );
  return { success: true, id: r.lastID };
}
async function issue(db, uid, p, approved = 0) {
  const kind = p.reward_type,
    spin = kind === 'free_spins',
    dep = kind === 'deposit_bonus';
  check(spin || dep || kind === 'bonus_cash', 'INVALID_REWARD');
  if (spin) await checkSlot(db, p.game_slug, Number(p.spin_value));
  const value = spin || dep ? 0 : amount(p.bonus_amount, 0.01);
  const count = spin ? amount(p.free_spins_count, 1, 10000, true) : 0;
  const mult = amount(p.wagering_multiplier ?? 1, 0, 1000);
  const cap = amount(p.max_win_cap ?? 0);
  const pct = dep ? amount(p.bonus_percent, 0.01, 1000) : 0;
  const state = dep ? 'waiting_deposit' : 'active';
  await db.run(
    "INSERT INTO user_wallets(user_id,currency,balance) VALUES($1,'USDT',0) ON CONFLICT(user_id,currency) DO NOTHING",
    [uid],
  );
  const row = await db.get(
    `INSERT INTO user_rewards(user_id,promo_id,title,reward_type,game_slug,free_spins_left,spins_total,spin_value,bonus_amount,wagering_multiplier,wagering_required,max_win_cap,status,expires_at,held,pct,minimum)
 VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8::numeric,$9,$10,$11,$12,CURRENT_TIMESTAMP+$13*interval '1 hour',$8,$14,$15) RETURNING *`,
    [
      uid,
      p.id || null,
      p.title,
      kind,
      spin ? p.game_slug : null,
      count,
      Number(p.spin_value || 0.2),
      value,
      mult,
      round(value * mult),
      cap,
      state,
      amount(p.duration_hours ?? 72, 1, 87600, true),
      pct,
      p.min_deposit || 0,
    ],
  );
  if (p.id) {
    await db.run('INSERT INTO promo_claims(user_id,promo_id,code,reward_id) VALUES($1,$2,$3,$4)', [
      uid,
      p.id,
      p.code,
      row.id,
    ]);
    await db.run('UPDATE promo_codes SET used_count=used_count+1 WHERE id=$1', [p.id]);
  }
  if (!dep && !spin && !mult) await db.get('SELECT vo_release($1)', [row.id]);
  return row;
}
async function claim(db, uid, p, except = 0) {
  check(p && Number(p.is_active) === 1, 'INVALID_PROMO_CODE');
  const used = await db.get(
    'SELECT id FROM user_rewards WHERE user_id=$1 AND promo_id=$2 UNION ALL SELECT id FROM promo_claims WHERE user_id=$1 AND promo_id=$2 LIMIT 1',
    [uid, p.id],
  );
  check(!used, 'ALREADY_CLAIMED');
  check(p.used_count < p.max_uses, 'PROMO_EXHAUSTED');
  const dep = await db.get(
    "SELECT id FROM deposits WHERE user_id=$1 AND status='approved' AND id<>$2 LIMIT 1",
    [uid, except],
  );
  check(p.target_audience !== 'depositors' || dep, 'DEPOSITORS_ONLY');
  check(p.target_audience !== 'non_depositors' || !dep, 'NEW_PLAYERS_ONLY');
  return issue(db, uid, p);
}
async function redeem(db, uid, raw) {
  const p = await db.get(
    'SELECT * FROM promo_codes WHERE upper(code)=$1 AND is_active=1 AND direct_only=0 FOR UPDATE',
    [
      String(raw || '')
        .trim()
        .toUpperCase(),
    ],
  );
  const row = await claim(db, uid, p);
  const reward = await db.get('SELECT * FROM user_rewards WHERE id=$1', [row.id]);
  return { amount: reward.bonus_amount, currency: 'USDT', reward };
}
async function send(db, b, notify) {
  const p = await db.get('SELECT * FROM promo_codes WHERE id=$1 AND is_active=1 FOR UPDATE', [
    amount(b.id, 1, 2147483647, true),
  ]);
  check(p, 'INVALID_PROMO_CODE');
  const ids = new Set();
  const names = String(b.targets || '')
    .split(/[,،;\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
  check(names.length && names.length <= 200, 'CHECK_RECIPIENTS');
  for (const name of names) {
    const rows = /^#?\d{6}$/.test(name)
      ? await db.all(
          'SELECT u.id FROM users u JOIN volton_player_ids v ON u.id=v.user_id WHERE v.public_user_id=$1 AND COALESCE(u.is_banned,0)=0',
          [Number(name.replace('#', ''))],
        )
      : await db.all('SELECT id FROM users WHERE lower(username)=lower($1) AND COALESCE(is_banned,0)=0', [
          name.replace(/^@/, ''),
        ]);
    check(rows.length === 1, 'RECIPIENT_NOT_FOUND');
    ids.add(rows[0].id);
  }
  for (const uid of ids) {
    await claim(db, uid, p);
    p.used_count++;
    notify(uid);
  }
  return { success: true, sent: ids.size };
}
async function deposit(db, dep) {
  // One approved deposit activates at most one offer. Explicit selection takes priority.
  const uid = dep.user_id,
    usd = Number(dep.usd_equivalent);
  if (!(usd > 0)) return;
  let r = await db.get(
    `SELECT * FROM user_rewards WHERE user_id=$1 AND status='waiting_deposit' AND expires_at>CURRENT_TIMESTAMP AND minimum<=$2 AND ($3::int IS NULL OR promo_id=$3) ORDER BY id LIMIT 1 FOR UPDATE`,
    [uid, usd, dep.bonus_id || null],
  );
  if (!r && dep.bonus_id) {
    const p = await db.get(
      "SELECT * FROM promo_codes WHERE id=$1 AND reward_type='deposit_bonus' AND is_active=1 AND direct_only=0 FOR UPDATE",
      [dep.bonus_id],
    );
    if (!p || usd < p.min_deposit) return;
    try {
      r = await claim(db, uid, p, dep.id);
    } catch (e) {
      if (e.publicError) return;
      throw e;
    }
  }
  if (!r) return;
  const value = round((usd * Number(r.pct)) / 100);
  await db.run(
    "UPDATE user_rewards SET status='active',held=$1::numeric,bonus_amount=$1::numeric,wagering_required=$2,deposit_id=$3 WHERE id=$4",
    [value, round(value * r.wagering_multiplier), dep.id, r.id],
  );
  await db.get('SELECT vo_release($1)', [r.id]);
}
async function current(c, uid, slug, lock = false) {
  const row = (
    await c.query(
      `SELECT id, free_spins_left AS left,round(spin_value*100)::int AS stake FROM user_rewards WHERE user_id=$1 AND game_slug=$2 AND held IS NOT NULL AND status='active' AND reward_type='free_spins' AND free_spins_left>0 AND expires_at>CURRENT_TIMESTAMP ORDER BY expires_at,id LIMIT 1` +
        (lock ? ' FOR UPDATE' : ''),
      [uid, slug],
    )
  ).rows[0];
  return row || null;
}
async function consume(c, uid, slug, body, stake, buy) {
  if (!slots.includes(slug)) {
    check(body.rewardId === undefined, 'STALE');
    return null;
  }
  const free = await current(c, uid, slug, true);
  if (body.rewardId === undefined) {
    check(!free, 'STALE');
    return null;
  }
  check(free && free.id === body.rewardId && free.stake === stake && !buy, 'STALE');
  return free;
}
async function finish(c, free, paid) {
  if (!free) return;
  await c.query(
    `UPDATE user_rewards SET free_spins_left=free_spins_left-1,held=held+$1::numeric,bonus_amount=held+$1::numeric,
 wagering_required=round((held+$1::numeric)*wagering_multiplier::numeric,2)
 WHERE id=$2`,
    [paid / 100, free.id],
  );
  await c.query('SELECT vo_release($1)', [free.id]);
}
async function balance(c, uid) {
  return Number(
    (
      await c.query(
        "SELECT floor(balance::numeric*100)::bigint AS n FROM user_wallets WHERE user_id=$1 AND currency='USDT'",
        [uid],
      )
    ).rows[0].n,
  );
}
module.exports = {
  init,
  save,
  redeem,
  issue,
  deposit,
  send,
  current,
  consume,
  finish,
  balance,
  slots,
  check,
};
