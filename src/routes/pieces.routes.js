const express = require('express');
const fs = require('fs');
const path = require('path');
const {
  UPLOADS_DIR,
  queryAll,
  queryOne,
  runSql,
  transaction,
  logAudit,
  logPieceEvent,
  getSettings,
  getNextOfId,
  nextRevisionLabel,
  computeOpPlannedMin,
  syncPieceFromOperations,
  getEnrichedPieces,
  getEnrichedPannes,
  getEnrichedStops,
  getMaintenanceLogs
} = require('../db/database');
const { analyzeScheduleAndAI } = require('../services/scheduler');
const { createProposal } = require('../services/workshopPlanner');
const { MATERIALS, computeMaterialEstimate } = require('../services/materialEstimate');
const { analyzePlanDocument, refineCadSpecWithAI } = require('../services/planAnalyzer');
const { auth, requireRole } = require('../middleware/auth');
const uploadGuard = require('../services/uploadGuard');
const { mayOperate,readRelay } = require('../services/operationRelay');

const router = express.Router();
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const ALLOWED_UPLOAD_EXTS = new Set([
  '.jpg', '.jpeg', '.png', '.webp',
  '.pdf', '.dxf',
  '.stl', '.step', '.stp',
  '.nc', '.tap', '.gcode', '.txt'
]);

const TEXT_PREVIEW_EXTS = new Set(['.nc', '.tap', '.gcode', '.txt']);

async function resolveMachineId(machineId, machineName) {
  if (machineId) {
    const m = await queryOne('SELECT id FROM machines WHERE id = ?', [machineId]);
    if (m) return m.id;
  }
  if (machineName) {
    const m = await queryOne('SELECT id FROM machines WHERE nom = ?', [machineName]);
    if (m) return m.id;
  }
  return null;
}

async function resolveOperateurId(operateurId, operateurName) {
  if (operateurId) {
    const u = await queryOne('SELECT id FROM users WHERE id = ?', [operateurId]);
    if (u) return u.id;
  }
  if (operateurName) {
    const u = await queryOne('SELECT id FROM users WHERE nom = ?', [operateurName]);
    if (u) return u.id;
  }
  return null;
}

function parseMinutesDiff(debutStr, finStr) {
  if (!debutStr || !finStr || !debutStr.includes(':') || !finStr.includes(':')) return 0;
  const [h1, m1] = debutStr.split(':').map(Number);
  const [h2, m2] = finStr.split(':').map(Number);
  if ([h1, m1, h2, m2].some(n => !Number.isFinite(n))) return 0;
  const diff = (h2 * 60 + m2) - (h1 * 60 + m1);
  return diff > 0 ? diff : 0;
}

async function incrementMachineHours(machineId, minutes) {
  if (!machineId || !minutes || minutes <= 0) return;
  const deltaH = Number((minutes / 60).toFixed(3));
  await runSql('UPDATE machines SET heuresCompteur = COALESCE(heuresCompteur, 0) + ? WHERE id = ?', [deltaH, machineId]);
}

// ---------- Répercussion des rebuts sur l'étape suivante ----------
// Quand une étape se termine avec trop peu de pièces bonnes, l'étape suivante ne doit
// plus attendre la quantité d'origine : elle attend le nombre réel de pièces bonnes.
// (Le temps prévu d'une étape « réglage + N × unitaire » est recalculé en conséquence ;
//  un temps fixe saisi à la main n'est pas touché.)
async function cascadeShortfallAfterFinish(pieceId, finishedOp, qBonne) {
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [pieceId]);
  if (!piece) return { shortfall: 0, next: null };
  const prevQty = Number(piece.quantitePrevue) || 0;
  const shortfall = Math.max(0, prevQty - Math.max(0, Number(qBonne) || 0));
  if (shortfall <= 0) return { shortfall: 0, next: null };
  const nextOp = await queryOne(
    'SELECT * FROM operations WHERE pieceId = ? AND (ordre > ? OR (ordre = ? AND rowid > (SELECT rowid FROM operations WHERE id = ?))) ORDER BY ordre, rowid LIMIT 1',
    [pieceId, finishedOp.ordre, finishedOp.ordre, finishedOp.id]
  );
  if (!nextOp) return { shortfall, next: null };
  let newPlanned = nextOp.tempsPrevuMin;
  if (Number(nextOp.tempsUnitaireMin) > 0) {
    newPlanned = computeOpPlannedMin(nextOp.tempsReglageMin, nextOp.tempsUnitaireMin, qBonne, nextOp.tempsPrevuMin);
  }
  return { shortfall, next: nextOp, newPlanned, nextQty: Math.max(0, Number(qBonne) || 0) };
}

// Les quantités sont cumulées. Une pièce bonne ne peut dépasser la quantité
// attendue de cette étape (qui peut être inférieure à celle de l'OF après rebut).
function checkedOperationQuantities(op,piece,goodInput,rejectInput) {
  const read=v=>{
    if(typeof v==='string' && /^\d+$/.test(v.trim()))v=Number(v.trim());
    return typeof v==='number' && Number.isSafeInteger(v) && v>=0 && v<=1000000?v:null;
  };
  const good=read(goodInput),reject=read(rejectInput);
  const expected=Number(op.quantiteAttendue)>0?Number(op.quantiteAttendue):Number(piece.quantitePrevue);
  if(good===null || reject===null)return {error:'Les quantités doivent être des entiers positifs ou nuls.'};
  if(!Number.isSafeInteger(expected)||expected<=0)return {error:'Quantité attendue de l’étape indisponible.'};
  if(good>expected)return {error:`La quantité de pièces bonnes dépasse les ${expected} pièces attendues à cette étape.`};
  if(op.remainingEstimateJson){let meta;try{meta=JSON.parse(op.remainingEstimateJson)}catch{return {error:'Estimation restante invalide : contactez la Direction.'}}if(!Number.isSafeInteger(meta.baseCompleted)||good<meta.baseCompleted)return {error:'La quantité est inférieure à l’avancement confirmé au départ : vérifiez avant correction.'};}
  // Les rebuts peuvent dépasser le solde théorique si des pièces supplémentaires
  // ont été engagées ; ne pas inventer une règle de stock non renseignée.
  return {good,reject};
}

