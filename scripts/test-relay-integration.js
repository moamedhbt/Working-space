'use strict';
const assert=require('assert');const {createProposal,parseDate,findEarlierGap,moveOperation}=require('../src/services/workshopPlanner');
const settings={workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'},now=parseDate('2026-11-22')+480;
const users=[{id:'a',nom:'A',actif:1,role:'operateur'},{id:'b',nom:'B',actif:1,role:'operateur'},{id:'c',nom:'C',actif:1,role:'operateur'}];
const machines=[{id:'m',nom:'Tour',actif:1,capaciteJourMin:540},{id:'n',nom:'Autre',actif:1,capaciteJourMin:540}];
const shifts=[{operatorId:'a',start:'08:00',end:'12:00'},{operatorId:'b',start:'13:00',end:'17:00'}];
const op={id:'o',machineId:'m',operateurId:'a',statut:'En attente',libelle:'Tournage',ordre:1,tempsPrevuMin:360,tempsReelMin:0,relaisJson:JSON.stringify(shifts)};
const piece=(id,operation)=>({id,nom:id,validationDirection:true,beValide:true,chefValide:true,chuteDispo:true,operations:[operation],stops:[]});
let x=createProposal({pieces:[piece('p',op)],machines,users,settings,now});assert.deepEqual(x.operations[0].segments.map(s=>[s.start,s.end,s.operateurId]),[['08:00','12:00','a'],['13:00','15:00','b']]);assert.deepEqual(x.publishablePieceIds,['p']);
const simple={id:'other',machineId:'n',operateurId:'a',statut:'En attente',libelle:'Autre',ordre:1,tempsPrevuMin:60,tempsReelMin:0};
x=createProposal({pieces:[piece('normal',simple),piece('relay',op)],machines,users,settings,now});assert.equal(x.operations.find(o=>o.opId==='other').segments[0].start,'08:00');assert.equal(x.operations.find(o=>o.opId==='o').segments[0].start,'09:00');
x=createProposal({pieces:[piece('relay',op),piece('normal',simple)],machines,users,settings,now});assert.equal(x.operations.find(o=>o.opId==='other').segments[0].start,'12:00');
x=createProposal({pieces:[piece('p',op)],machines,users,settings,now,unavailable:[{resourceType:'operator',resourceId:'b',startDate:'2026-11-22',startTime:'13:00',endDate:'2026-11-22',endTime:'14:00'}]});assert.equal(x.operations[0].segments[1].start,'14:00');
x=createProposal({pieces:[piece('p',op)],machines,users:users.filter(u=>u.id!=='b'),settings,now});assert(x.blockedPieceIds.includes('p'));assert.equal(x.operations.length,0);
x=createProposal({pieces:[piece('p',{...op,relaisJson:'nonsense'})],machines,users,settings,now});assert(x.blockedPieceIds.includes('p'));
const pp=piece('p',op);assert(findEarlierGap({proposal:{operations:[]},piece:pp,operationId:'o',machines,settings,now}).error.includes('relais'));assert(moveOperation({proposal:{operations:[]},piece:pp,operationId:'o',machines,settings,now,startDate:'2026-11-22',startTime:'09:00'}).error.includes('relais'));
x=createProposal({pieces:[piece('running',{...op,statut:'En cours'})],machines,users,settings,now});assert.equal(x.fatal.length,0);assert(x.publishablePieceIds.includes('running'));assert(x.operations[0].running);assert.deepEqual(x.operations[0].segments.map(s=>s.operateurId),['a','b']);
// Un autre OF ne peut pas utiliser l'un des deux opérateurs pendant le relais en cours.
x=createProposal({pieces:[piece('running',{...op,statut:'En cours'}),piece('normal',{...simple,operateurId:'b'})],machines,users,settings,now});assert.equal(x.fatal.length,0);assert.equal(x.operations.find(o=>o.opId==='other').segments[0].start,'15:00');
// Machine absente ou indisponible pendant le fonctionnement réel : blocage critique.
x=createProposal({pieces:[piece('running',{...op,statut:'En cours',machineId:''})],machines,users,settings,now});assert(x.fatal.length);
x=createProposal({pieces:[piece('running',{...op,statut:'En cours'})],machines,users,settings,now,unavailable:[{resourceType:'machine',resourceId:'m',startDate:'2026-11-22',startTime:'07:00',endDate:'2026-11-22',endTime:'09:00'}]});assert(x.fatal.length);
x=createProposal({pieces:[piece('running',{...op,statut:'En cours'})],machines,users,settings,now,unavailable:[{resourceType:'machine',resourceId:'m',startDate:'2026-11-22',startTime:'10:00',endDate:'2026-11-22',endTime:'11:00'}]});assert(x.fatal.length,'un entretien à venir ne doit pas disparaître du calcul');
for(const order of [[piece('r',{...op,statut:'En cours'}),piece('n',{...simple,operateurId:'b',statut:'En cours'})],[piece('n',{...simple,operateurId:'b',statut:'En cours'}),piece('r',{...op,statut:'En cours'})]]){const concurrent=createProposal({pieces:order,machines,users,settings,now});assert(concurrent.fatal.length,'un opérateur ne peut pas être engagé dans deux travaux en cours');}

console.log('✅ Relais intégrés : opérateurs, plages, absences, conflits, protections et état invalide');
