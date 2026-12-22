'use strict';
const { randomUUID, randomInt } = require('node:crypto');
const feed = require('./sportsFeed');
const options = require('./depositOptions');
const { addresses } = options;
const madFx = require('./madFx');
let db, env;
function check(value, error = 'INVALID_INPUT', status = 400) {
  if (!value) throw Object.assign(Error(error), { error, status });
}
const wrap = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await fn(req, req.body || {}, req.user?.id));
  } catch (e) {
    if (!e.status) console.error('[VoltOn Plus]', e.code || 'service');
    res.status((e.error && e.status) || 503).json({ error: e.error || 'SERVICE_UNAVAILABLE' });
  }
};
const settings = () => db.get('SELECT * FROM vo_preferences WHERE id=1');
function num(v, min = 0, max = 1e9) {
  check(
    ['number', 'string'].includes(typeof v) &&
      String(v).trim() &&
      Number.isFinite(+v) &&
      +v >= min &&
      +v <= max,
  );
  return +v;
}
const text = (v, max = 100) => {
  check(typeof v === 'string' && v.trim() && v.length <= max && !/[<>\x00-\x1f]/.test(v));
  return v.trim();
};
const idOK = (x) => typeof x === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const changed = (id, currency) => env.emitUserEvent(id, 'balance_updated', { currency });
// An old open form must not keep displaying a replaced recipient.
const sessionSQL = `SELECT a.*,clock_timestamp() AS server_time
 FROM vo_bank_checkout a JOIN fiat_banks b ON b.id=(a.bank->>'id')::int
 WHERE a.user_id=$1 AND a.expires>clock_timestamp() AND a.deposit_id IS NULL
 AND b.vo_enabled AND b.is_active=1 AND b.rib_number=a.bank->>'rib_number'
 AND b.beneficiary_name=a.bank->>'beneficiary_name'
 AND (a.bank->>'method_id' IS NULL OR EXISTS(
 SELECT 1 FROM fiat_methods m WHERE m.id=(a.bank->>'method_id')::int AND m.is_active=1
 AND m.vo_bank_id=b.id AND COALESCE(m.method_direction,'both') IN ('deposit','both')))`;
