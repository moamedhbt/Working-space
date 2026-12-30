'use strict';
// Empreinte de validité des créneaux publiée, partagée par planning et démarrage.
module.exports=function segmentFingerprint(op) {
 const fields=[op.machineId,op.datePlanifiee,op.debutStr,op.finStr,op.tempsPrevuMin];
 if(op.relaisJson)fields.push(op.relaisJson);
 if(op.remainingEstimateJson)fields.push(op.remainingEstimateJson);
 return JSON.stringify(fields);
};
