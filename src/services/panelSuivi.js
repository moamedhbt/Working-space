'use strict';
// Déclaration informative : aucun effet sur les opérations, affectations ou créneaux.
const crypto=require('crypto');
const {queryOne,runSql,transaction}=require('../db/pgcore');
const {saveOfSuivi,loadOfSuivi}=require('../db/ofSuivi');
const {validateManualReprise}=require('./manualReprise');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
async function preparePanel(user,pieceId,data){
 if(typeof pieceId!=='string'||!data||typeof data!=='object'||Array.isArray(data))throw fail('Données invalides.');
 const p=await queryOne('SELECT id,nom,client,quantiteprevue,archived,statut FROM pieces WHERE id=?',[pieceId]);
 if(!p||p.archived||['Clôturé','Refusé'].includes(p.statut))throw fail('Commande active introuvable.',404);
 const old=await loadOfSuivi(pieceId),d=data;
 for(const k of ['usinees','finies','livrees','etape','operateurs','dateDebutDeclaree','machine','tempsPasseMin','tempsRestantMin','matiereStatut','beStatut'])if(!Object.hasOwn(d,k))throw fail('Chaque champ doit être renseigné ou indiqué inconnu.');
 const v=validateManualReprise({nom:p.nom,client:'',quantitePrevue:Number(p.quantitePrevue),matiere:'',delai:'',confirmationReprise:true,cleReprise:'manual-11111111-1111-4111-8111-111111111111',repriseDeclaree:d});
 if(v.error)throw fail(v.error);const x=v.values;
 const input={usinees:x.usinees,finies:x.finies,livrees:x.livrees,etape:x.etape,operateurs:x.operateurs,delaiEstime:old?.delaiestime||''};
 const meta={machine:x.machine,tempsPasseMin:x.tempsPasseMin,tempsRestantMin:x.tempsRestantMin,matiereStatut:x.matiereStatut,beStatut:x.beStatut};
 const payload={kind:'panel-suivi-v1',input,dateDebutDeclaree:x.dateDebutDeclaree,meta};
 const id=crypto.randomUUID(),created=Date.now(),version=Number(old?.updatedAtMs||0);
 await runSql('DELETE FROM ai_suivi_previews WHERE expiresatms < ?',[created-86400000]);
 await runSql('INSERT INTO ai_suivi_previews (id,userid,pieceid,payload,version,total,createdatms,expiresatms) VALUES (?,?,?,?,?,?,?,?)',[id,user.id,p.id,JSON.stringify(payload),version,Number(p.quantitePrevue),created,created+30*60000]);
 return {id,pieceId:p.id,piece:p.nom,client:p.client,total:Number(p.quantitePrevue),...input,dateDebutDeclaree:x.dateDebutDeclaree,...meta,linkedQuantity:old?.quantiteLiee==null?null:Number(old.quantiteLiee)};
}
async function confirmPanel(user,id){
 if(typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id))throw fail('Aperçu invalide.');
 return transaction(async()=>{
  const draft=await queryOne('SELECT * FROM ai_suivi_previews WHERE id=? AND userid=? FOR UPDATE',[id,user.id]);if(!draft)throw fail('Aperçu introuvable.',404);
  let payload;try{payload=JSON.parse(draft.payload)}catch{}if(payload?.kind!=='panel-suivi-v1')throw fail('Type d’aperçu invalide.',400);
  if(draft.confirmedatms)return {ok:true,already:true,pieceId:draft.pieceId};
  if(Date.now()>Number(draft.expiresatms))throw fail('Aperçu expiré : préparez-en un nouveau.',409);
  await saveOfSuivi(draft.pieceId,user.id,payload.input,Number(draft.version),{inTransaction:true,expectedTotal:Number(draft.total)});
  await runSql('UPDATE of_suivi_declare SET datedebutdeclaree=?,reprisejson=? WHERE pieceid=?',[payload.dateDebutDeclaree,JSON.stringify(payload.meta),draft.pieceId]);
  await runSql('UPDATE ai_suivi_previews SET confirmedatms=? WHERE id=?',[Date.now(),id]);
  return {ok:true,already:false,pieceId:draft.pieceId};
 });
}
module.exports={preparePanel,confirmPanel};