async function runOperationAction(op, piece, action, body, reqUser) {
  const b = body || {};
  if (piece.trashedatms) return {status:409,error:'OF dans la corbeille.'};
  const canOperate = mayOperate(op,reqUser);
  if (!canOperate) {
    return { status: 403, error: 'Cette opération est affectée à un autre opérateur' };
  }

  const now = Date.now();
  const elapsedSegment = op.startedAt > 0 ? Math.max(1, Math.round((now - op.startedAt) / 60000)) : 0;

  if (action === 'start' || action === 'op-start') {
    if (piece.statut === 'Clôturé' || piece.statut === 'Refusé') return { status: 400, error: 'OF clôturé ou refusé : démarrage impossible' };
    if (!piece.validationDirection) return { status: 400, error: 'Validation Direction manquante' };
    if (!piece.beValide && !piece.beNonRequis) return { status: 400, error: 'Validation BE manquante' };
    if (!piece.chefValide) return { status: 400, error: 'Validation du chef manquante' };
    if (!piece.planningValide) return { status: 400, error: 'Planning non publié par le chef ou la Direction' };
    const gate=require('../services/materialStagePolicy').materialGate(op);if(!gate.ready)return {status:400,error:gate.reason};
    if (op.estSousTraitance) return { status: 400, error: 'Opération sous-traitée : utilisez le suivi de sous-traitance' };
    if (op.statut === 'En cours') return { status: 400, error: 'Cette opération est déjà en cours' };
    if (!['En attente', 'En pause'].includes(op.statut)) return { status: 400, error: 'Cette opération ne peut pas être démarrée dans son état actuel' };
    const machine = op.machineId && await queryOne('SELECT * FROM machines WHERE id = ?', [op.machineId]);
    if (!machine || !machine.actif) return { status: 400, error: 'Machine manquante ou inactive' };
    if (machine.enPanne) return { status: 400, error: 'Machine en panne : résolution nécessaire avant démarrage' };
    const localNow = new Intl.DateTimeFormat('sv-SE', {timeZone:'Africa/Algiers', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).format(new Date());
    const unavailable = await queryOne(`SELECT resourceType, reason FROM planning_unavailability
      WHERE ((resourceType = 'machine' AND resourceId = ?) OR (resourceType = 'operator' AND resourceId = ?))
      AND (startDate || ' ' || startTime) <= ? AND (endDate || ' ' || endTime) > ? LIMIT 1`,
      [op.machineId, reqUser.role === 'operateur' ? reqUser.id : op.operateurId, localNow, localNow]);
    if (unavailable) return {status:400,error:`${unavailable.resourceType === 'machine' ? 'Machine' : 'Opérateur'} indisponible${unavailable.reason ? ' : '+unavailable.reason : ''}`};
    const occupying = await queryOne("SELECT id FROM operations WHERE machineId = ? AND statut = 'En cours' AND id != ? LIMIT 1", [machine.id, op.id]);
    if (occupying) return { status: 400, error: 'Machine déjà occupée par une autre opération en cours' };
    const stop = await queryOne("SELECT categorie FROM operation_stops WHERE operationId = ? AND statut = 'Ouvert' LIMIT 1", [op.id]);
    if (stop) return { status: 400, error: `Blocage non résolu : ${stop.categorie}` };
    const previous = await queryOne("SELECT libelle FROM operations WHERE pieceId = ? AND (ordre < ? OR (ordre = ? AND rowid < (SELECT rowid FROM operations WHERE id = ?))) AND statut != 'Terminée' ORDER BY ordre, rowid LIMIT 1", [piece.id, op.ordre, op.ordre, op.id]);
    if (previous) return { status: 400, error: `Opération précédente non terminée : ${previous.libelle}` };
    if (!piece.chuteDispo && !piece.achatFait) {
      return { status: 400, error: 'Matière non disponible : achat à valider avant démarrage' };
    }
    if (op.statut === 'Terminée') {
      return { status: 400, error: 'Cette opération est déjà terminée' };
    }
    const isResume = op.statut === 'En pause' || op.statut === 'Panne machine';
    const photoDebut = b.photoUrl || op.photoDebut || 'ok';
    const startError=await transaction(async () => {
      // Réserver toutes les personnes d'un relais, sans supposer qui est présent.
      // Les verrous utilisateur sérialisent deux démarrages concurrents sur des machines différentes.
      const relay=readRelay(op.relaisJson);
      if(op.relaisJson && relay.length!==2)return 'Configuration du relais invalide.';
      const ids=[...new Set([op.operateurId,...relay.map(s=>s.operatorId)].filter(Boolean))].sort();
      if(!ids.length)return 'Aucun opérateur affecté à cette opération.';
      for(const id of ids)if(!await queryOne("SELECT id FROM users WHERE id=? AND role='operateur' AND actif=1 FOR UPDATE",[id]))return 'Opérateur affecté inactif ou introuvable.';
      const lockedMachine=await queryOne('SELECT * FROM machines WHERE id=? FOR UPDATE',[op.machineId]);
      const current=await queryOne('SELECT * FROM operations WHERE id=? FOR UPDATE',[op.id]);
      const lockedPiece=await queryOne('SELECT * FROM pieces WHERE id=? FOR UPDATE',[piece.id]);
      if(!lockedPiece || lockedPiece.trashedatms || !lockedPiece.planningValide)return 'OF indisponible ou planning à vérifier.';
      if(!current||!['En attente','En pause'].includes(current.statut)||current.machineId!==op.machineId||current.operateurId!==op.operateurId||current.relaisJson!==op.relaisJson)return 'Opération modifiée : actualisez et réessayez.';
      const lockedGate=require('../services/materialStagePolicy').materialGate(current);if(!lockedGate.ready)return lockedGate.reason;
      const hasMaterialStages=await queryOne("SELECT id FROM operations WHERE pieceid=? AND materialrequirementjson<>'' LIMIT 1",[piece.id]);
      if(hasMaterialStages){const published=await queryOne('SELECT * FROM planning_published_segments WHERE opid=?',[op.id]);if(!published||published.fingerprint!==require('../services/segmentFingerprint')(current))return 'Cette étape ne possède pas de créneau publié valide ; recalculez le planning.';}
      if(!lockedMachine||!lockedMachine.actif||lockedMachine.enPanne)return 'Machine indisponible.';
      const active=await queryAll("SELECT id,machineId,operateurId,relaisJson FROM operations WHERE statut='En cours' AND id<>?",[op.id]);
      if(active.some(other=>other.machineId===op.machineId))return 'Machine déjà occupée par une autre opération en cours.';
      if(active.some(other=>{const r=readRelay(other.relaisJson);return [other.operateurId,...r.map(x=>x.operatorId)].some(id=>ids.includes(id))}))return 'Un opérateur affecté travaille déjà sur une autre opération en cours. Mettez-la en pause avant de démarrer.';
      await runSql("UPDATE operations SET statut = 'En cours', photoDebut = ?, startedAt = ? WHERE id = ?",[photoDebut,now,op.id]);
      if (photoDebut && (!piece.photoDebut || piece.photoDebut === 'ok')) await runSql('UPDATE pieces SET photoDebut = ? WHERE id = ?', [photoDebut, piece.id]);
      await syncPieceFromOperations(piece.id);return null;
    });
    if(startError)return {status:409,error:startError};
    await logAudit(reqUser, isResume ? 'REPRISE' : 'DÉMARRAGE', `${piece.id} · ${op.libelle}`);
    await logPieceEvent(piece.id, reqUser, isResume ? 'reprise' : 'demarrage', isResume ? `Reprise : ${op.libelle}` : `Démarrage : ${op.libelle}`, '');
    return { status: 200, ok: true };
  }

  if (action === 'pause') {
    if (op.statut !== 'En cours') {
      return { status: 400, error: "L'opération n'est pas en cours" };
    }
    const newTotal = (op.tempsReelMin || 0) + elapsedSegment;
    await transaction(async () => {
      await runSql(
        "UPDATE operations SET statut = 'En pause', tempsReelMin = ?, startedAt = 0 WHERE id = ?",
        [newTotal, op.id]
      );
      await incrementMachineHours(op.machineId, elapsedSegment);
      await syncPieceFromOperations(piece.id);
    });
    await logAudit(reqUser, 'PAUSE', `${piece.id} · ${op.libelle} (cumul ${newTotal} min)`);
    return { status: 200, ok: true, tempsReelMin: newTotal };
  }

  if (action === 'panne') {
    const motif = (b.motif || '').trim() || 'Panne non précisée';
    const addMin = op.statut === 'En cours' ? elapsedSegment : 0;
    const newTotal = (op.tempsReelMin || 0) + addMin;
    const panneId = 'pan_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    await transaction(async () => {
      await runSql(
        "UPDATE operations SET statut = 'Panne machine', tempsReelMin = ?, startedAt = 0 WHERE id = ?",
        [newTotal, op.id]
      );
      await incrementMachineHours(op.machineId, addMin);
      if (op.machineId) {
        await runSql('UPDATE machines SET enPanne = 1 WHERE id = ?', [op.machineId]);
      }
      await runSql(
        `INSERT INTO pannes (id, machineId, pieceId, operationId, declareParId, declarePar, motif, statut, dureeArretMin, createdAtMs, createdAt)
         VALUES (?,?,?,?,?,?,?,'Ouverte',0,?,?)`,
        [panneId, op.machineId || null, piece.id, op.id, reqUser.id, reqUser.nom, motif, now, new Date().toLocaleString('fr-FR')]
      );
      await syncPieceFromOperations(piece.id);
    });
    await logAudit(reqUser, 'PANNE SIGNALÉE', `${piece.id} · ${op.libelle} — ${motif}`);
    return { status: 200, ok: true, panneId };
  }

  if (action === 'progress') {
    const quantities=checkedOperationQuantities(op,piece,b.quantiteBonne ?? op.quantiteBonne ?? 0,b.quantiteRebut ?? op.quantiteRebut ?? 0);
    if(quantities.error)return {status:400,error:quantities.error};
    const qBonne=quantities.good,qRebut=quantities.reject;
    const motifRebut = b.motifRebut !== undefined ? String(b.motifRebut).trim() : (op.motifRebut || '');
    await transaction(async () => {
      const lockedOps=await queryAll('SELECT * FROM operations WHERE pieceid=? ORDER BY id FOR UPDATE',[piece.id]);
      const fresh=lockedOps.find(x=>x.id===op.id);
      const lockedPiece=await queryOne('SELECT * FROM pieces WHERE id=? FOR UPDATE',[piece.id]);
      if(!fresh||!lockedPiece||lockedPiece.trashedatms||!mayOperate(fresh,reqUser)||fresh.statut!==op.statut||Number(fresh.quantiteBonne)!==Number(op.quantiteBonne)||Number(fresh.quantiteRebut)!==Number(op.quantiteRebut)||(fresh.remainingEstimateJson||'')!==(op.remainingEstimateJson||'')) throw Object.assign(new Error('L’avancement a changé : actualisez avant de réessayer.'),{status:409});
      const checked=checkedOperationQuantities(fresh,lockedPiece,qBonne,qRebut);
      if(checked.error)throw Object.assign(new Error(checked.error),{status:409});
      await runSql(
        'UPDATE operations SET quantiteBonne = ?, quantiteRebut = ?, motifRebut = ? WHERE id = ?',
        [qBonne, qRebut, motifRebut, op.id]
      );
      await syncPieceFromOperations(piece.id);
    });
    await logAudit(reqUser, 'AVANCEMENT PARTIEL', `${piece.id} · ${op.libelle} (${qBonne} bonnes, ${qRebut} NC)`);
    return { status: 200, ok: true };
  }

  if (action === 'finish' || action === 'op-finish') {
    if (op.statut === 'Terminée') return { status: 400, error: 'Cette opération est déjà terminée' };
    if (['Clôturé', 'Refusé'].includes(piece.statut)) return { status: 400, error: 'OF clôturé ou refusé' };
    const previous = await queryOne("SELECT libelle FROM operations WHERE pieceId = ? AND (ordre < ? OR (ordre = ? AND rowid < (SELECT rowid FROM operations WHERE id = ?))) AND statut != 'Terminée' ORDER BY ordre, rowid LIMIT 1", [piece.id, op.ordre, op.ordre, op.id]);
    if (previous) return { status: 400, error: `Opération précédente non terminée : ${previous.libelle}` };
    if (op.estSousTraitance && !['directeur','chef'].includes(reqUser.role)) return { status: 403, error: 'Retour de sous-traitance réservé au chef ou à la Direction' };
    if (op.estSousTraitance && (!piece.validationDirection || (!piece.beValide && !piece.beNonRequis) || !piece.chefValide)) return { status: 400, error: 'Validations Direction, BE et chef requises pour enregistrer le retour de sous-traitance' };
    if (!op.estSousTraitance && op.statut !== 'En cours') return { status: 400, error: 'Démarrez ou reprenez l’opération avant de la terminer' };
    const addMin = op.statut === 'En cours' ? elapsedSegment : 0;
    const newTotal = (op.tempsReelMin || 0) + addMin;
    const finalMins = newTotal > 0 ? newTotal : Math.max(1, op.tempsPrevuMin || 1);
    const expected=Number(op.quantiteAttendue)>0?Number(op.quantiteAttendue):Number(piece.quantitePrevue);
    const quantities=checkedOperationQuantities(op,piece,b.quantiteBonne ?? b.quantiteRealisee ?? expected,b.quantiteRebut ?? 0);
    if(quantities.error)return {status:400,error:quantities.error};
    const qBonne=quantities.good,qRebut=quantities.reject;
    const nextProgress=await queryOne('SELECT quantitebonne,remainingestimatejson FROM operations WHERE pieceid=? AND ordre>? ORDER BY ordre,rowid LIMIT 1',[piece.id,op.ordre]);
    if(nextProgress?.remainingEstimateJson && qBonne<Number(nextProgress.quantiteBonne))return {status:409,error:'La quantité de l’étape suivante est supérieure au résultat déclaré : vérifiez les deux étapes avant de terminer.'};
    const motifRebut = (b.motifRebut || '').trim();
    const photoFin = b.photoUrl || op.photoFin || 'ok';
    // Coût de sous-traitance (DZD) : facultatif, saisi au retour de la pièce.
    const coutSousTraitance = op.estSousTraitance
      ? (b.coutSousTraitance !== undefined && b.coutSousTraitance !== null && b.coutSousTraitance !== ''
          ? Math.max(0, Number(b.coutSousTraitance) || 0)
          : (Number(op.coutSousTraitance) || 0))
      : (Number(op.coutSousTraitance) || 0);

    await transaction(async () => {
      await runSql(
        `UPDATE operations
         SET statut = 'Terminée', tempsReelMin = ?, startedAt = 0,
             quantiteBonne = ?, quantiteRebut = ?, motifRebut = ?, photoFin = ?, coutSousTraitance = ?
         WHERE id = ?`,
        [finalMins, qBonne, qRebut, motifRebut, photoFin, coutSousTraitance, op.id]
      );
      await incrementMachineHours(op.machineId, addMin > 0 ? addMin : (op.tempsReelMin === 0 ? finalMins : 0));
      if (photoFin && photoFin !== 'ok') {
        await runSql('UPDATE pieces SET photoFin = ? WHERE id = ?', [photoFin, piece.id]);
      }
      if (motifRebut) {
        const existingNotes = piece.notesQualite ? `${piece.notesQualite} | ` : '';
        await runSql('UPDATE pieces SET notesQualite = ? WHERE id = ?', [`${existingNotes}${op.libelle}: ${qRebut} rebut(s) (${motifRebut})`, piece.id]);
      }
      await syncPieceFromOperations(piece.id);
    });
    await logAudit(
      reqUser,
      'OPÉRATION TERMINÉE',
      `${piece.id} · ${op.libelle} (${qBonne} bonnes${qRebut > 0 ? `, ${qRebut} rebuts` : ''} en ${finalMins} min)`
    );
    await logPieceEvent(
      piece.id,
      reqUser,
      'op_terminee',
      `Opération terminée : ${op.libelle}`,
      `${qBonne} bonnes${qRebut > 0 ? `, ${qRebut} rebuts (${motifRebut || '—'})` : ''} · ${finalMins} min${op.estSousTraitance && coutSousTraitance > 0 ? ` · coût sous-traitance ${coutSousTraitance} DZD` : ''}`
    );

    // Répercussion des rebuts : l'étape suivante attend les pièces réellement bonnes.
    let cascade = { shortfall: 0, next: null };
    try {
      cascade = await cascadeShortfallAfterFinish(piece.id, op, qBonne);
      if (cascade.next) {
        await transaction(async () => {
          await runSql('UPDATE operations SET quantiteAttendue = ? WHERE id = ?', [cascade.nextQty, cascade.next.id]);
          if (Number(cascade.next.tempsUnitaireMin) > 0 && Number.isFinite(Number(cascade.newPlanned)) && Number(cascade.newPlanned) !== Number(cascade.next.tempsPrevuMin)) {
            await runSql('UPDATE operations SET tempsPrevuMin = ? WHERE id = ?', [cascade.newPlanned, cascade.next.id]);
          }
          await syncPieceFromOperations(piece.id);
        });
        await logPieceEvent(
          piece.id,
          reqUser,
          'rebut_report',
          `Rebut répercuté sur l'étape suivante : ${cascade.next.libelle}`,
          `${cascade.nextQty} pièce(s) bonne(s) au lieu de ${Number(piece.quantitePrevue) || 0} — l'étape suivante attend ${cascade.nextQty} pièce(s)`
        );
      }
    } catch (e) {
      console.warn('Répercussion des rebuts non appliquée :', e.message);
    }

    return {
      status: 200, ok: true, tempsReelMin: finalMins,
      nextOperationQuantiteAttendue: cascade.next ? cascade.nextQty : null,
      nextOperationLibelle: cascade.next ? cascade.next.libelle : null,
      shortfall: cascade.shortfall || 0
    };
  }

  return { status: 404, error: 'Action opération inconnue' };
}

router.get('/state', auth, async (req, res) => {
  const users = await queryAll('SELECT id, nom, username, role, actif FROM users ORDER BY role, nom');
  const machines = await queryAll('SELECT * FROM machines ORDER BY nom');
  const pieces = await getEnrichedPieces();
  const pannes = await getEnrichedPannes();
  const stops = await getEnrichedStops();
  const settings = await getSettings();
  const maintenanceLogs = ['directeur', 'chef'].includes(req.user.role) ? await getMaintenanceLogs() : [];
  const auditLogs = ['directeur', 'chef'].includes(req.user.role)
    ? await queryAll('SELECT * FROM audit_logs ORDER BY rowid DESC LIMIT 100')
    : [];

  const analysis = analyzeScheduleAndAI(pieces, machines, users, pannes, settings);

  // Planning alerts come from the same constraint engine as the chef's draft.
  // Analytics below remain historical workshop indicators, not a second planning source.
  let planningConflicts = [];
  try {
    const preview = createProposal({pieces,machines,users,settings,unavailable:await queryAll('SELECT * FROM planning_unavailability')});
    planningConflicts = [
      ...preview.blockers.map(text=>({type:'blocage',severity:'high',text})),
      ...preview.warnings.map(text=>({type:'prevision',severity:'medium',text}))
    ];
  } catch(err) {
    planningConflicts = [{type:'planning',severity:'high',text:`Calcul du planning indisponible : ${err.message}`}];
  }

  // Add stop cause breakdown to analytics
  const stopsByCat = { panne: 0, outil: 0, matiere: 0, plan_be: 0, pause: 0 };
  for (const s of stops) {
    if (stopsByCat[s.categorie] !== undefined) {
      stopsByCat[s.categorie] += (s.dureeMin || 0);
    }
  }
  analysis.analytics.stopsByCategoryMin = stopsByCat;
  analysis.analytics.openStopsCount = stops.filter(s => s.statut === 'Ouvert').length;

  // Pricing is a Direction-only field; do not rely on the UI to hide it.
  const visiblePieces = req.user.role === 'directeur' ? pieces : pieces.map(p => {
    const { prixFinal, prixEstime, ...safe } = p;
    return { ...safe, events: (p.events || []).map(event => event.eventType === 'cloture' ? { ...event, details: '' } : event) };
  });
  const visibleAudit = req.user.role === 'directeur' ? auditLogs : auditLogs.map(entry => entry.action === 'CLÔTURE' ? { ...entry, details: 'Dossier clôturé' } : entry);

  res.json({
    currentUser: req.user,
    users,
    machines,
    pieces: visiblePieces,
    pannes,
    stops,
    settings,
    maintenanceLogs,
    auditLogs: visibleAudit,
    conflicts: planningConflicts,
    aiRecommendations: [],
    analytics: analysis.analytics
  });
});

