'use strict';
// N'autorise pas le modèle à transformer une mention incertaine en fait.
const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function supportedExternalLabel(label,turns){
 const word=norm(label).trim();if(!word||word.includes('preciser')||word==='sous-traitance'||word==='sous traitance')return false;
 let state=false;
 for(const text of turns){const t=norm(text),pos=t.indexOf(word);if(pos<0)continue;
  const near=t.slice(Math.max(0,pos-45),Math.min(t.length,pos+word.length+45));
  state=!/a confirmer|non confirme|pas confirme|peut.etre|incertain|suppose|\?/.test(near);
 }
 return state;
}
function explicitDate(date,turns){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))return false;
 const [y,m,d]=date.split('-');const re=new RegExp(`(?:${y}-${m}-${d}|\\b0?${Number(d)}[/.\\-]0?${Number(m)}[/.\\-]${y}\\b)`);
 return turns.some(v=>{const t=norm(v),match=re.exec(t);if(!match)return false;const near=t.slice(Math.max(0,match.index-40),match.index+match[0].length+25);return /debut|commenc|demarr/.test(near)&&!/date du point|point du/.test(near)});
}
// En l'absence d'une quantité reliée explicitement à une catégorie, conserver l'inconnu.
function quantitySupported(value,field,turns){
 if(value==null)return true;if(!Number.isSafeInteger(value)||value<0)return false;
 const label=field==='usinees'?'usin(?:e|ee|ees|age)|demi[ -]?fini(?:e|es)?':field==='finies'?'fini(?:e|es|s)?|termine(?:e|es|s)?':'livre(?:e|es|s)?';
 const number=String(value),re=new RegExp(`(?:\\b${number}\\b[^0-9\\n.]{0,24}\\b(?:${label})\\b|\\b(?:${label})\\b[^0-9\\n.]{0,24}\\b${number}\\b)`);
 return turns.some(v=>{let t=norm(v);if(field==='finies')t=t.replace(/demi[ -]?fini(?:e|es)?/g,'');return re.test(t)});
}
function guardNewOf(data,turns){
 const out={...data};let uncertain=false;
 // Complète uniquement un délai numérique explicitement associé à une fin ou livraison.
 if(!out.delai){for(const text of [...turns].reverse()){const match=norm(text).match(/(?:fin(?:\s+visee)?|delai|livraison)\s*(?::|le|au)?\s*(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/);if(match){const candidate=`${match[3]}-${match[2].padStart(2,'0')}-${match[1].padStart(2,'0')}`;const ms=Date.parse(candidate+'T00:00:00Z');if(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===candidate)out.delai=candidate;break}}}

 if(Array.isArray(data.operations))out.operations=data.operations.map(o=>{
  if(o?.estSousTraitance===true&&!supportedExternalLabel(o.libelle,turns)){uncertain=true;return {...o,libelle:'Sous-traitance — opération à préciser'};}
  if(typeof o?.libelle==='string'&&/a confirmer|non confirme|pas confirme|incertain/i.test(norm(o.libelle))){
   uncertain=true;const known=o.libelle.split(/\s*(?:\+|\/|,|;)\s*/).filter(part=>!/a confirmer|non confirme|pas confirme|incertain/i.test(norm(part))).join(' + ').trim();
   return {...o,libelle:known||'Étape à préciser'};
  }
  return o;
 });
 out._uncertainOperations=uncertain;
 out._missingExternal=turns.some(t=>/sous[ -]?traitance|soutritance/i.test(norm(t)))&&!out.operations?.some(o=>o?.estSousTraitance===true);
 if(data.suiviInitial&&typeof data.suiviInitial==='object'){
  out.suiviInitial={...data.suiviInitial};for(const field of ['usinees','finies','livrees'])if(!quantitySupported(out.suiviInitial[field],field,turns))out.suiviInitial[field]=null; if(out.suiviInitial.dateDebutDeclaree&&!explicitDate(out.suiviInitial.dateDebutDeclaree,turns))out.suiviInitial.dateDebutDeclaree='';
 }
 return out;
}
module.exports={guardNewOf,explicitDate,supportedExternalLabel,quantitySupported};
