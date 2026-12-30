'use strict';
// Pure validation for an uncommitted proposal. This module performs no writes,
// does not choose a machine, link progress, start work, or publish planning.
const {estimateRemainingWork}=require('./remainingWorkEstimate');
const fail=(s)=>{throw Object.assign(new Error(s),{status:400})};
function makeRemainingPlan({piece,declared,machines,users,stages,linkStageIndex=null}) {
 if(!piece || !Number.isSafeInteger(Number(piece.quantitePrevue)) || Number(piece.quantitePrevue)<=0)fail('Quantité totale indisponible.');
 if(piece.archived || piece.trashedatms || piece.trashedAtMs || ['Clôturé','Refusé'].includes(piece.statut)) fail('OF indisponible.');
 if(!Array.isArray(stages)||stages.length<1||stages.length>30)fail('Indiquez entre une et trente étapes.');
 const total=Number(piece.quantitePrevue);
 const rows=stages.map((s,i)=>{
  if(!s||typeof s.libelle!=='string'||!s.libelle.trim()||s.libelle.trim().length>150)fail(`Étape ${i+1} : nom invalide.`);
  let result;try{result=estimateRemainingWork({total,completed:s.completed,mode:s.mode,remainingMinutes:s.remainingMinutes,unitMinutes:s.unitMinutes,setupRemainingMinutes:s.setupRemainingMinutes});}catch(e){fail(`Étape ${i+1} : ${e.message}`)}
  const automatic=s.machineMode==='automatic';
  const machine=s.machineId ? machines.find(x=>x.id===s.machineId && (s.mode==='done'||(x.actif&&!x.enPanne))) : null;
  const candidates=machines.filter(x=>x.actif&&!x.enPanne&&x.type===s.machineType);
  const user=s.operatorId ? users.find(x=>x.id===s.operatorId && x.role==='operateur' && (s.mode==='done'||x.actif)) : null;
  if((s.machineId&&!machine)||(s.operatorId&&!user)||(s.mode!=='done'&&(!user||(!automatic&&!machine)||(automatic&&(!s.machineType||!candidates.length)))))fail(`Étape ${i+1} : choisissez une machine ou un type disponible et un opérateur valide.`);
  if(automatic&&s.machineId)fail(`Étape ${i+1} : choisissez soit le mode automatique, soit une machine imposée.`);
  if(!automatic&&s.machineType && (!machine||machine.type!==s.machineType))fail(`Étape ${i+1} : machine et type incompatibles.`);
  let materialRequirement=null;
  if(s.materialRequirement!=null) {
   const m=s.materialRequirement;
   if(!m||typeof m.name!=='string'||!m.name.trim()||m.name.trim().length>120||typeof m.confirmedAvailable!=='boolean'||s.mode==='done')fail(`Étape ${i+1} : condition matière invalide.`);
   materialRequirement={name:m.name.trim(),confirmedAvailable:m.confirmedAvailable};
  }
  return {materialRequirement,ordre:i+1,libelle:s.libelle.trim(),machineId:machine?.id||null,machine:automatic?`Automatique : ${s.machineType}`:(machine?.nom||null),machineTypeRequis:automatic?s.machineType:'',operatorId:user?.id||null,operateur:user?.nom||null,...result,...(s.mode==='unit'?{unitMinutes:s.unitMinutes,setupRemainingMinutes:s.setupRemainingMinutes}:{})};
 });
 for(let i=1;i<rows.length;i++)if(rows[i].completed>rows[i-1].completed)fail(`Étape ${i+1} : l’avancement dépasse celui de l’étape précédente ; vérifiez l’ordre ou les quantités.`);
 if(linkStageIndex!==null){
  if(!Number.isSafeInteger(linkStageIndex)||linkStageIndex<0||linkStageIndex>=rows.length)fail('Étape de liaison invalide.');
  if(declared?.operationLieeId)fail('La déclaration est déjà liée à une étape.');
  if(!Number.isSafeInteger(Number(declared?.usinees))||declared?.usinees==null||Number(declared.usinees)<=0||Number(declared.usinees)!==rows[linkStageIndex].completed)fail('La quantité déclarée ne correspond pas à cette étape.');
 }
 return {pieceId:piece.id,stages:rows,linkStageIndex,warnings:['La quantité déclarée n’est jamais additionnée à la quantité de l’étape.','Les durées sont des estimations ; aucun démarrage ni publication automatique.']};
}
module.exports={makeRemainingPlan};