// Création d'un OF — logique partagée par la route POST /pieces et par l'assistant IA.
// Renvoie { ok, id, validationDirection } ou { error, status }.
async function createPieceFromInput(req, b, options = {}) {
  const manualReprise = !!b.repriseDeclaree;
  let manual = null;
  if (manualReprise) {
    const validated = require('../services/manualReprise').validateManualReprise(b);
    if (validated.error) return validated;
    manual = validated.values;
    options = {...options, assistantSafe:true, initialSuivi:manual, aiRequestKey:b.cleReprise};
    b = {...b, nom:manual.nom, client:manual.client, matiere:manual.matiere, delai:manual.delai,
      estRepriseEnCours:true, typeMachine:'', machineId:'', operateurId:'', quantiteDejaRealisee:0,
      tempsDejaPasseMin:0, tempsReglageMin:0, tempsUnitaireMin:0, tempsPrevuMin:0, statutInitial:'Prêt atelier'};
  }
  if (!b.nom || !String(b.nom).trim()) {
    return { error: 'Le nom de la pièce est requis', status: 400 };
  }

  const requestedType = b.typeMachine === undefined ? '' : typeof b.typeMachine === 'string' ? b.typeMachine.trim() : null;
  if (requestedType === null || requestedType.length > 150 || (requestedType && !await queryOne('SELECT id FROM machines WHERE actif=1 AND type=?',[requestedType]))) return { error: 'Type de machine actif invalide.', status: 400 };
  const id = await getNextOfId();
  const defaultMach = requestedType ? await queryOne('SELECT id FROM machines WHERE actif = 1 AND type = ? ORDER BY id LIMIT 1',[requestedType]) : await queryOne('SELECT id FROM machines WHERE actif = 1 ORDER BY id LIMIT 1');
  const defaultOp = await queryOne("SELECT id FROM users WHERE role = 'operateur' AND actif = 1 ORDER BY id LIMIT 1");

  const requestedMachine = await resolveMachineId(b.machineId, b.machine);
  const matchingMachine = requestedMachine && (!requestedType || await queryOne('SELECT id FROM machines WHERE id=? AND type=? AND actif=1',[requestedMachine,requestedType]));
  if (b.estRepriseEnCours && requestedType && !matchingMachine) return { error: 'Pour une reprise, choisissez la machine réelle du type indiqué.', status: 400 };
  const machineId = (matchingMachine ? requestedMachine : null) || (options.assistantSafe || b.machineId === '' ? null : (defaultMach?.id || null));
  const operateurId = await resolveOperateurId(b.operateurId, b.operateur) || (options.assistantSafe || b.operateurId === '' ? null : (defaultOp?.id || null));
  const quantitePrevue = Math.max(1, parseInt(b.quantitePrevue || 10, 10) || 10);
  const tempsReglageMin = Math.max(0, parseInt(b.tempsReglageMin ?? 15, 10) || 0);
  const tempsUnitaireMin = Math.max(0, Number(b.tempsUnitaireMin ?? 0) || 0);
  const tempsPrevuMin = manualReprise ? 0 : computeOpPlannedMin(tempsReglageMin, tempsUnitaireMin, quantitePrevue, b.tempsPrevuMin || 120);
  const estReprise = !!b.estRepriseEnCours;
  const chuteDispo = manualReprise ? (manual.matiereStatut === 'pret' ? 1 : 0) : estReprise ? 1 : (b.chuteDispo ? 1 : 0);
  const achatFait = manualReprise ? 0 : estReprise ? 1 : (b.matiereDispo ? 1 : 0);
  const urgence = ['Critique', 'Urgent', 'Normal'].includes(b.urgence) ? b.urgence : 'Normal';
  const delai = b.delai || (options.assistantSafe || b.delai === '' ? null : new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10));
  const validationDirection = req.user.role === 'directeur' ? 1 : 0;
  const beNonRequis = b.beNonRequis ? 1 : 0;
  const beValide = manualReprise ? (manual.beStatut === 'pret' ? 1 : 0) : estReprise ? 1 : 0;
  const chefValide = manualReprise ? 0 : estReprise ? 1 : 0;
  const planningValide = 0;

  const qDeja = estReprise ? Math.min(quantitePrevue, Math.max(0, parseInt(b.quantiteDejaRealisee || 0, 10) || 0)) : 0;
  const tDeja = estReprise ? Math.max(0, parseInt(b.tempsDejaPasseMin || 0, 10) || 0) : 0;
  const repriseStatut = ['En cours', 'Prêt atelier', 'En pause', 'À clôturer'].includes(b.statutInitial) ? b.statutInitial : 'En cours';

  let statut = 'À planifier';
  if (validationDirection === 0) statut = 'À valider';
  else if (manualReprise) statut = 'À planifier';
  else if (estReprise) statut = repriseStatut;
  else if (b.matiereDispo === false) statut = 'À acheter';

  const opInitialStatut =
    validationDirection === 0 ? 'En attente' :
    (!estReprise || manualReprise) ? 'En attente' :
    repriseStatut === 'À clôturer' ? 'Terminée' :
    repriseStatut === 'En cours' ? 'En cours' :
    repriseStatut === 'En pause' ? 'En pause' : 'En attente';

  const maxOrder = (await queryOne('SELECT COALESCE(MAX(ordrePlanning), 0) AS m FROM pieces')).m;
  const nowStr = new Date().toLocaleString('fr-FR');

  let duplicateId = null;
  await transaction(async () => {
    if(options.aiRequestKey){
      const claimed=await queryOne('INSERT INTO ai_new_of_requests (requestkey,userid,pieceid,createdat) VALUES (?,?,?,?) ON CONFLICT (requestkey) DO NOTHING RETURNING requestkey',[options.aiRequestKey,req.user.id,id,Date.now()]);
      if(!claimed){const previous=await queryOne('SELECT userid,pieceid FROM ai_new_of_requests WHERE requestkey=?',[options.aiRequestKey]);if(!previous||previous.userId!==req.user.id)throw Object.assign(new Error('Confirmation indisponible.'),{status:403});if(!previous.pieceId)throw Object.assign(new Error('État de confirmation incertain : vérifiez les commandes avant de réessayer.'),{status:409});duplicateId=previous.pieceId;return;}
    }
    await runSql(
      `INSERT INTO pieces (
        id, nom, client, quantitePrevue, quantiteRealisee, delai, urgence, statut,
        machineId, operateurId, matiere, chuteDispo, achatFait, fournisseur, outils,
        tempsPrevuMin, tempsReelMin, startedAt, planningValide, ordrePlanning,
        typeMachine, createdById, createdBy, createdByRole,
        validationDirection, beValide, beNonRequis, chefValide, estRepriseEnCours, createdAt
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        String(b.nom).trim(),
        (b.client || (manualReprise ? 'À préciser' : 'Client Standard')).trim(),
        quantitePrevue,
        qDeja,
        delai,
        urgence,
        statut,
        machineId,
        operateurId,
        (b.matiere || 'À définir').trim(),
        chuteDispo,
        achatFait,
        (b.fournisseur || 'À définir').trim(),
        (b.outils || 'À définir').trim(),
        tempsPrevuMin,
        tDeja,
        opInitialStatut === 'En cours' ? Date.now() : 0,
        planningValide,
        maxOrder + 1,
        requestedType,
        req.user.id,
        req.user.nom,
        req.user.role,
        validationDirection,
        beValide,
        beNonRequis,
        chefValide,
        estReprise ? 1 : 0,
        nowStr
      ]
    );

    const opsInput = Array.isArray(b.operations) && b.operations.length > 0
      ? b.operations
      : [{ libelle: 'Usinage principal', machineId, operateurId, tempsReglageMin, tempsUnitaireMin, tempsPrevuMin, machineTypeRequis: (b.estRepriseEnCours || matchingMachine) ? '' : requestedType }];

    for (let idx = 0; !manualReprise && idx < opsInput.length; idx++) {
      const op = opsInput[idx];
      const isExternal = options.assistantSafe && op.estSousTraitance === true;
      const opMachId = isExternal ? null : (await resolveMachineId(op.machineId, op.machine) || machineId);
      const opUserId = isExternal ? null : (await resolveOperateurId(op.operateurId, op.operateur) || operateurId);
      const reg = Math.max(0, parseInt(op.tempsReglageMin ?? tempsReglageMin, 10) || 0);
      const unit = Math.max(0, Number(op.tempsUnitaireMin ?? tempsUnitaireMin) || 0);
      const planned = isExternal ? 0 : computeOpPlannedMin(reg, unit, quantitePrevue, op.tempsPrevuMin || tempsPrevuMin);
      const isFirst = idx === 0;
      await runSql(
        `INSERT INTO operations (
          id, pieceId, ordre, libelle, machineId, operateurId, machineTypeRequis,
          tempsReglageMin, tempsUnitaireMin, tempsPrevuMin, tempsReelMin,
          startedAt, statut, quantiteBonne, estSousTraitance
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          `op_${id}_${(idx + 1) * 10}_${Math.floor(Math.random() * 1000)}`,
          id,
          (idx + 1) * 10,
          (op.libelle || `Opération ${idx + 1}`).trim(),
          opMachId,
          opUserId,
          typeof op.machineTypeRequis === 'string' && await queryOne('SELECT id FROM machines WHERE type=? AND actif=1',[op.machineTypeRequis]) ? op.machineTypeRequis : '',
          reg,
          unit,
          planned,
          isFirst ? tDeja : 0,
          isFirst && opInitialStatut === 'En cours' ? Date.now() : 0,
          isFirst ? opInitialStatut : 'En attente',
          isFirst ? qDeja : 0,
          isExternal ? 1 : 0
        ]
      );
    }

    if (options.assistantSafe && options.initialSuivi) {
      const d=options.initialSuivi;
      const checked=require('../services/intakeQuantities').validateIntakeQuantities({total:quantitePrevue,usinees:d.usinees,finies:d.finies,livrees:d.livrees});
      if(checked.error)throw Object.assign(new Error(checked.error),{status:400});
      const q=checked.values;
      await runSql('INSERT INTO of_suivi_declare (pieceid,quantiteusinee,quantitefinie,quantitelivree,etape,indicationsoperateurs,delaiestime,updatedatms,updatedbyid,datedebutdeclaree) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [id,q.usinees,q.finies,q.livrees,String(d.etape||'').slice(0,500),String(d.operateurs||'').slice(0,500),String(d.delaiEstime||'').slice(0,160),Date.now(),req.user.id,String(d.dateDebutDeclaree||'')]);
      if (manualReprise) await runSql('UPDATE of_suivi_declare SET reprisejson=? WHERE pieceid=?', [JSON.stringify({machine:manual.machine,tempsPasseMin:manual.tempsPasseMin,tempsRestantMin:manual.tempsRestantMin,matiereStatut:manual.matiereStatut,beStatut:manual.beStatut}),id]);
    }

    // Save optional client drawing (photo or PDF) in /uploads/<OF-ID>/client/
    if (b.clientFile && b.clientFile.filename && b.clientFile.base64) {
      const safeName = path.basename(b.clientFile.filename).replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = path.extname(safeName).toLowerCase();
      if (manualReprise && !ALLOWED_UPLOAD_EXTS.has(ext)) throw Object.assign(new Error('Format du plan non autorisé.'),{status:400});
      if (ALLOWED_UPLOAD_EXTS.has(ext)) {
        const saved = uploadGuard.saveUpload({ uploadsDir: UPLOADS_DIR, safeId: id, subFolder: 'client', filename: safeName, base64: b.clientFile.base64, namePrefix: 'Client_' });
        if (manualReprise && saved.error) throw Object.assign(new Error('Plan non enregistré : '+saved.error),{status:400});
        if (!saved.error) {
          const url = saved.url;
          await runSql(
            `INSERT INTO be_files (id, pieceId, categorie, revision, filename, url, sizeBytes, notes, isActive, uploadedById, uploadedBy, createdAt)
             VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`,
            [`bef_${Date.now()}_cli`, id, 'client', 'Plan Client', safeName, url, saved.sizeBytes, 'Fourni à la création', req.user.id, req.user.nom, nowStr]
          );
        }
      }
    }

    await syncPieceFromOperations(id);
  });

  if (duplicateId) return {ok:true,id:duplicateId,already:true};

  await logAudit(req.user, estReprise ? 'REPRISE OF EN COURS' : 'OF CRÉÉ', `${id} — ${String(b.nom).trim()} (${quantitePrevue} pcs)${validationDirection === 0 ? ' [en attente validation Direction]' : ''}`);
  await logPieceEvent(
    id,
    req.user,
    estReprise ? 'reprise_of' : 'creation',
    manualReprise ? `Reprise déclarée à compléter (${quantitePrevue} pcs commandées)` : estReprise ? `Reprise d'OF déjà en cours (${qDeja}/${quantitePrevue} pcs)` : `Création de l'OF (${quantitePrevue} pcs)`,
    validationDirection === 0
      ? `Créé par ${req.user.nom} (${req.user.role}) — en attente de validation Directeur`
      : `Validé Direction · Délai ${delai}`
  );
  if (b.matiereDispo === false && Number.isInteger(Number(b.delaiFournisseurSimulation)) && Number(b.delaiFournisseurSimulation) > 0) {
    await logPieceEvent(id, req.user, 'simulation', 'Hypothèse du simulateur', `Délai fournisseur estimé : ${Number(b.delaiFournisseurSimulation)} jour(s) calendaires (à confirmer)`);
  }
  return { ok: true, id, validationDirection: !!validationDirection };
}

