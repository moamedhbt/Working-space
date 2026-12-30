'use strict';
const crypto=require('crypto');const {queryAll,queryOne,runSql,transaction}=require('../db/pgcore');const {logAudit,logPieceEvent}=require('../db/database');const {makeRemainingPlan}=require('./remainingPlanDraft');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
async function readState(id,lock=false){
 let ops=await queryAll(`SELECT * FROM operations WHERE pieceid=? ORDER BY id${lock?' FOR UPDATE':''}`,[id]);
 const piece=await queryOne(`SELECT * FROM pieces WHERE id=?${lock?' FOR UPDATE':''}`,[id]);
 if(!piece)throw fail('OF introuvable.',404);
 // Relecture après verrouillage du parent : une insertion concurrente peut avoir terminé entre les deux premières lectures.
 if(lock)ops=await queryAll('SELECT * FROM operations WHERE pieceid=? ORDER BY id FOR UPDATE',[id]);
 const suivi=await queryOne(`SELECT * FROM of_suivi_declare WHERE pieceid=?${lock?' FOR UPDATE':''}`,[id]);
 const machines=await queryAll('SELECT id,nom,type,actif,enpanne FROM machines ORDER BY id');
 const users=await queryAll("SELECT id,nom,role,actif FROM users ORDER BY id");
 const snapshot=crypto.createHash('sha256').update(JSON.stringify({piece,ops,suivi,machines,users})).digest('hex');
 return {piece,ops,suivi,machines,users,snapshot};
}
function checked(state,input){
 if(state.ops.length)throw fail('Cette organisation est disponible uniquement pour un OF sans étape existante ; aucune gamme ne sera remplacée.',409);
 const declared=state.suivi?{usinees:state.suivi.quantiteusinee,operationLieeId:state.suivi.operationLieeId}:null;
 return makeRemainingPlan({piece:state.piece,declared,machines:state.machines,users:state.users,stages:input.stages,linkStageIndex:input.linkStageIndex??null});
}
async function preview(user,id,input){
 if(!input||typeof input!=='object')throw fail('Données manquantes.');
 const state=await readState(id);const plan=checked(state,input);const key=crypto.randomUUID(),now=Date.now();
 await runSql('DELETE FROM remaining_plan_previews WHERE expiresatms<?',[now-86400000]);
 await runSql('INSERT INTO remaining_plan_previews(id,userid,pieceid,payload,snapshot,createdatms,expiresatms) VALUES(?,?,?,?,?,?,?)',[key,user.id,id,JSON.stringify(input),state.snapshot,now,now+30*60000]);
 return {id:key,plan,expiresAt:now+30*60000};
}
async function confirm(user,key){
 if(typeof key!=='string'||!/^[-a-f0-9]{36}$/.test(key))throw fail('Confirmation invalide.');
 return transaction(async()=>{
  const draft=await queryOne('SELECT * FROM remaining_plan_previews WHERE id=? FOR UPDATE',[key]);
  if(!draft||draft.userId!==user.id)throw fail('Aperçu introuvable.',404);
  if(draft.confirmedatms)return JSON.parse(draft.resultjson);
  if(Number(draft.expiresatms)<=Date.now())throw fail('Aperçu expiré.',409);
  const state=await readState(draft.pieceId,true);
  if(state.snapshot!==draft.snapshot)throw fail('Les données ont changé ; préparez un nouvel aperçu.',409);
  const input=JSON.parse(draft.payload),plan=checked(state,input),ids=[];
  for(let i=0;i<plan.stages.length;i++){
   const x=plan.stages[i],id='op_'+crypto.randomUUID();ids.push(id);
   const meta=JSON.stringify({mode:x.mode,baseCompleted:x.completed,...(x.mode==='unit'?{unitMinutes:x.unitMinutes,setupRemainingMinutes:x.setupRemainingMinutes}:{})});
   await runSql(`INSERT INTO operations(id,pieceid,ordre,libelle,machineid,operateurid,machinetyperequis,tempsreglagemin,tempsunitairemin,tempsprevumin,tempsreelmin,statut,quantitebonne,quantiteattendue,remainingestimatejson,materialrequirementjson) VALUES(?,?,?,?,?,?,?,0,0,?,0,?,?,?,?,?)`,[id,draft.pieceId,(i+1)*10,x.libelle,x.machineId,x.operatorId,x.machineTypeRequis,x.minutes,x.mode==='done'?'Terminée':'En attente',x.completed,x.total,meta,x.materialRequirement?JSON.stringify(x.materialRequirement):'']);
  }
  if(plan.linkStageIndex!==null){const idx=plan.linkStageIndex;await runSql('UPDATE of_suivi_declare SET operationlieeid=?,quantiteliee=? WHERE pieceid=?',[ids[idx],plan.stages[idx].completed,draft.pieceId]);}
  await runSql('UPDATE pieces SET planningvalide=0,chefvalide=0 WHERE id=?',[draft.pieceId]);
  await logPieceEvent(draft.pieceId,user,'organisation','Étapes du travail restant préparées',`${ids.length} étapes ; aucun démarrage ni publication.`);
  await logAudit(user,'ORGANISATION OF',`${draft.pieceId} · ${ids.length} étapes confirmées ; planning à vérifier`);
  const result={ok:true,pieceId:draft.pieceId,operationIds:ids};
  await runSql('UPDATE remaining_plan_previews SET confirmedatms=?,resultjson=? WHERE id=?',[Date.now(),JSON.stringify(result),key]);
  return result;
 });
}

