import React,{useEffect,useState} from 'react';
import {api} from '../api';

function LimitRow({user,onSaved}) {
  const [limit,setLimit]=useState(String(user.dailyLimit)),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>setLimit(String(user.dailyLimit)),[user.dailyLimit]);
  async function save(e){e.preventDefault();setError('');setBusy(true);try{await api(`/api/admin/ai-usage/${user.id}/limit`,'PUT',{dailyLimit:Number(limit)});await onSaved()}catch(err){setError(err.message||'Erreur')}finally{setBusy(false)}}
  return <form onSubmit={save} className="rounded-lg border border-slate-700 bg-[#0B0F14] p-3 space-y-2 text-xs">
    <div className="flex flex-wrap justify-between gap-2"><div><strong className="text-white">{user.nom}</strong><span className="text-slate-400"> · {user.role}{!user.actif?' · désactivé':''}</span></div><span className="text-slate-300 font-mono-num">{(user.totalTokens||0).toLocaleString('fr-FR')} tokens</span></div>
    <div className="text-slate-400">Entrée {user.inputTokens.toLocaleString('fr-FR')} · sortie {user.outputTokens.toLocaleString('fr-FR')} · {user.calls} appel(s){user.unknownCalls>0&&<span className="text-amber-300"> · {user.unknownCalls} inconnu(s)</span>}</div>
    <div className="flex flex-wrap items-end gap-2"><label className="text-slate-300">Limite quotidienne · 0 = sans limite<input aria-label={`Limite quotidienne ${user.nom}`} type="number" min="0" max="1000000000" value={limit} onChange={e=>setLimit(e.target.value)} className="block mt-1 w-36 p-1.5 rounded bg-[#111821] border border-[#1E2A38] text-white"/></label><button disabled={busy} className="px-3 py-1.5 rounded bg-cyan-600 text-white disabled:opacity-50">{busy?'…':'Enregistrer'}</button></div>
    {error&&<p role="alert" className="text-red-300">{error}</p>}
  </form>;
}

const providerName = p => p==='openrouter'?'OpenRouter':p==='nvidia'?'NVIDIA NIM':p==='gemini'?'Gemini':p==='openai'?'OpenAI':p==='anthropic'?'Claude':p==='groq'?'Groq':p?.startsWith('qwen')?'Qwen':p==='custom'?'Personnalisé':p||'—';

