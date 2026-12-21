'use strict';
// Calcul pur des relais sur une seule opération. Aucun changement de production.
// L'appelant doit fournir toutes les réservations déjà connues (machine ET opérateurs).
const {parseDate,parseTime,makeCalendar}=require('./workshopPlanner');
const DAY=1440;
const ymd=n=>new Date(Math.floor(n/DAY)*DAY*60000).toISOString().slice(0,10);
const hm=n=>`${String(Math.floor((n%DAY)/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
function planRelay({start,duration,settings,capacity,machineId,shifts,unavailable=[],reservations=[],dailyUsage={}}) {
 const cal=makeCalendar(settings);
 if(!Number.isSafeInteger(start)||!Number.isFinite(duration)||duration<=0||duration>2000000)throw new Error('Début ou durée invalide');
 if(!Array.isArray(shifts)||shifts.length!==2)throw new Error('Deux relais sont requis');
 const parsed=shifts.map(s=>{
   if(!s||typeof s.operatorId!=='string'||!s.operatorId.trim())throw new Error('Opérateur invalide');
   const begin=parseTime(s.start),end=parseTime(s.end);
   // Les relais sont des horaires explicites, y compris hors plage atelier.
   // Le franchissement de minuit exige une représentation dédiée et reste refusé.
   if(begin>=end)throw new Error('Horaire de relais invalide ou traversant minuit');
   return {operatorId:s.operatorId,begin,end};
 }).sort((a,b)=>a.begin-b.begin);
 if(parsed[0].operatorId===parsed[1].operatorId)throw new Error('Deux opérateurs différents sont requis');
 if(parsed[0].end>parsed[1].begin)throw new Error('Les relais ne doivent pas se chevaucher');
 const daily=Number(capacity)||cal.end-cal.start;
 if(!Number.isFinite(daily)||daily<=0)throw new Error('Capacité machine invalide');
 const intervals=[...unavailable,...reservations].map(v=>{
   if(!v||!['machine','operator'].includes(v.resourceType)||typeof v.resourceId!=='string')throw new Error('Ressource indisponible invalide');
   const a=parseDate(v.startDate)+parseTime(v.startTime),b=parseDate(v.endDate)+parseTime(v.endTime);
   if(a>=b)throw new Error('Intervalle indisponible invalide');
   return {...v,a,b};
 });
 if(typeof machineId!=='string'||!machineId)throw new Error('Machine invalide');
 let left=Math.ceil(duration),cursor=start,segments=[];
 for(let i=0;i<3700&&left>0;i++){
   const day=Math.floor(cursor/DAY)*DAY;
   let used=Math.max(0,Number(dailyUsage[ymd(day)])||0);
   if(cal.days.has(new Date(day*60000).getUTCDay()))for(const shift of parsed){
     let pos=Math.max(cursor,day+shift.begin),end=day+shift.end;
     const busy=intervals.filter(x=>(x.resourceType==='machine'&&x.resourceId===machineId)||(x.resourceType==='operator'&&x.resourceId===shift.operatorId)).sort((a,b)=>a.a-b.a);
     while(pos<end&&left>0&&used<daily){
       const covering=busy.filter(x=>x.a<=pos&&x.b>pos);
       if(covering.length){pos=Math.max(...covering.map(x=>x.b));continue;}
       const next=busy.find(x=>x.a>pos&&x.a<end);
       const stop=Math.min(end,next?next.a:end,pos+left,pos+(daily-used));
       if(stop<=pos)throw new Error('Intervalle de relais incohérent');
       segments.push({date:ymd(pos),start:hm(pos),end:hm(stop),minutes:stop-pos,operateurId:shift.operatorId});
       left-=stop-pos;used+=stop-pos;pos=stop;cursor=pos;
     }
   }
   if(left>0)cursor=day+DAY;
 }
 if(left>0)throw new Error('Horizon de relais dépassé');
 return {segments,end:cursor};
}
module.exports={planRelay};
