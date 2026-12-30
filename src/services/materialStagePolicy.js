'use strict';
// Règle pure : aucune écriture ni commande de machine.
// La présence réelle doit être confirmée explicitement, jamais déduite d'une date.
function materialGate(operation) {
 let requirement=operation?.materialRequirement;
 if(operation?.materialRequirementJson) { try { requirement=JSON.parse(operation.materialRequirementJson); if(!requirement||typeof requirement!=='object'||Array.isArray(requirement))throw new Error('invalid'); } catch {return {ready:false,reason:'Condition matière invalide : vérification nécessaire.'};} }
 if(requirement==null)return {ready:true};
 if(typeof requirement!=='object'||Array.isArray(requirement)||typeof requirement.name!=='string'||!requirement.name.trim())return {ready:false,reason:'Matière de l’étape à vérifier.'};
 if(requirement.confirmedAvailable!==true)return {ready:false,reason:`Matière « ${requirement.name.trim()} » non confirmée disponible.`};
 return {ready:true};
}
// Preserve input ordering and existing running work; a later step never bypasses
// an earlier blocked step. Return observations only, never infer a physical stop.
function classifyMaterialStages(operations) {
 if(!Array.isArray(operations))throw new TypeError('Étapes invalides');
 const ready=[],waiting=[];let blocked=false;
 for(const op of operations) {
  if(op.statut==='Terminée')continue;
  const gate=materialGate(op);
  if(!gate.ready)blocked=true;
  if(blocked)waiting.push({id:op.id,reason:gate.reason||'Étape précédente en attente de matière.',running:op.statut==='En cours'});
  else ready.push(op.id);
 }
 return {ready,waiting};
}
module.exports={materialGate,classifyMaterialStages};
