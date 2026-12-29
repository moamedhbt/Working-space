'use strict';
const assert=require('assert');const {estimateRemainingWork:e}=require('../src/services/remainingWorkEstimate');
assert.deepEqual(e({total:300,completed:250,mode:'fixed',remainingMinutes:240}),{total:300,completed:250,remaining:50,minutes:240,mode:'fixed'});
assert.equal(e({total:300,completed:250,mode:'unit',unitMinutes:2,setupRemainingMinutes:30}).minutes,130);
assert.equal(e({total:300,completed:0,mode:'unit',unitMinutes:2,setupRemainingMinutes:0}).minutes,600);
assert.equal(e({total:300,completed:300,mode:'done'}).minutes,0);assert.throws(()=>e({total:300,completed:300,mode:'unit',unitMinutes:2,setupRemainingMinutes:0}));
for(const input of [{total:300,completed:null,mode:'fixed',remainingMinutes:240},{total:300,completed:301,mode:'fixed',remainingMinutes:240},{total:300,completed:0,mode:'unit',unitMinutes:2,setupRemainingMinutes:null},{total:300,completed:0,mode:'fixed',remainingMinutes:0},{total:300,completed:300,mode:'fixed',remainingMinutes:5}])assert.throws(()=>e(input));
console.log('✅ Calcul isolé : durée restante explicite, nombre de pièces, réglage connu, données incohérentes ou inconnues refusées.');
