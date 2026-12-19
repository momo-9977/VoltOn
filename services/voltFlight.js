'use strict';
// VoltOn Originals — shared round, authenticated USDT ledger, independent of demo traffic.
const { randomBytes, createHash } = require('node:crypto');
const SLUG = 'volt-flight',
  WAIT = 8500,
  PAUSE = 3800,
  K = 0.000108,
  MAX_X = 100000;
const clockSQL = 'floor(extract(epoch from clock_timestamp())*1000)::bigint';
const clock = async (c) => Number((await c.query('SELECT ' + clockSQL + ' AS ms')).rows[0].ms);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const money = (c) => Number(c) / 100;
const amount = (c, x, cap) => Math.min(cap, Math.floor((c * x) / 100));
function multiplier(r, ms) {
  return Math.min(r.crash_x, Math.floor(100 * Math.exp(K * Math.max(0, ms - Number(r.launch_ms)))));
}
function phase(r, ms) {
  return ms < r.launch_ms ? 'wait' : ms < r.stop_ms ? 'fly' : 'end';
}
const error = (code, status = 409) => Object.assign(new Error(code), { publicCode: code, status });
function limits(game) {
  const min = Math.max(1, Math.ceil(Number(game.min_bet) * 100 - 1e-7));
  const cap = Math.min(100000000, Math.floor(Number(game.max_payout) * 100 + 1e-7));
  const max = Math.min(1000000, Math.floor(Number(game.max_bet) * 100 + 1e-7), Math.floor(cap / 1.01));
  const rtp = Math.round(Number(game.rtp) * 100);
  if (![min, max, cap, rtp].every(Number.isSafeInteger) || max < min || rtp < 100 || rtp > 10000)
    throw error('LIMITS', 503);
  return { min, max, cap, rtp };
}
// A new random value is drawn once on the server, before accepting any stakes.
async function createRound(c, game) {
  const cfg = limits(game),
    seed = randomBytes(32).toString('hex');
  const u = parseInt(hash('volt-flight/v1/' + seed).slice(0, 13), 16) / 2 ** 52;
  const crash = Math.max(100, Math.min(MAX_X, Math.floor(cfg.rtp / (100 * (1 - u)))));
  const launch = (await clock(c)) + WAIT;
  const stop = launch + Math.ceil(Math.log(crash / 100) / K);
  return (
    await c.query(
      `INSERT INTO vf_rounds(launch_ms,stop_ms,crash_x,commitment,rtp_bp,min_c,max_c,cap_c,beat_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [launch, stop, crash, hash(seed), cfg.rtp, cfg.min, cfg.max, cfg.cap, launch - WAIT],
    )
  ).rows[0];
}
const DDL = `
CREATE TABLE IF NOT EXISTS vf_rounds(
 id SERIAL PRIMARY KEY, launch_ms BIGINT NOT NULL, stop_ms BIGINT NOT NULL,
 crash_x INTEGER NOT NULL, commitment TEXT NOT NULL, rtp_bp INTEGER NOT NULL,
 min_c INTEGER NOT NULL, max_c INTEGER NOT NULL, cap_c INTEGER NOT NULL,
 beat_ms BIGINT NOT NULL, closed BOOLEAN NOT NULL DEFAULT false, voided BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS vf_only_open ON vf_rounds(closed) WHERE NOT closed;
CREATE TABLE IF NOT EXISTS vf_entries(
 id SERIAL PRIMARY KEY, round_id INTEGER NOT NULL REFERENCES vf_rounds(id),
 user_id INTEGER NOT NULL, lane SMALLINT NOT NULL CHECK(lane IN (1,2)),
 stake_c INTEGER NOT NULL CHECK(stake_c>0), target_x INTEGER,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','refund')),
 exit_x INTEGER, paid_c INTEGER NOT NULL DEFAULT 0,
 UNIQUE(round_id,user_id,lane)
);
CREATE INDEX IF NOT EXISTS vf_by_player ON vf_entries(user_id,round_id DESC);
CREATE INDEX IF NOT EXISTS vf_pending ON vf_entries(round_id,target_x) WHERE status='open';
`;
const catalog = `SELECT * FROM games_catalog WHERE slug='volt-flight' AND is_active=1`;
const current = `SELECT * FROM vf_rounds ORDER BY id DESC LIMIT 1`;
const activeUser = `SELECT u.username,u.ghost_mode,w.balance FROM users u JOIN user_wallets w ON u.id=w.user_id
 WHERE u.id=$1 AND COALESCE(u.is_banned,0)=0 AND w.currency='USDT'`;
async function transfer(c, b, cents, kind) {
  const delta = money(cents);
  const changed = await c.query(
    `UPDATE user_wallets SET balance=(balance::numeric+$1::numeric)::double precision
    WHERE user_id=$2 AND currency='USDT' AND balance::numeric+$1::numeric>=0
    AND balance>=0 AND balance<'Infinity'::double precision RETURNING balance`,
    [delta, b.user_id],
  );
  if (!changed.rowCount) throw error('FUNDS');
  await c.query(
    `INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
    VALUES($1,'casino_bet','USDT',$2,'completed',$3,$4)`,
    [
      b.user_id,
      delta,
      'VF-' + b.id + '-' + kind,
      'VOLT FLIGHT #' + b.round_id + ' · ' + kind + (b.exit_x ? ' ' + money(b.exit_x) + '×' : ''),
    ],
  );
  return changed.rows[0].balance;
}
async function finish(c, r, b, x, notify, refund = false) {
  const status = refund ? 'refund' : x ? 'won' : 'lost',
    paid = refund ? b.stake_c : amount(b.stake_c, x || 0, r.cap_c);
  const done = (
    await c.query(
      `UPDATE vf_entries SET status=$2,exit_x=$3,paid_c=$4
    WHERE id=$1 AND status='open' RETURNING *`,
      [b.id, status, x, paid],
    )
  ).rows[0];
  if (!done) throw error('DONE');
  if (paid > 0) await transfer(c, done, paid, refund ? 'refund' : 'win');
  if (!refund) {
    await c.query(
      `INSERT INTO casino_bets(user_id,game_slug,game_name,currency,bet_amount,multiplier,payout,server_seed_hash,client_seed,nonce)
      VALUES($1,'volt-flight','VOLT FLIGHT','USDT',$2,$3,$4,$5,$6,$7)`,
      [b.user_id, money(b.stake_c), money(x || 0), money(paid), r.commitment, 'flight-' + b.lane, r.id],
    );
  }
  notify.add(b.user_id);
  return done;
}
function publicEntry(b) {
  return { lane: b.lane, stake: b.stake_c, status: b.status, at: b.exit_x, paid: b.paid_c };
}
function own(b) {
  return { ...publicEntry(b), target: b.target_x, round: b.round_id };
}
function mount(app, { authUser, emitUserEvent }) {
  let pool,
    ready = false,
    liveUntil = 0,
    due = 0,
    busy = false,
    lastLog = 0;
  const report = (e) => {
    if (Date.now() - lastLog > 10000) {
      console.error('[VOLT FLIGHT] unavailable', e.code || e.publicCode || 'DB');
      lastLog = Date.now();
    }
  };
  async function run(fn) {
    const c = await pool.connect(),
      notify = new Set();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='3s'");
      await c.query("SET LOCAL statement_timeout='10s'");
      await c.query('SELECT pg_advisory_xact_lock(84723019)');
      const result = await fn(c, notify);
      await c.query('COMMIT');
      for (const id of notify) {
        try {
          emitUserEvent(id, 'balance_updated', { currency: 'USDT' });
        } catch {}
      }
      return result;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  async function advance() {
    return run(async (c, notify) => {
      let r = (await c.query(current)).rows[0];
      const now = await clock(c);
      if (r && !r.closed) {
        const end = now >= r.stop_ms;
        const pending = (
          await c.query(`SELECT * FROM vf_entries WHERE round_id=$1 AND status='open' ORDER BY id`, [r.id])
        ).rows;
        // After a prolonged server outage return any unresolved stakes.
        const interrupted = pending.length > 0 && now - Number(r.beat_ms) > 6000;
        const x = multiplier(r, now);
        for (const b of pending) {
          if (interrupted) await finish(c, r, b, null, notify, true);
          else if (b.target_x && b.target_x <= x && b.target_x < r.crash_x)
            await finish(c, r, b, b.target_x, notify);
          else if (end) await finish(c, r, b, null, notify);
        }
        if (end || interrupted) {
          r = (
            await c.query(
              `UPDATE vf_rounds SET closed=true,voided=$2,stop_ms=CASE WHEN $2 THEN $3 ELSE stop_ms END
              WHERE id=$1 RETURNING *`,
              [r.id, interrupted, now],
            )
          ).rows[0];
        } else {
          if (pending.length && now - Number(r.beat_ms) >= 1000)
            await c.query('UPDATE vf_rounds SET beat_ms=$2 WHERE id=$1', [r.id, now]);
          const next = pending
            .filter((b) => b.target_x > x)
            .map((b) => Number(r.launch_ms) + Math.ceil(Math.log(b.target_x / 100) / K));
          return Math.max(
            50,
            Math.min(
              1000,
              Number(r.stop_ms) - now,
              next.reduce((a, b) => Math.min(a, b), Infinity),
            ),
          );
        }
      }
      if (r && now < Number(r.stop_ms) + PAUSE) return Number(r.stop_ms) + PAUSE - now;
      if (liveUntil < Date.now()) return Infinity;
      const g = (await c.query(catalog)).rows[0];
      if (!g) return 3000;
      await createRound(c, g);
      return 1000;
    });
  }
  let version = 0;
  function wake() {
    version++;
    due = 0;
  }
  async function tick() {
    if (busy || !ready || Date.now() < due) return;
    busy = true;
    const v = version;
    try {
      const ms = await advance();
      if (v === version) due = Date.now() + ms;
    } catch (e) {
      report(e);
      due = Date.now() + 1000;
    } finally {
      busy = false;
    }
  }
  async function init(db) {
    if (!db?.pool?.connect) return;
    pool = db.pool;
    try {
      await run(async (c) => {
        await c.query(DDL);
        await c.query(`INSERT INTO games_catalog(slug,name,provider,category,categories,image_url,icon,rtp,house_edge,min_bet,max_bet,max_payout,is_popular,is_new,is_active,players_online)
          VALUES ('volt-flight','VOLT FLIGHT','VoltOn Originals','crash','crash,popular,new','/volt-flight/cover.svg','✈',98.5,1.5,0.10,500,10000,1,1,1,0)
          ON CONFLICT(slug) DO NOTHING`);
      });
      ready = true;
      await tick();
      setInterval(tick, 100).unref();
      // An idle worker checks for rounds left unfinished by another worker.
      setInterval(() => {
        if (due === Infinity) wake();
      }, 2500).unref();
    } catch (e) {
      report(e);
    }
  }
  async function decorate(game) {
    if (game?.slug !== SLUG) return;
    game.game_url = '/volt-flight/index.html';
    game.custom_html = '';
    game.simulated_players = Number(game.players_online || 0);
    game.players_online = '0';
    if (ready) {
      try {
        const { rows } = await pool.query(`SELECT count(DISTINCT user_id) AS n FROM vf_entries WHERE round_id=
          (SELECT id FROM vf_rounds WHERE NOT closed LIMIT 1) AND status<>'refund'`);
        game.players_online = String(rows[0].n);
      } catch (e) {
        report(e);
      }
    }
    game.display_players = Math.max(0, Math.trunc(Number(game.players_online) || 0)) + Math.max(0, Math.trunc(Number(game.simulated_players) || 0));
  }
  function route(fn) {
    return async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!ready) return res.status(503).json({ error: 'UNAVAILABLE' });
      try {
        res.json(await fn(req));
      } catch (e) {
        if (!e.publicCode) report(e);
        res.status(e.status || 503).json({ error: e.publicCode || 'UNAVAILABLE' });
      }
    };
  }
  const recent = new Map();
  function throttle(req, res, next) {
    const t = Date.now(),
      key = req.user?.id ? 'u' + req.user.id : 'g' + req.ip;
    const item = recent.get(key) || { t, n: 0 };
    if (t - item.t > 10000) {
      item.t = t;
      item.n = 0;
    }
    if (++item.n > (req.user ? 65 : 300)) return res.status(429).json({ error: 'SLOW' });
    recent.set(key, item);
    next();
  }
  setInterval(() => {
    for (const [k, v] of recent) if (Date.now() - v.t > 10000) recent.delete(k);
  }, 30000).unref();
  async function state(req) {
    const uid = req.user?.id ?? null;
    liveUntil = Date.now() + 20000;
    if (due === Infinity) wake();
    if (due <= Date.now()) await tick();
    const { rows } = await pool.query(
      `WITH r AS (SELECT * FROM vf_rounds ORDER BY id DESC LIMIT 1)
      SELECT r.*, ` +
        clockSQL +
        ` AS now_ms,
      (SELECT is_active FROM games_catalog WHERE slug='volt-flight') AS enabled,
      (SELECT row_to_json(who) FROM (` +
        activeUser +
        `) who) AS owner,
      (SELECT json_agg(rec) FROM (SELECT id,crash_x,voided FROM vf_rounds WHERE closed ORDER BY id DESC LIMIT 24) rec) AS history,
      (SELECT count(*) FROM vf_entries b WHERE b.round_id=r.id) AS count,
      (SELECT json_agg(p) FROM (SELECT b.user_id,b.lane,b.stake_c,b.status,b.exit_x,b.paid_c,b.target_x,b.round_id,u.username,u.ghost_mode
        FROM vf_entries b LEFT JOIN users u ON b.user_id=u.id WHERE b.round_id=r.id
        ORDER BY (b.user_id=$1) DESC,b.id DESC LIMIT 100) p) AS players,
      (SELECT json_agg(prev) FROM (SELECT round_id,lane,stake_c,status,exit_x,paid_c,target_x FROM vf_entries
        WHERE user_id=$1 AND status<>'open' ORDER BY id DESC LIMIT 15) prev) AS past
      FROM r`,
      [uid],
    );
    const r = rows[0];
    if (!r) {
      if (!(await pool.query(catalog)).rowCount) throw error('DISABLED', 403);
      throw error('SYNC', 503);
    }
    if (uid && !r.owner) throw error('ACCOUNT', 403);
    const now = Number(r.now_ms);
    const stage = r.closed ? 'end' : phase(r, now);
    if (!r.closed && (stage === 'end' || (r.count > 0 && now - Number(r.beat_ms) > 6000))) wake();
    const list = r.players || [],
      mine = list.filter((b) => b.user_id === uid);
    if (r.enabled !== 1 && !mine.length) throw error('DISABLED', 403);
    return {
      id: r.id,
      stage,
      now,
      launch: Number(r.launch_ms),
      k: K,
      wait: WAIT,
      crash: stage === 'end' && !r.voided ? r.crash_x : null,
      voided: r.voided,
      min: r.min_c,
      max: r.max_c,
      cap: r.cap_c,
      rtp: r.rtp_bp,
      enabled: r.enabled === 1,
      history: (r.history || []).map((h) => ({ id: h.id, x: h.voided ? null : h.crash_x })),
      balance: uid ? Number(r.owner.balance) : null,
      username: uid ? r.owner.username : null,
      mine: mine.map(own),
      past: (r.past || []).map(own),
      count: Number(r.count),
      players: list.map((b) => ({
        ...publicEntry(b),
        me: b.user_id === uid,
        name:
          b.user_id === uid
            ? b.username
            : b.ghost_mode || !b.username
              ? null
              : uid
                ? b.username
                : Array.from(b.username)[0] + '•••',
      })),
    };
  }
  const base = '/api/volt-flight';
  app.get(base + '/state', authUser, throttle, route(state));
  app.get(
    base + '/demo',
    throttle,
    route(() => state({})),
  );
  for (const action of ['bet', 'cashout', 'cancel']) {
    app.post(
      base + '/' + action,
      authUser,
      throttle,
      route(async (req) => {
        const { round, lane, stake, target } = req.body || {};
        if (!Number.isSafeInteger(round) || ![1, 2].includes(lane)) throw error('INVALID', 400);
        const uid = req.user.id;
        const ret = await run(async (c, notify) => {
          const r = (await c.query(current)).rows[0];
          if (!r || r.id !== round || r.closed) throw error('LATE');
          const user = (await c.query(activeUser, [uid])).rows[0];
          if (!user) throw error('ACCOUNT', 403);
          const b = (
            await c.query('SELECT * FROM vf_entries WHERE round_id=$1 AND user_id=$2 AND lane=$3', [
              round,
              uid,
              lane,
            ])
          ).rows[0];
          if (action === 'bet') {
            if (b) throw error('DONE');
            const game = (await c.query(catalog)).rows[0];
            if (!game) throw error('DISABLED', 403);
            const cfg = limits(game);
            if (
              !Number.isSafeInteger(stake) ||
              stake < Math.max(cfg.min, r.min_c) ||
              stake > Math.min(cfg.max, r.max_c) ||
              cfg.cap < r.cap_c ||
              (target != null &&
                (!Number.isSafeInteger(target) ||
                  target < 101 ||
                  target >= MAX_X ||
                  target * stake > r.cap_c * 100))
            )
              throw error('INVALID', 400);
            const now = await clock(c);
            if (
              now >= r.launch_ms ||
              (now - Number(r.beat_ms) > 6000 &&
                (
                  await c.query(`SELECT 1 FROM vf_entries WHERE round_id=$1 AND status='open' LIMIT 1`, [
                    round,
                  ])
                ).rowCount)
            )
              throw error('LATE');
            const entry = (
              await c.query(
                `INSERT INTO vf_entries(round_id,user_id,lane,stake_c,target_x)
            VALUES($1,$2,$3,$4,$5) RETURNING *`,
                [round, uid, lane, stake, target ?? null],
              )
            ).rows[0];
            const bal = await transfer(c, entry, -stake, 'bet');
            if ((await clock(c)) >= r.launch_ms) throw error('LATE');
            await c.query('UPDATE vf_rounds SET beat_ms=$2 WHERE id=$1', [round, now]);
            notify.add(uid);
            return { balance: bal, bet: own(entry) };
          }
          if (!b || b.status !== 'open') throw error('DONE');
          const now = await clock(c);
          if (action === 'cancel') {
            if (now >= r.launch_ms) throw error('LATE');
            return { bet: own(await finish(c, r, b, null, notify, true)) };
          }
          if (phase(r, now) !== 'fly' || now - Number(r.beat_ms) > 6000) throw error('LATE');
          const x = multiplier(r, now);
          if (x >= r.crash_x) throw error('LATE');
          const exit = b.target_x ? Math.min(b.target_x, x) : x;
          return { bet: own(await finish(c, r, b, exit, notify)) };
        });
        wake();
        return ret;
      }),
    );
  }
  // Reserve this slug so a request cannot enter the unrelated generic game engines.
  app.use('/api/game/:slug', (req, res, next) =>
    req.params.slug === SLUG ? res.status(404).json({ error: 'USE_FLIGHT' }) : next(),
  );
  app.post('/api/games/play/slot', (req, res, next) =>
    req.body?.game_slug === SLUG ? res.status(404).json({ error: 'USE_FLIGHT' }) : next(),
  );
  return { init, decorate };
}
module.exports = { mount };
