'use strict';
const {validateIntakeQuantities}=require('./intakeQuantities');
const err=message=>({error:message,status:400});
function validateManualReprise(b){
 if(!b||typeof b!=='object'||!b.repriseDeclaree||typeof b.repriseDeclaree!=='object')return err('Déclaration de reprise invalide.');
 if(b.confirmationReprise!==true)return err('Confirmez explicitement la reprise après vérification.');
 if(typeof b.cleReprise!=='string'||!/^manual-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b.cleReprise))return err('Identifiant de confirmation invalide.');
 const d=b.repriseDeclaree, total=b.quantitePrevue;
 if(!Number.isSafeInteger(total)||total<1||total>1000000)return err('Quantité totale entière requise (1 à 1 000 000).');
 const checked=validateIntakeQuantities({total,usinees:d.usinees,finies:d.finies,livrees:d.livrees});if(checked.error)return err(checked.error);
 const str=(v,max)=>v==null?'':typeof v==='string'&&v.trim().length<=max?v.trim():null;
 const name=str(b.nom,200),client=str(b.client,200),matiere=str(b.matiere,200),etape=str(d.etape,500),machine=str(d.machine,200),operateurs=str(d.operateurs,500);
 if(!name||[client,matiere,etape,machine,operateurs].includes(null))return err('Nom requis ou texte trop long.');
 const date=(v)=>{if(!v)return '';if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;let n=Date.parse(v+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v?v:null};
 const debut=date(d.dateDebutDeclaree),delai=date(b.delai);if(debut===null||delai===null)return err('Date invalide.');
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Algiers',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 if(debut&&debut>today)return err('La date de début déclarée ne peut pas être future.');
 const duration=(v)=>v==null||v===''?null:(Number.isSafeInteger(v)&&v>=0&&v<=1000000?v:NaN);
 const tempsPasse=duration(d.tempsPasseMin),tempsRestant=duration(d.tempsRestantMin);if(Number.isNaN(tempsPasse)||Number.isNaN(tempsRestant))return err('Durée invalide.');
 if(tempsRestant===0)return err('Le temps restant estimé doit être supérieur à zéro ou inconnu.');
 const statuses=['inconnu','pret','non_pret'];if(!statuses.includes(d.matiereStatut)||!statuses.includes(d.beStatut))return err('État matière ou BE invalide.');
 return {values:{...checked.values,nom:name,client,matiere,etape,machine,operateurs,dateDebutDeclaree:debut,delai,tempsPasseMin:tempsPasse,tempsRestantMin:tempsRestant,matiereStatut:d.matiereStatut,beStatut:d.beStatut}};
}
module.exports={validateManualReprise};
