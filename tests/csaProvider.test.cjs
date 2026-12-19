'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const csa=require('../services/csaProvider');
const cfg={key:'test-key',secret:'test-secret',enabled:true};
const m={type:'debit',player_id:'volt-test',currency:'USDT',transaction_id:'tx1',amount:250,round_id:'round1',game_id:'game1',rollback:false};
test('outbound HMAC uses method, full path, exact body and timestamp',()=>{
 const now=1764075600000,body='{"game_id":"game1"}',path='/v1/demo',ts='1764075600';
 const h=csa.signedHeaders(cfg,'POST',path,body,now);
 assert.equal(h['X-Signature'],crypto.createHmac('sha256',cfg.secret).update(ts+'\nPOST\n'+path+'\n'+body).digest('hex'));
 assert.equal(h['X-Key-Id'],cfg.key);
});
test('incoming HMAC rejects modified content, wrong key, stale or future date',()=>{
 const raw=Buffer.from(JSON.stringify(m)),now=1764075600000,ts=String(now/1000);
 const sig=crypto.createHmac('sha256',cfg.secret).update(ts+'.').update(raw).digest('hex');
 const h={'x-csa-key-id':cfg.key,'x-csa-timestamp':ts,'x-csa-signature':sig};
 assert(csa.verifyWebhook(cfg,h,raw,now));
 assert(!csa.verifyWebhook(cfg,h,Buffer.from(raw.toString()+' '),now));
 assert(!csa.verifyWebhook(cfg,{...h,'x-csa-key-id':'wrong'},raw,now));
 assert(!csa.verifyWebhook(cfg,h,raw,now+61000));assert(!csa.verifyWebhook(cfg,h,raw,now-61000));
 assert(!csa.verifyWebhook(cfg,h,raw.toString(),now));
});
test('valid amounts are safe integer minor units, no negative or client player aliases',()=>{
 assert(csa.validateMovement(m));
 for(const amount of [-1,0.2,'250',NaN,Infinity,Number.MAX_SAFE_INTEGER,1000000001])assert(!csa.validateMovement({...m,amount}));
 assert(!csa.validateMovement({...m,player_id:{id:1}}));
 assert(!csa.validateMovement({...m,transaction_id:'bad id'}));
 assert(csa.validateMovement({...m,amount:0}));
 assert(csa.validateMovement({type:'balance',player_id:'volt-test',currency:'USD'}));
 assert.equal(csa.movementFingerprint(m),csa.movementFingerprint({...m,timestamp:999}));
 assert.notEqual(csa.movementFingerprint(m),csa.movementFingerprint({...m,amount:251}));
});
test('game catalogue and launch reject malicious URLs',()=>{
 assert.equal(csa.cleanGame({game_id:'a',name:'Example',demo:true}).id,'a');
 assert.equal(csa.cleanGame({game_id:'x',images:{landscape:'javascript:alert(1)'}}).image,'');
 assert.equal(csa.safeLaunch('https://api.casinosoftwareaggregator.com/play/abc'),'https://api.casinosoftwareaggregator.com/play/abc');
 for(const url of ['http://api.casinosoftwareaggregator.com/play/abc','https://evil.com/play/abc','https://api.casinosoftwareaggregator.com/admin','https://api.casinosoftwareaggregator.com.evil.com/play/abc'])assert.throws(()=>csa.safeLaunch(url));
});
test('provider request is signed and no real network used',async()=>{
 let sent;
 const obj=await csa.call(cfg,'POST','/v1/demo',{game_id:'a'},async(url,options)=>{sent={url,options};return{ok:true,json:async()=>({demo:true})}});
 assert(obj.demo);assert.equal(sent.url,'https://api.casinosoftwareaggregator.com/v1/demo');
 assert.equal(sent.options.redirect,'error');assert.equal(sent.options.body,'{"game_id":"a"}');
 assert(sent.options.headers['X-Signature']);
});
// Stateful SQL mock: checks route decisions and commit/rollback behavior.
// This is not a substitute for the optional PostgreSQL integration test.
function mockPool(){
 const state={balance:1000,movements:new Map(),history:[],banned:false,failHistory:false};
 let snapshot;
 const client={release(){},async query(sql,p=[]){
  sql=sql.trim();
  if(sql==='BEGIN'){snapshot={balance:state.balance,movements:new Map(state.movements),history:[...state.history]};return{rows:[]}}
  if(sql==='ROLLBACK'){Object.assign(state,snapshot);return{rows:[]}}
  if(sql==='COMMIT'||sql.startsWith('SET LOCAL'))return{rows:[]};
  if(sql.includes('FROM csa_players p JOIN users'))return{rows:p[0]==='volt-test'&&p[1]==='USDT'?[{player_id:p[0],user_id:1,currency:'USDT',minor_digits:2,is_banned:state.banned?1:0,is_flagged:0}]:[]};
  if(sql.includes('FROM user_wallets')&&sql.includes('FOR UPDATE'))return{rows:[{id:1,balance:state.balance/100,minor:String(state.balance)}]};
  if(sql.startsWith('INSERT INTO csa_movements')){if(state.movements.has(p[0]))return{rows:[],rowCount:0};state.movements.set(p[0],{fingerprint:p[1],result:p[8]});return{rows:[{transaction_id:p[0]}],rowCount:1}}
  if(sql.startsWith('SELECT fingerprint,result'))return{rows:[state.movements.get(p[0])]};
  if(sql.startsWith('UPDATE user_wallets')){state.balance+=p[0];return{rows:[{minor:String(state.balance)}]}}
  if(sql.startsWith('INSERT INTO transactions')){if(state.failHistory)throw Error('ledger write failed');state.history.push(p);return{rows:[],rowCount:1}}
  throw Error('Unexpected query: '+sql);
 }};
 return {state,connect:async()=>client};
}
test('wallet debit, retry, conflicting transaction, credit, rollback, insufficient funds, unknown account',async()=>{
 const pool=mockPool(),apply=x=>csa.applyMovement(pool,x);
 assert.deepEqual((await apply(m)).reply,{status:'OK',balance:750});
 assert.equal(pool.state.history.length,1);
 assert.deepEqual((await apply(m)).reply,{status:'OK',balance:750});
 assert.equal(pool.state.history.length,1);
 assert.deepEqual((await apply({...m,amount:251})).reply,{status:'ERROR'});
 assert.deepEqual((await apply({...m,type:'credit',transaction_id:'tx2',amount:350})).reply,{status:'OK',balance:1100});
 assert.deepEqual((await apply({...m,type:'credit',transaction_id:'tx3',rollback:true})).reply,{status:'OK',balance:1350});
 assert.deepEqual((await apply({...m,transaction_id:'tx4',amount:1500})).reply,{status:'INSUFFICIENT_FUNDS',balance:1350});
 assert.deepEqual((await apply({...m,player_id:'other'})).reply,{status:'ERROR'});
 assert.deepEqual((await apply({...m,currency:'USD'})).reply,{status:'ERROR'});
 pool.state.banned=true;
 assert.deepEqual((await apply({...m,transaction_id:'tx5'})).reply,{status:'INSUFFICIENT_FUNDS',balance:1350});
 assert.deepEqual((await apply({...m,type:'credit',transaction_id:'tx6'})).reply,{status:'OK',balance:1600});
 assert.equal(pool.state.history.length,4);
});
test('failed history write rolls back both balance and movement record',async()=>{
 const pool=mockPool();pool.state.failHistory=true;
 await assert.rejects(csa.applyMovement(pool,m));
 assert.equal(pool.state.balance,1000);assert.equal(pool.state.movements.size,0);
 pool.state.failHistory=false;
 assert.equal((await csa.applyMovement(pool,m)).reply.balance,750);
});
test('explicit synthetic portal test returns required fixture without real wallet access',()=>{
 const player_id='test-player';
 const request={type:'balance',player_id,currency:'USDT'};
 const hash=crypto.createHash('sha256').update(player_id).digest('hex');
 const env={CSA_TEST_MODE:'true',CSA_TEST_PLAYER_SHA256:hash};
 assert.deepEqual(csa.portalTestBalance({...cfg,real:false},request,env),{status:'OK',balance:12345});
 assert.equal(csa.portalTestBalance({...cfg,real:true},request,env),null);
 assert.equal(csa.portalTestBalance({...cfg,enabled:false},request,env),null);
 assert.equal(csa.portalTestBalance(cfg,request,{...env,CSA_TEST_MODE:'false'}),null);
 assert.equal(csa.portalTestBalance(cfg,{...request,player_id:'different'},env),null);
 assert.equal(csa.portalTestBalance(cfg,{...m,player_id},env),null);
 assert.equal(csa.portalTestBalance(cfg,{...request,player_id:'volt-test'},{CSA_TEST_MODE:'true',CSA_TEST_PLAYER_ID:'volt-test'}),null);
});
