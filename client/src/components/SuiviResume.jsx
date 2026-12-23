import React from 'react';
export default function SuiviResume({piece}){
 const s=piece.suiviDeclare;if(!s)return null;
 const show=v=>v==null?'à préciser':v;
 return <div className="mt-2 rounded-lg bg-slate-900/70 border border-cyan-800/60 p-3 text-xs text-slate-200 space-y-1">
  <strong className="text-cyan-200">Suivi déclaré</strong>
  <p>Usinées : {show(s.usinees)} · Finies : {show(s.finies)} · Livrées : {show(s.livrees)} · Total : {piece.quantitePrevue}</p>
  <p>Restent à finir : {s.finies==null?'à préciser':s.finies>piece.quantitePrevue?'à vérifier':piece.quantitePrevue-s.finies} · Restent à livrer : {s.livrees==null?'à préciser':s.livrees>piece.quantitePrevue?'à vérifier':piece.quantitePrevue-s.livrees}</p>
  {s.dateDebutDeclaree&&<p>Début déclaré : {s.dateDebutDeclaree} (historique, non planifié)</p>}{s.etape&&<p>Étape : {s.etape}</p>}{s.operateurs&&<p>Opérateurs indiqués : {s.operateurs}</p>}{s.delaiEstime&&<p>Fin estimée : {s.delaiEstime}</p>}
  <p className="text-slate-400">Ces indications ne modifient ni les étapes, ni le planning, ni les affectations.</p>
 </div>
}