router.post('/pieces', auth, requireRole('directeur', 'chef', 'be'), async (req, res) => {
  const result = await createPieceFromInput(req, req.body || {});
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.status(201).json({ ok: true, id: result.id, validationDirection: !!result.validationDirection });
});

router.post('/upload', auth, async (req, res) => {
  const { pieceId, filename, base64 } = req.body || {};
  if (!pieceId || !filename || !base64) return res.status(400).json({ error: 'Données manquantes' });
  const existing = await queryOne('SELECT trashedatms FROM pieces WHERE id=?',[pieceId]);
  if (existing?.trashedatms) return res.status(409).json({ error: 'Cet OF est dans la corbeille.' });

  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
    return res.status(400).json({ error: `Type de fichier non autorisé (${ext || 'sans extension'})` });
  }

  const safeId = String(pieceId).replace(/[^a-zA-Z0-9_-]/g, '');
  const saved = uploadGuard.saveUpload({ uploadsDir: UPLOADS_DIR, safeId, subFolder: 'photos', filename: safeName, base64 });
  if (saved.error) return res.status(saved.status || 400).json({ error: saved.error });
  res.json({ ok: true, url: saved.url, sizeBytes: saved.sizeBytes, deduped: saved.deduped });
});

// --- REAL BE & CLIENT FILES WITH REVISIONS ---

router.get('/direction/trash',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json({items:await require('../services/ofTrash').list()})}catch(e){next(e)}});
router.post('/direction/trash/:id/preview',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json(await require('../services/ofTrash').preview(req.params.id))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/direction/trash/:id/confirm',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json(await require('../services/ofTrash').put(req.user,req.params.id,req.body?.snapshot))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/direction/trash/:id/restore',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json(await require('../services/ofTrash').restore(req.user,req.params.id,req.body?.trashedAt))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});

router.post('/pieces/:id/number-preview',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json(await require('../services/ofNumber').preview(req.params.id,req.body?.number))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/pieces/:id/number-confirm',auth,requireRole('directeur'),async(req,res,next)=>{try{res.json(await require('../services/ofNumber').confirm(req.user,req.params.id,req.body?.number,req.body?.snapshot))}catch(e){if(e.code==='23505')return res.status(409).json({error:'Numéro déjà utilisé.'});if(e.status)return res.status(e.status).json({error:e.message});next(e)}});

// Une entrée en corbeille n'est pas modifiable par une ancienne URL.
router.use('/pieces/:id',auth,async(req,res,next)=>{try{const p=await queryOne('SELECT trashedatms FROM pieces WHERE id=?',[req.params.id]);if(p?.trashedatms)return res.status(409).json({error:'Cet OF est dans la corbeille.'});next()}catch(e){next(e)}});
router.use('/operations/:opId',auth,async(req,res,next)=>{try{const p=await queryOne('SELECT p.trashedatms FROM pieces p JOIN operations o ON o.pieceid=p.id WHERE o.id=?',[req.params.opId]);if(p?.trashedatms)return res.status(409).json({error:'Cet OF est dans la corbeille.'});next()}catch(e){next(e)}});
router.use('/be-files/:fileId',auth,async(req,res,next)=>{try{const p=await queryOne('SELECT p.trashedatms FROM pieces p JOIN be_files f ON f.pieceid=p.id WHERE f.id=?',[req.params.fileId]);if(p?.trashedatms)return res.status(409).json({error:'Cet OF est dans la corbeille.'});next()}catch(e){next(e)}});

router.post('/pieces/:id/be-files', auth, requireRole('directeur', 'be', 'chef'), async (req, res) => {
  const { id } = req.params;
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  const { categorie, filename, base64, notes = '' } = req.body || {};
  if (!['client', 'plan', 'cnc', '3d'].includes(categorie)) {
    return res.status(400).json({ error: 'Catégorie invalide (client, plan, cnc, 3d)' });
  }
  if (req.user.role === 'chef' && categorie !== 'client') {
    return res.status(403).json({ error: 'Seul le BE ou le Directeur peut déposer des fichiers BE' });
  }
  if (!filename || !base64) {
    return res.status(400).json({ error: 'Fichier requis' });
  }

  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
    return res.status(400).json({ error: `Extension non autorisée : ${ext}` });
  }

  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  const subFolder = categorie === 'client' ? 'client' : 'be';
  const revision = await nextRevisionLabel(id, categorie);
  const revSlug = revision.replace(/\s+/g, '');
  const saved = uploadGuard.saveUpload({ uploadsDir: UPLOADS_DIR, safeId, subFolder, filename: safeName, base64, namePrefix: `${revSlug}_` });
  if (saved.error) return res.status(saved.status || 400).json({ error: saved.error });
  const buf = { length: saved.sizeBytes };
  const url = saved.url;
  const storedName = saved.filename;
  const fileId = `bef_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

  await transaction(async () => {
    await runSql('UPDATE be_files SET isActive = 0 WHERE pieceId = ? AND categorie = ?', [id, categorie]);
    await runSql(
      `INSERT INTO be_files (id, pieceId, categorie, revision, filename, url, sizeBytes, notes, isActive, uploadedById, uploadedBy, createdAt)
       VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`,
      [fileId, id, categorie, revision, safeName, url, buf.length, String(notes).trim(), req.user.id, req.user.nom, new Date().toLocaleString('fr-FR')]
    );
    await runSql('UPDATE pieces SET beValide = 0, beNonRequis = 0, planningValide = 0 WHERE id = ?', [id]);
    if (categorie === 'plan') await runSql('UPDATE pieces SET beNomFichier = ? WHERE id = ?', [`${safeName} (${revision})`, id]);
    if (categorie === 'cnc') await runSql('UPDATE pieces SET beProgramme = ? WHERE id = ?', [`${safeName} (${revision})`, id]);
    if (categorie === '3d') await runSql('UPDATE pieces SET beDessin3d = ? WHERE id = ?', [`${safeName} (${revision})`, id]);
  });

  await logAudit(req.user, 'FICHIER BE PUBLIÉ', `${id} · ${categorie.toUpperCase()} ${revision} — ${safeName}`);
  await logPieceEvent(id, req.user, 'fichier', `Fichier ${categorie.toUpperCase()} déposé (${revision})`, `${safeName}${notes ? ` · ${notes}` : ''}`);
  res.status(201).json({ ok: true, id: fileId, revision, url, filename: safeName });
});

// --- VALIDATION WORKFLOW (DIRECTION -> BE + CHEF EN PARALLÈLE -> OPÉRATEUR) ---

router.post('/pieces/:id/validate-direction', auth, requireRole('directeur'), async (req, res) => {
  const { id } = req.params;
  const { action = 'approve', motif = '' } = req.body || {};
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  if (action === 'reject') {
    await runSql("UPDATE pieces SET validationDirection = 0, planningValide = 0, statut = 'Refusé' WHERE id = ?", [id]);
    await logAudit(req.user, 'OF REFUSÉ', `${id} refusé${motif ? ` : ${motif}` : ''}`);
    await logPieceEvent(id, req.user, 'refus_direction', 'OF refusé par la Direction', motif || '');
    return res.json({ ok: true, statut: 'Refusé' });
  }

  await transaction(async () => {
    const nextStatut = piece.estRepriseEnCours
      ? 'En cours'
      : (!piece.chuteDispo && !piece.achatFait ? 'À acheter' : 'À planifier');
    const planVal = piece.planningValide;
    await runSql(
      'UPDATE pieces SET validationDirection = 1, statut = ?, planningValide = ? WHERE id = ?',
      [nextStatut, planVal, id]
    );
    await syncPieceFromOperations(id);
  });

  await logAudit(req.user, 'OF VALIDÉ DIRECTION', `${id} validé par le Directeur`);
  await logPieceEvent(id, req.user, 'validation_direction', 'Validé par la Direction', 'OF autorisé pour BE & Atelier');
  res.json({ ok: true });
});

router.post('/pieces/:id/be-validate', auth, requireRole('be', 'directeur'), async (req, res) => {
  const { id } = req.params;
  const { nonRequis = false } = req.body || {};
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  await transaction(async () => {
    await runSql(
      'UPDATE pieces SET beValide = ?, beNonRequis = ? WHERE id = ?',
      [nonRequis ? 0 : 1, nonRequis ? 1 : 0, id]
    );
    const updated = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
    if (updated.validationDirection && updated.chefValide && (updated.chuteDispo || updated.achatFait)) {
      await runSql("UPDATE pieces SET statut = 'Prêt atelier' WHERE id = ? AND statut IN ('À planifier', 'À acheter')", [id]);
    }
    await syncPieceFromOperations(id);
  });

  const label = nonRequis ? 'Pas d’étude BE requise' : 'Dossier BE validé (Plans / 3D / CNC)';
  await logAudit(req.user, 'BE VALIDÉ', `${id} — ${label}`);
  await logPieceEvent(id, req.user, 'be_valide', label, '');
  res.json({ ok: true });
});

router.post('/pieces/:id/chef-validate', auth, requireRole('chef', 'directeur'), async (req, res) => {
  const { id } = req.params;
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  await transaction(async () => {
    await runSql('UPDATE pieces SET chefValide = 1 WHERE id = ?', [id]);
    const updated = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
    if (updated.validationDirection && (updated.beValide || updated.beNonRequis) && (updated.chuteDispo || updated.achatFait)) {
      await runSql("UPDATE pieces SET statut = 'Prêt atelier' WHERE id = ? AND statut IN ('À planifier', 'À acheter')", [id]);
    }
    await syncPieceFromOperations(id);
  });

  await logAudit(req.user, 'CHEF VALIDÉ', `${id} — Matière, outillage & distribution validés`);
  await logPieceEvent(id, req.user, 'chef_valide', 'Matière, outillage & affectation validés (Chef)', `Matière : ${piece.matiere || '—'} · Outillage : ${piece.outils || '—'}`);
  res.json({ ok: true });
});

// Estimates are advisory only: never adjust stock, buying status or the schedule.
router.get('/material/catalog',auth,requireRole('directeur','chef','be'),(req,res)=>res.json({materials:MATERIALS}));
router.post('/material/estimate',auth,requireRole('directeur','chef','be'),(req,res)=>{
  try {res.json(computeMaterialEstimate(req.body));}catch(e){res.status(400).json({error:e.message});}
});
router.get('/pieces/:id/material-estimate',auth,requireRole('directeur','chef'),async (req,res)=>{
  const p=await queryOne('SELECT id,quantitePrevue FROM pieces WHERE id=?',[req.params.id]);
  if(!p)return res.status(404).json({error:'OF introuvable.'});
  const row=await queryOne('SELECT payload,updatedBy,updatedAtMs FROM material_estimates WHERE pieceId=?',[p.id]);
  if(!row)return res.json({estimate:null,ofQuantity:p.quantitePrevue});
  try {res.json({estimate:JSON.parse(row.payload),updatedBy:row.updatedBy,updatedAtMs:row.updatedAtMs,ofQuantity:p.quantitePrevue});}
  catch {res.status(500).json({error:'Estimation enregistrée illisible.'});}
});
router.put('/pieces/:id/material-estimate',auth,requireRole('directeur','chef'),async (req,res)=>{
  const p=await queryOne('SELECT id,statut,archived,quantitePrevue FROM pieces WHERE id=?',[req.params.id]);
  if(!p)return res.status(404).json({error:'OF introuvable.'});
  if(p.archived||['Clôturé','Refusé'].includes(p.statut))return res.status(400).json({error:'Cet OF est clôturé, refusé ou archivé.'});
  let estimate;try {estimate=computeMaterialEstimate(req.body);}catch(e){return res.status(400).json({error:e.message});}
  const now=Date.now();
  await transaction(async ()=>{
    await runSql('INSERT INTO material_estimates (pieceId,payload,updatedBy,updatedAtMs) VALUES (?,?,?,?) ON CONFLICT(pieceId) DO UPDATE SET payload=excluded.payload,updatedBy=excluded.updatedBy,updatedAtMs=excluded.updatedAtMs',[p.id,JSON.stringify(estimate),req.user.nom,now]);
    await logPieceEvent(p.id,req.user,'estimation_matiere','Estimation matière enregistrée',`${estimate.material.name} · ${estimate.inputs.quantity} pièces · indicatif, sans réservation de stock`);
    await logAudit(req.user,'ESTIMATION MATIÈRE',`${p.id} · ${estimate.material.name} · ${estimate.inputs.quantity} pièces`);
  });
  res.json({ok:true,estimate,updatedBy:req.user.nom,updatedAtMs:now,ofQuantity:p.quantitePrevue});
});

// --- QUALIFIED OPERATOR STOPS WITH TARGETED ROLE ALERTS ---

router.post('/operations/:opId/stop', auth, async (req, res) => {
  const { opId } = req.params;
  const { categorie = 'pause', motif = '' } = req.body || {};
  const op = await queryOne('SELECT * FROM operations WHERE id = ?', [opId]);
  if (!op) return res.status(404).json({ error: 'Opération introuvable' });
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [op.pieceId]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  const canOperate = mayOperate(op,req.user);
  if (!canOperate) return res.status(403).json({ error: 'Cette opération est affectée à un autre opérateur' });

  const ALLOWED_CATS = ['panne', 'outil', 'matiere', 'plan_be', 'pause'];
  const cat = ALLOWED_CATS.includes(categorie) ? categorie : 'pause';
  const cibleMap = {
    panne: 'chef',
    outil: 'chef',
    matiere: 'directeur',
    plan_be: 'be',
    pause: 'none'
  };
  const labelMap = {
    panne: 'Panne machine',
    outil: 'Manque outil / plaquette',
    matiere: 'Manque matière / brut',
    plan_be: 'Problème plan / programme BE',
    pause: 'Pause / Fin de poste'
  };
  const cibleRole = cibleMap[cat];
  const now = Date.now();
  const nowStr = new Date().toLocaleString('fr-FR');
  const elapsedSegment = op.startedAt > 0 ? Math.max(1, Math.round((now - op.startedAt) / 60000)) : 0;
  const newTotal = (op.tempsReelMin || 0) + (op.statut === 'En cours' ? elapsedSegment : 0);
  const stopId = `stp_${now}_${Math.floor(Math.random() * 1000)}`;
  const cleanMotif = String(motif || '').trim() || labelMap[cat];

  await transaction(async () => {
    const nextOpStatut = cat === 'panne' ? 'Panne machine' : 'En pause';
    await runSql(
      'UPDATE operations SET statut = ?, tempsReelMin = ?, startedAt = 0 WHERE id = ?',
      [nextOpStatut, newTotal, op.id]
    );
    if (op.statut === 'En cours' && elapsedSegment > 0) {
      await incrementMachineHours(op.machineId, elapsedSegment);
    }

    await runSql(
      `INSERT INTO operation_stops (
        id, pieceId, operationId, machineId, operateurId, operateurNom,
        categorie, cibleRole, motif, statut, dureeMin, createdAtMs, createdAt
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        stopId, piece.id, op.id, op.machineId, req.user.id, req.user.nom,
        cat, cibleRole, cleanMotif, cat === 'pause' ? 'Résolu' : 'Ouvert', 0, now, nowStr
      ]
    );

    if (cat === 'panne') {
      const panneId = `pan_${now}_${Math.floor(Math.random() * 1000)}`;
      await runSql(
        `INSERT INTO pannes (id, machineId, pieceId, operationId, declareParId, declarePar, motif, statut, dureeArretMin, createdAtMs, createdAt)
         VALUES (?,?,?,?,?,?,?,'Ouverte',0,?,?)`,
        [panneId, op.machineId, piece.id, op.id, req.user.id, req.user.nom, cleanMotif, now, nowStr]
      );
      if (op.machineId) await runSql('UPDATE machines SET enPanne = 1 WHERE id = ?', [op.machineId]);
    }

    await syncPieceFromOperations(piece.id);
  });

  await logAudit(req.user, `ARRÊT (${labelMap[cat].toUpperCase()})`, `${piece.id} · ${op.libelle} — ${cleanMotif}`);
  await logPieceEvent(piece.id, req.user, `arret_${cat}`, `${labelMap[cat]} (${op.libelle})`, cleanMotif);
  res.json({ ok: true, stopId, categorie: cat, cibleRole });
});

