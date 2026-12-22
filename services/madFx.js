'use strict';
// Daily MAD per USD. Do not use a manual or a default rate to settle an exchange.
const hour = 3600_000;
let current, request, retryAt = 0;
async function daily() {
  if (!request && Date.now() >= retryAt) {
    request = (async () => {
      try {
        const r = await fetch('https://open.er-api.com/v6/latest/USD', {
          signal: AbortSignal.timeout(4500), redirect:'error'
        });
        if (!r.ok) return;
        const data = await r.json();
        const rate = data.rates?.MAD, at = data.time_last_update_unix * 1000;
        const next = data.time_next_update_unix * 1000;
        const now = Date.now();
        if (data.result !== 'success' || data.base_code !== 'USD' ||
            !Number.isFinite(rate) || rate <= 0 || rate > 10000 ||
            !Number.isSafeInteger(at) || at > now+60000 || now-at >= 26*hour ||
            (current && current.at > at)) return;
        current = Object.freeze({rate,at});
        retryAt = Number.isFinite(next) && next > now ?
          Math.max(now+hour, Math.min(now+24*hour,next+60000)) : now+hour;
      } catch { /* Keep a previously validated, unexpired reference only. */ }
      finally { if (retryAt <= Date.now()) retryAt = Date.now()+20*60000; }
    })().finally(()=>{ request = null; });
  }
  await request;
  return current && Date.now()-current.at < 26*hour ? current : null;
}

// Keep the original USD limits. Round the displayed boundaries inward to whole centimes.
function limits(bank, rate) {
  const lo = Math.ceil(Number((bank.vo_min*rate*100).toFixed(6))) / 100;
  const hi = Math.floor(Number((bank.vo_max*rate*100).toFixed(6))) / 100;
  return {min_mad:lo,max_mad:hi};
}

async function bankOptions(db,options) {
  const [fx,banks] = await Promise.all([daily(),options.cards(db)]);
  return {rate:fx?.rate ?? null, fx_at:fx?.at ?? null,
          banks:banks.map(b=>fx ? {...b,...limits(b,fx.rate)} : b)};
}

// The crypto leg is USD per coin. Use decimal arithmetic and round down the net
// amount to whole centimes (MAD) or the platform's eight crypto decimals.
async function cross(db,from,to,amount,price,fee,fx) {
  const q = await db.get(`
    WITH leg AS (SELECT $1::numeric AS amt, $2::numeric AS coin,
        $3::numeric AS mad, $4::numeric AS pct, $5::boolean AS to_mad),
    gross AS (SELECT *, CASE WHEN to_mad THEN amt*coin*mad
        ELSE amt/(coin*mad) END AS g FROM leg),
    net AS (SELECT *, trunc(g*(1-pct/100),CASE WHEN to_mad THEN 2 ELSE 8 END) AS received FROM gross)
    SELECT received::float8, round(g - received, 8)::float8 AS cost,
      (CASE WHEN to_mad THEN amt*coin ELSE amt/mad END)::float8 AS source_usd,
      round(CASE WHEN to_mad THEN received/mad ELSE received*coin END,8)::float8 AS usd
    FROM net`,[amount,price,fx.rate,fee,to==='MAD']);
  return {from,to,amount,fee_percent:fee,fee_amount:q.cost,received_amount:q.received,
          usd:q.usd,source_usd:q.source_usd,exchange_rate:to==='MAD'?price*fx.rate:1/(price*fx.rate),
          mad_per_usd:fx.rate,fx_at:fx.at};
}
module.exports = {daily, limits, bankOptions, cross};