/* Compteurs par FOURNISSEUR IA : chaque fournisseur enregistré (activé ou désactivé) a sa propre ligne. */
function ProviderUsage(){
 const [data,setData]=useState(null),[error,setError]=useState('');
 async function load(){try{setData(await api('/api/admin/ai-usage/providers'));setError('')}catch(e){setError(e.message)}}
 useEffect(()=>{load()},[]);
 const today=data?.day, rows=data?.rows||[];
 const byProvider=new Map();
 for(const r of rows){
   const key=r.providerId;
   const cur=byProvider.get(key)||{key,label:r.label||'',provider:r.provider,calls:0,totalTokens:0,inputTokens:0,outputTokens:0,unknownCalls:0,today:0,todayCalls:0};
   cur.calls+=r.calls; cur.totalTokens+=r.totalTokens; cur.inputTokens+=r.inputTokens; cur.outputTokens+=r.outputTokens; cur.unknownCalls+=r.unknownCalls;
   if(r.day===today){cur.today+=r.totalTokens; cur.todayCalls+=r.calls;}
   if(!cur.label&&r.label)cur.label=r.label;
   byProvider.set(key,cur);
 }
 // On affiche aussi les fournisseurs enregistrés qui n'ont encore AUCUN appel (à 0).
 for(const p of (data?.profiles||[])) if(!byProvider.has(p.id)) byProvider.set(p.id,{key:p.id,label:p.label,provider:p.provider,calls:0,totalTokens:0,inputTokens:0,outputTokens:0,unknownCalls:0,today:0,todayCalls:0,isActive:!!p.isActive,enabled:p.enabled!==false});
 const list=[...byProvider.values()].sort((a,b)=>b.totalTokens-a.totalTokens);
 const fmt=n=>(Number(n)||0).toLocaleString('fr-FR');
 return <div className="rounded-lg border border-purple-500/30 bg-[#0B0F14] p-3 space-y-2">
   <div className="flex flex-wrap justify-between items-center gap-2"><h4 className="text-sm font-semibold text-white">Tokens par fournisseur IA</h4><button type="button" onClick={load} className="text-xs text-cyan-300 underline">Actualiser</button></div>
   <p className="text-xs text-slate-400">Chaque fournisseur enregistré (activé ou désactivé) a son propre compteur : ainsi tu vois combien a consommé chaque IA. Aujourd’hui = {today||'…'} (heure d’Alger) · cumul sur 30 jours.</p>
   {error&&<p role="alert" className="text-red-300 text-xs">{error}</p>}
   {!data?<p className="text-xs text-slate-500">Chargement…</p>:list.length===0?<p className="text-xs text-slate-500">Aucun fournisseur enregistré. Ajoute-en un ci-dessous, puis fais un essai.</p>:<div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-slate-400 text-left"><th className="py-1 pr-3">Fournisseur</th><th className="py-1 pr-3">Type</th><th className="py-1 pr-3 text-right">Aujourd’hui (tokens)</th><th className="py-1 pr-3 text-right">Appels du jour</th><th className="py-1 pr-3 text-right">30 jours (tokens)</th><th className="py-1 text-right">Appels 30 j</th></tr></thead>
     <tbody>{list.map(p=><tr key={p.key} className="border-t border-slate-800"><td className="py-1.5 pr-3 text-white">{p.label||providerName(p.provider)}{p.isActive&&<span className="ml-1.5 text-[9px] font-bold text-emerald-300">ACTIF</span>}{p.enabled===false&&<span className="ml-1.5 text-[9px] text-slate-500">désactivé</span>}</td><td className="py-1.5 pr-3 text-slate-400">{providerName(p.provider)}</td><td className="py-1.5 pr-3 text-right font-mono-num text-cyan-200">{fmt(p.today)}</td><td className="py-1.5 pr-3 text-right font-mono-num">{fmt(p.todayCalls)}</td><td className="py-1.5 pr-3 text-right font-mono-num text-slate-200">{fmt(p.totalTokens)}</td><td className="py-1.5 text-right font-mono-num">{fmt(p.calls)}{p.unknownCalls>0&&<span className="text-amber-300"> (+{fmt(p.unknownCalls)} inconnus)</span>}</td></tr>)}</tbody></table></div>}
 </div>;
}

export default function AiUsagePanel(){
 const [data,setData]=useState(null),[error,setError]=useState('');
 async function load(){try{setData(await api('/api/admin/ai-usage'));setError('')}catch(e){setError(e.message)}}
 useEffect(()=>{load()},[]);
 return <section className="cyber-card p-4 space-y-3"><div className="flex flex-wrap justify-between items-center gap-2"><div><h3 className="text-sm font-semibold text-white">Tokens IA par utilisateur</h3><p className="text-xs text-slate-400">Compteur et seuil quotidien · fuseau Alger · {data?.day||'chargement…'}</p></div><button type="button" onClick={load} className="text-xs text-cyan-300 underline">Actualiser</button></div>
 <ProviderUsage />
 <p className="text-xs text-slate-400">Concerne les appels IA de l’application. Le compteur utilise les données du fournisseur ; si elles manquent, l’appel est signalé comme inconnu. Une limite active bloque ensuite les nouveaux appels de cet utilisateur pour la journée.</p>
 <p className="text-xs text-amber-300">Le seuil est vérifié avant chaque appel : le dernier appel peut le dépasser. Ce n’est pas un plafond de facturation garanti ; configurez aussi une limite chez le fournisseur.</p>
 {error&&<p role="alert" className="text-red-300 text-xs">{error}</p>}{data?.users.map(u=><LimitRow key={u.id} user={u} onSaved={load}/>)}
 </section>;
}