router.post('/stops/:id/resolve', auth, requireRole('directeur', 'chef', 'be'), async (req, res) => {
  const { id } = req.params;
  const stop = await queryOne('SELECT * FROM operation_stops WHERE id = ?', [id]);
  if (!stop) return res.status(404).json({ error: 'Arrêt introuvable' });

  const dureeMin = stop.createdAtMs > 0 ? Math.max(1, Math.round((Date.now() - stop.createdAtMs) / 60000)) : 10;
  const nowStr = new Date().toLocaleString('fr-FR');

  await transaction(async () => {
    await runSql(
      "UPDATE operation_stops SET statut = 'Résolu', dureeMin = ?, resolvedAt = ?, resolvedBy = ? WHERE id = ?",
      [dureeMin, nowStr, req.user.nom, id]
    );

    if (stop.categorie === 'panne') {
      await runSql(
        "UPDATE pannes SET statut = 'Résolue', dureeArretMin = ?, resolvedAt = ? WHERE pieceId = ? AND operationId = ? AND statut = 'Ouverte'",
        [dureeMin, nowStr, stop.pieceId, stop.operationId]
      );
      if (stop.machineId) {
        const remaining = (await queryOne("SELECT COUNT(*) AS c FROM pannes WHERE machineId = ? AND statut = 'Ouverte'", [stop.machineId])).c;
        if (remaining === 0) await runSql('UPDATE machines SET enPanne = 0 WHERE id = ?', [stop.machineId]);
      }
      if (stop.operationId) {
        await runSql("UPDATE operations SET statut = 'En pause' WHERE id = ? AND statut = 'Panne machine'", [stop.operationId]);
      }
      await syncPieceFromOperations(stop.pieceId);
    }
  });

  await logAudit(req.user, 'ARRÊT RÉSOLU', `${stop.pieceId} · ${stop.categorie} résolu (${dureeMin} min)`);
  await logPieceEvent(stop.pieceId, req.user, 'arret_resolu', `Blocage résolu (${stop.categorie})`, `${stop.motif} · durée ${dureeMin} min`);
  res.json({ ok: true, dureeMin });
});

// --- AI 2D PLAN ANALYZER FOR BE ---

