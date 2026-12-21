'use strict';
const assert=require('assert');const {planRelay}=require('../src/services/relayPlanner');const {parseDate}=require('../src/services/workshopPlanner');
const start=parseDate('2026-11-22')+8*60;
const args={start,duration:360,machineId:'m',settings:{workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'},capacity:540,shifts:[{operatorId:'a',start:'08:00',end:'12:00'},{operatorId:'b',start:'13:00',end:'17:00'}]};
const p=planRelay(args);assert.deepEqual(p.segments.map(s=>[s.start,s.end,s.operateurId]),[['08:00','12:00','a'],['13:00','15:00','b']]);
const delayed=planRelay({...args,unavailable:[{resourceType:'operator',resourceId:'a',startDate:'2026-11-22',startTime:'09:00',endDate:'2026-11-22',endTime:'10:00'}]});
assert.deepEqual(delayed.segments.map(s=>[s.start,s.end,s.operateurId]),[['08:00','09:00','a'],['10:00','12:00','a'],['13:00','16:00','b']]);
const maintenance=planRelay({...args,unavailable:[{resourceType:'machine',resourceId:'m',startDate:'2026-11-22',startTime:'11:00',endDate:'2026-11-22',endTime:'14:00'}]});
assert.deepEqual(maintenance.segments.map(s=>[s.start,s.end]),[['08:00','11:00'],['14:00','17:00']]);
const weekend=planRelay({...args,start:parseDate('2026-11-26')+16*60,duration:120});assert.deepEqual(weekend.segments.map(s=>s.date),['2026-11-26','2026-11-29']);
const reduced=planRelay({...args,capacity:240,duration:300});assert.deepEqual(reduced.segments.map(s=>s.date),['2026-11-22','2026-11-23']);
const quota=planRelay({...args,capacity:480,duration:480});assert.deepEqual(quota.segments.map(s=>[s.date,s.start,s.end]),[['2026-11-22','08:00','12:00'],['2026-11-22','13:00','17:00']]);
const shared=planRelay({...args,capacity:480,duration:360,dailyUsage:{'2026-11-22':180}});assert.equal(shared.segments.filter(s=>s.date==='2026-11-22').reduce((n,s)=>n+s.minutes,0),300);assert.equal(shared.segments.at(-1).date,'2026-11-23');

assert.throws(()=>planRelay({...args,shifts:[args.shifts[0],{operatorId:'a',start:'13:00',end:'17:00'}]}),/différents/);
assert.throws(()=>planRelay({...args,shifts:[args.shifts[0],{operatorId:'b',start:'11:00',end:'17:00'}]}),/chevaucher/);
const extended=planRelay({...args,duration:480,capacity:480,shifts:[{operatorId:'a',start:'13:00',end:'17:00'},{operatorId:'b',start:'17:00',end:'21:00'}]});assert.deepEqual(extended.segments.map(s=>[s.start,s.end]),[['13:00','17:00'],['17:00','21:00']]);
assert.throws(()=>planRelay({...args,shifts:[args.shifts[0],{operatorId:'b',start:'21:00',end:'01:00'}]}),/minuit/);
const reserved=planRelay({...args,reservations:[{resourceType:'operator',resourceId:'b',startDate:'2026-11-22',startTime:'13:00',endDate:'2026-11-22',endTime:'15:00'}]});
assert.deepEqual(reserved.segments.map(s=>[s.start,s.end,s.operateurId]),[['08:00','12:00','a'],['15:00','17:00','b']]);
// Vérifie sur de nombreuses durées les bornes, la succession et le total exact.
for(let duration=1;duration<=2500;duration+=37){
 const x=planRelay({...args,duration});assert.equal(x.segments.reduce((n,s)=>n+s.minutes,0),duration);
 let last=0;for(const s of x.segments){const a=parseDate(s.date)+Number(s.start.slice(0,2))*60+Number(s.start.slice(3));const b=parseDate(s.date)+Number(s.end.slice(0,2))*60+Number(s.end.slice(3));assert(a>=last&&b>a);assert.equal(b-a,s.minutes);assert(s.operateurId==='a'?s.start>='08:00'&&s.end<='12:00':s.start>='13:00'&&s.end<='17:00');last=b;}
}
console.log('✅ Relais : horaires, absences, réservations, capacité, jours ouvrés et validations');
