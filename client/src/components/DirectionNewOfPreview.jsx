import React,{useRef,useState} from 'react';
import {api} from '../api';

export default function DirectionNewOfPreview({of,onCreated}){
 const [busy,setBusy]=useState(false),[created,setCreated]=useState(''),[cancelled,setCancelled]=useState(false),[error,setError]=useState('');
 const key=useRef('');
 async function confirm(){
  if(busy||created)return;
  if(!key.current)key.current=(globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g,'');
  setBusy(true);setError('');
  try{const r=await api('/api/direction/confirm-new-of','POST',{requestKey:key.current,snapshot:of.snapshot,nom:of.nom,client:of.client,quantite:of.quantitePrevue,urgence:of.urgence,matiere:of.matiere==='À définir'?'':of.matiere,delai:of.delai||'',suiviInitial:of.suiviInitial||null,operations:(of.operations||[]).map(o=>({libelle:o.libelle,machine:o.estSousTraitance?'':(o.machineNom||o.machineId),estSousTraitance:!!o.estSousTraitance}))});
   if(!r.id)throw Error('Confirmation en cours. Réessayez dans un instant.');setCreated(r.id);onCreated?.();
  }catch(e){setError(e.message)}finally{setBusy(false)}
 }
 if(cancelled)return <p className="mt-2 text-xs text-slate-400">Aperçu de commande annulé.</p>;
 return <section className="mt-3 rounded-lg border border-amber-500/50 bg-slate-950/70 p-3 space-y-2 text-xs text-slate-200">
  <strong className="block text-amber-200">{created?'Commande créée':'Aperçu · nouvelle commande'}</strong>
  <p className="font-semibold text-white">{of.nom} · {of.client||'client à préciser'} · {of.quantitePrevue} pièces</p>
  <p>Délai : {of.delai||'à préciser'} · Matière : {of.matiere} · Urgence : {of.urgence}</p>
  {(of.operations||[]).map((o,i)=><p key={i}>• {o.libelle} — {o.estSousTraitance?'sous-traitance':(o.machineNom||'machine à préciser')}{!o.estSousTraitance&&` · ~${o.tempsPrevuMin} min estimées`}</p>)}
  <p>Temps indicatif pour la quantité totale : {of.estimate?.tempsTotalMin||0} min. Ce n’est ni le temps restant ni une garantie.</p>
  {of.suiviInitial&&<div>{of.suiviInitial.dateDebutDeclaree&&<p>Début déclaré : {of.suiviInitial.dateDebutDeclaree} (historique, non planifié)</p>}<p>Usinées : {of.suiviInitial.usinees??'à préciser'} · Finies : {of.suiviInitial.finies??'à préciser'} · Livrées : {of.suiviInitial.livrees??'à préciser'}</p><p>Étape : {of.suiviInitial.etape||'à préciser'} · Opérateurs indiqués : {of.suiviInitial.operateurs||'à préciser'} · Fin estimée : {of.suiviInitial.delaiEstime||'à préciser'}</p></div>}
  <p className="text-amber-200">La création enregistre ces indications, mais ne modifie pas le planning ni les affectations. Vérifiez les étapes et quantités avant publication du planning.</p>
  {(of.warnings||[]).map((w,i)=><p key={i} className="text-amber-200">{w}</p>)}
  {error&&<p role="alert" className="text-red-200">{error}</p>}
  {created?<strong className="text-emerald-300">Commande {created} créée</strong>:<button type="button" onClick={confirm} disabled={busy} className="rounded-lg bg-emerald-600 px-3 py-2 font-semibold text-white disabled:opacity-40">Confirmer la création</button>} {!created&&<button type="button" disabled={busy} onClick={()=>setCancelled(true)} className="text-slate-300 underline">Annuler</button>}
 </section>
}
