'use strict';
const crypto = require('node:crypto');

const BASE = 'https://api.casinosoftwareaggregator.com';
const TOKEN = /^[A-Za-z0-9_.@-]{1,128}$/;
const MAX_AMOUNT = 1_000_000_000; // minor units, not major currency
const MAX_BALANCE = 100_000_000; // major units; reject unsafe legacy balances
const cfg = () => ({
  key: (process.env.CSA_KEY_ID || '').trim(),
  secret: (process.env.CSA_SECRET || '').trim(),
  enabled: process.env.CSA_ENABLED === 'true',
  real: process.env.CSA_REAL_ENABLED === 'true',
  currency: (process.env.CSA_PLAY_CURRENCY || 'USDT').trim().toUpperCase(),
  pilot: new Set((process.env.CSA_REAL_USER_IDS || '').split(',').map(s=>s.trim()).filter(Boolean))
});
const ready = c => c.enabled && Boolean(c.key && c.secret);
function fail(code, status=400) { const e=new Error(code); e.status=status; return e; }
function signedHeaders(c, method, path, body, now=Date.now()) {
  const ts=String(Math.floor(now/1000));
  return {'Content-Type':'application/json','X-Key-Id':c.key,'X-Timestamp':ts,
    'X-Signature':crypto.createHmac('sha256',c.secret).update([ts,method,path,body].join('\n')).digest('hex')};
}
function verifyWebhook(c, headers, raw, now=Date.now()) {
  if (!c.key || !c.secret || !Buffer.isBuffer(raw) || raw.length>32768) return false;
  const ts=headers['x-csa-timestamp'], sig=headers['x-csa-signature'];
  if (headers['x-csa-key-id']!==c.key || typeof ts!=='string' || !/^\d{10}$/.test(ts) ||
    Math.abs(now/1000-Number(ts))>60 || typeof sig!=='string' || !/^[a-f0-9]{64}$/.test(sig)) return false;
  const expected=crypto.createHmac('sha256',c.secret).update(ts+'.').update(raw).digest();
  return crypto.timingSafeEqual(expected,Buffer.from(sig,'hex'));
}
async function call(c, method, path, data, fetcher=fetch) {
  if (!ready(c)) throw fail('CSA_NOT_CONFIGURED',503);
  if (!path.startsWith('/v1/')) throw fail('CSA_INVALID_PATH',500);
  const body=data===undefined?'':JSON.stringify(data);
  const response=await fetcher(BASE+path,{method,headers:signedHeaders(c,method,path,body),
    body:body||undefined,redirect:'error',signal:AbortSignal.timeout(12000)});
  const obj=await response.json().catch(()=>null);
  if (!response.ok || !obj || typeof obj!=='object') {
    // Only allow a small fixed list of upstream error codes; never log PII or keys.
    const permitted=new Set(['INSUFFICIENT_CREDIT','CURRENCY_NOT_ENABLED','CURRENCY_NOT_SUPPORTED_BY_GAME',
      'GAME_NOT_FOUND','GAME_NOT_AVAILABLE_IN_COUNTRY','WALLET_URL_MISSING','PLAYER_CONTACT_REQUIRED','ACCOUNT_SUSPENDED','RATE_LIMITED']);
    throw fail(permitted.has(obj?.error)?obj.error:'CSA_UPSTREAM_ERROR',502);
  }
  return obj;
}
function safeHttps(value) {
  try { const u=new URL(value); return u.protocol==='https:'&&!u.username&&!u.password?u.href:''; } catch { return ''; }
}
function safeLaunch(value) {
  const url=safeHttps(value);
  if (!url || new URL(url).origin!==BASE || !new URL(url).pathname.startsWith('/play/')) throw fail('CSA_INVALID_LAUNCH_URL',502);
  return url;
}
function cleanGame(g) {
  if (!g || typeof g.game_id!=='string' || !TOKEN.test(g.game_id)) return null;
  return {id:g.game_id,name:String(g.name||g.game_id).slice(0,160),studio:String(g.studio||'').slice(0,100),
    category:String(g.category||'').slice(0,60),demo:g.demo===true,mobile:g.mobile!==false,
    image:safeHttps(g.images?.landscape||g.images?.square||g.images?.portrait||'')};
}
function validateMovement(m) {
  if (!m || typeof m!=='object' || !['balance','debit','credit'].includes(m.type) ||
    typeof m.player_id!=='string' || !TOKEN.test(m.player_id) || typeof m.currency!=='string' ||
    !/^[A-Z0-9]{2,8}$/.test(m.currency)) return false;
  if (m.type==='balance') return true;
  return typeof m.transaction_id==='string' && TOKEN.test(m.transaction_id) &&
    Number.isSafeInteger(m.amount) && m.amount>=0 && m.amount<=MAX_AMOUNT &&
    typeof m.round_id==='string' && m.round_id.length>0 && m.round_id.length<=160 &&
    typeof m.game_id==='string' && TOKEN.test(m.game_id) &&
    (m.rollback===undefined||typeof m.rollback==='boolean');
}
// Explicitly isolated portal balance test; never a real player, debit or credit.
function portalTestBalance(c,m,env=process.env) {
  if (!c.enabled || c.real || env.CSA_TEST_MODE!=='true' || !validateMovement(m) ||
      m.type!=='balance' || m.player_id.startsWith('volt-')) return null;
  const digest=crypto.createHash('sha256').update(m.player_id).digest('hex');
  const wanted=(env.CSA_TEST_PLAYER_SHA256||'').trim().toLowerCase();
  const testId=(env.CSA_TEST_PLAYER_ID||'').trim();
  if ((wanted && /^[a-f0-9]{64}$/.test(wanted) && wanted===digest) ||
      (testId && TOKEN.test(testId) && testId===m.player_id))
    return {status:'OK',balance:12345};
  return null;
}
function movementFingerprint(m) {
  return crypto.createHash('sha256').update(JSON.stringify([m.type,m.player_id,m.currency,m.amount,m.round_id,m.game_id,Boolean(m.rollback)])).digest('hex');
}
function minorBalance(val) {
  const n=Number(val);
  if (!Number.isSafeInteger(n)||n<0) throw fail('CSA_UNSAFE_BALANCE');
  return n;
}
const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS csa_players (
    player_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, currency TEXT NOT NULL,
    minor_digits INTEGER NOT NULL CHECK(minor_digits BETWEEN 0 AND 6),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(user_id,currency)
  )`,
  `CREATE TABLE IF NOT EXISTS csa_movements (
    transaction_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES csa_players(player_id),
    type TEXT NOT NULL CHECK(type IN ('debit','credit')), amount_minor BIGINT NOT NULL CHECK(amount_minor>=0),
    round_id TEXT NOT NULL, game_id TEXT NOT NULL, rollback BOOLEAN NOT NULL DEFAULT false,
    result TEXT NOT NULL CHECK(result IN ('OK','INSUFFICIENT_FUNDS')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  'CREATE INDEX IF NOT EXISTS csa_movements_player_idx ON csa_movements(player_id,created_at)'
];
async function migrate(pool) { for (const sql of SCHEMA) await pool.query(sql); }
async function withTx(pool, work) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '4s'");
    const out=await work(client);
    await client.query('COMMIT');
    return out;
  } catch(e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally { client.release(); }
}
const getOne=async(client,sql,params)=> (await client.query(sql,params)).rows[0];
// No conversion: CSA currency equals VoltOn wallet currency. Never use bonus/vault or client-provided user id.
async function applyMovement(pool,m) {
  if (!validateMovement(m)) return {reply:{status:'ERROR'}};
  return withTx(pool,async client=>{
    // Lock account mapping (one mapping per wallet), then the real wallet row.
    const p=await getOne(client,`SELECT p.*,u.is_banned,u.is_flagged
      FROM csa_players p JOIN users u ON u.id=p.user_id
      WHERE p.player_id=$1 AND p.currency=$2 FOR UPDATE OF p`,[m.player_id,m.currency]);
    if (!p) return {reply:{status:'ERROR'}};
    const digits=Number(p.minor_digits),factor=10**digits;
    if (!Number.isSafeInteger(factor)||digits<0||digits>6) throw fail('CSA_INVALID_PRECISION');
    const w=await getOne(client,`SELECT id, balance,
      floor(balance::numeric * $3::numeric)::text AS minor
      FROM user_wallets WHERE user_id=$1 AND currency=$2 FOR UPDATE`,[p.user_id,p.currency,factor]);
    if (!w || !Number.isFinite(Number(w.balance)) || Number(w.balance)<0 || Number(w.balance)>MAX_BALANCE) throw fail('CSA_UNSAFE_BALANCE');
    const balance=minorBalance(w.minor);
    if (m.type==='balance') return {reply:{status:'OK',balance:p.is_banned||p.is_flagged?0:balance}};
    // Same transaction ID cannot be applied twice, even across accounts.
    const fingerprint=movementFingerprint(m);
    const result=(m.type==='debit' && (balance<m.amount || ((p.is_banned||p.is_flagged)&&!m.rollback)))?'INSUFFICIENT_FUNDS':'OK';
    const inserted=await client.query(`INSERT INTO csa_movements
      (transaction_id,fingerprint,player_id,type,amount_minor,round_id,game_id,rollback,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(transaction_id) DO NOTHING RETURNING transaction_id`,
      [m.transaction_id,fingerprint,m.player_id,m.type,m.amount,m.round_id,m.game_id,Boolean(m.rollback),result]);
    if (!inserted.rowCount) {
      const old=await getOne(client,'SELECT fingerprint,result FROM csa_movements WHERE transaction_id=$1',[m.transaction_id]);
      if (!old||old.fingerprint!==fingerprint) return {reply:{status:'ERROR'}};
      return {reply:{status:old.result,balance}};
    }
    if (result!=='OK') return {reply:{status:result,balance}};
    // Preserve sub-minor-unit dust; numeric math before casting to existing double-precision wallet.
    const delta=m.type==='debit'?-m.amount:m.amount;
    const updated=await getOne(client,`UPDATE user_wallets
      SET balance=(balance::numeric + $1::numeric/$2::numeric)::double precision
      WHERE id=$3 AND balance::numeric+$1::numeric/$2::numeric BETWEEN 0 AND $4::numeric
      RETURNING floor(balance::numeric*$2::numeric)::text AS minor`,[delta,factor,w.id,MAX_BALANCE]);
    if (!updated) throw fail('CSA_BALANCE_UPDATE_FAILED');
    const next=minorBalance(updated.minor);
    // Floating point conversion should not lose a whole minor unit or create money.
    if (next!==balance+delta) throw fail('CSA_PRECISION_MISMATCH');
    await client.query(`INSERT INTO transactions(user_id,type,currency,amount,status,reference_id,details)
      VALUES($1,$2,$3,$4::numeric/$5::numeric,'completed',$6,$7)`,
      [p.user_id,m.type==='debit'?'casino_csa_debit':'casino_csa_credit',p.currency,delta,factor,'csa:'+m.transaction_id,
       'CSA '+(m.rollback?'rollback ': '')+(m.type==='debit'?'debit':'credit')+' — '+m.game_id+' / '+m.round_id]);
    return {reply:{status:'OK',balance:next},userId:p.user_id,currency:p.currency,changed:m.amount!==0};
  });
}
function mount(app, {authUser,optionalAuthUser,getDb,emitUserEvent}) {
  const counters=new Map();
  const throttle=(kind,max)=>(req,res,next)=>{
    const now=Date.now(),key=kind+':'+(req.user?.id||req.ip||'unknown');
    if(counters.size>5000)for(const [k,v] of counters)if(v.until<=now)counters.delete(k);
    if(counters.size>10000&&!counters.has(key))return res.status(429).json({error:'CSA_RATE_LIMIT'});
    let value=counters.get(key);
    if(!value||value.until<=now){value={until:now+60000,n:0};counters.set(key,value)}
    if(++value.n>max)return res.status(429).json({error:'CSA_RATE_LIMIT'});
    next();
  };
  let cached=null, expires=0, inflight=null, schemaReady=false;
  async function games(c) {
    if (cached && Date.now()<expires) return cached;
    if (inflight) return inflight;
    inflight=(async()=>{
      const obj=await call(c,'GET','/v1/games');
      if (!Array.isArray(obj.games)) throw fail('CSA_CATALOG_INVALID',502);
      const list=obj.games.map(cleanGame).filter(Boolean);
      cached=list;expires=Date.now()+15*60*1000;return list;
    })();
    try{return await inflight}finally{inflight=null}
  }
  function report(res,e) {
    const code=/^[A-Z_]+$/.test(e.message||'')&&e.status?e.message:'CSA_UNAVAILABLE';
    res.status(e.status||502).json({error:code});
  }
  // Mounted after JSON middleware; rawBody is captured ONLY for this signed endpoint.
  app.post('/api/csa/wallet',async(req,res)=>{
    const c=cfg();
    try {
      if(!schemaReady) {
        console.warn('CSA_WEBHOOK_SCHEMA_NOT_READY');
        return res.status(200).json({status:'ERROR'});
      }
      if(!c.key || !c.secret) {
        console.warn('CSA_WEBHOOK_KEYS_MISSING');
        return res.status(200).json({status:'ERROR'});
      }
      if(!Buffer.isBuffer(req.csaRawBody)){
        console.warn('CSA_WEBHOOK_RAW_BODY_MISSING');
        return res.status(200).json({status:'ERROR'});
      }
      if(!verifyWebhook(c,req.headers,req.csaRawBody)){
        console.warn('CSA_WEBHOOK_SIGNATURE_REJECTED');
        return res.status(200).json({status:'ERROR'});
      }
      const m=JSON.parse(req.csaRawBody.toString('utf8'));
      if(!validateMovement(m)){
        console.warn('CSA_WEBHOOK_INVALID_PAYLOAD');
        return res.status(200).json({status:'ERROR'});
      }
      const testReply=portalTestBalance(c,m);
      if(testReply){
        console.info('CSA_WEBHOOK_SYNTHETIC_BALANCE_OK');
        return res.status(200).json(testReply);
      }
      const out=await applyMovement(getDb().pool,m);
      if(out.reply.status==='ERROR'){
        if(c.enabled&&!c.real&&m.type==='balance'&&!m.player_id.startsWith('volt-')){
          // Only print a hash of the signed synthetic/unknown identifier. No PII, tokens or raw payload.
          const digest=crypto.createHash('sha256').update(m.player_id).digest('hex');
          console.warn('CSA_WEBHOOK_UNKNOWN_TEST_PLAYER_SHA256='+digest);
        }else console.warn('CSA_WEBHOOK_PLAYER_OR_CURRENCY_REJECTED');
      }
      if(out.changed) emitUserEvent(out.userId,'balance_updated',{currency:out.currency});
      return res.status(200).json(out.reply);
    }catch(e){console.warn('CSA wallet request failed:',e.code||'REJECTED');return res.status(200).json({status:'ERROR'});}
  });
  app.get('/api/csa/status',optionalAuthUser,(req,res)=>{
    const c=cfg();res.json({enabled:ready(c),currency:c.currency,realConfigured:ready(c)&&c.real&&schemaReady&&c.pilot.has(String(req.user?.id))});
  });
  app.get('/api/csa/games',throttle('catalog',90),async(req,res)=>{
    try {
      const c=cfg();if(!ready(c))throw fail('CSA_NOT_CONFIGURED',503);
      const list=await games(c);
      const q=String(req.query.q||'').toLowerCase().slice(0,100),studio=String(req.query.studio||'').slice(0,100);
      const page=Math.max(1,Math.min(10000,parseInt(req.query.page,10)||1));
      const filtered=list.filter(g=>(!studio||g.studio===studio)&&(!q||(g.name+' '+g.studio+' '+g.category).toLowerCase().includes(q)));
      res.json({total:filtered.length,page,perPage:48,studios:[...new Set(list.map(g=>g.studio).filter(Boolean))].sort(),games:filtered.slice((page-1)*48,page*48)});
    }catch(e){report(res,e)}
  });
  app.post('/api/csa/demo',throttle('demo',15),async(req,res)=>{
    try{
      const c=cfg();if(!ready(c))throw fail('CSA_NOT_CONFIGURED',503);
      const g=(await games(c)).find(x=>x.id===req.body?.game_id);
      if(!g||!g.demo)throw fail('CSA_DEMO_UNAVAILABLE');
      const payload={game_id:g.id,lang:['en','fr','ar'].includes(req.body.lang)?req.body.lang:'en',
        device:req.body.device==='mobile'?'mobile':'desktop',return_url:'https://voltonbet.com/provider-games'};
      const obj=await call(c,'POST','/v1/demo',payload);
      if(obj.demo!==true)throw fail('CSA_SESSION_MISMATCH',502);
      res.json({url:safeLaunch(obj.launch_url),demo:true});
    }catch(e){report(res,e)}
  });
  app.post('/api/csa/launch',authUser,throttle('real',6),async(req,res)=>{
    try{
      const c=cfg();
      // Real is opt-in for an explicit staging/pilot list. Credits/rollbacks remain accepted after turning it off.
      if(!ready(c)||!schemaReady||!c.real||!c.pilot.has(String(req.user.id)))throw fail('CSA_REAL_DISABLED',403);
      if(!req.is('application/json')||req.body?.consent!==true)throw fail('CSA_CONSENT_REQUIRED');
      if(!['USD','USDT'].includes(c.currency))throw fail('CSA_CURRENCY_NOT_ENABLED');
      if(req.body.currency!==c.currency)throw fail('CSA_SELECT_WALLET_CURRENCY');
      const g=(await games(c)).find(x=>x.id===req.body.game_id);
      if(!g)throw fail('CSA_GAME_NOT_FOUND');
      const db=getDb();
      const user=await db.get('SELECT id,email,phone,email_verified,phone_verified,is_banned,is_flagged FROM users WHERE id=$1',[req.user.id]);
      if(!user||user.is_banned||user.is_flagged||Number(user.email_verified)!==1||Number(user.phone_verified)!==1||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email||'')||!/^\+[1-9]\d{7,14}$/.test(user.phone||''))throw fail('CSA_VERIFIED_CONTACT_REQUIRED',403);
      const info=await call(c,'GET','/v1/currencies');
      const digits=info.minor_units?.[c.currency];
      if(!Array.isArray(info.currencies)||!info.currencies.includes(c.currency)||!Number.isInteger(digits)||digits<0||digits>6)
        throw fail('CSA_CURRENCY_NOT_ENABLED',403);
      const p=await withTx(db.pool,async client=>{
        const wallet=await getOne(client,`SELECT w.id FROM user_wallets w JOIN crypto_settings c ON c.currency=w.currency
          WHERE w.user_id=$1 AND w.currency=$2 AND c.is_active=1`,[user.id,c.currency]);
        if(!wallet)throw fail('CSA_WALLET_MISSING',403);
        await client.query(`INSERT INTO csa_players(player_id,user_id,currency,minor_digits)
          VALUES($1,$2,$3,$4) ON CONFLICT(user_id,currency) DO NOTHING`,['volt-'+crypto.randomUUID(),user.id,c.currency,digits]);
        const row=await getOne(client,'SELECT * FROM csa_players WHERE user_id=$1 AND currency=$2',[user.id,c.currency]);
        if(!row||Number(row.minor_digits)!==digits)throw fail('CSA_PRECISION_CHANGED',409);
        return row;
      });
      const payload={player_id:p.player_id,game_id:g.id,currency:p.currency,email:user.email,phone:user.phone,
        lang:['fr','ar','en'].includes(req.body.lang)?req.body.lang:'en',device:req.body.device==='mobile'?'mobile':'desktop',
        return_url:'https://voltonbet.com/provider-games'};
      const obj=await call(c,'POST','/v1/sessions',payload);
      if(obj.demo!==false||obj.currency!==p.currency||obj.player_id!==p.player_id)throw fail('CSA_SESSION_MISMATCH',502);
      res.json({url:safeLaunch(obj.launch_url),demo:false,currency:p.currency});
    }catch(e){report(res,e)}
  });
  return {async init(){
    // Additive and isolated. Failure does not stop the legacy platform.
    try {await migrate(getDb().pool);schemaReady=true;}catch(e){console.warn('CSA schema unavailable:',e.code||'MIGRATION_FAILED');}
  }};
}
module.exports={mount,portalTestBalance,verifyWebhook,signedHeaders,validateMovement,movementFingerprint,applyMovement,cleanGame,safeLaunch,call,migrate};
