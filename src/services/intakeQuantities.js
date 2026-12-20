'use strict';
// Seules les valeurs explicitement fournies sont retenues. null signifie inconnu,
// pas zéro. « Usinées » peut chevaucher les pièces finies ; jamais les additionner.
function validateIntakeQuantities(input) {
  const fields=['total','usinees','finies','livrees'];
  const values={};
  for (const key of fields) {
    const v=input?.[key];
    if (v===null || v===undefined || v==='') { values[key]=null; continue; }
    if (typeof v!=='number' || !Number.isSafeInteger(v) || v<0 || v>1000000) return {error:`Quantité ${key} invalide.`};
    values[key]=v;
  }
  if (values.total!==null && values.total<1) return {error:'La quantité totale doit être supérieure à zéro.'};
  for (const key of ['usinees','finies','livrees'])
    if (values.total!==null && values[key]!==null && values[key]>values.total) return {error:`La quantité ${key} dépasse le total.`};
  if (values.finies!==null && values.livrees!==null && values.livrees>values.finies) return {error:'Les pièces livrées dépassent les pièces finies.'};
  return {values,resteAFinir:values.total!==null&&values.finies!==null?values.total-values.finies:null,
    resteALivrer:values.total!==null&&values.livrees!==null?values.total-values.livrees:null,
    finiesNonLivrees:values.finies!==null&&values.livrees!==null?values.finies-values.livrees:null};
}
module.exports={validateIntakeQuantities};
