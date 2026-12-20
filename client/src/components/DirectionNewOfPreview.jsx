import React,{useRef,useState} from 'react';
import {api} from '../api';

export default function DirectionNewOfPreview({of,onCreated}){
 const [busy,setBusy]=useState(false),[created,setCreated]=useState(''),[error,setError]=useState('');
 const key=useRef('');
 async function confirm(){
  if(busy||created)return;
  if(!key.current)key.current=(globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g,'');
  setBusy(true);setError('');
  try{const r=await api('/api/direction/confirm-new-of','POST',{requestKey:key.current,snapshot:of.snapshot,nom:of.nom,client:of.client,quantite:of.quantitePrevue,urgence:of.urgence,matiere:of.matiere==='À définir'?'':of.matiere,delai:of.delai||'',operations:(of.operations||[]).map(o=>({libelle:o.libelle,machine:o.machineNom||o.machineId}))});
   if(!r.id)throw Error('Confirmation en cours. Réessayez dans un instant.');setCreated(r.id);onCreated?.();
  }catch(e){setError(e.message)}finally{setBusy(false)}
 }
 return <section className="mt-3 rounded-lg border border-amber-500/50 bg-slate-950/70 p-3 space-y-2 text-xs text-slate-200">
  <strong className="block text-amber-200">{created?'Commande créée':'Aperçu · nouvelle commande'}</strong>
  <p className="font-semibold text-white">{of.nom} · {of.client||'client à préciser'} · {of.quantitePrevue} pièces</p>
  <p>Délai : {of.delai||'à préciser'} · Matière : {of.matiere} · Urgence : {of.urgence}</p>
  {(of.operations||[]).map((o,i)=><p key={i}>• {o.libelle} — {o.machineNom||'machine à préciser'} · ~{o.tempsPrevuMin} min estimées</p>)}
  <p>Temps estimé : {of.estimate?.tempsTotalMin||0} min. À vérifier, ce n’est pas une garantie.</p>
  <p className="text-amber-200">Réservé à une commande non commencée. Cet aperçu n’enregistre pas de pièces déjà usinées, finies ou livrées et ne publie pas le planning.</p>
  {(of.warnings||[]).map((w,i)=><p key={i} className="text-amber-200">{w}</p>)}
  {error&&<p role="alert" className="text-red-200">{error}</p>}
  {created?<strong className="text-emerald-300">Commande {created} créée</strong>:<button type="button" onClick={confirm} disabled={busy} className="rounded-lg bg-emerald-600 px-3 py-2 font-semibold text-white disabled:opacity-40">Confirmer la création</button>}
 </section>
}
