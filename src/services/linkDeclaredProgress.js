'use strict';
const {queryOne,runSql,transaction}=require('../db/pgcore');
const {syncPieceFromOperations}=require('../db/database');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
// Attribution humaine explicite : jamais d'inférence à partir du texte libre.
async function linkDeclaredProgress(pieceId,operationId,version,quantity) {
 if(typeof pieceId!=='string'||typeof operationId!=='string'||!Number.isSafeInteger(version)||!Number.isSafeInteger(quantity)||quantity<=0)throw fail('Sélection ou quantité invalide.');
 return transaction(async()=>{
  // Même ordre de verrouillage que les corrections de reprise : opérations,
  // puis OF, puis déclaration. Évite les corrections partielles concurrentes.
  const lockedOps=await require('../db/pgcore').queryAll('SELECT * FROM operations WHERE pieceid=? ORDER BY id FOR UPDATE',[pieceId]);
  const piece=await queryOne('SELECT * FROM pieces WHERE id=? FOR UPDATE',[pieceId]);
  if(!piece||piece.archived||['Clôturé','Refusé'].includes(piece.statut))throw fail('Commande indisponible.',404);
  const suivi=await queryOne('SELECT * FROM of_suivi_declare WHERE pieceid=? FOR UPDATE',[pieceId]);
  if(!suivi||Number(suivi.updatedAtMs)!==version||Number(suivi.quantiteusinee)!==quantity)throw fail('La déclaration a changé. Actualisez avant de confirmer.',409);
  if(suivi.operationLieeId && suivi.operationLieeId!==operationId)
    throw fail('Cette déclaration est déjà liée à une étape : vérifiez son historique.',409);
  if(suivi.operationLieeId && Number(suivi.quantiteLiee)===quantity)return {already:true};
  const op=lockedOps.find(x=>x.id===operationId);
  if(!op||op.estSousTraitance||!['En attente','En pause','En cours'].includes(op.statut))throw fail('Étape interne indisponible.',409);
  const limit=Number(op.quantiteAttendue)>0?Number(op.quantiteAttendue):Number(piece.quantitePrevue);
  if(quantity>limit)throw fail('La quantité dépasse celle attendue à cette étape.',409);
  if(suivi.operationLieeId) {
    const previous=Number(suivi.quantiteLiee);
    if(!Number.isSafeInteger(previous)||quantity<previous||Number(op.quantiteBonne)!==previous)
      throw fail('L’avancement de cette étape a changé ou diminué : vérifiez-le manuellement.',409);
  } else if(Number(op.quantiteBonne)>0 && Number(op.quantiteBonne)!==quantity)throw fail('La quantité sur cette étape diffère de la déclaration : vérifiez les deux valeurs sans les additionner.',409);
  await runSql('UPDATE operations SET quantitebonne=? WHERE id=?',[quantity,operationId]);
  await runSql('UPDATE of_suivi_declare SET operationlieeid=?,quantiteliee=? WHERE pieceid=?',[operationId,quantity,pieceId]);
  await syncPieceFromOperations(pieceId);
  return {already:false,libelle:op.libelle};
 });
}
module.exports={linkDeclaredProgress};
