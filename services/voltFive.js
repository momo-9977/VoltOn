'use strict';
const rewards = require('./rewardsHub');
const { randomInt } = require('node:crypto');
const engine = require('../public/volt-five/engine');
const base = '/api/volt-five/:slug';
const gameFor = (slug) => engine.games.find((g) => g.slug === slug);
const schema = `
CREATE TABLE IF NOT EXISTS vo5_actions(
 id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, slug TEXT NOT NULL, request_key UUID NOT NULL,
 stake INTEGER NOT NULL, cost INTEGER NOT NULL, paid INTEGER NOT NULL, rtp INTEGER NOT NULL, result JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), UNIQUE(user_id,request_key)
);
CREATE INDEX IF NOT EXISTS vo5_last ON vo5_actions(user_id,slug,id DESC);
CREATE INDEX IF NOT EXISTS vo5_online ON vo5_actions(created_at,slug);
CREATE TABLE IF NOT EXISTS vo5_install(slug TEXT PRIMARY KEY);`;
function fail(code, status = 409) {
  throw Object.assign(Error(code), { codeForUser: code, status });
}
function config(g) {
  if (!Number(g?.is_active)) return { ...engine.defaults, enabled: false };
  const min = Math.max(10, Math.ceil(Number(g.min_bet) * 10 - 1e-7) * 10),
    max = Math.min(100000000, Math.floor(Number(g.max_bet) * 10 + 1e-7) * 10),
    cap = Math.min(2000000000, Math.floor(Number(g.max_payout) * 100 + 1e-7)),
    rtp = Math.round(Number(g.rtp) * 100);
  if (![min, max, cap, rtp].every(Number.isSafeInteger) || min > max || cap < 1 || rtp < 9000 || rtp > 10000)
    return { ...engine.defaults, enabled: false };
  return { enabled: true, min, max, cap, rtp, buy: !!Number(g.has_bonus_buy) };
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
        await c.query('SELECT pg_advisory_xact_lock(81743576)');
        await c.query(schema);
        for (const g of engine.games) {
          const first = await c.query(
            'INSERT INTO vo5_install(slug) VALUES($1) ON CONFLICT DO NOTHING RETURNING slug',
            [g.slug],
          );
          if (first.rowCount)
            await c.query(
              `INSERT INTO games_catalog
 (slug,name,provider,category,categories,image_url,icon,rtp,house_edge,min_bet,max_bet,max_payout,is_popular,is_new,is_active,has_bonus_buy,players_online)
 VALUES($1,$2,'VoltOn Originals',$3,$4,$5,'⚡',96,4,0.1,50,10000,1,1,1,$6,0)`,
              [
                g.slug,
                g.name.toUpperCase(),
                g.category,
                g.category + ',popular,new',
                '/volt-five/cover' + g.i + '.webp',
                g.i === 4 ? 1 : 0,
              ],
            );
        }
      });
      ready = true;
    } catch (e) {
      console.error('[VoltFive] init failed', e.code || 'DB');
    }
  }
  async function decorate(list) {
    if (!ready) return;
    const ours = list.filter((g) => gameFor(g?.slug));
    if (!ours.length) return;
    const live = await pool.query(
      "SELECT slug, COUNT(DISTINCT user_id) AS n FROM vo5_actions WHERE created_at>now()-interval '2 minutes' GROUP BY slug",
    );
    for (const g of ours) {
      g.game_url = '/volt-five/index.html';
      g.custom_html = '';
      g.players_online = live.rows.find((v) => v.slug === g.slug)?.n || '0';
      g.display_players = Number(g.players_online);
      g.simulated_players = 0;
      g.house_edge = Number((100 - g.rtp).toFixed(2));
    }
  }
  const catalog =
    'SELECT is_active,rtp,min_bet,max_bet,max_payout,has_bonus_buy FROM games_catalog WHERE slug=$1';
  const cents = (b) => Math.floor(Number(b) * 100 + 1e-7);
  function route(action) {
    return async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        if (!ready) fail('OFFLINE', 503);
        const slug = req.params.slug,
          game = gameFor(slug);
        if (!game) fail('INVALID', 404);
        if (action === 'demo') {
          const cfg = config((await pool.query(catalog, [slug])).rows[0]);
          if (!cfg.enabled) fail('DISABLED', 403);
          return res.json({ cfg });
        }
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
          const cfg = config((await c.query(catalog + ' FOR SHARE', [slug])).rows[0]);
          const last = (
            await c.query(
              `SELECT id,request_key,result,created_at > clock_timestamp()-interval '450 milliseconds' AS fast
      FROM vo5_actions WHERE user_id=$1 AND slug=$2 ORDER BY id DESC LIMIT 1`,
              [uid, slug],
            )
          ).rows[0];
          const snapshot = {
            free: await rewards.current(c, uid, slug),
            cfg,
            balance,
            id: last?.id || 0,
            result: last?.result || null,
          };
          if (!Number.isSafeInteger(balance) || balance < 0) fail('ACCOUNT', 403);
          const open = !!snapshot.result?.open;
          if (!cfg.enabled && !open) fail('DISABLED', 403);
          if (action === 'state') return snapshot;
          const { key, previous, stake, options, currency, move, rtp } = req.body || {};
          if (
            typeof key !== 'string' ||
            !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key) ||
            currency !== 'USDT' ||
            !['play', 'step', 'collect'].includes(move)
          )
            fail('INVALID', 400);
          if (last?.request_key === key) return snapshot;
          if (previous !== snapshot.id) fail('STALE');
          if (last?.fast) fail('SLOW', 429);
          const free = await rewards.consume(c, uid, slug, req.body, stake, options?.buy);
          if (free && game.i !== 4) fail('INVALID', 400);
          if (open) {
            if (move === 'play' || (!cfg.enabled && move !== 'collect')) fail('STALE');
          } else {
            if (move !== 'play' || rtp !== cfg.rtp) fail('STALE');
            if (!free && engine.quote(game.i, cfg, stake, options).cost > balance) fail('FUNDS');
          }
          const result = engine.play(randomInt, game.i, cfg, stake, options, snapshot.result, move);
          if (free) {
            result.rewardId = free.id;
            result.cost = 0;
          }
          await rewards.finish(c, free, result.paid);
          const { cost } = result;
          const row = (
            await c.query(
              `INSERT INTO vo5_actions(user_id,slug,request_key,stake,cost,paid,rtp,result)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
              [uid, slug, key, result.stake, cost, result.paid, result.rtp, result],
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
            [result.opt.buy ? 'bonus' : 'bet', -cost],
            ['win', free ? 0 : result.paid],
          ]) {
            if (delta)
              await c.query(
                `INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
      VALUES($1,'casino_bet','USDT',$2,'completed',$3,$4)`,
                [uid, delta / 100, 'VO5-' + id + '-' + label, game.name + ' #' + id + ' · ' + label],
              );
          }
          if (!result.open) {
            const amount = game.i === 3 ? result.stake : cost;
            await c.query(
              `INSERT INTO casino_bets(user_id,game_slug,game_name,currency,bet_amount,multiplier,payout,nonce)
 VALUES($1,$2,$3,'USDT',$4,$5,$6,$7)`,
              [uid, slug, game.name, amount / 100, result.paid / (amount || stake), result.paid / 100, id],
            );
          }
          changed = true;
          return {
            cfg,
            id,
            result,
            free: await rewards.current(c, uid, slug),
            balance: await rewards.balance(c, uid),
          };
        });
        if (changed)
          try {
            emitUserEvent(uid, 'balance_updated', { currency: 'USDT' });
          } catch {}
        res.json(data);
      } catch (e) {
        if (!e.codeForUser) console.error('[VoltFive] settlement failed', e.code || 'DB');
        res.status(e.codeForUser ? e.status : 503).json({ error: e.codeForUser || 'OFFLINE' });
      }
    };
  }
  app.get(base + '/demo', route('demo'));
  app.get(base + '/state', authUser, route('state'));
  app.post(base + '/spin', authUser, route('spin'));
  const reserved = (_, res) => res.status(409).json({ error: 'USE_VOLT_FIVE' });
  app.use('/api/game/:slug', (req, res, next) => (gameFor(req.params.slug) ? reserved(req, res) : next()));
  app.post('/api/games/play/slot', (req, res, next) =>
    gameFor(req.body?.game_slug) ? reserved(req, res) : next(),
  );
  return { init, decorate };
}
module.exports = { mount };
