import React from 'react';

// Live snapshot, not a fabricated history or an AI-generated summary.
export default function DirectionDailySummary({state, onOpenPiece, onOpenChef}) {
  const active=(state.pieces||[]).filter(p=>!p.archived&&!['Clôturé','Refusé'].includes(p.statut));
  const purchases=active.filter(p=>p.statut==='À acheter');
  const validation=active.filter(p=>p.statut==='À valider');
  const blockedIds=new Set((state.stops||[]).filter(s=>s.statut==='Ouvert'&&s.pieceId).map(s=>s.pieceId));
  const blocked=active.filter(p=>blockedIds.has(p.id));
  const down=(state.machines||[]).filter(m=>m.actif&&m.enPanne);
  const stLate=active.flatMap(p=>(p.operations||[]).filter(o=>o.estSousTraitance&&o.sousTraitanceEnRetard&&o.statut!=='Terminée').map(o=>({p,o})));
  const stCostTotal=(state.pieces||[]).flatMap(p=>(p.operations||[]).filter(o=>o.estSousTraitance&&Number(o.coutSousTraitance)>0).map(o=>({p,o}))).reduce((s,{o})=>s+(Number(o.coutSousTraitance)||0),0);
  const today=new Intl.DateTimeFormat('fr-FR',{timeZone:'Africa/Algiers',weekday:'long',day:'numeric',month:'long'}).format(new Date());
  const groups=[{label:'OF avec arrêt ouvert',items:blocked},{label:'Achats en attente',items:purchases},{label:'Validations Direction',items:validation}];
  return <section aria-label="Bilan quotidien Direction" className="cyber-card p-4 space-y-3 border border-cyan-900/60">
    <div className="flex flex-wrap justify-between gap-2"><div><h2 className="text-sm font-semibold text-white">Bilan atelier · {today}</h2><p className="text-xs text-slate-400">Situation actuelle, pas un historique de la journée · arrêts limités aux 150 derniers enregistrés</p></div><button type="button" onClick={onOpenChef} className="text-xs text-cyan-300 underline">Ouvrir l’atelier</button></div>
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-2">{[...groups.map(g=>({label:g.label,value:g.items.length})),{label:'Machines en panne',value:down.length}].map(x=><div key={x.label} className="rounded-lg border border-slate-700 bg-slate-950/50 p-3"><div className="text-xl font-semibold text-white">{x.value}</div><div className="text-xs text-slate-400">{x.label}</div></div>)}</div>
    {groups.some(g=>g.items.length>0)&&<div className="flex flex-wrap gap-2">{groups.flatMap(g=>g.items.slice(0,3).map(p=><button type="button" key={`${g.label}-${p.id}`} onClick={()=>onOpenPiece(p)} className="rounded border border-slate-700 px-2 py-1 text-xs text-cyan-200 hover:border-cyan-400">{p.id} · {g.label}</button>))}</div>}
    {groups.some(g=>g.items.length>3)&&<p className="text-xs text-slate-400">Trois OF au maximum par catégorie sont affichés ici ; consultez l’atelier pour la liste complète.</p>}
    {stLate.length>0&&<p className="text-xs text-amber-300"><b>{stLate.length} sous-traitance(s) en retard :</b> {stLate.slice(0,4).map(({p,o})=>`${p.id} · ${o.libelle} (${o.sousTraitant||'sous-traitant'}, ${o.sousTraitanceRetardJours} j)`).join(' · ')}</p>}
    {stCostTotal>0&&<p className="text-xs text-slate-300">Coût de sous-traitance enregistré (tous OF) : <b>{stCostTotal.toLocaleString('fr-FR')} DZD</b>.</p>}
    {down.length>0&&<p className="text-xs text-amber-300">Machines signalées en panne : {down.map(m=>m.nom).join(', ')}.</p>}
  </section>;
}
