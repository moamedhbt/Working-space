'use strict';
// Surveillance périodique lorsque le serveur tourne. La livraison push reste
// dépendante du navigateur, du réseau et de l'hébergeur ; aucun accès métier en écriture.
const {queryAll,queryOne,runSql}=require('../db/database');
const {loadDirectionInsights}=require('./directionInsights');
const webpush=require('web-push');
const {getKeys}=require('./pushNotifications');
const INTERVAL=5*60*1000, LEASE=3*60*1000;
async function scan({send=sendPush,now=Date.now()}={}){
 const targets=await queryAll("SELECT s.endpoint,s.p256dh,s.auth,s.userId FROM web_push_subscriptions s JOIN users u ON u.id=s.userId WHERE u.actif=1 AND u.role='directeur' ORDER BY s.endpoint");
 if(!targets.length)return {targets:0,sent:0};
 const alerts=(await loadDirectionInsights()).filter(a=>['critique','haute'].includes(a.priority));
 // Un problème disparu puis revenu doit pouvoir être notifié à nouveau.
 if(alerts.length)await runSql(`DELETE FROM direction_insight_push WHERE alert_id NOT IN (${alerts.map(()=>'?').join(',')})`,alerts.map(a=>a.id));
 else await runSql('DELETE FROM direction_insight_push');
 const decisions=await queryAll('SELECT * FROM direction_insight_decisions');
 const by=new Map(decisions.map(d=>[`${d.owner}\0${d.alert_id}`,d]));let sent=0;
 for(const t of targets){
  const claimed=[];
  for(const a of alerts){
   const d=by.get(`${t.userId}\0${a.id}`);if(d&&d.fingerprint===a.fingerprint&&(d.disposition==='ignored'||(d.disposition==='postponed'&&Number(d.until_ms)>now)))continue;
   const lease=now+LEASE;
   const row=await queryOne(`INSERT INTO direction_insight_push (endpoint,alert_id,fingerprint,status,lease_ms,updated_ms) VALUES (?,?,?,'sending',?,?)
    ON CONFLICT (endpoint,alert_id) DO UPDATE SET fingerprint=excluded.fingerprint,status='sending',lease_ms=excluded.lease_ms,updated_ms=excluded.updated_ms
    WHERE (direction_insight_push.fingerprint<>excluded.fingerprint OR direction_insight_push.status<>'sent') AND direction_insight_push.lease_ms<? RETURNING alert_id`,[t.endpoint,a.id,a.fingerprint,lease,now,now]);
   if(row)claimed.push(a);
  }
  if(!claimed.length)continue;
  let ok=false;try{await send(t);ok=true;sent++}catch(e){if(e.statusCode===404||e.statusCode===410)await runSql('DELETE FROM web_push_subscriptions WHERE endpoint=?',[t.endpoint]);else console.warn('Alerte Direction : envoi temporairement impossible.');}
  for(const a of claimed)await runSql('UPDATE direction_insight_push SET status=?,lease_ms=?,updated_ms=? WHERE endpoint=? AND alert_id=? AND fingerprint=? AND lease_ms=?',[ok?'sent':'failed',ok?0:now+INTERVAL,Date.now(),t.endpoint,a.id,a.fingerprint,now+LEASE]);
 }
 await runSql('DELETE FROM direction_insight_push WHERE endpoint NOT IN (SELECT endpoint FROM web_push_subscriptions)');
 return {targets:targets.length,sent};
}
async function sendPush(t){const keys=await getKeys();return webpush.sendNotification({endpoint:t.endpoint,keys:{p256dh:t.p256dh,auth:t.auth}},JSON.stringify({title:'Léa a remarqué',body:'Un point de l’atelier mérite votre attention. Ouvrez l’application.',url:'/'}),{TTL:300,timeout:10000,vapidDetails:{subject:process.env.PUSH_VAPID_SUBJECT||'https://working-space-1-k2uv.onrender.com',publicKey:keys.publicKey,privateKey:keys.privateKey}})}
function start(){let running=false;const tick=async()=>{if(running)return;running=true;try{await scan()}catch(e){console.warn('Surveillance Direction indisponible :',e.message)}finally{running=false}};setTimeout(tick,15000).unref();const timer=setInterval(tick,INTERVAL);timer.unref();return ()=>clearInterval(timer)}
module.exports={scan,start};
