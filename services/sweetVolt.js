'use strict';
const rewards = require('./rewardsHub');
const { randomInt } = require('node:crypto');
const engine = require('../public/sweet-volt/engine');
const SLUG = 'sweet-volt',
  base = '/api/sweet-volt';
const schema = `
CREATE TABLE IF NOT EXISTS sv_rounds(
 id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, request_key UUID NOT NULL,
 stake INTEGER NOT NULL, cost INTEGER NOT NULL, paid INTEGER NOT NULL,
 rtp INTEGER NOT NULL, result JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(user_id,request_key)
);
CREATE INDEX IF NOT EXISTS sv_last ON sv_rounds(user_id,id DESC);
CREATE INDEX IF NOT EXISTS sv_online ON sv_rounds(created_at);
CREATE TABLE IF NOT EXISTS sv_install(id INTEGER PRIMARY KEY);
`;
function fail(code, status = 409) {
  throw Object.assign(Error(code), { codeForUser: code, status });
}
function config(g) {
  if (!Number(g?.is_active)) fail('DISABLED', 403);
  const min = Math.max(10, Math.ceil(Number(g.min_bet) * 10 - 1e-7) * 10),
    max = Math.min(100000000, Math.floor(Number(g.max_bet) * 10 + 1e-7) * 10),
    cap = Math.min(2000000000, Math.floor(Number(g.max_payout) * 100 + 1e-7)),
    rtp = Math.round(Number(g.rtp) * 100);
  if (![min, max, cap, rtp].every(Number.isSafeInteger) || min > max || cap < 1 || rtp < 1 || rtp > 10000)
    fail('DISABLED', 403);
  return { min, max, cap, rtp, buy: false };
}
function mount(app, { authUser, emitUserEvent }) {
  let pool,
    ready = false;
  async function tx(work) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='10s'");
      const value = await work(c);
      await c.query('COMMIT');
      return value;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
  async function init(db) {
    if (!db?.pool?.connect) return;
    pool = db.pool;
    try {
      await tx(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(81743567)');
        await c.query(schema);
        const first = await c.query(
          'INSERT INTO sv_install(id) VALUES(1) ON CONFLICT DO NOTHING RETURNING id',
        );
        if (first.rowCount)
          await c.query(`INSERT INTO games_catalog
    (slug,name,provider,category,categories,image_url,icon,rtp,house_edge,min_bet,max_bet,max_payout,is_popular,is_new,is_active,has_bonus_buy,players_online)
    VALUES('sweet-volt','SWEET VOLT','VoltOn Originals','slots','slots,popular,new','/sweet-volt/cover.webp','🍬',96.5,3.5,0.1,100,10000,1,1,1,1,0)`);
      });
      ready = true;
    } catch (e) {
      console.error('[SWEET VOLT] init failed', e.code || 'DB');
    }
  }
  async function decorate(g) {
    if (!ready || g?.slug !== SLUG) return;
    g.has_bonus_buy=0;g.categories=String(g.categories||'slots').split(',').filter(c=>c!=='bonus_buy').join(',');
    g.game_url = '/sweet-volt/index.html';
    g.custom_html = '';
    g.simulated_players = Math.max(0, Number(g.players_online) || 0);
    g.players_online = '0';
    try {
      g.players_online = (
        await pool.query(
          "SELECT COUNT(DISTINCT user_id) AS n FROM sv_rounds WHERE created_at>now()-interval '2 minutes'",
        )
      ).rows[0].n;
    } catch {}
    g.display_players = g.simulated_players + Number(g.players_online);
  }
  const catalog =
    "SELECT is_active,rtp,min_bet,max_bet,max_payout,has_bonus_buy FROM games_catalog WHERE slug='sweet-volt'";
  const cents = (b) => Math.floor(Number(b) * 100 + 1e-7);
  function route(action) {
    return async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        if (!ready) fail('OFFLINE', 503);
        if (action === 'demo') return res.json({ cfg: config((await pool.query(catalog)).rows[0]) });
        const uid = Number(req.user.id);
        let changed = false;
        const data = await tx(async (c) => {
          const wallet = await c.query(
            `SELECT w.balance FROM user_wallets w JOIN users u ON u.id=w.user_id
    WHERE w.user_id=$1 AND w.currency='USDT' AND COALESCE(u.is_banned,0)=0 FOR UPDATE OF w`,
            [uid],
          );
          if (wallet.rowCount !== 1) fail('ACCOUNT', 403);
          const balance = cents(wallet.rows[0].balance);
          const cfg = config((await c.query(catalog + ' FOR SHARE')).rows[0]);
          const last = (
            await c.query(
              `SELECT id,request_key,result,created_at > clock_timestamp()-interval '450 milliseconds' AS fast
      FROM sv_rounds WHERE user_id=$1 ORDER BY id DESC LIMIT 1`,
              [uid],
            )
          ).rows[0];
          const snapshot = {
            free: await rewards.current(c, uid, SLUG),
            cfg,
            balance,
            id: last?.id || 0,
            result: last?.result || null,
          };
          if (action === 'state') return snapshot;
          const { key, previous, stake, buy, currency } = req.body || {};
          if (
            typeof key !== 'string' ||
            !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key) ||
            currency !== 'USDT' ||
            typeof buy !== 'boolean' ||
            !Number.isSafeInteger(stake) ||
            stake % 10 ||
            stake < cfg.min ||
            stake > cfg.max ||
            (buy && !cfg.buy)
          )
            fail('INVALID', 400);
          if (last?.request_key === key) {
            if (last.result.stake !== stake || last.result.buy !== buy) fail('STALE');
            return snapshot;
          }
          if (previous !== snapshot.id) fail('STALE');
          if (last?.fast) fail('SLOW', 429);
          const free = await rewards.consume(c, uid, SLUG, req.body, stake, buy);
          const cost = free ? 0 : engine.cost(stake, buy);
          if (cost > cfg.max) fail('INVALID', 400);
          if (cost > balance) fail('FUNDS');
          const result = engine.play(randomInt, cfg, stake, buy);
          if (free) {
            result.rewardId = free.id;
            result.cost = 0;
          }
          await rewards.finish(c, free, result.paid);
          const row = (
            await c.query(
              `INSERT INTO sv_rounds(user_id,request_key,stake,cost,paid,rtp,result)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
              [uid, key, stake, cost, result.paid, cfg.rtp, result],
            )
          ).rows[0];
          if (!row) fail('STALE');
          const id = row.id;
          const updated = await c.query(
            `UPDATE user_wallets SET balance=(balance::numeric-$1::numeric+$2::numeric)::double precision
     WHERE user_id=$3 AND currency='USDT' AND balance::numeric >= $1::numeric AND balance<'Infinity'::double precision RETURNING balance`,
            [cost / 100, free ? 0 : result.paid / 100, uid],
          );
          if (updated.rowCount !== 1) fail('FUNDS');
          for (const [label, delta] of [
            [buy ? 'bonus' : 'bet', -cost],
            ['win', free ? 0 : result.paid],
          ]) {
            if (delta)
              await c.query(
                `INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
      VALUES($1,'casino_bet','USDT',$2,'completed',$3,$4)`,
                [uid, delta / 100, 'SV-' + id + '-' + label, 'SWEET VOLT #' + id + ' · ' + label],
              );
          }
          await c.query(
            `INSERT INTO casino_bets(user_id,game_slug,game_name,currency,bet_amount,multiplier,payout,nonce)
     VALUES($1,'sweet-volt','SWEET VOLT','USDT',$2,$3,$4,$5)`,
            [uid, cost / 100, result.paid / (cost || stake), result.paid / 100, id],
          );
          changed = true;
          return {
            cfg,
            id,
            result,
            free: await rewards.current(c, uid, SLUG),
            balance: await rewards.balance(c, uid),
          };
        });
        if (changed)
          try {
            emitUserEvent(uid, 'balance_updated', { currency: 'USDT' });
          } catch {}
        res.json(data);
      } catch (e) {
        if (!e.codeForUser) console.error('[SWEET VOLT] settlement failed', e.code || 'DB');
        res.status(e.codeForUser ? e.status : 503).json({ error: e.codeForUser || 'OFFLINE' });
      }
    };
  }
  app.get(base + '/demo', route('demo'));
  app.get(base + '/state', authUser, route('state'));
  app.post(base + '/spin', authUser, route('spin'));
  const reserved = (_, res) => res.status(409).json({ error: 'USE_SWEET_VOLT' });
  app.use('/api/game/:slug', (req, res, next) => (req.params.slug === SLUG ? reserved(req, res) : next()));
  app.post('/api/games/play/slot', (req, res, next) =>
    req.body?.game_slug === SLUG ? reserved(req, res) : next(),
  );
  return { init, decorate };
}
module.exports = { mount };
