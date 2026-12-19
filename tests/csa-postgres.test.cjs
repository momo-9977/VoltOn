'use strict';
// IMPORTANT: use a disposable PostgreSQL database, never live VoltOn.
// Creates and drops a randomly named private schema and touches only its test rows.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {migrate,applyMovement}=require('../services/csaProvider');
const url=process.env.CSA_TEST_DATABASE_URL;
test('PostgreSQL transactional settlement and concurrent retry', {skip:!url},async()=>{
 const {Pool}=require('pg');
 const schema='csa_test_'+crypto.randomBytes(8).toString('hex');
 const admin=new Pool({connectionString:url,max:1});
 let pool;
 try{
  await admin.query('CREATE SCHEMA '+schema);
  pool=new Pool({connectionString:url,options:'-c search_path='+schema,max:5});
  await pool.query(`CREATE TABLE users(id INTEGER PRIMARY KEY,is_banned INTEGER DEFAULT 0,is_flagged INTEGER DEFAULT 0);
  CREATE TABLE user_wallets(id SERIAL PRIMARY KEY,user_id INTEGER,currency TEXT,balance DOUBLE PRECISION,UNIQUE(user_id,currency));
  CREATE TABLE transactions(id SERIAL PRIMARY KEY,user_id INTEGER,type TEXT,currency TEXT,amount DOUBLE PRECISION,status TEXT,reference_id TEXT,details TEXT);
  INSERT INTO users(id) VALUES(1),(2);
  INSERT INTO user_wallets(user_id,currency,balance) VALUES(1,'USDT',10.123),(2,'USDT',50),(1,'BTC',1);`);
  await migrate(pool);await migrate(pool);
  await pool.query("INSERT INTO csa_players(player_id,user_id,currency,minor_digits) VALUES('volt-test1',1,'USDT',2),('volt-test2',2,'USDT',2)");
  const base={type:'debit',player_id:'volt-test1',currency:'USDT',transaction_id:'tx1',amount:250,round_id:'round1',game_id:'game1',rollback:false};
  const apply=m=>applyMovement(pool,m);
  const dup=await Promise.all([apply(base),apply(base)]);
  assert(dup.every(x=>x.reply.status==='OK'&&x.reply.balance===762));
  assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM transactions")).rows[0].n),1);
  const competing=await Promise.all([apply({...base,transaction_id:'tx2',amount:600}),apply({...base,transaction_id:'tx3',amount:600})]);
  assert.equal(competing.filter(x=>x.reply.status==='OK').length,1);
  assert.equal(competing.filter(x=>x.reply.status==='INSUFFICIENT_FUNDS').length,1);
  assert.deepEqual((await apply({...base,type:'credit',transaction_id:'tx4',rollback:true})).reply,{status:'OK',balance:412});
  const before=(await pool.query("SELECT balance FROM user_wallets WHERE user_id=2")).rows[0].balance;
  assert.deepEqual((await apply({...base,player_id:'volt-test2'})).reply,{status:'ERROR'});
  assert.equal((await pool.query("SELECT balance FROM user_wallets WHERE user_id=2")).rows[0].balance,before);
  assert.equal((await pool.query("SELECT balance FROM user_wallets WHERE currency='BTC'")).rows[0].balance,1);
  const dust=Number((await pool.query("SELECT balance FROM user_wallets WHERE user_id=1 AND currency='USDT'")).rows[0].balance);
  assert(Math.abs(dust-4.123)<1e-9);
 }finally{
  if(pool)await pool.end();
  try{await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await admin.end()}
 }
});
