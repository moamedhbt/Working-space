'use strict';
// Suivi déclaré séparé du planning : ne modifie pas les affectations ni la production.
const {queryOne,transaction}=require('./pgcore');
const {validateIntakeQuantities}=require('../services/intakeQuantities');
const invalid=(message,status=400)=>Object.assign(new Error(message),{status});
const text=(v,max)=>{if(v==null)return '';if(typeof v!=='string'||v.length>max)throw invalid('Texte invalide.');return v.trim()};
async function loadOfSuivi(pieceId){
  return queryOne('SELECT * FROM of_suivi_declare WHERE pieceid=?',[pieceId]);
}
// Replacement complet, avec contrôle de concurrence sous verrou. Réservé aux futurs
// appels autorisés par les routes après aperçu et confirmation humaine.
async function saveOfSuivi(pieceId, userId, input, expectedVersion, options = {}){
  if(typeof pieceId!=='string'||!pieceId||typeof userId!=='string'||!userId||!input||typeof input!=='object')throw invalid('Données manquantes.');
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)throw invalid('Version invalide.');
  for(const field of ['usinees','finies','livrees']) if(!Object.hasOwn(input,field))throw invalid('Chaque quantité doit être donnée ou marquée inconnue.');
  const etape=text(input.etape,500), operateurs=text(input.operateurs,500), delai=text(input.delaiEstime,160);
  const run = async()=>{
    const piece=await queryOne('SELECT id,quantiteprevue,archived,statut FROM pieces WHERE id=? FOR UPDATE',[pieceId]);
    if(!piece||piece.archived||['Clôturé','Refusé'].includes(piece.statut))throw invalid('Commande indisponible.',404);
    if(options.expectedTotal!==undefined && Number(piece.quantitePrevue)!==options.expectedTotal)throw invalid('La quantité totale a changé : vérifiez un nouvel aperçu.',409);
    const old=await loadOfSuivi(pieceId);
    const version=Number(old?.updatedAtMs||0);
    if(version!==expectedVersion)throw invalid('La commande a changé : vérifiez un nouvel aperçu.',409);
    const check=validateIntakeQuantities({total:Number(piece.quantitePrevue),usinees:input.usinees,finies:input.finies,livrees:input.livrees});
    if(check.error)throw invalid(check.error);
    const next=Math.max(Date.now(),version+1);
    const q=check.values;
    await queryOne(`INSERT INTO of_suivi_declare (pieceid,quantiteusinee,quantitefinie,quantitelivree,etape,indicationsoperateurs,delaiestime,updatedatms,updatedbyid)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (pieceid) DO UPDATE SET quantiteusinee=EXCLUDED.quantiteusinee,quantitefinie=EXCLUDED.quantitefinie,quantitelivree=EXCLUDED.quantitelivree,etape=EXCLUDED.etape,indicationsoperateurs=EXCLUDED.indicationsoperateurs,delaiestime=EXCLUDED.delaiestime,updatedatms=EXCLUDED.updatedatms,updatedbyid=EXCLUDED.updatedbyid RETURNING pieceid`,
      [pieceId,q.usinees,q.finies,q.livrees,etape,operateurs,delai,next,userId]);
    return {version:next,...check};
  };
  return options.inTransaction ? run() : transaction(run);
}
module.exports={loadOfSuivi,saveOfSuivi};