async function estimateState(operationId,lock=false){
 const found=await queryOne('SELECT pieceid FROM operations WHERE id=?',[operationId]);
 if(!found)throw fail('Étape introuvable.',404);
 const state=await readState(found.pieceId,lock),op=state.ops.find(x=>x.id===operationId);
 if(!op||!op.remainingEstimateJson||!['En attente','En pause'].includes(op.statut)||state.piece.archived||state.piece.trashedatms||['Clôturé','Refusé'].includes(state.piece.statut))throw fail('Cette étape doit être en attente ou en pause.',409);
 return {state,op};
}
function estimateInput(state,op,input){
 const total=Number(op.quantiteAttendue)>0?Number(op.quantiteAttendue):Number(state.piece.quantitePrevue);
 const previous=Number(op.quantiteBonne),completed=Object.hasOwn(input||{},'completed')?input.completed:previous,baseElapsed=Number(op.tempsReelMin)||0;
 let estimate;try{estimate=require('./remainingWorkEstimate').estimateRemainingWork({total,completed,mode:input?.mode,remainingMinutes:input?.remainingMinutes,unitMinutes:input?.unitMinutes,setupRemainingMinutes:input?.setupRemainingMinutes})}catch(e){throw fail(e.message)}
 if(estimate.mode==='done')throw fail('Terminez cette étape via le suivi atelier.');
 const quantityChanged=completed!==previous;
 const ordered=[...state.ops].sort((a,b)=>Number(a.ordre)-Number(b.ordre)||Number(a.rowid)-Number(b.rowid));
 const index=ordered.findIndex(x=>x.id===op.id),before=ordered[index-1],after=ordered[index+1];
 if(quantityChanged&&before&&completed>Number(before.quantiteBonne))throw fail('La quantité dépasse les pièces enregistrées sur l’étape précédente. Vérifiez les deux étapes.',409);
 if(quantityChanged&&after&&completed<Number(after.quantiteBonne))throw fail('L’étape suivante contient déjà davantage de pièces. Vérifiez les deux étapes.',409);
 const linked=state.suivi?.operationLieeId===op.id;
 if(quantityChanged&&linked&&(state.suivi.quantiteusinee==null||state.suivi.quantiteLiee==null||Number(state.suivi.quantiteusinee)!==Number(state.suivi.quantiteLiee)))throw fail('La fiche et sa liaison ont divergé : vérifiez le suivi avant correction.',409);
 const declarationChange=quantityChanged&&linked?{before:Number(state.suivi.quantiteusinee),after:completed}:null;
 const meta={mode:estimate.mode,baseCompleted:completed,baseElapsed,...(estimate.mode==='unit'?{unitMinutes:input.unitMinutes,setupRemainingMinutes:input.setupRemainingMinutes}:{})};
 return {estimate,meta,previous,quantityChanged,declarationChange,isLast:index===ordered.length-1};
}
function estimateHash(state,op,input){return crypto.createHash('sha256').update(JSON.stringify({state:state.snapshot,operation:op.id,input})).digest('hex')}
async function previewEstimate(id,input){const {state,op}=await estimateState(id);const value=estimateInput(state,op,input);return {snapshot:estimateHash(state,op,input),...value.estimate,libelle:op.libelle,previousCompleted:value.previous,quantityChanged:value.quantityChanged,declarationChange:value.declarationChange};}
async function confirmEstimate(user,id,input,snapshot){
 if(typeof snapshot!=='string'||!/^[a-f0-9]{64}$/.test(snapshot))throw fail('Confirmation invalide.');
 return transaction(async()=>{const {state,op}=await estimateState(id,true);if(estimateHash(state,op,input)!==snapshot)throw fail('Les données ont changé : demandez un nouvel aperçu.',409);const {estimate,meta,previous,quantityChanged,declarationChange,isLast}=estimateInput(state,op,input);
 await runSql('UPDATE operations SET quantitebonne=?,tempsprevumin=?,remainingestimatejson=? WHERE id=?',[estimate.completed,estimate.minutes,JSON.stringify(meta),id]);
 if(declarationChange){const version=Math.max(Date.now(),Number(state.suivi.updatedAtMs||0)+1);await runSql('UPDATE of_suivi_declare SET quantiteusinee=?,quantiteliee=?,updatedatms=?,updatedbyid=? WHERE pieceid=?',[estimate.completed,estimate.completed,version,user.id,op.pieceId]);}
 if(quantityChanged&&isLast)await runSql('UPDATE pieces SET quantiterealisee=? WHERE id=?',[estimate.completed,op.pieceId]);
 await runSql('UPDATE pieces SET planningvalide=0,chefvalide=0 WHERE id=?',[op.pieceId]);
 const change=quantityChanged?` · pièces ${previous} → ${estimate.completed}${declarationChange?' (fiche liée actualisée)':''}`:'';
 await logPieceEvent(op.pieceId,user,'estimation_restante','Avancement et estimation vérifiés',`${op.libelle}${change} · ${estimate.minutes} min restantes ; temps historique conservé.`);
 await logAudit(user,'AVANCEMENT ET ESTIMATION MODIFIÉS',`${op.pieceId} · ${op.libelle}${change} · ${estimate.minutes} min restantes`);
 return {ok:true,minutes:estimate.minutes,completed:estimate.completed,declarationUpdated:!!declarationChange};});
}
module.exports={preview,confirm,previewEstimate,confirmEstimate};
