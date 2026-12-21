import React,{useState} from 'react';
import {api} from '../api';

export default function OperationRelay({op,operators,reload}) {
  let existing=[];try{existing=JSON.parse(op.relaisJson||'[]')}catch{}
  if(!Array.isArray(existing))existing=[];
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function save(e,remove=false) {
    e?.preventDefault();const f=e?new FormData(e.currentTarget):null;
    const shifts=remove?null:[{operatorId:f.get('first'),start:f.get('firstStart'),end:f.get('firstEnd')},{operatorId:f.get('second'),start:f.get('secondStart'),end:f.get('secondEnd')}];
    setBusy(true);setError('');try{await api(`/api/operations/${encodeURIComponent(op.id)}/relais`,'PUT',{shifts});await reload()}catch(err){setError(err.message)}finally{setBusy(false)}
  }
  return <details className="mt-2 text-xs border-t border-slate-700 pt-2"><summary className="text-cyan-300 cursor-pointer">Relais de deux opérateurs</summary>
    <form onSubmit={save} className="space-y-2 mt-2">
      {[0,1].map(i=><div key={i} className="space-y-1"><label className="block">{i===0?'Premier opérateur':'Second opérateur'}<select required name={i===0?'first':'second'} defaultValue={existing[i]?.operatorId||(!i?op.operateurId:'')||''} className="block w-full rounded bg-slate-900 border border-slate-700 p-2"><option value="">Choisir</option>{operators.map(u=><option key={u.id} value={u.id}>{u.nom}</option>)}</select></label><div className="flex gap-2"><label>Début<input required name={i===0?'firstStart':'secondStart'} type="time" defaultValue={existing[i]?.start||(i===0?'08:00':'13:00')} className="block rounded bg-slate-900 border border-slate-700 p-1"/></label><label>Fin<input required name={i===0?'firstEnd':'secondEnd'} type="time" defaultValue={existing[i]?.end||(i===0?'12:00':'17:00')} className="block rounded bg-slate-900 border border-slate-700 p-1"/></label></div></div>)}
      <p className="text-amber-300">Les horaires doivent respecter la journée atelier et ne pas se chevaucher. Vérifiez le brouillon avant publication ; une modification annule la validation du planning.</p>
      <button disabled={busy} className="rounded bg-cyan-700 px-3 py-2 disabled:opacity-40">Enregistrer les deux opérateurs</button>{existing.length===2&&<button type="button" disabled={busy} onClick={()=>save(null,true)} className="ml-2 rounded border border-slate-600 px-3 py-2">Retirer le relais</button>}
      {error&&<p role="alert" className="text-red-300">{error}</p>}
    </form>
  </details>;
}
