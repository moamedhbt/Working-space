'use strict';
const crypto=require('crypto');
const {queryOne,runSql,transaction}=require('../db/pgcore');
const {loadOfSuivi,saveOfSuivi}=require('../db/ofSuivi');
const {validateIntakeQuantities}=require('./intakeQuantities');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const clean=(x,limit)=>{if(x==null)return '';if(typeof x!=='string'||x.length>limit)throw fail('Information trop longue ou invalide.');return x.trim()};
async function prepareSuivi(user,data){
 if(!data||typeof data.pieceId!=='string')throw fail('Précisez la commande concernée.');
 const keys=['usinees','finies','livrees','etape','operateurs','delaiEstime'];
 if(!keys.some(k=>data[k]!==undefined&&data[k]!==null&&data[k]!==''))throw fail('Précisez au moins une information à enregistrer.');
 const p=await queryOne('SELECT id,nom,client,quantiteprevue,archived,statut FROM pieces WHERE id=?',[data.pieceId]);
 if(!p||p.archived||['Clôturé','Refusé'].includes(p.statut))throw fail('Commande introuvable ou clôturée.');
 const old=await loadOfSuivi(p.id);
 // Une valeur absente ou nulle ne supprime pas une information déjà enregistrée.
 const num=(v,previous)=>v===null||v===undefined?previous??null:v;
 const str=(v,previous)=>v===null||v===undefined||v===''?previous||'':v;
 const input={usinees:num(data.usinees,old?.quantiteusinee),finies:num(data.finies,old?.quantitefinie),livrees:num(data.livrees,old?.quantitelivree),etape:clean(str(data.etape,old?.etape),500),operateurs:clean(str(data.operateurs,old?.indicationsoperateurs),500),delaiEstime:clean(str(data.delaiEstime,old?.delaiestime),160)};
 const calc=validateIntakeQuantities({total:Number(p.quantitePrevue),...input});if(calc.error)throw fail(calc.error);
 const id=crypto.randomUUID(),created=Date.now(),version=Number(old?.updatedAtMs||0);
 await runSql('DELETE FROM ai_suivi_previews WHERE expiresatms < ?', [created-86400000]);
 await runSql('INSERT INTO ai_suivi_previews (id,userid,pieceid,payload,version,total,createdatms,expiresatms) VALUES (?,?,?,?,?,?,?,?)',[id,user.id,p.id,JSON.stringify(input),version,Number(p.quantitePrevue),created,created+30*60000]);
 return {id,piece:p.nom,client:p.client,total:Number(p.quantitePrevue),...input,resteAFinir:calc.resteAFinir,resteALivrer:calc.resteALivrer,finiesNonLivrees:calc.finiesNonLivrees};
}
async function confirmSuivi(user,id){
 if(typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id))throw fail('Aperçu invalide.');
 return transaction(async()=>{
  const draft=await queryOne('SELECT * FROM ai_suivi_previews WHERE id=? AND userid=? FOR UPDATE',[id,user.id]);
  if(!draft)throw fail('Aperçu introuvable.',404);
  if(draft.confirmedatms)return {ok:true,already:true};
  if(Date.now()>Number(draft.expiresatms))throw fail('Aperçu expiré : demandez une nouvelle proposition.',409);
  let input;try{input=JSON.parse(draft.payload)}catch{throw fail('Aperçu invalide.',409)}
  await saveOfSuivi(draft.pieceId,user.id,input,Number(draft.version),{inTransaction:true,expectedTotal:Number(draft.total)});
  await runSql('UPDATE ai_suivi_previews SET confirmedatms=? WHERE id=?',[Date.now(),id]);
  return {ok:true,already:false,pieceId:draft.pieceId};
 });
}
module.exports={prepareSuivi,confirmSuivi};
