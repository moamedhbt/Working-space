const assert=require('assert');const {calculateTrs}=require('../src/services/trs');
assert.deepStrictEqual(calculateTrs({plannedMinutes:480,stopMinutes:80,idealMinutes:4,good:90,reject:10}),{available:true,availability:83.3,performance:100,quality:90,trs:75,runtimeMinutes:400});
for(const x of [{plannedMinutes:0,stopMinutes:0,idealMinutes:1,good:1,reject:0},{plannedMinutes:10,stopMinutes:10,idealMinutes:1,good:1,reject:0},{plannedMinutes:10,stopMinutes:0,idealMinutes:0,good:1,reject:0},{plannedMinutes:10,stopMinutes:0,idealMinutes:1,good:0,reject:0},{plannedMinutes:10,stopMinutes:0,idealMinutes:2,good:6,reject:0}])assert.equal(calculateTrs(x).available,false);
const mix=calculateTrs({plannedMinutes:100,stopMinutes:20,batches:[{idealMinutes:1,good:30,reject:10},{idealMinutes:2,good:10,reject:10}]});assert.equal(mix.trs,50);assert.equal(mix.performance,100);assert.equal(mix.quality,62.5);
console.log('✅ TRS : formule et données insuffisantes/incohérentes');
