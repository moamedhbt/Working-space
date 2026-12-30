import React, {useState} from 'react';
import {api} from '../api';

// Le choix et la confirmation sont toujours faits par un humain.
export default function DeclaredProgressLink({declaration:d,onChanged}) {
  const [operationId,setOperationId]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[confirmStart,setConfirmStart]=useState(false);
  const op=(d.operations||[]).find(o=>o.id===(d.operationLieeId||operationId));
  async function link() {
    if(!op || !window.confirm(op.quantiteBonne>0 ? `Confirmer que les ${d.usinees} pièces déclarées correspondent aux ${op.quantiteBonne} déjà enregistrées sur « ${op.libelle} » ? Aucune pièce ne sera ajoutée. Cette action ne démarre pas la machine.` : `Confirmer : ${d.usinees} pièces usinées pour « ${op.libelle} » ? Cette action ne démarre pas la machine.`))return;
    setBusy(true);setMessage('');
    try {await api(`/api/planning/declarations/${encodeURIComponent(d.pieceId)}/link`,'POST',{operationId:op.id,version:d.version,quantity:d.usinees});setMessage('Avancement lié. Recalculez un brouillon pour actualiser les durées.');await onChanged();}
    catch(e){setMessage(e.message)}finally{setBusy(false)}
  }
  async function start() {
    if(!op||busy)return;
    setBusy(true);setMessage('');setConfirmStart(false);
    try {await api(`/api/operations/${encodeURIComponent(op.id)}/start`,'POST',{});setMessage('Opération démarrée.');await onChanged();}
    catch(e){setMessage(e.message)}finally{setBusy(false)}
  }
  return <div className="pt-2 space-y-2 border-t border-cyan-800/60">
    {d.operationLieeId ? <p className="text-emerald-300">{d.quantiteLiee} pièce(s) liées à {op?.libelle||'une étape de cet OF'}.</p> : d.usinees>0 ? <><label className="block">Choisir l’étape correspondant aux pièces usinées
      <select aria-label={`Étape pour ${d.nom}`} value={operationId} onChange={e=>setOperationId(e.target.value)} className="block w-full mt-1 p-2 rounded bg-slate-900 border border-slate-700"><option value="">Choisir une étape</option>{(d.operations||[]).map(o=><option key={o.id} value={o.id}>{o.libelle} · {o.statut} · {o.quantiteBonne} déjà enregistrées</option>)}</select></label>
      {op?.quantiteBonne>0 && <p className="text-amber-200">{op.quantiteBonne===d.usinees ? `Même quantité déjà présente sur cette étape : correspondance à confirmer, sans ajout.` : `Attention : ${op.quantiteBonne} sur l’étape et ${d.usinees} dans le suivi. Vérifiez les deux valeurs.`}</p>}<button type="button" disabled={!op||busy||(op.quantiteBonne>0&&op.quantiteBonne!==d.usinees)} onClick={link} className="px-3 py-2 rounded bg-cyan-600 text-white font-semibold disabled:opacity-40">{op?.quantiteBonne>0 ? "Confirmer la correspondance" : `Lier les ${d.usinees} pièces à cette étape`}</button>
      <p className="text-slate-400">Vérifiez que ces pièces concernent exactement cette étape. Cette liaison ne démarre pas la machine.</p></> : <p className="text-slate-400">Aucune quantité usinée positive à lier.</p>}
    {d.operationLieeId&&op&&d.usinees>d.quantiteLiee&&<button type="button" disabled={busy} onClick={link} className="px-3 py-2 rounded bg-cyan-600 text-white font-semibold disabled:opacity-40">Actualiser à {d.usinees} pièces</button>}
    {d.operationLieeId&&op&&d.usinees<d.quantiteLiee&&<p className="text-amber-300">La déclaration est inférieure à la quantité liée : vérifiez manuellement avant toute correction.</p>}
    {d.operationLieeId&&op&&op.statut!=='En cours'&&!confirmStart&&<button type="button" disabled={busy} onClick={()=>{setMessage('');setConfirmStart(true)}} className="px-3 py-2 rounded border border-emerald-500 text-emerald-300 disabled:opacity-40">Démarrer cette étape</button>}
    {confirmStart&&op&&<section role="group" aria-label="Confirmation du démarrage" className="rounded-lg border border-cyan-700 bg-slate-900 p-4 space-y-3">
      <p className="font-semibold text-white">Démarrer « {op.libelle} » ?</p>
      <p className="text-slate-300">Les vérifications habituelles restent obligatoires. Cette action enregistre le démarrage dans l’application ; elle ne démarre pas la machine physiquement.</p>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={start} disabled={busy} className="px-3 py-2 rounded bg-emerald-700 text-white font-semibold disabled:opacity-40">Confirmer le démarrage</button><button type="button" onClick={()=>setConfirmStart(false)} disabled={busy} className="px-3 py-2 rounded border border-slate-500 text-slate-100 disabled:opacity-40">Annuler</button></div>
    </section>}
    {message&&<p role="status" className="text-amber-200">{message}</p>}
  </div>;
}