const lastSession = (uid) => db.get(sessionSQL + ' ORDER BY a.expires DESC LIMIT 1', [uid]);
async function confirmBank(uid, id) {
  if (!idOK(id)) return null;
  return db.get(sessionSQL + ' AND a.id=$2 FOR UPDATE OF a', [uid, id]);
}
async function checkout(req, b, uid) {
  const fx = await madFx.daily();
  check(fx, 'QUOTE_UNAVAILABLE',503);
  check(b.usd == null && Number(b.rate)===fx.rate,'REFRESH_BANK_RATE',409);
  return db.transaction(async () => {
    await db.get('SELECT id FROM users WHERE id=$1 FOR UPDATE',[uid]);
    const bank = await db.get('SELECT * FROM fiat_banks WHERE id=$1 AND is_active=1 AND vo_enabled FOR SHARE', [
      num(b.bank_id, 1),
    ]);
    check(options.bankReady(bank), 'BANK_DISABLED');
    if (b.method_id != null) {
      const m = await db.get(
        "SELECT * FROM fiat_methods WHERE id=$1 AND vo_bank_id=$2 AND is_active=1 AND COALESCE(method_direction,'both') IN ('both','deposit') FOR SHARE",
        [num(b.method_id, 1), bank.id],
      );
      check(m && m.min_amount > 0 && m.max_amount >= m.min_amount, 'METHOD_DISABLED');
      Object.assign(bank, {
        method_id: m.id,
        method_name: m.name,
        vo_min: m.min_amount,
        vo_max: m.max_amount,
      });
    }
    const rate = fx.rate;
    const {min_mad,max_mad} = madFx.limits(bank,rate);
    const mad = num(b.mad,Math.max(min_mad,0.01),max_mad);
    const phone = text(b.phone,25);
    check(+mad.toFixed(2)===mad && /^\+?\d{8,15}$/.test(phone),'AMOUNT_OR_PHONE');
    const usd = +(mad / rate).toFixed(8);
    check(usd>0, 'INVALID_AMOUNT');
    bank.credit_currency = 'MAD';
    bank.fx_at = fx.at;
    const exists = await lastSession(uid);
    if (exists) {
      check(
        exists.bank.id === bank.id &&
          exists.bank.method_id === bank.method_id &&
          exists.bank.credit_currency === 'MAD' && exists.mad === mad &&
          exists.phone === phone &&
          Number(exists.bonus_id || 0) === Number(b.bonus_id || 0),
        'SESSION_IN_PROGRESS',
        409,
      );
      return exists;
    }
    await db.run(
      'INSERT INTO vo_bank_checkout(id,user_id,bank,phone,usd,mad,rate,bonus_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        randomUUID(),
        uid,
        JSON.stringify(bank),
        phone,
        usd,
        mad,
        rate,
        b.bonus_id ? num(b.bonus_id, 1) : null,
      ],
    );
    return lastSession(uid);
  });
}
async function quote(input) {
  const from = text(input.from || input.from_currency, 12).toUpperCase(),
    to = text(input.to || input.to_currency, 12).toUpperCase();
  const amount = num(input.amount, 1e-8);
  const { rates, cryptos, quoted, timestamps } = await env.getLiveCryptoRates();
  if(from==='MAD'||to==='MAD'){
    check(from!==to,'INVALID_CURRENCY');
    const coin = from==='MAD'?to:from;
    check(cryptos.some(c=>c.currency===coin),'INVALID_CURRENCY');
    const fx = await madFx.daily();
    const age = Date.now()-timestamps?.[coin];
    check(fx && quoted.includes(coin) && Number.isFinite(rates[coin]) && rates[coin]>0 &&
       age>=-60000 && age<300000,'QUOTE_UNAVAILABLE',503);
    check(+amount.toFixed(from==='MAD'?2:8)===amount,'INVALID_AMOUNT');
    const fee = +(await settings()).fee_percent;
    check(Number.isFinite(fee)&&fee>=0&&fee<=5,'INVALID_FEE');
    const q = await madFx.cross(db,from,to,amount,rates[coin],fee,fx);
    check(q.source_usd>=0.01 && q.source_usd<1e10 && q.received_amount>0 &&
       Number.isSafeInteger(Math.round(q.received_amount*(to==='MAD'?100:1e8))),'INVALID_AMOUNT');
    return {...q, crypto_at: timestamps[coin]};
  }
  check(quoted?.includes(from) && quoted.includes(to), 'QUOTE_UNAVAILABLE', 503);
  check(
    from !== to &&
      [from, to].every(
        (c) => cryptos.some((i) => i.currency === c) && Number.isFinite(rates[c]) && rates[c] > 0,
      ),
    'INVALID_CURRENCY',
  );
  const fee_percent = +(await settings()).fee_percent;
  const value = amount * rates[from],
    gross = value / rates[to],
    fee = (gross * fee_percent) / 100,
    received = Math.floor((gross - fee) * 1e8) / 1e8;
  check(
    +amount.toFixed(8) === amount &&
      value >= 0.01 &&
      value < 1e10 &&
      received > 0 &&
      Number.isSafeInteger(Math.round(received * 1e8)),
    'INVALID_AMOUNT',
  );
  return {
    from,
    to,
    amount,
    fee_percent,
    fee_amount: +fee.toFixed(8),
    received_amount: received,
    usd: +(received * rates[to]).toFixed(8),
    exchange_rate: rates[from] / rates[to],
  };
}
async function swap(req, b, uid) {
  check(idOK(b.id), 'REQUEST_ID_REQUIRED');
  const q = await quote(b);
  return db.transaction(async () => {
    let row = await db.get('SELECT *,clock_timestamp() AS server_time FROM vo_swaps WHERE id=$1', [b.id]);
    if (row) {
      check(
        row.user_id === uid && row.src === q.from && row.dst === q.to && +row.amount === q.amount,
        'REQUEST_CONFLICT',
      );
      return row;
    }
    check(q.received_amount === Number(b.expected) && (!q.fx_at ||
      (q.exchange_rate===Number(b.expected_rate) && q.fee_percent===Number(b.expected_fee))), 'QUOTE_CHANGED', 409);
    await db.get('SELECT id FROM users WHERE id=$1 FOR UPDATE',[uid]);
    check(
      !(await db.get('SELECT id FROM vo_swaps WHERE user_id=$1 AND done IS NULL', [uid])),
      'SWAP_PENDING',
      409,
    );
    await env.ensureUserWallets(uid);
    const debit = await db.run(
      'UPDATE user_wallets SET balance=(balance::numeric-$1::numeric)::float8 WHERE user_id=$2 AND currency=$3 AND balance::numeric>=$1::numeric',
      [q.amount, uid, q.from],
    );
    check(debit.changes === 1, 'INSUFFICIENT_BALANCE');
    row = await db.get(
      'INSERT INTO vo_swaps(id,user_id,src,dst,amount,fee,received,usd) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *,clock_timestamp() AS server_time',
      [b.id, uid, q.from, q.to, q.amount, q.fee_amount, q.received_amount, q.usd],
    );
    await db.run(
      "INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details) VALUES($1,'exchange',$2,$3,'pending',$4,$5)",
      [
        uid,
        q.from,
        -q.amount,
        b.id,
        `${q.amount} ${q.from} → ${q.received_amount} ${q.to} · fee ${q.fee_amount} ${q.to}`,
      ],
    );
    changed(uid, q.from);
    return row;
  });
}
async function finish() {
  if (!(await db.get('SELECT id FROM vo_swaps WHERE done IS NULL AND due<=clock_timestamp() LIMIT 1')))
    return;
  await db.transaction(async () => {
    for (const r of await db.all(
      'SELECT * FROM vo_swaps WHERE done IS NULL AND due<=clock_timestamp() ORDER BY due LIMIT 50 FOR UPDATE SKIP LOCKED',
    )) {
      const ok = await db.run(
        `INSERT INTO user_wallets(user_id,currency,balance) VALUES($1,$2,$3) ON CONFLICT(user_id,currency) DO UPDATE SET balance=(user_wallets.balance::numeric+EXCLUDED.balance::numeric)::float8`,
        [r.user_id, r.dst, r.received],
      );
      check(ok.changes);
      await db.run(
        'UPDATE users SET deposit_wagered=LEAST(deposit_wagered,deposit_wager_required+bonus_wager_required),deposit_wager_required=COALESCE(deposit_wager_required,0)+$1 WHERE id=$2',
        [r.usd, r.user_id],
      );
      await db.run(
        "UPDATE transactions SET status='completed' WHERE user_id=$1 AND reference_id=$2 AND type='exchange'",
        [r.user_id, r.id],
      );
      await db.run(
        "INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details) VALUES($1,'exchange',$2,$3,'completed',$4,$5)",
        [r.user_id, r.dst, r.received, r.id, r.src + ' → ' + r.dst],
      );
      await db.run('UPDATE vo_swaps SET done=clock_timestamp() WHERE id=$1', [r.id]);
      changed(r.user_id, r.dst);
    }
  });
}
async function vaultDetails(uid, b) {
  const currency = text(b.currency, 12).toUpperCase(),
    amount = num(b.amount, 1e-8);
  const u = await db.get(
    'SELECT u.email,u.email_verified,w.vault_balance FROM users u JOIN user_wallets w ON w.user_id=u.id WHERE u.id=$1 AND w.currency=$2',
    [uid, currency],
  );
  check(u?.email && Number(u.email_verified) === 1, 'VERIFIED_EMAIL_REQUIRED', 403);
  check(u.vault_balance >= amount, 'INSUFFICIENT_VAULT_BALANCE');
  return {
    email: u.email,
    scope: JSON.stringify(['vault-out', uid, u.email, currency, amount]),
    currency,
    amount,
  };
}
async function sendCode(req, b, uid) {
  const { email, scope, currency, amount } = await vaultDetails(uid, b);
  const {
    BREVO_API_KEY: key,
    BREVO_SENDER_EMAIL: sender,
    BREVO_SENDER_NAME: name,
    MAIL_WEBHOOK_URL: url,
    MAIL_WEBHOOK_KEY: secret,
  } = process.env;
  const brevo = key?.trim() && sender?.trim();
  check(brevo || (url?.startsWith('https://') && secret), 'EMAIL_DELIVERY_NOT_CONFIGURED', 503);
  const code = String(randomInt(100000, 1000000));
  const digest = env.guard.challenge(scope, code, env.JWT_SECRET, Date.now() + 300000);
  const updated = await db.run(
    `INSERT INTO vo_vault_challenges(user_id,digest) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET digest=EXCLUDED.digest,attempts=0,created_at=now() WHERE vo_vault_challenges.created_at<now()-interval '45 seconds'`,
    [uid, digest],
  );
  check(updated.changes === 1, 'TRY_AGAIN_LATER', 429);
  try {
    const response = await fetch(brevo ? 'https://api.brevo.com/v3/smtp/email' : url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        ...(brevo ? { 'api-key': key.trim() } : { Authorization: 'Bearer ' + secret }),
      },
      body: JSON.stringify(
        brevo
          ? {
              sender: { name: name || 'VoltOn', email: sender.trim() },
              to: [{ email }],
              subject: 'VoltOn · Vault',
              textContent: `Vault → Wallet · ${amount} ${currency}\n${code}\nValid for 5 minutes. Never share this code.`,
            }
          : { email, code, purpose: 'vault', currency, amount },
      ),
    });
    if (!response.ok) throw Error();
  } catch {
    await db.run('DELETE FROM vo_vault_challenges WHERE user_id=$1 AND digest=$2', [uid, digest]);
    check(false, 'EMAIL_DELIVERY_FAILED', 503);
  }
  return { success: true };
}
async function vaultCheck(req, res, next) {
  if (req.body?.action !== 'withdraw') return next();
  try {
    const uid = req.user.id;
    const { scope } = await vaultDetails(uid, req.body);
    const row = await db.get(
      "UPDATE vo_vault_challenges SET attempts=attempts+1 WHERE user_id=$1 AND attempts<5 AND created_at>clock_timestamp()-interval '5 minutes' RETURNING digest",
      [uid],
    );
    check(
      row && env.guard.matches(scope, String(req.body.code || ''), env.JWT_SECRET, row.digest),
      'VAULT_CODE_INVALID',
      403,
    );
    req.voDigest = row.digest;
    return next();
  } catch (e) {
    return res.status(e.status || 403).json({ error: e.error || 'VAULT_CODE_INVALID' });
  }
}
async function consume(req) {
  const { scope } = await vaultDetails(req.user.id, req.body);
  if (!env.guard.matches(scope, String(req.body.code || ''), env.JWT_SECRET, req.voDigest)) return false;
  return (
    (
      await db.run('DELETE FROM vo_vault_challenges WHERE user_id=$1 AND digest=$2', [
        req.user.id,
        req.voDigest,
      ])
    ).changes === 1
  );
}
async function adminSave(req, b) {
  if (b.action === 'feed') return feed.sync(db, b.league, b.type);
  if (b.action === 'settings') {
    const leagues = Array.isArray(b.leagues) ? [...new Set(b.leagues)] : [];
    check(leagues.every((x) => Object.hasOwn(feed.leagues, x)));
    if (b.auto_import || b.auto_scores)
      check(process.env.ODDS_API_KEY?.trim() && leagues.length, 'ODDS_API_KEY_AND_LEAGUE_REQUIRED');
    await db.run(
      'UPDATE vo_preferences SET fee_percent=$1,auto_import=$2,auto_scores=$3,leagues=$4 WHERE id=1',
      [num(b.fee_percent, 0, 5), !!b.auto_import, !!b.auto_scores, leagues],
    );
  } else if (b.action === 'bank') {
    const min = num(b.vo_min, 0.01),
      max = num(b.vo_max, min);
    const img = b.vo_image ? text(b.vo_image, 500) : '';
    check(!img || /^(https:\/\/|\/[^/])/.test(img));
    if (b.vo_enabled)
      check(
        !/^(230780459182736450012388|011780000019283746551241|007780000918273645091815)$/.test(
          String(b.rib_number).replace(/\D/g, ''),
        ),
        'REPLACE_SAMPLE_RIB',
      );
    const args = [
      text(b.bank_name),
      text(b.beneficiary_name, 150),
      text(b.rib_number, 150),
      min,
      max,
      img,
      b.vo_instructions ? text(b.vo_instructions, 600) : '',
      !!b.vo_enabled,
    ];
    if (b.id)
      check(
        (
          await db.run(
            'UPDATE fiat_banks SET bank_name=$1,beneficiary_name=$2,rib_number=$3,vo_min=$4,vo_max=$5,vo_image=$6,vo_instructions=$7,vo_enabled=$8,is_active=CASE WHEN $8 THEN 1 ELSE is_active END WHERE id=$9',
            [...args, num(b.id, 1)],
          )
        ).changes,
      );
    else
      await db.run(
        'INSERT INTO fiat_banks(bank_name,beneficiary_name,rib_number,vo_min,vo_max,vo_image,vo_instructions,vo_enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        args,
      );
  } else check(false);
  return { success: true };
}
async function adjust(req, b) {
  return db.transaction(async () => {
    const uid = num(b.user_id, 1, 2147483647),
      delta = num(b.amount, -90071992, 90071992),
      cur = text(b.currency, 12).toUpperCase();
    check(
      Number.isInteger(uid) &&
        delta !== 0 &&
        +delta.toFixed(cur==='MAD'?2:8) === delta &&
        b.operation === (delta > 0 ? 'plus' : 'minus'),
      'INVALID_AMOUNT',
    );
    check(idOK(b.request_id), 'REFRESH_ADMIN_PAGE');
    const account = await db.get(
      'SELECT u.id,p.public_user_id FROM users u JOIN volton_player_ids p ON p.user_id=u.id WHERE u.id=$1 FOR UPDATE OF u',
      [uid],
    );
    check(account && String(b.public_user_id) === String(account.public_user_id), 'ACCOUNT_CHANGED', 409);
    check(
      cur==='MAD' || await db.get('SELECT currency FROM crypto_settings WHERE currency=$1 AND is_active=1 FOR SHARE', [cur]),
      'INACTIVE_CURRENCY',
    );
    const ref = 'ADJ-' + b.request_id.toLowerCase();
    const old = await db.get(
      "SELECT user_id,currency,amount FROM transactions WHERE type='admin_adjustment' AND reference_id=$1",
      [ref],
    );
    let w;
    if (old) {
      check(old.user_id === uid && old.currency === cur && old.amount === delta, 'REQUEST_CONFLICT', 409);
      w = await db.get('SELECT balance FROM user_wallets WHERE user_id=$1 AND currency=$2', [uid, cur]);
    } else {
      await db.run(
        'INSERT INTO user_wallets(user_id,currency,balance) VALUES($1,$2,0) ON CONFLICT DO NOTHING',
        [uid, cur],
      );
      w = await db.get(
        `UPDATE user_wallets SET balance=(balance::numeric+$3::numeric)::float8 WHERE user_id=$1 AND currency=$2 AND balance::numeric+$3::numeric>=0 AND (balance::numeric+$3::numeric)::float8::numeric=balance::numeric+$3::numeric RETURNING balance`,
        [uid, cur, delta.toFixed(8)],
      );
      check(w, 'BALANCE_NOT_CHANGED', 409);
      await db.run(
        "INSERT INTO transactions(user_id,currency,amount,type,status,reference_id,details) VALUES($1,$2,$3,'admin_adjustment','completed',$4,$5)",
        [uid, cur, delta, ref, delta > 0 ? 'إضافة رصيد من الإدارة' : 'خصم رصيد من الإدارة'],
      );
    }
    check(Number.isFinite(w?.balance), 'BALANCE_NOT_CHANGED');
    changed(uid, cur);
    env.emitLiveEvent('users_updated', { user_id: uid });
    return {
      success: true,
      user_id: uid,
      public_user_id: account.public_user_id,
      balance: w.balance,
      currency: cur,
      amount: delta,
      reference_id: ref,
      replayed: !!old,
    };
  });
}
function mount(config) {
  env = config;
  const { app, adminRouter, authUser, guard } = env;
  adminRouter.get(
    '/plus',
    wrap(async () => ({
      config: await settings(),
      fx: await madFx.daily(),
      banks: await db.all('SELECT * FROM fiat_banks ORDER BY id'),
      leagues: feed.leagues,
      key: !!process.env.ODDS_API_KEY?.trim(),
    })),
  );
  adminRouter.post('/plus', wrap(adminSave));
  app.get(
    '/api/wallet/checkout',
    authUser,
    wrap(async (req, b, uid) => ({
      policy: await env.getStoredReceiptPolicy(),
      ...(await madFx.bankOptions(db,options)),
      session: await lastSession(uid),

      crypto: (
        await db.all(
          'SELECT currency,name,networks_json,addresses_json,usd_rate FROM crypto_settings WHERE is_active=1 ORDER BY id',
        )
      )
        .map((c) => {
          const active = addresses(c);
          return {
            currency: c.currency,
            name: c.name,
            rate: c.usd_rate,
            networks: options.networks(c).filter((n) => Object.hasOwn(active, n)),
            addresses: active,
          };
        })
        .filter((c) => c.networks.length > 0),
    })),
  );
  app.post('/api/wallet/checkout', authUser, guard.limit, wrap(checkout));
  app.post(
    '/api/wallet/checkout/cancel',
    authUser,
    wrap(async (req, b, uid) => {
      check(idOK(b.id));
      await db.run(
        'UPDATE vo_bank_checkout SET expires=clock_timestamp() WHERE user_id=$1 AND id=$2 AND deposit_id IS NULL',
        [uid, b.id],
      );
      return { success: true };
    }),
  );
  app.post('/api/wallet/vault/code', authUser, guard.limit, wrap(sendCode));
  app.get(
    '/api/wallet/exchange/quote',
    authUser,
    wrap((req) => quote(req.query)),
  );
  app.post('/api/wallet/exchange', authUser, guard.limit, wrap(swap));
  app.get(
    '/api/wallet/exchange/pending',
    authUser,
    wrap(async (req, b, uid) => {
      await finish();
      return {
        pending: await db.get(
          'SELECT *,clock_timestamp() AS server_time FROM vo_swaps WHERE user_id=$1 AND done IS NULL',
          [uid],
        ),
        fee_percent: (await settings()).fee_percent,
      };
    }),
  );
}
function schedule(fn, delay) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.error('[VoltOn job]', fn.name, e.code || 'unavailable');
    } finally {
      busy = false;
    }
  };
  setInterval(tick, delay).unref();
  tick();
}
async function expire() {
  const rows = await db.all(
    "UPDATE user_rewards SET status='expired',held=0,finished_at=now() WHERE held IS NOT NULL AND status IN ('active','waiting_deposit') AND expires_at<=now() RETURNING user_id",
  );
  for (const id of new Set(rows.map((r) => r.user_id))) changed(id, 'USDT');
  await db.run("DELETE FROM vo_vault_challenges WHERE created_at<now()-interval '10 minutes'");
  await db.run("DELETE FROM vo_bank_checkout WHERE deposit_id IS NULL AND expires<now()-interval '24 hours'");
}
async function start(database) {
  db = database;
  await db.pool.query(require('node:fs').readFileSync(require.resolve('./plus.sql'), 'utf8'));
  schedule(finish, 1000);
  schedule(expire, 15000);
  schedule(() => feed.tick(db), 60000);
}
module.exports = {
  addresses,
  mount,
  start,
  vaultCheck,
  consume,
  confirmBank,
  adjust: wrap(adjust),
  settings,
};
