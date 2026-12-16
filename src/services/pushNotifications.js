const webpush=require('web-push');
const {queryOne,queryAll,runSql}=require('../db/database');
// Generic lock-screen text: never include customer, order, AI or financial data.
const EVENTS={
 'PANNE SIGNALÉE':{title:'Panne signalée',body:'Une panne a été signalée dans l’atelier.',roles:['directeur','chef']},
 'PANNE RÉSOLUE':{title:'Panne résolue',body:'Une panne a été indiquée comme résolue.',roles:['directeur','chef']},
 'ARRÊT (PANNE)':{title:'Arrêt signalé',body:'Un arrêt lié à une panne a été déclaré.',roles:['directeur','chef']},
 'OF CRÉÉ':{title:'Nouvel ordre',body:'Un nouvel ordre de fabrication a été créé.',roles:['directeur','chef','be']},
 'OF VALIDÉ DIRECTION':{title:'Ordre validé',body:'Un ordre a été validé par la direction.',roles:['chef','be']},
 'OF REFUSÉ':{title:'Ordre refusé',body:'Un ordre a été refusé par la direction.',roles:['chef','be']},
 'FICHIER BE PUBLIÉ':{title:'Document disponible',body:'Un document de bureau d’études a été publié.',roles:['directeur','chef','be']},
 'PLANNING PUBLIÉ':{title:'Planning publié',body:'Le planning de l’atelier a été actualisé.',roles:['directeur','chef','operateur','be']},
 'CONSIGNE ATELIER':{title:'Consigne atelier',body:'Une consigne a été mise à jour. Consultez l’application.',roles:['directeur','chef','operateur']}
};
function isSupportedAction(a){return Object.hasOwn(EVENTS,a)}
async function getKeys(){let keys=await queryOne('SELECT publicKey,privateKey FROM web_push_keys WHERE id=1');if(!keys){const generated=webpush.generateVAPIDKeys();await runSql('INSERT INTO web_push_keys(id,publickey,privatekey) VALUES (1,?,?) ON CONFLICT (id) DO NOTHING',[generated.publicKey,generated.privateKey]);keys=await queryOne('SELECT publicKey,privateKey FROM web_push_keys WHERE id=1')}return keys}
function validateSubscription(s){
 if(!s||typeof s.endpoint!=='string'||s.endpoint.length>2048||!s.keys||typeof s.keys.p256dh!=='string'||typeof s.keys.auth!=='string')throw Error('Abonnement invalide.');
 let u;try{u=new URL(s.endpoint)}catch{throw Error('Adresse de notification invalide.')}
 const host=u.hostname.toLowerCase();const allowed=host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com');
 if(u.protocol!=='https:'||u.username||u.password||u.port||!allowed)throw Error('Service de notification non autorisé.');
 if(!/^[A-Za-z0-9_-]{87}$/.test(s.keys.p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(s.keys.auth))throw Error('Clés de notification invalides.');
 return {endpoint:s.endpoint,p256dh:s.keys.p256dh,auth:s.keys.auth};
}
async function dispatch(action,actorId,details){const event=EVENTS[action];if(!event)return;const roles=action==='CONSIGNE ATELIER'?event.roles.filter(r=>r!=='operateur'):event.roles;const marks=roles.map(()=>'?').join(',');let targets=await queryAll(`SELECT s.endpoint,s.p256dh,s.auth FROM web_push_subscriptions s JOIN users u ON u.id=s.userId WHERE u.actif=1 AND u.role IN (${marks}) AND u.id<>?`,[...roles,actorId||'']);
 if(action==='CONSIGNE ATELIER'&&typeof details==='string'){const pieceId=details.split(' · ')[0];targets=targets.concat(await queryAll(`SELECT DISTINCT s.endpoint,s.p256dh,s.auth FROM web_push_subscriptions s JOIN users u ON u.id=s.userId JOIN operations o ON o.operateurId=u.id WHERE u.actif=1 AND u.role='operateur' AND o.pieceId=? AND u.id<>?`,[pieceId,actorId||'']))}targets=[...new Map(targets.map(t=>[t.endpoint,t])).values()];if(!targets.length)return;const keys=await getKeys();const payload=JSON.stringify({title:event.title,body:event.body,url:'/'});const opts={TTL:300,vapidDetails:{subject:process.env.PUSH_VAPID_SUBJECT||'https://working-space-1-k2uv.onrender.com',publicKey:keys.publicKey,privateKey:keys.privateKey}};
 await Promise.allSettled(targets.map(async t=>{try{await webpush.sendNotification({endpoint:t.endpoint,keys:{p256dh:t.p256dh,auth:t.auth}},payload,opts)}catch(e){if(e.statusCode===404||e.statusCode===410)await runSql('DELETE FROM web_push_subscriptions WHERE endpoint=?',[t.endpoint]);else console.warn('Notification push : échec temporaire.')}}));
}
async function testUser(userId,endpoint){const target=await queryOne('SELECT endpoint,p256dh,auth FROM web_push_subscriptions WHERE userId=? AND endpoint=?',[userId,endpoint]);if(!target)throw Error('Cet appareil n’est pas abonné pour ce compte.');const keys=await getKeys();try{await webpush.sendNotification({endpoint:target.endpoint,keys:{p256dh:target.p256dh,auth:target.auth}},JSON.stringify({title:'Test Atelier',body:'Les notifications de cet appareil sont activées.',url:'/'}),{TTL:60,vapidDetails:{subject:process.env.PUSH_VAPID_SUBJECT||'https://working-space-1-k2uv.onrender.com',publicKey:keys.publicKey,privateKey:keys.privateKey}})}catch(e){if(e.statusCode===404||e.statusCode===410)await runSql('DELETE FROM web_push_subscriptions WHERE endpoint=?',[target.endpoint]);throw Error('Envoi de test impossible. Vérifiez les notifications du navigateur et réessayez.')}}
module.exports={getKeys,validateSubscription,dispatch,testUser,isSupportedAction,EVENTS};
