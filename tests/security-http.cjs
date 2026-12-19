'use strict';
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {test}=require('node:test');
const jwt=require('jsonwebtoken');
const path=require('node:path');
const userSecret='test-only-user-secret-not-for-production-12345';
const adminSecret='test-only-admin-secret-not-for-production-67890';
if(process.env.VOLTON_MOCK_CHILD==='1'){
  process.env.NODE_ENV='test';process.env.PORT='0';
  process.env.JWT_SECRET=userSecret;process.env.ADMIN_JWT_SECRET=adminSecret;
  const mock={
    async run(){return {changes:1,lastID:1}},
    async get(sql,args){
      if(/FROM users WHERE id=/.test(sql))return {id:args[0],is_banned:0};
      if(/FROM games_catalog WHERE slug/.test(sql))return {slug:'test',is_active:1,min_bet:0.1,max_bet:100};
      return undefined;
    },
    async all(sql,args){
      if(sql.includes('platform_settings WHERE key = ANY')){
        assert(!args[0].includes('admin_email'));assert(!args[0].includes('database_url'));
        return [{key:'site_name',value:'VoltOn'}]
      }
      return []
    },
    async transaction(fn){return fn()},
    deferAfterCommit(){return false}
  };
  require.cache[require.resolve('../database')]={exports:{initDB:async()=>mock}};
  require.cache[require.resolve('../services/sportsEngine')]={exports:{syncFreeSportsFeed:async()=>[],settleMatch:async()=>({})}};
  const http=require('node:http'),listen=http.Server.prototype.listen;
  http.Server.prototype.listen=function(...args){this.once('listening',()=>process.send(this.address().port));return listen.apply(this,args)};
  require('../server');
}else{
  test('HTTP security smoke tests (mock DB; no real money or provider calls)',async(t)=>{
    const child=fork(__filename,[],{env:{...process.env,VOLTON_MOCK_CHILD:'1'},stdio:['ignore','ignore','inherit','ipc']});
    t.after(()=>child.kill());
    const port=await Promise.race([once(child,'message').then(([p])=>p),once(child,'exit').then(()=>{throw Error('server exited')}),new Promise((_,r)=>setTimeout(()=>r(Error('startup timeout')),5000).unref())]);
    const base='http://127.0.0.1:'+port;
    const token=jwt.sign({id:1,username:'tester'},userSecret,{expiresIn:'1h'});
    const post=(url,body,headers={})=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    const auth={Authorization:'Bearer '+token};
    assert.equal((await fetch(base+'/.env')).status,404);
    assert.equal((await fetch(base+'/server.js')).status,404);
    assert.equal((await fetch(base+'/.git/config')).status,404);
    assert.equal((await fetch(base+'/api/admin/users')).status,401);
    assert.equal((await fetch(base+'/api/admin/users',{headers:auth})).status,401);
    assert.equal((await post('/api/auth/login',{}, {Origin:'https://untrusted.invalid'})).status,403);
    const bootstrap=await fetch(base+'/api/public/bootstrap');
    assert.equal(bootstrap.status,200);assert.equal(bootstrap.headers.get('x-content-type-options'),'nosniff');
    assert.deepEqual((await bootstrap.json()).settings,{site_name:'VoltOn'});
    assert.deepEqual(await (await fetch(base+'/api/support/guest/123456')).json(),{messages:[]});
    const slot=await post('/api/games/play/slot',{game_slug:'test',bet_amount:-10},auth);
    assert.equal(slot.status,400);assert.equal((await slot.json()).error,'INVALID_BET');
    const mines=await post('/api/games/play/mines',{bet_amount:1,mines_count:3,revealed_tiles:[5,5]},auth);
    assert.equal(mines.status,400);
    assert.equal((await post('/api/sports/sync',{})).status,401);
  });
}
