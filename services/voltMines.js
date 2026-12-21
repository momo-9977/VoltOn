'use strict';
const { randomInt, randomBytes, createHash } = require('node:crypto');
const { payout } = require('../public/volt-mines/math');
const SLUG = 'volt-mines',
  base = '/api/volt-mines';
const schema = `
CREATE TABLE IF NOT EXISTS vm_rounds (
 id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, request_key UUID NOT NULL,
 stake INTEGER NOT NULL CHECK(stake>0), mines SMALLINT NOT NULL CHECK(mines BETWEEN 1 AND 24),
 board SMALLINT[] NOT NULL, picks SMALLINT[] NOT NULL DEFAULT '{}',
 rtp INTEGER NOT NULL, cap INTEGER NOT NULL, salt TEXT NOT NULL, commitment TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','cancelled')),
 paid INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id,request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS vm_one_active ON vm_rounds(user_id) WHERE status='open';
CREATE INDEX IF NOT EXISTS vm_history ON vm_rounds(user_id,id DESC);
CREATE INDEX IF NOT EXISTS vm_active_at ON vm_rounds(updated_at) WHERE status='open';
CREATE TABLE IF NOT EXISTS vm_install (id INTEGER PRIMARY KEY);
`;
function reject(code, status = 409) {
  throw Object.assign(new Error(code), { publicCode: code, status });
}
function limits(game) {
  if (!game || !Number(game.is_active)) return null;
  const min = Math.max(1, Math.ceil(Number(game.min_bet) * 100 - 1e-7)),
    cap = Math.min(2e9, Math.floor(Number(game.max_payout) * 100 + 1e-7)),
    max = Math.min(1e8, cap, Math.floor(Number(game.max_bet) * 100 + 1e-7)),
    rtp = Math.round(Number(game.rtp) * 100);
  if (![min, max, cap, rtp].every(Number.isSafeInteger) || max < min || rtp < 1 || rtp > 10000) return null;
  return { min, max, cap, rtp };
}
function boardFor(mines) {
  const deck = Array.from({ length: 25 }, (_, i) => i);
  for (let i = 0; i < mines; i++) {
    const j = randomInt(i, 25);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, mines).sort((a, b) => a - b);
}
function visible(r) {
  if (!r) return null;
  const { id, stake, mines, picks, rtp, cap, commitment, status, paid } = r;
  return {
    id,
    stake,
    mines,
    picks,
    rtp,
    cap,
    commitment,
    status,
    paid,
    ...(status === 'open' ? {} : { board: r.board, salt: r.salt }),
  };
}
async function transfer(c, r, cents, reason) {
  const delta = cents / 100;
  const q = await c.query(
    `UPDATE user_wallets SET balance=(balance::numeric+$1::numeric)::double precision
 WHERE user_id=$2 AND currency='USDT' AND balance>=0 AND balance<'Infinity'::double precision
 AND balance::numeric+$1::numeric>=0 RETURNING balance`,
    [delta, r.user_id],
  );
  if (q.rowCount !== 1) reject('FUNDS');
  await c.query(
    `INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
 VALUES($1,'casino_bet','USDT',$2,'completed',$3,$4)`,
    [r.user_id, delta, 'VM-' + r.id + '-' + reason, 'VOLT MINES #' + r.id + ' · ' + reason],
  );
  return q.rows[0].balance;
}
function mount(app, { authUser, emitUserEvent }) {
  let pool,
    ready = false;
  async function tx(work) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='4s'");
      await c.query("SET LOCAL statement_timeout='12s'");
      const value = await work(c);
      await c.query('COMMIT');
      return value;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }
  async function init(db) {
    if (!db?.pool?.connect) return;
    pool = db.pool;
    try {
      await tx(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(81743561)');
        await c.query(schema);
        const first = await c.query(
          'INSERT INTO vm_install(id) VALUES(1) ON CONFLICT DO NOTHING RETURNING id',
        );
        if (first.rowCount) {
          await c.query(`INSERT INTO games_catalog(slug,name,provider,category,categories,image_url,icon,rtp,house_edge,min_bet,max_bet,max_payout,is_popular,is_new,is_active,players_online)
      VALUES ('volt-mines','VOLT MINES','VoltOn Originals','crash','crash,popular,new','/volt-mines/cover.webp','💎',99,1,0.1,500,10000,1,1,1,0)
      ON CONFLICT(slug) DO UPDATE SET
      image_url=COALESCE(NULLIF(games_catalog.image_url,''),EXCLUDED.image_url),
      players_online=CASE WHEN games_catalog.provider='NexoBet Originals' AND games_catalog.players_online=189 AND COALESCE(games_catalog.image_url,'')='' THEN 0 ELSE games_catalog.players_online END,
      provider=CASE WHEN games_catalog.provider IN ('NexoBet Originals','') THEN EXCLUDED.provider ELSE games_catalog.provider END,
      categories=COALESCE(NULLIF(games_catalog.categories,''),games_catalog.category,EXCLUDED.categories)`);
        }
      });
      ready = true;
    } catch (e) {
      console.error('[VOLT MINES] init failed', e.code || 'DB');
    }
  }
  async function decorate(game) {
    if (game?.slug !== SLUG) return;
    game.game_url = '/volt-mines/index.html';
    game.custom_html = '';
    game.simulated_players = Math.max(0, Number(game.players_online) || 0);
    game.players_online = '0';
    if (ready) {
      try {
        game.players_online = (
          await pool.query(
            "SELECT COUNT(*) AS n FROM vm_rounds WHERE status='open' AND updated_at>now()-interval '5 minutes'",
          )
        ).rows[0].n;
      } catch {
        /* Catalog stays available during a database reconnect. */
      }
    }
    game.display_players = game.simulated_players + Number(game.players_online);
  }
  const catalog =
    "SELECT min_bet,max_bet,max_payout,rtp,is_active FROM games_catalog WHERE slug='volt-mines'";
  const recent = new Map();
  setInterval(() => {
    for (const [k, v] of recent) if (v.until < Date.now()) recent.delete(k);
  }, 30000).unref();
  function route(action) {
    return async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        if (!ready) reject('OFFLINE', 503);
        if (action === 'demo') {
          const cfg = limits((await pool.query(catalog)).rows[0]);
          if (!cfg) reject('DISABLED', 403);
          return res.json({ cfg });
        }
        const uid = Number(req.user.id),
          p = req.body || {};
        const now = Date.now();
        let bucket = recent.get(uid);
        if (!bucket || bucket.until <= now) {
          bucket = { count: 0, until: now + 10000 };
          recent.set(uid, bucket);
        }
        if (++bucket.count > 65) reject('SLOW', 429);
        let changed = false;
        const data = await tx(async (c) => {
          // Serialize all requests for one account, including simultaneous tabs.
          const owner = await c.query(
            `SELECT w.balance FROM user_wallets w JOIN users u ON w.user_id=u.id
      WHERE w.user_id=$1 AND w.currency='USDT' AND COALESCE(u.is_banned,0)=0 FOR UPDATE OF w`,
            [uid],
          );
          if (owner.rowCount !== 1) reject('ACCOUNT', 403);
          let balance = owner.rows[0].balance;
          const cfg = limits((await c.query(catalog + (action === 'start' ? ' FOR SHARE' : ''))).rows[0]);
          let r = (
            await c.query('SELECT * FROM vm_rounds WHERE user_id=$1 ORDER BY id DESC LIMIT 1 FOR UPDATE', [
              uid,
            ])
          ).rows[0];
          let path = [];
          if (action === 'start') {
            if (!cfg) reject('DISABLED', 403);
            const { key, stake, mines, previous, auto } = p;
            if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key))
              reject('INVALID', 400);
            if (
              !Number.isSafeInteger(stake) ||
              stake < cfg.min ||
              stake > cfg.max ||
              !Number.isInteger(mines) ||
              mines < 1 ||
              mines > 24
            )
              reject('INVALID', 400);
            if (auto !== undefined) {
              if (
                !Array.isArray(auto) ||
                !auto.length ||
                auto.length > 25 - mines ||
                new Set(auto).size !== auto.length ||
                auto.some((i) => !Number.isInteger(i) || i < 0 || i >= 25)
              )
                reject('INVALID', 400);
              path = auto;
            }
            if (r?.status === 'open' || previous !== (r?.id ?? 0)) reject('STALE');
            const board = boardFor(mines),
              salt = randomBytes(24).toString('hex');
            const commitment = createHash('sha256')
              .update(salt + ':' + board.join(','))
              .digest('hex');
            r = (
              await c.query(
                `INSERT INTO vm_rounds(user_id,request_key,stake,mines,board,rtp,cap,salt,commitment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING *`,
                [uid, key, stake, mines, board, cfg.rtp, cfg.cap, salt, commitment],
              )
            ).rows[0];
            if (!r) reject('STALE');
            balance = await transfer(c, r, -stake, 'bet');
            changed = true;
          } else if (action !== 'state') {
            if (!r || r.status !== 'open' || p.id !== r.id || p.step !== r.picks.length) reject('STALE');
            if (action === 'pick') {
              if (!Number.isInteger(p.tile) || p.tile < 0 || p.tile >= 25 || r.picks.includes(p.tile))
                reject('INVALID', 400);
              path = [p.tile];
            } else if (action === 'cashout' && !r.picks.length) reject('INVALID', 400);
            else if (action === 'cancel' && r.picks.length) reject('INVALID', 400);
          }
          if (action !== 'state' && (path.length || action !== 'start')) {
            const amount = () => payout(r.stake, r.mines, r.picks.length, r.rtp, r.cap);
            for (const i of path) {
              r.picks.push(i);
              if (r.board.includes(i)) {
                r.status = 'lost';
                break;
              }
              if (r.picks.length === 25 - r.mines || amount() === r.cap) {
                r.status = 'won';
                break;
              }
            }
            if (action === 'cancel') {
              r.status = 'cancelled';
              r.paid = r.stake;
            } else if (
              r.status !== 'lost' &&
              (action === 'cashout' || action === 'start' || r.status === 'won')
            ) {
              r.status = 'won';
              r.paid = amount();
            }
            const update = await c.query(
              `UPDATE vm_rounds SET picks=$1,status=$2,paid=$3,updated_at=now()
        WHERE id=$4 AND user_id=$5 AND status='open'`,
              [r.picks, r.status, r.paid, r.id, uid],
            );
            if (update.rowCount !== 1) reject('STALE');
            if (r.paid > 0) {
              balance = await transfer(c, r, r.paid, r.status === 'cancelled' ? 'refund' : 'win');
              changed = true;
            }
            if (['won', 'lost'].includes(r.status))
              await c.query(
                `INSERT INTO casino_bets(user_id,game_slug,game_name,currency,bet_amount,multiplier,payout,server_seed_hash,client_seed,nonce)
        VALUES($1,'volt-mines','VOLT MINES','USDT',$2,$3,$4,$5,'mines-v1',$6)`,
                [uid, r.stake / 100, r.paid / r.stake, r.paid / 100, r.commitment, r.id],
              );
          }
          if (action !== 'state' && ['won', 'lost'].includes(r?.status)) {
            balance = (
              await c.query("SELECT balance FROM user_wallets WHERE user_id=$1 AND currency='USDT'", [uid])
            ).rows[0].balance;
            changed = true;
          }
          const history = (
            await c.query(
              `SELECT id,paid,stake,status FROM vm_rounds WHERE user_id=$1 AND status IN ('won','lost') ORDER BY id DESC LIMIT 10`,
              [uid],
            )
          ).rows;
          return { balance: Math.floor(Number(balance) * 100 + 1e-7), cfg, round: visible(r), history };
        });
        if (changed) {
          try {
            emitUserEvent(uid, 'balance_updated', { currency: 'USDT' });
          } catch {}
        }
        res.json(data);
      } catch (e) {
        if (!e.publicCode) console.error('[VOLT MINES] request failed', e.code || 'DB');
        res.status(e.status || 503).json({ error: e.publicCode || 'OFFLINE' });
      }
    };
  }
  app.get(base + '/demo', route('demo'));
  app.get(base + '/state', authUser, route('state'));
  for (const op of ['start', 'pick', 'cashout', 'cancel']) app.post(base + '/' + op, authUser, route(op));
  const obsolete = (_req, res) => res.status(409).json({ error: 'USE_VOLT_MINES' });
  app.post('/api/games/play/mines', obsolete);
  app.use('/api/game/:slug', (req, res, next) => (req.params.slug === SLUG ? obsolete(req, res) : next()));
  app.post('/api/games/play/slot', (req, res, next) =>
    req.body?.game_slug === SLUG ? obsolete(req, res) : next(),
  );
  return { init, decorate };
}
module.exports = { mount };
