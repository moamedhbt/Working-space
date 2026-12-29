'use strict';
// Pure draft calculation: never writes progress, starts work or publishes a schedule.
// Unknown is not zero. Quantities concern ONE explicitly identified operation.
function estimateRemainingWork({total, completed, mode, remainingMinutes, unitMinutes, setupRemainingMinutes}) {
 const integer=(n)=>Number.isSafeInteger(n)&&n>=0;
 const number=(n)=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
 if(!integer(total)||total===0||total>1000000||!integer(completed)||completed>total) throw new Error('Quantités de l’étape invalides ou inconnues.');
 const remaining=total-completed;
 if(mode==='done') {
  if(remaining!==0) throw new Error('Une étape terminée doit avoir toutes ses pièces confirmées.');
  return {total,completed,remaining,minutes:0,mode};
 }
 if(mode==='fixed') {
  if(!number(remainingMinutes)||remainingMinutes<5||remainingMinutes>2628000) throw new Error('Indiquez une durée restante de 5 minutes minimum, réglage compris.');
  if(remaining===0) throw new Error('Aucune pièce restante pour une durée de production.');
  return {total,completed,remaining,minutes:Math.ceil(remainingMinutes),mode};
 }
 if(mode==='unit') {
  if(!number(unitMinutes)||unitMinutes<=0||!number(setupRemainingMinutes)) throw new Error('Indiquez le temps par pièce et le réglage restant.');
  if(remaining===0) throw new Error('Toutes les pièces sont terminées : confirmez l’étape terminée.');
  const minutes=Math.ceil(remaining*unitMinutes+setupRemainingMinutes);
  if(!Number.isSafeInteger(minutes)||minutes<5||minutes>2628000)throw new Error('Estimation invalide : 5 minutes minimum ; vérifiez les unités.');
  return {total,completed,remaining,minutes,mode};
 }
 throw new Error('Choisissez une méthode de durée.');
}
module.exports={estimateRemainingWork};
