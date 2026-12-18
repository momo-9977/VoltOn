'use strict'
const crypto=require('node:crypto')
const counters=new Map()
function limit(req,res,next){
 const key=crypto.createHash('sha256').update(String(req.body?.identifier||req.body?.username||req.body?.email||req.user?.id||req.ip).trim().toLowerCase()).digest('hex')
 const now=Date.now()
 if(counters.size>10000)for(const [k,x] of counters)if(x.end<now)counters.delete(k)
 const prev=counters.get(key)
 if(!prev||prev.end<now)counters.set(key,{end:now+60000,count:1})
 else if(++prev.count>10)return res.status(429).json({error:'TRY_AGAIN_LATER'})
 next()
}
function redact(key,value){
 return ['password_hash','plain_password','email_verify_code','verify_code_preview','admin_pass_hash'].includes(key)?undefined:value
}
function challenge(email,code,secret,end=Date.now()+600000){
 return end+':'+crypto.createHmac('sha256',secret).update(JSON.stringify([email,code,end])).digest('hex')
}
function matches(email,code,secret,stored){
 const end=Number(String(stored).split(':')[0])
 return /^\d{6}$/.test(code)&&end>Date.now()&&challenge(email,code,secret,end)===stored
}
module.exports={limit,redact,challenge,matches}
