'use strict';
// Constats déterministes, à partir des données enregistrées uniquement.
// Ce module ne publie rien, n'appelle pas l'IA et ne déduit pas la présence réelle.
const crypto=require('crypto');
const {parseDate,parseTime}=require('./workshopPlanner');
const {segmentsForOperation}=require('./planningCalendar');
function fingerprint(x){return crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex')}
function absolute(date,time){try{return parseDate(date)+parseTime(time)}catch{return null}}
function ymd(n){return new Date(Math.floor(n/1440)*86400000).toISOString().slice(0,10)}
function segmentFingerprint(op){const f=[op.machineId,op.datePlanifiee,op.debutStr,op.finStr,op.tempsPrevuMin];if(op.relaisJson)f.push(op.relaisJson);return JSON.stringify(f)}
function buildInsights({machines=[],pieces=[],users=[],unavailable=[],saved=[],failures=[],settings,now}){
 const today=ymd(now),active=pieces.filter(p=>!p.archived&&!['Clôturé','Refusé'].includes(p.statut));
 const mm=new Map(machines.map(m=>[m.id,m])),uu=new Map(users.map(u=>[u.id,u])),savedMap=new Map(saved.map(s=>[s.opId,s]));
 const alerts=[],entries=[];
 const emit=(id,type,priority,title,facts,risks,unknowns,extra={})=>{
  const value={id,type,priority,title,facts,risks,unknowns,...extra};
  alerts.push({...value,fingerprint:fingerprint(value)});
 };
 for(const p of active)for(const op of p.operations||[]){
  if(!p.planningValide||op.estSousTraitance||op.statut==='Terminée')continue;
  let slots=[],estimated=false;const row=savedMap.get(op.id);
  if(row&&row.fingerprint===segmentFingerprint(op))try{const v=JSON.parse(row.segmentsJson);if(Array.isArray(v))slots=v}catch{}
  if(!slots.length){slots=segmentsForOperation(op,settings);estimated=true;}
  for(const s of slots){const a=absolute(s.date,s.start),b=absolute(s.date,s.end);if(a===null||b===null||b<=a)continue;entries.push({pieceId:p.id,pieceNom:p.nom,opId:op.id,libelle:op.libelle,machineId:op.machineId,operatorId:s.operateurId||op.operateurId||null,date:s.date,start:s.start,end:s.end,a,b,estimated})}
 }
 for(const m of machines.filter(x=>x.actif&&x.enPanne)){
  const assigned=active.flatMap(p=>(p.operations||[]).filter(o=>!o.estSousTraitance&&o.machineId===m.id&&o.statut!=='Terminée').map(o=>({pieceId:p.id,pieceNom:p.nom,opId:o.id,libelle:o.libelle,statut:o.statut})));
  const planned=entries.filter(e=>e.machineId===m.id&&e.b>now),ofIds=[...new Set(assigned.map(a=>a.pieceId))];
  emit(`machine:${m.id}`,'panne','critique',`${m.nom} : panne enregistrée`,
   [`La machine est marquée en panne.`,`${ofIds.length} OF actif(s) comportent une étape affectée à cette machine.`,`${planned.length} créneau(x) publié(s) ou projeté(s) restent à venir.`],
   [planned.length?'Ces créneaux sont à réexaminer ; un retard est possible.':'Aucun créneau futur connu sur cette machine dans les données examinées.'],
   ['La durée de réparation et la compatibilité réelle des autres machines ne sont pas connues.'],
   {machineId:m.id,pieceIds:ofIds,affected:assigned.slice(0,20),caseVersion:fingerprint(failures.filter(f=>f.machineId===m.id&&f.statut==='Ouverte').map(f=>f.id).sort()),canReplan:planned.length>0||assigned.length>0});
 }
 // Toutes les périodes futures d'une même ressource sont regroupées en une alerte.
 const groups=new Map();
 for(const u of unavailable){const a=absolute(u.startDate,u.startTime),b=absolute(u.endDate,u.endTime);if(a===null||b===null||b<=now||b<=a||!['machine','operator'].includes(u.resourceType))continue;
  const key=`${u.resourceType}:${u.resourceId}`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push({...u,a,b});}
 for(const [key,list] of groups){
  list.sort((a,b)=>a.a-b.a||String(a.id).localeCompare(String(b.id)));const x=list[0],resource=x.resourceType==='machine'?mm.get(x.resourceId):uu.get(x.resourceId);if(!resource)continue;
  const hits=entries.filter(e=>e.b>now&&list.some(v=>(v.resourceType==='machine'?e.machineId===v.resourceId:e.operatorId===v.resourceId)&&e.a<v.b&&v.a<e.b));
  const pieceIds=[...new Set(hits.map(e=>e.pieceId))];
  emit(`absence:${key}`,'indisponibilite',hits.length?'haute':'information',`${resource.nom} : indisponibilité enregistrée`,
   list.slice(0,8).map(v=>`${v.startDate} ${v.startTime} → ${v.endDate} ${v.endTime}${v.reason?' · '+v.reason:''}`),
   [hits.length?`${hits.length} créneau(x) publié(s) ou projeté(s) se chevauchent avec ces périodes.`:'Aucun chevauchement publié connu dans les données examinées.'],
   ['Une indisponibilité enregistrée ne prouve pas la présence ou l’absence réelle.'],
   {pieceIds,machineId:x.resourceType==='machine'?x.resourceId:null,affected:hits.slice(0,20).map(e=>({pieceId:e.pieceId,pieceNom:e.pieceNom,opId:e.opId,libelle:e.libelle,date:e.date,start:e.start,end:e.end})),canReplan:hits.length>0,extraCount:Math.max(0,list.length-8)});
 }
 for(const p of active){
  const reasons=[];
  if(!p.validationDirection)reasons.push('validation Direction');
  if(!p.beValide&&!p.beNonRequis)reasons.push('validation BE');
  if(!p.chefValide)reasons.push('validation chef');
  if(!p.chuteDispo&&!p.achatFait)reasons.push('matière non confirmée');
  const stops=(p.stops||[]).filter(s=>s.statut==='Ouvert');if(stops.length)reasons.push(`${stops.length} arrêt(s) ouvert(s)`);
  if(reasons.length)emit(`blocage:${p.id}`,'blocage','haute',`${p.id} · ${p.nom} : points à vérifier`,[reasons.join(' · ')],['Ces points peuvent empêcher la publication ou la poursuite de la gamme.'],['Les validations indiquent l’état enregistré ; elles ne prouvent pas la disponibilité physique des moyens.'],{pieceIds:[p.id],canReplan:false});
  const deadline=String(p.delai||'');if(/^\d{4}-\d{2}-\d{2}$/.test(deadline)&&absolute(deadline,'00:00')!==null){
   const pe=entries.filter(e=>e.pieceId===p.id),last=pe.map(e=>e.date).sort().at(-1);
   if(deadline<today)emit(`delai:${p.id}`,'delai','haute',`${p.id} · ${p.nom} : date de délai dépassée`,[`Délai enregistré : ${deadline}.`,`L’OF est encore actif dans le système.`],['Un retard de dossier est possible.'],['L’état de livraison réel n’est pas déduit de cette alerte.'],{pieceIds:[p.id],canReplan:!!pe.length});
   else if(last&&last>deadline)emit(`delai:${p.id}`,'delai','haute',`${p.id} · ${p.nom} : fin planifiée après délai`,[`Délai enregistré : ${deadline}.`,`Dernier créneau connu : ${last}${pe.some(e=>e.estimated)?' (projection en partie estimée)':''}.`],['Un retard est possible, sans garantie sur la date réelle.'],['La date réelle de fin et la livraison ne sont pas connues.'],{pieceIds:[p.id],canReplan:true});
  }
  for(const o of (p.operations||[]).filter(o=>o.sousTraitanceEnRetard&&o.statut!=='Terminée'))emit(`sous-traitance:${o.id}`,'sous_traitance','haute',`${p.id} · ${o.libelle} : retour prévu dépassé`,[`Date de retour prévue : ${o.dateRetourPrevue}.`],['Le dossier peut être retardé.'],['La réception réelle doit être confirmée.'],{pieceIds:[p.id],canReplan:false});
 }
 for(const m of machines.filter(x=>x.actif)){
  const current=Number(m.heuresCompteur)||0,last=Number(m.dernierEntretienH)||0,interval=Number(m.intervalleEntretienH)||0;
  if(interval>0&&current-last>=interval)emit(`maintenance:${m.id}`,'maintenance','normale',`${m.nom} : entretien à vérifier`,[`Compteur : ${current} h ; dernier entretien : ${last} h ; intervalle : ${interval} h.`],['L’intervalle enregistré est atteint ou dépassé.'],['Cela ne prouve pas qu’un entretien est nécessaire ni qu’il a été effectué.'],{machineId:m.id,pieceIds:[],canReplan:false});
 }
 // Chevauchements sur créneaux publiés/projetés, regroupés par ressource.
 for(const field of ['machineId','operatorId']){
  const by=new Map();for(const e of entries.filter(v=>v.b>now&&v[field])){const key=`${e[field]}:${e.date}`;if(!by.has(key))by.set(key,[]);by.get(key).push(e)}
  const found=new Map();for(const list of by.values()){
   list.sort((a,b)=>a.a-b.a||a.b-b.b);for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length&&list[j].a<list[i].b;j++){
    const a=list[i],b=list[j];if(a.opId===b.opId)continue;const id=a[field];if(!found.has(id))found.set(id,[]);const pairs=found.get(id);if(pairs.length<30)pairs.push({first:a,second:b});
   }
  }
  for(const [id,pairs] of found){const resource=field==='machineId'?mm.get(id):uu.get(id);if(!resource)continue;const affected=[...new Map(pairs.flatMap(v=>[v.first,v.second]).map(e=>[e.opId,e])).values()];
   emit(`conflit:${field}:${id}`,'conflit','critique',`${resource.nom} : créneaux qui se chevauchent`,pairs.slice(0,6).map(({first:a,second:b})=>`${a.date} : ${a.pieceId} · ${a.libelle} (${a.start}–${a.end}) et ${b.pieceId} · ${b.libelle} (${b.start}–${b.end}).`),['Le planning publié contient des chevauchements à vérifier.'],['Les créneaux ne prouvent pas la présence réelle ; certaines dates anciennes peuvent être projetées.'],{machineId:field==='machineId'?id:null,pieceIds:[...new Set(affected.map(x=>x.pieceId))],canReplan:true});
  }
 }
 const rank={critique:0,haute:1,normale:2,information:3};return alerts.sort((a,b)=>(rank[a.priority]-rank[b.priority])||a.title.localeCompare(b.title,'fr')||a.id.localeCompare(b.id));
}
async function loadDirectionInsights(){
 const {queryAll,getEnrichedPieces,getSettings}=require('../db/database');
 const [machines,pieces,users,unavailable,saved,failures,settings]=await Promise.all([
  queryAll('SELECT * FROM machines ORDER BY id'),getEnrichedPieces(),
  queryAll("SELECT id,nom,role,actif FROM users WHERE role='operateur' ORDER BY id"),
  queryAll('SELECT * FROM planning_unavailability ORDER BY startDate,startTime,id'),
  queryAll('SELECT * FROM planning_published_segments ORDER BY opId'),
  queryAll("SELECT id,machineId,statut FROM pannes WHERE statut='Ouverte' ORDER BY id"),getSettings()
 ]);
 return buildInsights({machines,pieces,users,unavailable,saved,failures,settings,now:require('./workshopPlanner').wallNow()});
}
module.exports={buildInsights,loadDirectionInsights};
