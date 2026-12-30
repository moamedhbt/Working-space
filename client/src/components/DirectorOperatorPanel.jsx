import React,{useState} from 'react';
import OperateurView from './OperateurView';

export default function DirectorOperatorPanel({state,reload}) {
  const [selected,setSelected]=useState('');
  const operators=(state.users||[]).filter(u=>u.role==='operateur');
  const person=operators.find(u=>u.id===selected);
  return <section className="space-y-4">
    <header className="rounded-xl border border-cyan-800 bg-slate-900 p-4 space-y-2">
      <h2 className="text-lg font-semibold text-white">Postes opérateurs</h2>
      <p className="text-sm text-slate-300">Consultez le poste d’un opérateur sans vous connecter à son compte. Les actions restent effectuées et journalisées par le Directeur, après confirmation. Elles ne commandent pas physiquement la machine.</p>
      <label className="block text-sm text-slate-200">Choisir un opérateur
        <select aria-label="Choisir un opérateur" value={selected} onChange={e=>setSelected(e.target.value)} className="block w-full max-w-sm mt-1 p-2 rounded bg-slate-950 border border-slate-600 text-white">
          <option value="">Sélectionner un opérateur</option>{operators.map(u=><option key={u.id} value={u.id}>{u.nom}{u.actif?'':' · compte inactif'}</option>)}
        </select>
      </label>
      {person&&!person.actif&&<p className="text-amber-300 text-sm">Compte inactif : vérifiez son état et les affectations avant toute action.</p>}
    </header>
    {person&&<><p className="text-amber-200 text-sm">Vue Direction du poste de {person.nom} · Vous restez connecté comme Directeur.</p><OperateurView key={person.id} state={state} user={person} reload={reload} directorMode /></>}
  </section>;
}
