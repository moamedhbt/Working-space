'use strict';
const assert=require('assert');
const {remainingOperationMinutes,createProposal,parseDate}=require('../src/services/workshopPlanner');
const piece={id:'p',nom:'Palier',quantitePrevue:100,validationDirection:true,beValide:true,chefValide:true,chuteDispo:true,operations:[],stops:[]};
const op={id:'o',libelle:'Tournage',machineId:'m',operateurId:'u',ordre:1,statut:'En attente',tempsPrevuMin:210,tempsReglageMin:10,tempsUnitaireMin:2,tempsReelMin:0,quantiteBonne:40};
assert.equal(remainingOperationMinutes(piece,op),130);
assert.equal(remainingOperationMinutes(piece,{...op,tempsReelMin:100}),110); // pas de double déduction
assert.equal(remainingOperationMinutes(piece,{...op,tempsUnitaireMin:0}),210); // temps fixe
assert.equal(remainingOperationMinutes(piece,{...op,quantiteBonne:101}),210); // donnée incohérente
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:null},op),210);
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:100},{...op,quantiteAttendue:50,tempsPrevuMin:110}),30);
const p={...piece,operations:[op]};
const args={pieces:[p],machines:[{id:'m',nom:'Tour',actif:1,capaciteJourMin:540}],users:[{id:'u',role:'operateur',actif:1}],settings:{workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'},now:parseDate('2026-11-22')+480};
const proposal=createProposal(args);
assert.equal(proposal.operations[0].segments.reduce((n,s)=>n+s.minutes,0),130);
// Une déclaration globale, sans lien à l'étape, ne réduit pas sa durée.
const unknown=createProposal({...args,pieces:[{...p,suiviDeclare:{usinees:40},operations:[{...op,quantiteBonne:0}]}]});
assert.equal(unknown.operations[0].segments.reduce((n,s)=>n+s.minutes,0),210);
console.log('✅ Planning : avancement explicite par opération et absence de double déduction');
const fixedResume={...op,tempsPrevuMin:240,tempsUnitaireMin:0,quantiteBonne:250,tempsReelMin:0,remainingEstimateJson:JSON.stringify({mode:'fixed',baseCompleted:250})};
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:300},fixedResume),240);
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:300},{...fixedResume,quantiteBonne:260,tempsReelMin:30}),210);
const unitResume={...fixedResume,remainingEstimateJson:JSON.stringify({mode:'unit',baseCompleted:250,unitMinutes:4,setupRemainingMinutes:40})};
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:300},unitResume),240);
assert.equal(remainingOperationMinutes({...piece,quantitePrevue:300},{...unitResume,quantiteBonne:260,tempsReelMin:30}),200);
assert.throws(()=>remainingOperationMinutes({...piece,quantitePrevue:300},{...unitResume,quantiteBonne:249}));
console.log('✅ Durée restante : estimation saisie séparée de l’historique, pas de double déduction.');