router.post('/be/analyze-plan', auth, requireRole('directeur', 'be', 'chef'), async (req, res) => {
  try {
    const { fileId, filename, base64, attachments = [], notes = '' } = req.body || {};
    let buf = null;
    let name = filename || 'plan.pdf';

    if (fileId) {
      const f = await queryOne('SELECT * FROM be_files WHERE id = ?', [fileId]);
      if (!f) return res.status(404).json({ error: 'Fichier introuvable' });
      const rel = String(f.url || '').replace(/^\/uploads\//, '');
      const fullPath = path.join(UPLOADS_DIR, rel);
      if (fs.existsSync(fullPath)) buf = fs.readFileSync(fullPath);
      name = f.filename;
    } else if (base64) {
      const raw = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
      buf = Buffer.from(raw, 'base64');
    }

    const result = await analyzePlanDocument({
      buffer: buf,
      filename: name,
      notes,
      attachments: Array.isArray(attachments) ? attachments : []
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Erreur analyse plan : ' + err.message });
  }
});

router.post('/be/refine-3d', auth, requireRole('directeur', 'be', 'chef'), async (req, res) => {
  try {
    const {
      pieceId,
      fileId,
      filename,
      base64,
      attachments = [],
      cadSpec,
      prompt,
      history,
      ficheTechnique,
      includePlan = false,
      errorContext = '',
      visualAudit = false,
      workMode = 'standard',
      complexPhase = '',
      validatedBrief = null
    } = req.body || {};
    const cleanAttachments = Array.isArray(attachments) ? attachments.filter(a => a && a.base64).slice(0, 5) : [];
    const cleanPrompt = String(prompt || '').trim() || (
      errorContext
        ? 'Corrige cette erreur de compilation OpenCASCADE dans le code Replicad sans changer les cotes ni la géométrie voulue.'
        : visualAudit
          ? 'Compare ce rendu 3D (FACE / CÔTÉ / ISO) au plan 2D original, corrige immédiatement toute inversion de volume, proportion fausse ou forme manquante.'
          : (cleanAttachments.length > 0 ? 'Analyse ce document joint et génère/mets à jour la pièce 3D B-Rep complète.' : '')
    );
    if (!cleanPrompt) {
      return res.status(400).json({ error: 'Écrivez un message ou joignez une image/PDF pour l’IA.' });
    }
    let buf = null;
    let name = filename || 'plan.png';
    if (fileId) {
      const f = await queryOne('SELECT * FROM be_files WHERE id = ?', [fileId]);
      if (f) {
        const rel = String(f.url || '').replace(/^\/uploads\//, '');
        const fullPath = path.join(UPLOADS_DIR, rel);
        if (fs.existsSync(fullPath)) buf = fs.readFileSync(fullPath);
        name = f.filename;
      }
    } else if (base64) {
      const raw = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
      buf = Buffer.from(raw, 'base64');
    } else if (includePlan && pieceId && cleanAttachments.length === 0) {
      // Only attach the OF's 2D plan when explicitly requested (saves ~85% tokens on text-only edits!)
      const f = await queryOne(
        "SELECT * FROM be_files WHERE pieceId = ? AND categorie IN ('client', 'plan') AND isActive = 1 ORDER BY CASE categorie WHEN 'client' THEN 0 ELSE 1 END LIMIT 1",
        [pieceId]
      );
      if (f) {
        const rel = String(f.url || '').replace(/^\/uploads\//, '');
        const fullPath = path.join(UPLOADS_DIR, rel);
        if (fs.existsSync(fullPath)) {
          buf = fs.readFileSync(fullPath);
          name = f.filename;
        }
      }
    }

    const result = await refineCadSpecWithAI({
      cadSpec,
      prompt: cleanPrompt,
      history: Array.isArray(history) ? history : [],
      planBuffer: buf,
      filename: name,
      attachments: cleanAttachments,
      ficheTechnique,
      errorContext: String(errorContext || ''),
      visualAudit: Boolean(visualAudit),
      workMode: workMode === 'complex' ? 'complex' : 'standard',
      complexPhase: ['read', 'build', 'compare'].includes(complexPhase) ? complexPhase : '',
      validatedBrief: validatedBrief && typeof validatedBrief === 'object' ? validatedBrief : null
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: 'Erreur IA : ' + err.message });
  }
});

router.put('/pieces/:id/be-studio', auth, requireRole('directeur', 'be', 'chef'), async (req, res) => {
  const { id } = req.params;
  const piece = await queryOne('SELECT id FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  const { cadSpec, ficheTechnique, beChat } = req.body || {};
  await transaction(async () => {
    if (cadSpec !== undefined) {
      await runSql('UPDATE pieces SET cadSpecJson = ? WHERE id = ?', [cadSpec ? JSON.stringify(cadSpec) : '', id]);
    }
    if (ficheTechnique !== undefined) {
      await runSql('UPDATE pieces SET ficheTechniqueJson = ? WHERE id = ?', [ficheTechnique ? JSON.stringify(ficheTechnique) : '', id]);
    }
    if (beChat !== undefined) {
      const trimmed = Array.isArray(beChat) ? beChat.slice(-40) : [];
      await runSql('UPDATE pieces SET beChatJson = ? WHERE id = ?', [JSON.stringify(trimmed), id]);
    }
  });
  res.json({ ok: true });
});

// L'IA ne modifie jamais une gamme directement : aperçu enregistré et confirmation séparée.
async function beFicheState(id,lock=false){
 const piece=await queryOne(`SELECT * FROM pieces WHERE id=?${lock?' FOR UPDATE':''}`,[id]);if(!piece)throw Object.assign(new Error('OF introuvable.'),{status:404});
 const operations=await queryAll(`SELECT * FROM operations WHERE pieceId=? ORDER BY ordre,id${lock?' FOR UPDATE':''}`,[id]);
 const machines=await queryAll(`SELECT id,nom,type,actif,enPanne FROM machines ORDER BY id${lock?' FOR SHARE':''}`);
 return {piece,operations,machines};
}
function beFichePlan(state,fiche,replace){
 const clean=(v,max=500)=>typeof v==='string'?v.trim().slice(0,max):'';
 const material=[clean(fiche?.material),clean(fiche?.rawStock)].filter(Boolean).join(' · ');
 const quality=[...(Array.isArray(fiche?.criticalTolerances)&&fiche.criticalTolerances.length?[`Tolérances : ${fiche.criticalTolerances.map(x=>clean(x)).join(', ')}`]:[]),...(Array.isArray(fiche?.specialNotes)&&fiche.specialNotes.length?[`Notes : ${fiche.specialNotes.map(x=>clean(x)).join(' | ')}`]:[])].join(' — ');
 const warnings=['La matière et les tolérances proposées doivent être vérifiées sur le plan. Les validations BE/Chef et le planning seront invalidés si des données changent.'];let next=[];
 if(replace){
  if(state.operations.some(x=>x.statut!=='En attente'))throw Object.assign(new Error('Gamme non remplacée : une opération a déjà démarré ou quitté l’attente.'),{status:409});
  if(!Array.isArray(fiche?.suggestedOperations)||!fiche.suggestedOperations.length||fiche.suggestedOperations.length>30)throw Object.assign(new Error('Aucune gamme exploitable à appliquer.'),{status:400});
  for(const op of fiche.suggestedOperations){
   const ref=clean(op?.typeMachine,160).toLocaleLowerCase('fr');
   const matches=state.machines.filter(m=>m.actif&&ref&&(String(m.type||'').toLocaleLowerCase('fr')===ref||String(m.nom||'').toLocaleLowerCase('fr')===ref));
   if(matches.length!==1)throw Object.assign(new Error(`Machine absente ou ambiguë pour « ${clean(op?.libelle,120)||'étape'} » : précisez un nom ou type unique avant application.`),{status:400});
   const reg=Number(op.tempsReglageMin),unit=Number(op.tempsUnitaireMin);
   if(!Number.isSafeInteger(reg)||reg<0||reg>100000||!Number.isFinite(unit)||unit<0||unit>10000||op.tempsReglageMin==null||op.tempsUnitaireMin==null)throw Object.assign(new Error('Les durées de chaque étape doivent être renseignées et vérifiées.'),{status:400});
   next.push({libelle:clean(op.libelle,120)||'Opération à préciser',machineId:matches[0].id,machineNom:matches[0].nom,operateurId:state.piece.operateurId||null,tempsReglageMin:reg,tempsUnitaireMin:unit,tempsPrevuMin:computeOpPlannedMin(reg,unit,state.piece.quantitePrevue,60)});
  }
  warnings.push('Toutes les étapes en attente ci-dessous seront remplacées. Vérifiez machine, opérateur et temps avant confirmation.');
 }
 return {pieceId:state.piece.id,replaceOperations:replace,materialBefore:state.piece.matiere||'',materialAfter:material||state.piece.matiere||'',qualityBefore:state.piece.notesQualite||'',qualityAfter:quality?[state.piece.notesQualite,quality].filter(Boolean).join(' | '):state.piece.notesQualite||'',operationsBefore:state.operations.map(o=>({id:o.id,libelle:o.libelle,machineId:o.machineId,operateurId:o.operateurId,tempsPrevuMin:o.tempsPrevuMin,statut:o.statut})),operationsAfter:next,warnings};
}
router.post('/pieces/:id/fiche-ia-preview',auth,requireRole('directeur','be','chef'),async(req,res,next)=>{try{
 const state=await beFicheState(req.params.id),plan=beFichePlan(state,req.body?.ficheTechnique||{},req.body?.replaceOperations===true);
 if(JSON.stringify(plan).length>100000)return res.status(400).json({error:'Fiche trop volumineuse.'});
 const id=require('crypto').randomUUID(),now=Date.now();await runSql('DELETE FROM be_fiche_previews WHERE expiresatms < ?',[now]);
 await runSql('INSERT INTO be_fiche_previews (id,userid,pieceid,baseline,payload,expiresatms) VALUES (?,?,?,?,?,?)',[id,req.user.id,req.params.id,JSON.stringify(state),JSON.stringify(plan),now+600000]);
 res.json({id,...plan});
}catch(e){next(e)}});
router.delete('/pieces/:id/fiche-ia-preview/:previewId',auth,requireRole('directeur','be','chef'),async(req,res,next)=>{try{const row=await queryOne('DELETE FROM be_fiche_previews WHERE id=? AND userid=? AND pieceid=? RETURNING id',[req.params.previewId,req.user.id,req.params.id]);if(!row)return res.status(404).json({error:'Aperçu introuvable.'});res.json({ok:true})}catch(e){next(e)}});
router.post('/pieces/:id/apply-fiche-ia',auth,requireRole('directeur','be','chef'),async(req,res,next)=>{try{
 const previewId=req.body?.previewId;if(typeof previewId!=='string')return res.status(400).json({error:'Préparez et vérifiez d’abord un aperçu.'});
 const plan=await transaction(async()=>{
  const draft=await queryOne('SELECT * FROM be_fiche_previews WHERE id=? AND userid=? AND pieceid=? FOR UPDATE',[previewId,req.user.id,req.params.id]);
  if(!draft)throw Object.assign(new Error('Aperçu introuvable ou déjà utilisé.'),{status:404});
  if(Date.now()>Number(draft.expiresatms))throw Object.assign(new Error('Aperçu expiré, recommencez.'),{status:409});
  const state=await beFicheState(req.params.id,true);if(JSON.stringify(state)!==draft.baseline)throw Object.assign(new Error('L’OF, la gamme ou les machines ont changé : préparez un nouvel aperçu.'),{status:409});
  const p=JSON.parse(draft.payload);if(p.materialAfter!==p.materialBefore||p.qualityAfter!==p.qualityBefore||p.replaceOperations){
   await runSql('UPDATE pieces SET matiere=?,notesQualite=?,planningValide=0,chefValide=0,beValide=0,beNonRequis=0 WHERE id=?',[p.materialAfter,p.qualityAfter,req.params.id]);
  }
  if(p.replaceOperations){await runSql('DELETE FROM operations WHERE pieceId=?',[req.params.id]);for(let i=0;i<p.operationsAfter.length;i++){const o=p.operationsAfter[i];await runSql(`INSERT INTO operations (id,pieceId,ordre,libelle,machineId,operateurId,tempsReglageMin,tempsUnitaireMin,tempsPrevuMin,statut) VALUES (?,?,?,?,?,?,?,?,?,'En attente')`,[require('crypto').randomUUID(),req.params.id,(i+1)*10,o.libelle,o.machineId,o.operateurId,o.tempsReglageMin,o.tempsUnitaireMin,o.tempsPrevuMin]);}}
  await syncPieceFromOperations(req.params.id);await runSql('DELETE FROM be_fiche_previews WHERE id=?',[draft.id]);return p;
 });
 await logAudit(req.user,'FICHE IA APPLIQUÉE',`${req.params.id} · après aperçu et confirmation${plan.replaceOperations?' · gamme remplacée':''}`);
 await logPieceEvent(req.params.id,req.user,'fiche_ia','Fiche IA appliquée après confirmation',plan.materialAfter);
 res.json({ok:true,operationsApplied:plan.replaceOperations});
}catch(e){next(e)}});

router.get('/be-files/:fileId/text', auth, async (req, res) => {
  const f = await queryOne('SELECT * FROM be_files WHERE id = ?', [req.params.fileId]);
  if (!f) return res.status(404).json({ error: 'Fichier introuvable' });
  const ext = path.extname(f.filename).toLowerCase();
  if (!TEXT_PREVIEW_EXTS.has(ext)) {
    return res.status(400).json({ error: 'Aperçu texte réservé aux programmes CNC / fichiers texte' });
  }
  const absPath = path.join(__dirname, '../..', f.url.replace(/^\/+/, ''));
  if (!fs.existsSync(absPath)) return res.status(404).json({ error: 'Fichier physique introuvable' });
  const content = fs.readFileSync(absPath, 'utf8').slice(0, 100000);
  res.json({ ok: true, filename: f.filename, revision: f.revision, content });
});

router.delete('/be-files/:fileId', auth, requireRole('directeur', 'be'), async (req, res) => {
  const f = await queryOne('SELECT * FROM be_files WHERE id = ?', [req.params.fileId]);
  if (!f) return res.status(404).json({ error: 'Fichier introuvable' });

  await transaction(async () => {
    await runSql('DELETE FROM be_files WHERE id = ?', [f.id]);
    if (f.isActive) {
      await runSql('UPDATE pieces SET planningValide = 0, beValide = 0, beNonRequis = 0 WHERE id = ?', [f.pieceId]);
      const latest = await queryOne(
        'SELECT * FROM be_files WHERE pieceId = ? AND categorie = ? ORDER BY rowid DESC LIMIT 1',
        [f.pieceId, f.categorie]
      );
      if (latest) {
        await runSql('UPDATE be_files SET isActive = 1 WHERE id = ?', [latest.id]);
      }
      const columns = {plan:'beNomFichier',cnc:'beProgramme','3d':'beDessin3d'};
      const column = columns[f.categorie];
      if (column) await runSql(`UPDATE pieces SET ${column} = ? WHERE id = ?`, [latest ? `${latest.filename} (${latest.revision})` : '', f.pieceId]);
    }
  });

  // Anti-doublon : ne supprimer le fichier physique que si plus aucune ligne ne le référence.
  const stillUsed = await queryOne('SELECT id FROM be_files WHERE url = ? LIMIT 1', [f.url]);
  if (!stillUsed) {
    const absPath = path.join(__dirname, '../..', f.url.replace(/^\/+/, ''));
    try { if (fs.existsSync(absPath)) fs.unlinkSync(absPath); } catch {}
  }

  await logAudit(req.user, 'FICHIER BE SUPPRIMÉ', `${f.pieceId} · ${f.revision} (${f.filename})`);
  res.json({ ok: true });
});

// --- MULTI-OPERATION GAMME ROUTES (WITH SETUP vs UNIT TIME & SUBCONTRACTING) ---

router.post('/pieces/:id/remaining-plan-preview',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{res.json(await require('../services/remainingPlanApi').preview(req.user,req.params.id,req.body))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/remaining-plan-confirm',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{res.json(await require('../services/remainingPlanApi').confirm(req.user,req.body?.id))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/operations/:opId/remaining-estimate-preview',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{res.json(await require('../services/remainingPlanApi').previewEstimate(req.params.opId,req.body))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/operations/:opId/remaining-estimate-confirm',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{res.json(await require('../services/remainingPlanApi').confirmEstimate(req.user,req.params.opId,req.body?.estimate,req.body?.snapshot))}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});

router.post('/pieces/:id/operations', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { id } = req.params;
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });
  if (piece.statut === 'Clôturé') return res.status(400).json({ error: 'OF déjà clôturé' });

  const b = req.body || {};
  const libelle = (b.libelle || '').trim();
  if (!libelle) return res.status(400).json({ error: "Libellé d'opération requis" });

  const estSousTraitance = b.estSousTraitance ? 1 : 0;
  if (b.machineTypeRequis !== undefined && (typeof b.machineTypeRequis !== 'string' || b.machineTypeRequis.length > 150)) return res.status(400).json({error:'Type de machine invalide.'});
  const machineTypeRequis = estSousTraitance ? '' : (b.machineTypeRequis || '');
  const typeMachine = machineTypeRequis ? await queryOne('SELECT id FROM machines WHERE type=? AND actif=1 AND enPanne=0 ORDER BY nom LIMIT 1',[machineTypeRequis]) : null;
  if (machineTypeRequis && !typeMachine) return res.status(400).json({error:'Aucune machine active et disponible pour ce type.'});
  const machineId = estSousTraitance ? null : (typeMachine?.id || await resolveMachineId(b.machineId, b.machine) || piece.machineId);
  const operateurId = estSousTraitance ? null : (await resolveOperateurId(b.operateurId, b.operateur) || piece.operateurId);
  const maxOrd = (await queryOne('SELECT COALESCE(MAX(ordre), 0) AS m FROM operations WHERE pieceId = ?', [id])).m;
  let ordre = b.ordre !== undefined ? parseInt(b.ordre, 10) : maxOrd + 10;
  const tempsReglageMin = estSousTraitance ? 0 : Math.max(0, parseInt(b.tempsReglageMin ?? 15, 10) || 0);
  const tempsUnitaireMin = estSousTraitance ? 0 : Math.max(0, Number(b.tempsUnitaireMin ?? 0) || 0);
  const diffMin = parseMinutesDiff(b.debutStr, b.finStr);
  const tempsPrevuMin = tempsUnitaireMin > 0
    ? computeOpPlannedMin(tempsReglageMin, tempsUnitaireMin, piece.quantitePrevue)
    : (diffMin > 0 ? diffMin : Math.max(5, parseInt(b.tempsPrevuMin || 60, 10) || 60));

  const opId = `op_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const coutSousTraitance = estSousTraitance ? Math.max(0, Number(b.coutSousTraitance) || 0) : 0;

  await transaction(async () => {
    const lockedPiece=await queryOne('SELECT id,archived,trashedatms,statut FROM pieces WHERE id=? FOR UPDATE',[id]);
    if(!lockedPiece||lockedPiece.archived||lockedPiece.trashedatms||['Clôturé','Refusé'].includes(lockedPiece.statut)) throw Object.assign(new Error('OF indisponible.'),{status:409});
    if(b.ordre===undefined)ordre=Number((await queryOne('SELECT COALESCE(MAX(ordre),0) AS m FROM operations WHERE pieceid=?',[id])).m)+10;
    await runSql(
      `INSERT INTO operations (
        id, pieceId, ordre, libelle, machineId, operateurId, machineTypeRequis,
        tempsReglageMin, tempsUnitaireMin, tempsPrevuMin, statut,
        debutStr, finStr, datePlanifiee, estSousTraitance, sousTraitant, dateEnvoi, dateRetourPrevue, coutSousTraitance
      ) VALUES (?,?,?,?,?,?,?,?,?,?,'En attente',?,?,?,?,?,?,?,?)`,
      [
        opId, id, ordre, libelle, machineId, operateurId, machineTypeRequis,
        tempsReglageMin, tempsUnitaireMin, tempsPrevuMin,
        b.debutStr || '', b.finStr || '', b.datePlanifiee || '',
        estSousTraitance, (b.sousTraitant || '').trim(), b.dateEnvoi || '', b.dateRetourPrevue || '', coutSousTraitance
      ]
    );
    await runSql('UPDATE pieces SET planningValide = 0, chefValide = 0 WHERE id = ?', [id]);
    await syncPieceFromOperations(id);
  });

  await logAudit(req.user, 'OPÉRATION AJOUTÉE', `${id} · Op ${ordre} ${libelle}${estSousTraitance ? ` (Sous-traitance: ${b.sousTraitant || 'Externe'})` : ''}`);
  res.status(201).json({ ok: true, id: opId });
});

// A shop-floor instruction is separate from planning edits: it can be updated
// while work is running and never changes the publication or assigned resources.
router.put('/operations/:opId/consigne',auth,requireRole('directeur','chef'),async (req,res)=>{
  const op=await queryOne('SELECT o.*, p.statut AS pieceStatut FROM operations o JOIN pieces p ON p.id=o.pieceId WHERE o.id=?',[req.params.opId]);
  if(!op)return res.status(404).json({error:'Opération introuvable.'});
  if(op.estSousTraitance || op.statut==='Terminée' || ['Clôturé','Refusé'].includes(op.pieceStatut))return res.status(400).json({error:'Consigne disponible uniquement pour une opération interne non terminée.'});
  if(typeof req.body?.consigne!=='string'||req.body.consigne.length>500)return res.status(400).json({error:'La consigne doit contenir au maximum 500 caractères.'});
  const consigne=req.body.consigne.trim();
  await transaction(async ()=>{
    await runSql('UPDATE operations SET consigneChef=?,consigneAuteur=?,consigneAtMs=? WHERE id=?',[consigne,req.user.nom,Date.now(),op.id]);
    await logPieceEvent(op.pieceId,req.user,'consigne',consigne?'Consigne atelier mise à jour':'Consigne atelier supprimée',`${op.libelle}${consigne?` : ${consigne}`:''}`);
    await logAudit(req.user,'CONSIGNE ATELIER',`${op.pieceId} · ${op.libelle} · ${consigne?'mise à jour':'supprimée'}`);
  });
  res.json({ok:true});
});

// Configuration explicite d'un relais ; les deux identités sont vérifiées côté serveur.
router.put('/operations/:opId/relais', auth, requireRole('directeur','chef'), async (req,res,next)=>{
 try {
  const shifts=req.body?.shifts;
  if(shifts!==null&&(!Array.isArray(shifts)||shifts.length!==2))return res.status(400).json({error:'Indiquez les deux opérateurs et leurs horaires.'});
  const clean=shifts===null?null:shifts.map(s=>({operatorId:s?.operatorId,start:s?.start,end:s?.end}));
  await transaction(async()=>{
   const op=await queryOne('SELECT * FROM operations WHERE id=? FOR UPDATE',[req.params.opId]);
   if(!op||op.estSousTraitance)throw Object.assign(new Error('Opération interne introuvable.'),{status:404});
   if(!['En attente','En pause'].includes(op.statut))throw Object.assign(new Error('Mettez l’opération en pause avant de modifier le relais.'),{status:409});
   const piece=await queryOne('SELECT * FROM pieces WHERE id=? FOR UPDATE',[op.pieceId]);
   if(!piece||piece.archived||['Clôturé','Refusé'].includes(piece.statut))throw Object.assign(new Error('Commande indisponible.'),{status:409});
   for(const shift of clean||[]){
    if(typeof shift.operatorId!=='string'||!await queryOne("SELECT id FROM users WHERE id=? AND role='operateur' AND actif=1",[shift.operatorId]))throw Object.assign(new Error('Opérateur actif introuvable.'),{status:400});
   }
   if(clean){
    const settings=await getSettings();
    // Le calcul valide aussi les horaires, l'ordre et l'absence de chevauchement.
    try {require('../services/relayPlanner').planRelay({start:require('../services/workshopPlanner').wallNow(),duration:5,machineId:op.machineId||'verification',settings,shifts:clean});}
    catch(e){throw Object.assign(new Error(e.message),{status:400});}
    clean.sort((a,b)=>a.start.localeCompare(b.start));
   }
   await runSql('UPDATE operations SET operateurid=?,relaisjson=? WHERE id=?',[clean?clean[0].operatorId:op.operateurId,clean?JSON.stringify(clean):'',op.id]);
   await runSql('UPDATE pieces SET planningvalide=0,chefvalide=0 WHERE id=?',[op.pieceId]);
   await syncPieceFromOperations(op.pieceId);
  });
  await logAudit(req.user,'RELAIS OPÉRATEURS',`${req.params.opId} · horaires à vérifier avant publication`);
  res.json({ok:true,shifts:clean});
 } catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e);}
});

router.put('/operations/:opId', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { opId } = req.params;
  const op = await queryOne('SELECT * FROM operations WHERE id = ?', [opId]);
  if (!op) return res.status(404).json({ error: 'Opération introuvable' });
  if (op.statut === 'Terminée') return res.status(409).json({ error: 'Une opération terminée ne peut pas être modifiée.' });
  if (op.statut === 'En cours' || op.statut === 'Panne machine') return res.status(409).json({ error: 'Mettez l’opération en pause ou résolvez la panne avant de modifier son affectation ou ses temps.' });
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [op.pieceId]);

  const b = req.body || {};
  if(op.remainingEstimateJson && ['tempsReglageMin','tempsUnitaireMin','tempsPrevuMin','debutStr','finStr','estSousTraitance'].some(k=>b[k]!==undefined))return res.status(409).json({error:'Cette étape utilise une estimation du travail restant : ne modifiez pas ses temps par le formulaire classique.'});
  if (op.relaisJson && (b.operateurId !== undefined || b.operateur !== undefined || b.estSousTraitance)) return res.status(409).json({error:'Modifiez le relais des deux opérateurs avant de changer cette affectation.'});
  if (b.machineTypeRequis !== undefined && (typeof b.machineTypeRequis !== 'string' || b.machineTypeRequis.length > 150 || (b.machineTypeRequis && !await queryOne('SELECT id FROM machines WHERE type = ? AND actif = 1', [b.machineTypeRequis])))) return res.status(400).json({error:'Type de machine actif invalide.'});
  const machineTypeRequis = b.machineTypeRequis !== undefined ? b.machineTypeRequis : (op.machineTypeRequis || '');
  const libelle = b.libelle !== undefined && String(b.libelle).trim() ? String(b.libelle).trim() : op.libelle;
  const ordre = b.ordre !== undefined ? parseInt(b.ordre, 10) : op.ordre;
  const estSousTraitance = b.estSousTraitance !== undefined ? (b.estSousTraitance ? 1 : 0) : op.estSousTraitance;
  const machineId = estSousTraitance
    ? null
    : ((b.machineId !== undefined || b.machine !== undefined) ? (await resolveMachineId(b.machineId, b.machine) ?? op.machineId) : op.machineId);
  const operateurId = estSousTraitance
    ? null
    : ((b.operateurId !== undefined || b.operateur !== undefined) ? (await resolveOperateurId(b.operateurId, b.operateur) ?? op.operateurId) : op.operateurId);

  const tempsReglageMin = b.tempsReglageMin !== undefined ? Math.max(0, parseInt(b.tempsReglageMin, 10) || 0) : (op.tempsReglageMin || 0);
  const tempsUnitaireMin = b.tempsUnitaireMin !== undefined ? Math.max(0, Number(b.tempsUnitaireMin) || 0) : (op.tempsUnitaireMin || 0);
  const debutStr = b.debutStr !== undefined ? b.debutStr : (op.debutStr || '');
  const finStr = b.finStr !== undefined ? b.finStr : (op.finStr || '');
  const datePlanifiee = b.datePlanifiee !== undefined ? b.datePlanifiee : (op.datePlanifiee || '');
  const diffMin = parseMinutesDiff(debutStr, finStr);

  let tempsPrevuMin = op.tempsPrevuMin;
  if (tempsUnitaireMin > 0) {
    tempsPrevuMin = computeOpPlannedMin(tempsReglageMin, tempsUnitaireMin, piece?.quantitePrevue || 1);
  } else if (b.tempsPrevuMin !== undefined) {
    tempsPrevuMin = Math.max(5, parseInt(b.tempsPrevuMin, 10) || op.tempsPrevuMin);
  } else if (diffMin > 0) {
    tempsPrevuMin = diffMin;
  }

  const sousTraitant = b.sousTraitant !== undefined ? String(b.sousTraitant).trim() : (op.sousTraitant || '');
  const dateEnvoi = b.dateEnvoi !== undefined ? b.dateEnvoi : (op.dateEnvoi || '');
  const dateRetourPrevue = b.dateRetourPrevue !== undefined ? b.dateRetourPrevue : (op.dateRetourPrevue || '');
  const coutSousTraitance = estSousTraitance
    ? (b.coutSousTraitance !== undefined && b.coutSousTraitance !== null && b.coutSousTraitance !== '' ? Math.max(0, Number(b.coutSousTraitance) || 0) : (Number(op.coutSousTraitance) || 0))
    : 0;

  // Un simple coût de sous-traitance ne change pas la gamme : on ne retire pas les validations.
  const onlyCost = Object.keys(b).length > 0 && Object.keys(b).every(k => k === 'coutSousTraitance');

  await transaction(async () => {
    const lockedOps=await queryAll('SELECT * FROM operations WHERE pieceid=? ORDER BY id FOR UPDATE',[op.pieceId]);
    const fresh=lockedOps.find(x=>x.id===opId);
    const lockedPiece=await queryOne('SELECT id,archived,trashedatms,statut FROM pieces WHERE id=? FOR UPDATE',[op.pieceId]);
    if(!fresh||!lockedPiece||lockedPiece.archived||lockedPiece.trashedatms||['Clôturé','Refusé'].includes(lockedPiece.statut)||fresh.statut!==op.statut||(fresh.remainingEstimateJson||'')!==(op.remainingEstimateJson||'')||Number(fresh.tempsPrevuMin)!==Number(op.tempsPrevuMin)||Number(fresh.quantiteBonne)!==Number(op.quantiteBonne))throw Object.assign(new Error('L’étape a changé : actualisez avant de la modifier.'),{status:409});
    await runSql(
      `UPDATE operations
       SET libelle = ?, ordre = ?, machineId = ?, operateurId = ?, machineTypeRequis = ?,
           tempsReglageMin = ?, tempsUnitaireMin = ?, tempsPrevuMin = ?,
           debutStr = ?, finStr = ?, datePlanifiee = ?,
           estSousTraitance = ?, sousTraitant = ?, dateEnvoi = ?, dateRetourPrevue = ?, coutSousTraitance = ?
       WHERE id = ?`,
      [
        libelle, ordre, machineId, operateurId, machineTypeRequis,
        tempsReglageMin, tempsUnitaireMin, tempsPrevuMin,
        debutStr, finStr, datePlanifiee,
        estSousTraitance, sousTraitant, dateEnvoi, dateRetourPrevue, coutSousTraitance, opId
      ]
    );
    if (!onlyCost) await runSql('UPDATE pieces SET planningValide = 0, chefValide = 0 WHERE id = ?', [op.pieceId]);
    await syncPieceFromOperations(op.pieceId);
  });

  await logAudit(req.user, 'OPÉRATION MODIFIÉE', `${op.pieceId} · ${libelle}`);
  res.json({ ok: true, tempsPrevuMin });
});

router.delete('/operations/:opId', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { opId } = req.params;
  const op = await queryOne('SELECT * FROM operations WHERE id = ?', [opId]);
  if (!op) return res.status(404).json({ error: 'Opération introuvable' });
  if(await queryOne('SELECT pieceid FROM of_suivi_declare WHERE operationlieeid=?',[opId])) return res.status(409).json({error:'Cette étape est liée à un suivi déclaré : vérifiez la liaison avant suppression.'});
  if (['En cours', 'Panne machine', 'Terminée'].includes(op.statut)) return res.status(409).json({ error: 'Impossible de supprimer une opération en cours, en panne ou terminée.' });

  const count = (await queryOne('SELECT COUNT(*) AS c FROM operations WHERE pieceId = ?', [op.pieceId])).c;
  if (count <= 1) {
    return res.status(400).json({ error: 'Un OF doit conserver au moins une opération' });
  }

  await transaction(async () => {
    await runSql('DELETE FROM operations WHERE id = ?', [opId]);
    await runSql('UPDATE pieces SET planningValide = 0, chefValide = 0 WHERE id = ?', [op.pieceId]);
    await syncPieceFromOperations(op.pieceId);
  });

  await logAudit(req.user, 'OPÉRATION SUPPRIMÉE', `${op.pieceId} · ${op.libelle}`);
  res.json({ ok: true });
});

// Confirmation explicite, état concurrent vérifié ; aucun mouvement de stock ni démarrage.
const cryptoMaterial=require('crypto');
async function materialStageState(id,lock=false){
 const ref=await queryOne('SELECT pieceid FROM operations WHERE id=?',[id]);if(!ref)throw Object.assign(new Error('Étape introuvable.'),{status:404});
 const ops=await queryAll(`SELECT * FROM operations WHERE pieceid=? ORDER BY id${lock?' FOR UPDATE':''}`,[ref.pieceId]);
 const piece=await queryOne(`SELECT * FROM pieces WHERE id=?${lock?' FOR UPDATE':''}`,[ref.pieceId]);const op=ops.find(x=>x.id===id);
 if(!piece||!op||piece.trashedatms||piece.archived||['Clôturé','Refusé'].includes(piece.statut)||!['En attente','En pause'].includes(op.statut))throw Object.assign(new Error('Étape indisponible : mettez-la en pause avant de modifier la matière.'),{status:409});
 return {op,piece,hash:cryptoMaterial.createHash('sha256').update(JSON.stringify({op,piece})).digest('hex')};
}
function materialPayload(value){
 if(value===null)return null;
 if(!value||typeof value.name!=='string'||!value.name.trim()||value.name.trim().length>120||typeof value.confirmedAvailable!=='boolean')throw Object.assign(new Error('Matière ou disponibilité invalide.'),{status:400});
 return {name:value.name.trim(),confirmedAvailable:value.confirmedAvailable};
}
router.post('/operations/:opId/material-preview',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{
 if(!req.body||!Object.hasOwn(req.body,'requirement'))throw Object.assign(new Error('Condition matière manquante.'),{status:400});
 const desired=materialPayload(req.body.requirement),state=await materialStageState(req.params.opId),id=cryptoMaterial.randomUUID();
 await runSql('INSERT INTO material_stage_previews(id,userid,operationid,snapshot,payload,expiresatms) VALUES(?,?,?,?,?,?)',[id,req.user.id,req.params.opId,state.hash,JSON.stringify(desired),Date.now()+30*60000]);
 res.json({id,operation:state.op.libelle,before:state.op.materialRequirementJson||'',after:desired,warning:'Aucun stock, arrêt physique ou démarrage automatique ; le planning devra être recalculé.'});
}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});
router.post('/operations/:opId/material-confirm',auth,requireRole('directeur','chef'),async(req,res,next)=>{try{
 const result=await transaction(async()=>{
  const draft=await queryOne('SELECT * FROM material_stage_previews WHERE id=? FOR UPDATE',[req.body?.id]);
  if(!draft||draft.userId!==req.user.id||draft.operationId!==req.params.opId)throw Object.assign(new Error('Aperçu introuvable.'),{status:404});
  if(draft.confirmedatms)return JSON.parse(draft.resultjson);
  if(Number(draft.expiresatms)<=Date.now())throw Object.assign(new Error('Aperçu expiré.'),{status:409});
  const state=await materialStageState(req.params.opId,true);if(state.hash!==draft.snapshot)throw Object.assign(new Error('Données modifiées : refaites l’aperçu.'),{status:409});
  const requirement=materialPayload(JSON.parse(draft.payload));await runSql('UPDATE operations SET materialrequirementjson=? WHERE id=?',[requirement?JSON.stringify(requirement):'',state.op.id]);
  await runSql('UPDATE pieces SET planningvalide=0 WHERE id=?',[state.piece.id]);
  await logAudit(req.user,'MATIÈRE ÉTAPE MODIFIÉE',`${state.piece.id} · ${state.op.libelle} · ${requirement?requirement.name+' : '+(requirement.confirmedAvailable?'disponible confirmée':'en attente'):'condition retirée'}`);
  await logPieceEvent(state.piece.id,req.user,'matiere_etape','Condition matière modifiée',`${state.op.libelle} · ${requirement?requirement.name+' : '+(requirement.confirmedAvailable?'disponible confirmée':'en attente'):'condition retirée'} ; planning à recalculer.`);
  const result={ok:true,requirement};await runSql('UPDATE material_stage_previews SET confirmedatms=?,resultjson=? WHERE id=?',[Date.now(),JSON.stringify(result),draft.id]);return result;
 });res.json(result);
}catch(e){if(e.status)return res.status(e.status).json({error:e.message});next(e)}});

router.post('/operations/:opId/:action', auth, async (req, res) => {
  const { opId, action } = req.params;
  const op = await queryOne('SELECT * FROM operations WHERE id = ?', [opId]);
  if (!op) return res.status(404).json({ error: 'Opération introuvable' });
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [op.pieceId]);
  if (!piece) return res.status(404).json({ error: 'OF introuvable' });

  const result = await runOperationAction(op, piece, action, req.body, req.user);
  if (result.status !== 200) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

// --- PIECE-LEVEL WORKFLOW ACTIONS ---

router.post('/pieces/:id/:action', auth, async (req, res) => {
  const { id, action } = req.params;
  const p = await queryOne('SELECT * FROM pieces WHERE id = ?', [id]);
  if (!p) return res.status(404).json({ error: 'Pièce introuvable' });
  const b = req.body || {};

  if (action === 'be') {
    if (!['directeur', 'be'].includes(req.user.role)) return res.status(403).json({ error: 'Accès refusé' });
    await runSql(
      'UPDATE pieces SET beNomFichier = ?, beProgramme = ?, beDessin3d = ? WHERE id = ?',
      [b.nomFichier || '', b.programme || '', b.dessin3d || '', id]
    );
    await logAudit(req.user, 'DOSSIER BE MIS À JOUR', `${id} (${b.nomFichier || '—'})`);
    return res.json({ ok: true });
  }

  if (action === 'chef') {
    if (!['directeur', 'chef'].includes(req.user.role)) return res.status(403).json({ error: 'Accès refusé' });
    const chute = b.chuteDispo !== undefined ? (b.chuteDispo ? 1 : 0) : p.chuteDispo;
    let statut = p.statut;
    if (p.statut !== 'Clôturé') {
      if (!chute && !p.achatFait) statut = 'À acheter';
      else if (p.statut === 'À planifier' || p.statut === 'À acheter') statut = 'Prêt atelier';
    }

    const quantitePrevue = b.quantitePrevue !== undefined ? Math.max(1, parseInt(b.quantitePrevue, 10) || p.quantitePrevue) : p.quantitePrevue;
    const machineId = (b.machineId !== undefined || b.machine !== undefined)
      ? (await resolveMachineId(b.machineId, b.machine) ?? p.machineId)
      : p.machineId;
    const operateurId = (b.operateurId !== undefined || b.operateur !== undefined)
      ? (await resolveOperateurId(b.operateurId, b.operateur) ?? p.operateurId)
      : p.operateurId;

    const debutStr = b.debutStr !== undefined ? b.debutStr : (p.debutStr || '');
    const finStr = b.finStr !== undefined ? b.finStr : (p.finStr || '');
    const diffMin = parseMinutesDiff(debutStr, finStr);
    const tempsPrevuMin = b.tempsPrevuMin !== undefined
      ? Math.max(5, parseInt(b.tempsPrevuMin, 10) || p.tempsPrevuMin)
      : (diffMin > 0 ? diffMin : p.tempsPrevuMin);

    const explicitAssignment = b.machineId !== undefined || b.machine !== undefined || b.operateurId !== undefined || b.operateur !== undefined;
    const currentOperation = await queryOne("SELECT * FROM operations WHERE pieceId = ? AND statut IN ('En cours','Panne machine') LIMIT 1", [id]);
    if (quantitePrevue !== p.quantitePrevue && await queryOne("SELECT id FROM operations WHERE pieceId = ? AND remainingestimatejson <> '' LIMIT 1", [id])) return res.status(409).json({error:'La quantité ne peut pas être changée sans revoir les estimations restantes de chaque étape.'});
    if (quantitePrevue !== p.quantitePrevue && await queryOne("SELECT id FROM operations WHERE pieceId = ? AND statut <> 'En attente' LIMIT 1", [id])) return res.status(409).json({error:'La quantité ne peut pas être changée après le début d’une opération : cela modifierait les temps historiques de la gamme.'});
    if (currentOperation && (currentOperation.machineId !== machineId || currentOperation.operateurId !== operateurId)) {
      return res.status(409).json({error:'Mettez l’opération en pause ou résolvez la panne avant de changer son affectation.'});
    }
    await transaction(async () => {
      await runSql(
        `UPDATE pieces
         SET quantitePrevue = ?, machineId = ?, operateurId = ?, matiere = ?, outils = ?, fournisseur = ?,
             chuteDispo = ?, statut = ?, urgence = ?, delai = ?, ordrePlanning = ?,
             tempsPrevuMin = ?, debutStr = ?, finStr = ?, planningValide = 0, chefValide = 0
         WHERE id = ?`,
        [
          quantitePrevue,
          machineId,
          operateurId,
          b.matiere !== undefined ? b.matiere : p.matiere,
          b.outils !== undefined ? b.outils : p.outils,
          b.fournisseur !== undefined ? b.fournisseur : p.fournisseur,
          chute,
          statut,
          b.urgence || p.urgence,
          b.delai || p.delai,
          b.ordrePlanning !== undefined ? parseInt(b.ordrePlanning, 10) : p.ordrePlanning,
          tempsPrevuMin,
          debutStr,
          finStr,
          id
        ]
      );

      const ops = await queryAll('SELECT * FROM operations WHERE pieceId = ? ORDER BY ordre ASC, rowid ASC', [id]);
      const targetOp = ops.find(o => o.statut !== 'Terminée' && !o.estSousTraitance) || ops[0];
      if(targetOp?.remainingEstimateJson && (b.debutStr!==undefined||b.finStr!==undefined||b.tempsPrevuMin!==undefined)) throw Object.assign(new Error('Les temps de cette étape utilisent une estimation restante ; modification classique impossible.'),{status:409});
      if (targetOp && (explicitAssignment || b.debutStr !== undefined || b.finStr !== undefined || b.tempsPrevuMin !== undefined)) {
        const updateOpTime = ops.length === 1 && !(targetOp.tempsUnitaireMin > 0) ? tempsPrevuMin : targetOp.tempsPrevuMin;
        await runSql(
          `UPDATE operations
           SET machineId = ?, operateurId = ?, debutStr = ?, finStr = ?, tempsPrevuMin = ?
           WHERE id = ?`,
          [machineId, operateurId, debutStr, finStr, updateOpTime, targetOp.id]
        );
      }
      await syncPieceFromOperations(id);
    });

    await logAudit(req.user, 'PLANIFICATION MODIFIÉE', `${id} modifié (validation TV requise)`);
    return res.json({ ok: true });
  }

  if (['op-start', 'op-finish', 'pause', 'panne'].includes(action)) {
    const ops = await queryAll('SELECT * FROM operations WHERE pieceId = ? ORDER BY ordre ASC, rowid ASC', [id]);
    const targetOp =
      ops.find(o => o.statut === 'En cours') ||
      ops.find(o => o.statut !== 'Terminée' && mayOperate(o,req.user)) ||
      ops.find(o => o.statut !== 'Terminée') ||
      ops[0];
    if (!targetOp) return res.status(400).json({ error: 'Aucune opération sur cet OF' });
    const result = await runOperationAction(targetOp, p, action, b, req.user);
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    return res.json(result);
  }

  if (action === 'buy') {
    if (req.user.role !== 'directeur') return res.status(403).json({ error: 'Réservé au Directeur' });
    await transaction(async () => {
      await runSql("UPDATE pieces SET achatFait = 1, statut = 'Prêt atelier' WHERE id = ?", [id]);
      await syncPieceFromOperations(id);
    });
    await logAudit(req.user, 'ACHAT VALIDÉ', `Matière validée pour ${id}`);
    await logPieceEvent(id, req.user, 'achat_valide', 'Achat matière validé (Direction)', p.matiere || '');
    return res.json({ ok: true });
  }

  if (action === 'close') {
    if (req.user.role !== 'directeur') return res.status(403).json({ error: 'Réservé au Directeur' });
    const prixFinal = Number(b.prixFinal) >= 0 ? Number(b.prixFinal) : (p.prixFinal || 0);
    const prixEstime = Number(b.prixEstime) >= 0 ? Number(b.prixEstime) : (p.prixEstime || 0);
    const notesQualite = b.notesQualite !== undefined ? String(b.notesQualite).trim() : (p.notesQualite || '');
    await runSql(
      "UPDATE pieces SET statut = 'Clôturé', prixFinal = ?, prixEstime = ?, notesQualite = ?, closedAt = ? WHERE id = ?",
      [prixFinal, prixEstime, notesQualite, new Date().toLocaleString('fr-FR'), id]
    );
    await logAudit(req.user, 'CLÔTURE', `Dossier ${id} clôturé${prixFinal > 0 ? ` · Prix final : ${prixFinal.toLocaleString('fr-FR')} DZD` : ''}`);
    await logPieceEvent(id, req.user, 'cloture', 'Dossier clôturé (Direction)', prixFinal > 0 ? `Prix final : ${prixFinal.toLocaleString('fr-FR')} DZD` : '');
    return res.json({ ok: true });
  }

  if (action === 'archive') {
    if (req.user.role !== 'directeur') return res.status(403).json({ error: 'Réservé au Directeur' });
    const archived = b.archived !== undefined ? (b.archived ? 1 : 0) : (p.archived ? 0 : 1);
    await runSql('UPDATE pieces SET archived = ? WHERE id = ?', [archived, id]);
    await logAudit(req.user, archived ? 'OF ARCHIVÉ' : 'OF DÉSARCHIVÉ', id);
    await logPieceEvent(id, req.user, 'archive', archived ? 'OF archivé' : 'OF restauré des archives', '');
    return res.json({ ok: true, archived: !!archived });
  }

  return res.status(404).json({ error: 'Action inconnue' });
});

module.exports = router;
module.exports.createPieceFromInput = createPieceFromInput;
