import React from 'react';
export default function SuiviResume({piece}){
 const s=piece.suiviDeclare;if(!s)return null;
 const show=v=>v==null?'à préciser':v;
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Algiers',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const elapsed=s.dateDebutDeclaree?Math.floor((Date.parse(today+'T00:00:00Z')-Date.parse(s.dateDebutDeclaree+'T00:00:00Z'))/86400000):null;
 return <div className="mt-2 rounded-lg bg-slate-900/70 border border-cyan-800/60 p-3 text-xs text-slate-200 space-y-1">
  <strong className="text-cyan-200">Suivi déclaré</strong>
  <p>Usinées : {show(s.usinees)} · Finies : {show(s.finies)} · Livrées : {show(s.livrees)} · Total : {piece.quantitePrevue}</p>
  <p>Restent à finir : {s.finies==null?'à préciser':s.finies>piece.quantitePrevue?'à vérifier':piece.quantitePrevue-s.finies} · Restent à livrer : {s.livrees==null?'à préciser':s.livrees>piece.quantitePrevue?'à vérifier':piece.quantitePrevue-s.livrees}</p>
  {s.reprise&&<div className="space-y-1 text-slate-300"><p>Machine indiquée : {s.reprise.machine||'à préciser'} (sans affectation)</p><p>Temps passé déclaré : {s.reprise.tempsPasseMin==null?'à préciser':`${s.reprise.tempsPasseMin} min`} · Temps restant estimé : {s.reprise.tempsRestantMin==null?'à préciser':`${s.reprise.tempsRestantMin} min`}</p><p>Matière : {({inconnu:'à préciser',pret:'prête',non_pret:'pas prête'})[s.reprise.matiereStatut]} · BE : {({inconnu:'à préciser',pret:'prêt',non_pret:'pas prêt'})[s.reprise.beStatut]}</p><p className="text-amber-200">Informations déclarées : vérifiez les étapes et le planning avant publication.</p></div>}
  {s.dateDebutDeclaree&&<p>Début déclaré : {s.dateDebutDeclaree} (historique, non planifié){Number.isFinite(elapsed)&&elapsed>=0?` · ${elapsed} jour(s) calendaires écoulés, pas du temps travaillé`:''}</p>}{s.etape&&<p>Étape : {s.etape}</p>}{s.operateurs&&<p>Opérateurs indiqués : {s.operateurs}</p>}{s.delaiEstime&&<p>Fin estimée : {s.delaiEstime}</p>}
  <p className="text-slate-400">Ces indications ne modifient ni les étapes, ni le planning, ni les affectations.</p>
 </div>
}
