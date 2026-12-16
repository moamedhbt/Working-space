import React, {useEffect,useState} from 'react';
import {api} from '../api';
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const frDate=(v)=>{if(!v)return '';const [y,m,d]=String(v).split('-');return d?`${d}/${m}/${y}`:v};
const field='p-2 rounded bg-slate-900 border border-slate-700 text-white w-full';
const label='block text-[11px] text-slate-400 mb-1';
export default function PlanningAvailability({state,reload,showToast,onRecalculate,ask}) {
 const [open,setOpen]=useState(false),[items,setItems]=useState([]),[busy,setBusy]=useState(false);
 const [form,setForm]=useState({resourceType:'machine',resourceId:'',startDate:today(),startTime:'08:00',endDate:today(),endTime:'17:00',reason:''});
 const resources=form.resourceType==='machine'?state.machines.filter(m=>m.actif):state.users.filter(u=>u.role==='operateur'&&u.actif);
 const load=()=>api('/api/planning/unavailability').then(r=>setItems(r.items)).catch(e=>showToast(e.message,'err'));
 useEffect(()=>{if(open)load()},[open]);
 async function save(e){e.preventDefault();setBusy(true);try{await api('/api/planning/unavailability','POST',form);showToast('Absence enregistrée. Recalculez le planning pour en tenir compte.');await load();reload()}catch(err){showToast(err.message,'err')}finally{setBusy(false)}}
 async function remove(item){if(!await ask('Supprimer cette absence ?', {title:'Supprimer l’absence',confirmLabel:'Supprimer'}))return;setBusy(true);try{await api(`/api/planning/unavailability/${item.id}`,'DELETE');await load();reload();showToast('Absence supprimée. Recalculez le planning pour en tenir compte.')}catch(err){showToast(err.message,'err')}finally{setBusy(false)}}
 function name(item){return (item.resourceType==='machine'?state.machines:state.users).find(x=>x.id===item.resourceId)?.nom || item.resourceId}
 return <section className="cyber-card p-4 text-xs">
  <button type="button" onClick={()=>setOpen(!open)} className="w-full text-left flex justify-between items-center gap-2">
    <span><span className="text-white font-semibold block">Congés &amp; pannes</span><span className="text-slate-400 text-[11px]">Bloquer une machine ou un opérateur pendant une période</span></span>
    <span className="text-cyan-300 shrink-0">{open?'Fermer':'Gérer'}</span>
  </button>
  {open&&<div className="space-y-4 mt-4">
    <p className="text-slate-400 leading-relaxed">Dites quand une machine ou un opérateur n’est pas disponible (congé, maladie, panne, entretien…). Le prochain calcul du planning évitera ces périodes. Le planning déjà publié ne change pas tout seul : recalculez-le si besoin.</p>
    <form onSubmit={save} className="space-y-3 rounded-lg border border-slate-800 p-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div><label className={label} htmlFor="unavail-type">Qui est absent ?</label>
          <select id="unavail-type" aria-label="Type de ressource" value={form.resourceType} onChange={e=>setForm({...form,resourceType:e.target.value,resourceId:''})} className={field}><option value="machine">Une machine</option><option value="operator">Un opérateur</option></select></div>
        <div><label className={label} htmlFor="unavail-who">{form.resourceType==='machine'?'Quelle machine ?':'Quel opérateur ?'}</label>
          <select id="unavail-who" aria-label="Ressource" required value={form.resourceId} onChange={e=>setForm({...form,resourceId:e.target.value})} className={field}><option value="">Choisir…</option>{resources.map(r=><option value={r.id} key={r.id}>{r.nom}</option>)}</select></div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div><label className={label} htmlFor="unavail-sd">Du (date)</label><input id="unavail-sd" required type="date" value={form.startDate} onChange={e=>setForm({...form,startDate:e.target.value})} className={field}/></div>
        <div><label className={label} htmlFor="unavail-st">Du (heure)</label><input id="unavail-st" required type="time" value={form.startTime} onChange={e=>setForm({...form,startTime:e.target.value})} className={field}/></div>
        <div><label className={label} htmlFor="unavail-ed">Au (date)</label><input id="unavail-ed" required type="date" value={form.endDate} onChange={e=>setForm({...form,endDate:e.target.value})} className={field}/></div>
        <div><label className={label} htmlFor="unavail-et">Au (heure)</label><input id="unavail-et" required type="time" value={form.endTime} onChange={e=>setForm({...form,endTime:e.target.value})} className={field}/></div>
      </div>
      <div><label className={label} htmlFor="unavail-reason">Motif (facultatif)</label><input id="unavail-reason" value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})} maxLength={200} placeholder="Ex. : congé, panne, entretien" className={field}/></div>
      <button disabled={busy} className="px-3 py-2 bg-cyan-400 text-slate-950 rounded font-semibold disabled:opacity-50">Ajouter cette absence</button>
    </form>
    <div>
      <div className="text-slate-300 font-semibold mb-1">Absences enregistrées</div>
      {items.length===0?<p className="text-slate-500">Aucune absence pour l’instant.</p>:<div className="space-y-1 max-h-48 overflow-auto">{items.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-2 rounded border border-slate-800"><span>{name(item)} · du {frDate(item.startDate)} {item.startTime} au {frDate(item.endDate)} {item.endTime}{item.reason&&` · ${item.reason}`}{item.conflicts?.length>0 && <span className="block text-amber-300 mt-1">⚠ Des travaux déjà publiés tombent pendant cette absence : {item.conflicts.map(c=>`${c.pieceId} · ${c.libelle}`).join(' ; ')}. Recalculez le planning pour les déplacer.</span>}</span><button type="button" disabled={busy} onClick={()=>remove(item)} className="text-red-300">Supprimer</button></div>)}</div>}
    </div>
    {items.some(i=>i.conflicts?.length>0) && <button type="button" onClick={onRecalculate} className="px-3 py-2 rounded bg-amber-400 text-slate-950 font-semibold">Recalculer le planning</button>}
  </div>}
 </section>
}
