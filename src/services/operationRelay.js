'use strict';
// Une donnée mal formée ne confère jamais de droit supplémentaire.
function readRelay(value) {
 try {
  const shifts=typeof value==='string'?JSON.parse(value):value;
  if(!Array.isArray(shifts)||shifts.length!==2)return [];
  if(shifts.some(s=>!s||typeof s.operatorId!=='string'||!s.operatorId||!/^\d{2}:\d{2}$/.test(s.start)||!/^\d{2}:\d{2}$/.test(s.end)))return [];
  if(shifts[0].operatorId===shifts[1].operatorId)return [];
  return shifts;
 } catch {return [];}
}
function mayOperate(op,user) {
 return !!user&&(['directeur','chef'].includes(user.role)||op.operateurId===user.id||readRelay(op.relaisJson).some(s=>s.operatorId===user.id));
}
module.exports={readRelay,mayOperate};
