'use strict'
const crypto=require('node:crypto')
const counters=new Map()
const WINDOW=60000
function take(key,max,now){
 const prev=counters.get(key)
 if(!prev||prev.end<=now){
  if(counters.size>=20000)return false
  counters.set(key,{end:now+WINDOW,count:1});return true
 }
 return ++prev.count<=max
}
function limit(req,res,next){
 const now=Date.now()
 if(counters.size>1000)for(const [k,x] of counters)if(x.end<=now)counters.delete(k)
 const route=String(req.route?.path||req.path||'auth')
 const hash=x=>crypto.createHash('sha256').update(String(x)).digest('hex')
 // Authenticated attempts must be keyed to the authenticated account, not supplied body data.
 const identity=req.user?.id??String(req.body?.identifier||req.body?.username||req.body?.email||req.ip||'unknown').trim().toLowerCase()
 const ip=req.ip||req.socket?.remoteAddress||'unknown'
 if(!take(route+':ip:'+hash(ip),40,now)||!take(route+':account:'+hash(identity),10,now))
  return res.status(429).json({error:'TRY_AGAIN_LATER'})
 next()
}
function redact(key,value){
 const k=String(key).toLowerCase()
 if(['password_hash','plain_password','email_verify_code','verify_code_preview','admin_pass_hash','database_url','jwt_secret','admin_jwt_secret','brevo_api_key','mail_webhook_key','sms_webhook_key','private_key','api_secret','csa_secret'].includes(k))return undefined
 return value
}
function challenge(email,code,secret,end=Date.now()+600000){
 return end+':'+crypto.createHmac('sha256',secret).update(JSON.stringify([email,code,end])).digest('hex')
}
function matches(email,code,secret,stored){
 const end=Number(String(stored).split(':')[0])
 if(!/^\d{6}$/.test(code)||!Number.isFinite(end)||end<=Date.now())return false
 const a=Buffer.from(challenge(email,code,secret,end)),b=Buffer.from(String(stored))
 return a.length===b.length&&crypto.timingSafeEqual(a,b)
}
module.exports={limit,redact,challenge,matches}
