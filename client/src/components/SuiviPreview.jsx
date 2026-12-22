import React,{useState} from 'react';
import {api} from '../api';
// Aperçu du suivi déclaré : ne change ni les affectations, ni le planning.
export default function SuiviPreview({suivi,onConfirmed}){
 const [busy,setBusy]=useState(false),[done,setDone]=useState(false),[cancelled,setCancelled]=useState(false),[error,setError]=useState('');
 const show=v=>v===null||v===undefined?'À préciser':String(v);
 async function confirm(){if(busy||done)return;setBusy(true);setError('');try{await api('/api/planning/confirm-suivi','POST',{id:suivi.id});setDone(true);onConfirmed?.()}catch(e){setError(e.message)}finally{setBusy(false)}}
 async function cancel(){if(busy||done)return;setBusy(true);setError('');try{await api(`/api/direction/suivi-previews/${suivi.id}`,'DELETE');setCancelled(true)}catch(e){setError(e.message)}finally{setBusy(false)}}
 if(cancelled)return <p className="mt-2 text-xs text-slate-400">Aperçu du suivi annulé.</p>;
 return <div className="mt-3 rounded-lg border border-amber-500/50 bg-slate-950/70 p-3 space-y-2 text-xs text-slate-200">
  <strong className="block text-amber-200">{done?'Suivi confirmé':'Suivi à vérifier · rien n’est enregistré'}</strong>
  <p className="text-white font-semibold">{suivi.piece} · {suivi.client||'client à préciser'} · {suivi.total} au total</p>
  <p>Usinées : {show(suivi.usinees)} · Finies : {show(suivi.finies)} · Livrées : {show(suivi.livrees)}</p>
  <p>Restent à finir : {show(suivi.resteAFinir)} · Restent à livrer : {show(suivi.resteALivrer)}</p>
  <p>Étape : {suivi.etape||'À préciser'}<br/>Opérateurs indiqués : {suivi.operateurs||'À préciser'}<br/>Fin estimée : {suivi.delaiEstime||'À préciser'}</p>
  <p className="text-amber-200">Ces indications ne modifient pas le planning ni les affectations. Vérifiez toutes les valeurs avant de confirmer.</p>
  {error&&<p role="alert" className="text-red-200">{error}</p>}
  {done?<strong className="text-emerald-300">Suivi enregistré</strong>:<button type="button" disabled={busy} onClick={confirm} className="rounded-lg bg-emerald-600 text-white px-3 py-2 font-semibold disabled:opacity-40">Confirmer ce suivi</button>} {!done&&<button type="button" disabled={busy} onClick={cancel} className="text-slate-300 underline">Annuler</button>}
 </div>
}
