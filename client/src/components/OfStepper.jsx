import React from 'react';

// Frise « où en est l'OF » : 6 étapes simples, dans l'ordre réel de l'atelier.
// Étape faite = vert, étape en cours = cyan, à venir = gris.
function computeSteps(p) {
  const ops = p.operations || [];
  const allDone = ops.length > 0 && ops.every(o => o.statut === 'Terminée');
  const anyStarted = ops.some(o => o.statut !== 'En attente');
  const done = p.statut === 'Clôturé' || allDone;

  return [
    { key: 'cree', label: 'Créé', ok: true },
    { key: 'valide', label: 'Validé Direction', ok: p.validationDirection !== false },
    { key: 'etude', label: 'Étudié (BE)', ok: Boolean(p.beValide || p.beNonRequis) },
    { key: 'pret', label: 'Prêt atelier', ok: Boolean(p.chefValide) },
    { key: 'planifie', label: 'Planifié', ok: Boolean(p.planningValide) },
    { key: 'fini', label: 'Fini', ok: done, active: !done && anyStarted }
  ];
}

export default function OfStepper({ piece, compact = false }) {
  if (!piece) return null;
  const steps = computeSteps(piece);
  // la première étape non faite = « en cours »
  let currentIdx = steps.findIndex(s => !s.ok);
  if (currentIdx === -1) currentIdx = steps.length; // tout est fait

  return (
    <div className={`flex flex-wrap items-center gap-x-1 gap-y-1 ${compact ? 'text-[10px]' : 'text-[11px]'}`} aria-label={`Avancement de l'OF ${piece.id}`}>
      {steps.map((s, i) => {
        const isCurrent = i === currentIdx || (s.active && currentIdx === steps.length - 1);
        const state = s.ok ? 'done' : isCurrent ? 'current' : 'todo';
        const cls = state === 'done'
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
          : state === 'current'
            ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60 font-semibold'
            : 'bg-[#0B0F14] text-slate-400 border-[#1E2A38]';
        return (
          <React.Fragment key={s.key}>
            <span className={`px-1.5 py-0.5 rounded border whitespace-nowrap ${cls}`}>
              {s.ok ? '✓ ' : state === 'current' ? '● ' : '○ '}{s.label}
            </span>
            {i < steps.length - 1 && <span className="text-slate-600">›</span>}
          </React.Fragment>
        );
      })}
    </div>
  );
}
