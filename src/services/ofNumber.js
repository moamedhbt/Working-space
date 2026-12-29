'use strict';
const crypto=require('crypto');
const {queryOne,queryAll,runSql,transaction}=require('../db/pgcore');
const {logAudit,logPieceEvent}=require('../db/database');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const clean=x=>typeof x==='string'?x.trim():'';
const valid=x=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x);
async function snapshot(id,lock=false){
 const ops=await queryAll(`SELECT * FROM operations WHERE pieceid=? ORDER BY id${lock?' FOR UPDATE':''}`,[id]);
 const p=await queryOne(`SELECT * FROM pieces WHERE id=?${lock?' FOR UPDATE':''}`,[id]);
 if(!p||p.trashedatms)throw fail('OF introuvable ou dans la corbeille.',404);
 if(ops.some(o=>o.statut==='En cours'))throw fail('Une étape est en cours : mettez-la en pause avant de changer le numéro.',409);
 return {piece:p,operations:ops,hash:crypto.createHash('sha256').update(JSON.stringify({p,ops})).digest('hex')};
}
async function preview(id,newNumber){
 newNumber=clean(newNumber);if(!valid(newNumber))throw fail('Numéro invalide : 1 à 64 lettres, chiffres, tirets ou traits de soulignement.');
 if(id.toLowerCase()===newNumber.toLowerCase())throw fail('Choisissez un numéro différent.');
 const state=await snapshot(id);if(await queryOne('SELECT id FROM pieces WHERE lower(id)=lower(?)',[newNumber])||await queryOne('SELECT number FROM of_reserved_numbers WHERE lower(number)=lower(?)',[newNumber]))throw fail('Ce numéro existe déjà ou a été utilisé : choisissez-en un autre.',409);
 return {oldNumber:id,newNumber,nom:state.piece.nom,operationCount:state.operations.length,snapshot:state.hash,warnings:['Les liens structurés suivent le nouveau numéro. Les anciens fichiers gardent leur adresse et restent accessibles.','Les brouillons ouverts deviennent à recalculer ; le planning publié n’est pas déplacé.','L’ancien numéro reste réservé pour éviter toute confusion.']};
}
async function confirm(user,id,newNumber,hash){
 newNumber=clean(newNumber);if(!valid(newNumber)||id.toLowerCase()===newNumber.toLowerCase()||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw fail('Confirmation invalide.');
 return transaction(async()=>{
  await runSql("SELECT pg_advisory_xact_lock(hashtext('atelier-renum-of'))");
  const state=await snapshot(id,true);if(state.hash!==hash)throw fail('L’OF a changé : demandez un nouvel aperçu.',409);
  if(await queryOne('SELECT id FROM pieces WHERE lower(id)=lower(?)',[newNumber])||await queryOne('SELECT number FROM of_reserved_numbers WHERE lower(number)=lower(?)',[newNumber]))throw fail('Ce numéro existe déjà ou est réservé.',409);
  const m=/^OF-(\d{4})-(\d+)$/i.exec(newNumber);
  if(m){const key=`OF-${m[1]}`,n=Number(m[2]);if(!Number.isSafeInteger(n)||n>2147483647)throw fail('Numéro de séquence trop grand.');await runSql('SELECT pg_advisory_xact_lock(hashtext(?))',[key]);await runSql('INSERT INTO sequences ("key",lastvalue) VALUES (?,?) ON CONFLICT ("key") DO UPDATE SET lastvalue=GREATEST(sequences.lastvalue,excluded.lastvalue)',[key,n]);}
  await runSql('INSERT INTO of_reserved_numbers (number,reason,createdatms) VALUES (?,?,?)',[id,'Ancien numéro',Date.now()]);
  await runSql('UPDATE pieces SET id=? WHERE id=?',[newNumber,id]);
  await runSql('UPDATE ai_new_of_requests SET pieceid=? WHERE pieceid=?',[newNumber,id]);
  await runSql('DELETE FROM be_fiche_previews WHERE pieceid=?',[id]);
  await logAudit(user,'NUMÉRO OF MODIFIÉ',`${id} → ${newNumber}`);
  await logPieceEvent(newNumber,user,'numero_of','Numéro OF modifié',`${id} → ${newNumber}`);
  return {ok:true,id:newNumber};
 });
}
module.exports={preview,confirm};
