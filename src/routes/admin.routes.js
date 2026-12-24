const fs = require('fs');
const path = require('path');
const express = require('express');
const {
  BACKUP_DIR,
  UPLOADS_DIR,
  queryOne,
  queryAll,
  runSql,
  transaction,
  hashPassword,
  logAudit,
  logPieceEvent,
  backupDB,
  restoreDBFromBuffer,
  getSettings,
  saveSettings,
  getAiSettingsPublic,
  saveAiSettings,
  upsertAiProfile,
  setActiveAiProfile,
  toggleAiProfile,
  deleteAiProfile,
  syncPieceFromOperations,
  getEnrichedPieces,
  getEnrichedPannes,
  getEnrichedStops,
  getMaintenanceLogs
} = require('../db/database');
const { testAiConnection, listAvailableModels } = require('../services/planAnalyzer');
const { auth, requireRole } = require('../middleware/auth');
const {day:usageDay}=require('../services/aiUsage');
const {calculateTrs}=require('../services/trs');
const {createFullBackup}=require('../services/fullBackup');
const {manager:githubBackup}=require('../services/githubAutoBackup');

const router = express.Router();
const uploadsRestore=require('../services/uploadsRestore');
router.get('/admin/uploads-restore/status',auth,requireRole('directeur'),(req,res)=>res.json(uploadsRestore.getState()));
router.post('/admin/uploads-restore/run',auth,requireRole('directeur'),async(req,res)=>{
  const result=await uploadsRestore.runRestore(req.user,{uploadsDir:UPLOADS_DIR,logAudit});
  if(!result.ok)return res.status(400).json({error:result.error});
  res.json(result);
});
router.get('/admin/github-backup/status',auth,requireRole('directeur'),(req,res)=>res.json(githubBackup.state()));
router.post('/admin/github-backup/run',auth,requireRole('directeur'),(req,res)=>{if(!githubBackup.state().enabled)return res.status(409).json({error:'Sauvegarde GitHub non activée sur le serveur.'});githubBackup.changed();res.status(202).json(githubBackup.state())});
router.post('/admin/github-backup/enable',auth,requireRole('directeur'),async(req,res,next)=>{try{
 const enabled=req.body?.enabled;if(typeof enabled!=='boolean'||req.body?.confirm!==true)return res.status(400).json({error:'Confirmez explicitement le changement.'});
 const requirements=githubBackup.state().requirements;
 if(enabled&&(!requirements.privateRepository||!requirements.token||!requirements.independentKey))return res.status(409).json({error:'Configuration incomplète sur l’hébergeur : dépôt privé, accès et clé indépendante requis.'});
 await runSql('INSERT INTO atelier_settings ("key",value) VALUES (?,?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value',['backup_github_auto_active',enabled?'1':'0']);
 githubBackup.setEnabled(enabled);await logAudit(req.user,enabled?'SAUVEGARDE AUTO ACTIVÉE':'SAUVEGARDE AUTO DÉSACTIVÉE','Choix explicite Direction ; la sauvegarde peut échouer ou être retardée.');res.json(githubBackup.state());
}catch(e){next(e)}});


const ALLOWED_ROLES = ['directeur', 'chef', 'be', 'operateur', 'tv'];

router.get('/trs/records',auth,requireRole('directeur','chef'),async (req,res)=>{
 const day=String(req.query.day||usageDay());
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(`${day}T00:00:00Z`))||new Date(`${day}T00:00:00Z`).toISOString().slice(0,10)!==day)return res.status(400).json({error:'Date invalide.'});
 const records=(await queryAll('SELECT r.*,m.nom,b.batchesJson FROM trs_records r JOIN machines m ON m.id=r.machineId LEFT JOIN trs_record_batches b ON b.machineId=r.machineId AND b.day=r.day WHERE r.day=? ORDER BY m.nom',[day])).map(r=>{let batches;try{batches=JSON.parse(r.batchesJson)}catch{};const {batchesJson,...safe}=r;return {...safe,batches:batches||[{idealMinutes:r.idealMinutes,good:r.good,reject:r.reject}],result:calculateTrs({...r,batches})}});
 res.json({day,records});
});
router.put('/trs/records/:machineId',auth,requireRole('directeur','chef'),async (req,res)=>{
 const {day,plannedMinutes,stopMinutes}=req.body||{};
 const batches=Array.isArray(req.body?.batches)?req.body.batches:[{idealMinutes:req.body?.idealMinutes,good:req.body?.good,reject:req.body?.reject}];
 const first=batches[0]||{};const {idealMinutes,good,reject}=first;
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(`${day}T00:00:00Z`))||new Date(`${day}T00:00:00Z`).toISOString().slice(0,10)!==day)return res.status(400).json({error:'Date invalide.'});
 if(!await queryOne('SELECT id FROM machines WHERE id=? AND actif=1',[req.params.machineId]))return res.status(404).json({error:'Machine active introuvable.'});
 if(![plannedMinutes,stopMinutes].every(v=>typeof v==='number'&&Number.isFinite(v))||!batches.every(b=>[b.idealMinutes,b.good,b.reject].every(v=>typeof v==='number'&&Number.isFinite(v)))||plannedMinutes>1440)return res.status(400).json({error:'Valeurs numériques invalides.'});
 const result=calculateTrs({plannedMinutes,stopMinutes,batches});if(!result.available)return res.status(400).json({error:result.reason});
 await transaction(async ()=>{await runSql(`INSERT INTO trs_records(machineId,day,plannedMinutes,stopMinutes,idealMinutes,good,reject,updatedBy,updatedAtMs) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(machineId,day) DO UPDATE SET plannedMinutes=excluded.plannedMinutes,stopMinutes=excluded.stopMinutes,idealMinutes=excluded.idealMinutes,good=excluded.good,reject=excluded.reject,updatedBy=excluded.updatedBy,updatedAtMs=excluded.updatedAtMs`,[req.params.machineId,day,plannedMinutes,stopMinutes,idealMinutes,good,reject,req.user.id,Date.now()]);await runSql('INSERT INTO trs_record_batches(machineid,day,batchesjson) VALUES(?,?,?) ON CONFLICT (machineid,day) DO UPDATE SET batchesjson=excluded.batchesjson',[req.params.machineId,day,JSON.stringify(batches.map(b=>({idealMinutes:b.idealMinutes,good:b.good,reject:b.reject,reference:String(b.reference||'').slice(0,100)})))]);
 await logAudit(req.user,'TRS SAISI',`${req.params.machineId} · ${day}`)});res.json({ok:true,result});
});

router.get('/settings', auth, async (req, res) => {
  res.json(await getSettings());
});

router.put('/settings', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { workDays, shiftStart, shiftEnd } = req.body || {};
  if (workDays !== undefined && (!Array.isArray(workDays) || workDays.length === 0 || workDays.some(d => !Number.isInteger(d) || d < 0 || d > 6))) {
    return res.status(400).json({ error: 'Sélectionnez des jours ouvrés valides' });
  }
  const current = await getSettings();
  const start = shiftStart !== undefined ? shiftStart : current.shiftStart;
  const end = shiftEnd !== undefined ? shiftEnd : current.shiftEnd;
  const validTime = t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  if (!validTime(start) || !validTime(end) || start >= end) return res.status(400).json({ error: 'Horaires invalides : la fin doit être après le début.' });
  await saveSettings({ workDays, shiftStart, shiftEnd });
  await logAudit(req.user, 'CALENDRIER ATELIER MODIFIÉ', `${shiftStart || '08:00'}–${shiftEnd || '17:00'}`);
  res.json({ ok: true, settings: await getSettings() });
});

// The counter tracks provider-reported tokens per authenticated user, all AI features.
router.get('/admin/ai-usage',auth,requireRole('directeur'),async (req,res)=>{
 const today=usageDay();
 const users=await queryAll(`SELECT u.id,u.nom,u.role,u.actif,COALESCE(l.dailyLimit,0) AS dailyLimit,COALESCE(a.inputTokens,0) AS inputTokens,COALESCE(a.outputTokens,0) AS outputTokens,COALESCE(a.totalTokens,0) AS totalTokens,COALESCE(a.calls,0) AS calls,COALESCE(a.unknownCalls,0) AS unknownCalls FROM users u LEFT JOIN ai_user_limits l ON l.userId=u.id LEFT JOIN ai_daily_usage a ON a.userId=u.id AND a.day=? WHERE u.role<>'tv' ORDER BY u.nom`,[today]);
 res.json({day:today,timezone:'Africa/Algiers',users});
});
// Compteur de tokens par FOURNISSEUR IA enregistré (aujourd'hui + historique 30 jours).
router.get('/admin/ai-usage/providers',auth,requireRole('directeur'),async (req,res)=>{
 const rows=await queryAll(`SELECT p.providerid AS "providerId",p.label,p.provider,p.day,p.inputtokens AS "inputTokens",p.outputtokens AS "outputTokens",p.totaltokens AS "totalTokens",p.calls,p.unknowncalls AS "unknownCalls",u.nom AS "userNom",p.userid AS "userId"
   FROM ai_provider_usage p JOIN users u ON u.id=p.userid
   WHERE p.day >= to_char((now() AT TIME ZONE 'Africa/Algiers')::date - 29, 'YYYY-MM-DD')
   ORDER BY p.day DESC, p.totaltokens DESC`);
 const pub=await require('../db/database').getAiSettingsPublic();
 res.json({day:usageDay(),timezone:'Africa/Algiers',rows:rows.map(r=>({userId:r.userId,userNom:r.userNom,providerId:r.providerId,label:r.label,provider:r.provider,day:r.day,inputTokens:Number(r.inputTokens)||0,outputTokens:Number(r.outputTokens)||0,totalTokens:Number(r.totalTokens)||0,calls:Number(r.calls)||0,unknownCalls:Number(r.unknownCalls)||0})),profiles:(pub.profiles||[]).map(p=>({id:p.id,label:p.label,provider:p.provider,enabled:p.enabled===false?false:true,isActive:!!p.isActive}))});
});
router.put('/admin/ai-usage/:userId/limit',auth,requireRole('directeur'),async (req,res)=>{
 const {dailyLimit}=req.body||{};const id=req.params.userId;
 if(!await queryOne('SELECT id FROM users WHERE id=?',[id]))return res.status(404).json({error:'Utilisateur introuvable.'});
 if(!Number.isSafeInteger(dailyLimit)||dailyLimit<0||dailyLimit>1000000000)return res.status(400).json({error:'La limite doit être un entier entre 0 et 1 milliard ; 0 désactive la limite.'});
 await runSql('INSERT INTO ai_user_limits(userId,dailyLimit) VALUES (?,?) ON CONFLICT(userId) DO UPDATE SET dailyLimit=excluded.dailyLimit',[id,dailyLimit]);
 await logAudit(req.user,'LIMITE IA MODIFIÉE',`${id} · ${dailyLimit||'sans limite'} tokens / jour`);
 res.json({ok:true});
});
router.get('/admin/ai-settings', auth, requireRole('directeur'), async (req, res) => {
  res.json(await getAiSettingsPublic());
});

router.put('/admin/ai-settings', auth, requireRole('directeur'), async (req, res) => {
  const { provider, apiKey, model, baseUrl, clearKey } = req.body || {};
  await saveAiSettings({ provider, apiKey, model, baseUrl, clearKey: Boolean(clearKey) });
  const pub = await getAiSettingsPublic();
  await logAudit(
    req.user,
    'CONFIGURATION IA MODIFIÉE',
    `Provider: ${pub.provider} (${pub.resolvedProvider})${pub.model ? ' · Modèle: ' + pub.model : ''}${clearKey ? ' · Clé supprimée' : ''}`
  );
  res.json({ ok: true, aiSettings: pub });
});

router.post('/admin/ai-settings/test', auth, requireRole('directeur'), async (req, res) => {
  try {
    const { profileId, provider, apiKey, model, baseUrl } = req.body || {};
    const hasOverride = profileId || provider !== undefined || apiKey !== undefined || model !== undefined || baseUrl !== undefined;
    const result = await testAiConnection(hasOverride ? { profileId, provider, apiKey, model, baseUrl } : null);
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Échec du test IA' });
  }
});

router.post('/admin/ai-settings/models', auth, requireRole('directeur'), async (req, res) => {
  try {
    const { profileId, provider, apiKey, baseUrl } = req.body || {};
    const hasOverride = profileId || provider !== undefined || apiKey !== undefined || baseUrl !== undefined;
    const result = await listAvailableModels(hasOverride ? { profileId, provider, apiKey, baseUrl } : null);
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, models: [], error: err.message || 'Impossible de lister les modèles' });
  }
});

router.post('/admin/ai-profiles', auth, requireRole('directeur'), async (req, res) => {
  const { id, label, provider, apiKey, model, baseUrl, enabled = true, setActive = true } = req.body || {};
  if (!id && !String(apiKey || '').trim() && provider !== 'custom') {
    return res.status(400).json({ error: 'Clé API requise pour enregistrer ce fournisseur.' });
  }
  const saved = await upsertAiProfile({ id, label, provider, apiKey, model, baseUrl, enabled, setActive });
  await logAudit(req.user, id ? 'PROFIL IA MODIFIÉ' : 'PROFIL IA AJOUTÉ', `${saved.label} (${saved.provider}${saved.model ? ' · ' + saved.model : ''})`);
  res.json({ ok: true, profileId: saved.id, aiSettings: await getAiSettingsPublic() });
});

router.post('/admin/ai-profiles/:id/activate', auth, requireRole('directeur'), async (req, res) => {
  const p = await setActiveAiProfile(req.params.id);
  if (!p) return res.status(404).json({ error: 'Profil IA introuvable' });
  await logAudit(req.user, 'PROFIL IA ACTIVÉ', `${p.label} (${p.provider})`);
  res.json({ ok: true, aiSettings: await getAiSettingsPublic() });
});

router.post('/admin/ai-profiles/:id/toggle', auth, requireRole('directeur'), async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const p = await toggleAiProfile(req.params.id, enabled);
  if (!p) return res.status(404).json({ error: 'Profil IA introuvable' });
  await logAudit(req.user, enabled ? 'PROFIL IA ACTIVÉ' : 'PROFIL IA DÉSACTIVÉ', `${p.label} (${p.provider})`);
  res.json({ ok: true, aiSettings: await getAiSettingsPublic() });
});

router.delete('/admin/ai-profiles/:id', auth, requireRole('directeur'), async (req, res) => {
  await deleteAiProfile(req.params.id);
  await logAudit(req.user, 'PROFIL IA SUPPRIMÉ', req.params.id);
  res.json({ ok: true, aiSettings: await getAiSettingsPublic() });
});

router.post('/users', auth, requireRole('directeur'), async (req, res) => {
  const { nom, username, password, role } = req.body || {};
  if (!nom?.trim() || !username?.trim() || !password) {
    return res.status(400).json({ error: 'Nom, identifiant et mot de passe requis' });
  }
  const cleanRole = ALLOWED_ROLES.includes(role) ? role : 'operateur';
  try {
    const id = 'u_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    await runSql(
      'INSERT INTO users (id, nom, username, passwordHash, role, actif) VALUES (?,?,?,?,?,1)',
      [id, nom.trim(), username.trim(), hashPassword(password), cleanRole]
    );
    await logAudit(req.user, 'UTILISATEUR CRÉÉ', `${nom.trim()} (${cleanRole})`);
    res.status(201).json({ ok: true, id });
  } catch {
    res.status(400).json({ error: 'Identifiant déjà utilisé' });
  }
});

router.put('/users/:id', auth, requireRole('directeur'), async (req, res) => {
  const { id } = req.params;
  const u = await queryOne('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) return res.status(404).json({ error: 'Utilisateur introuvable' });

  const { nom, role, password, actif } = req.body || {};
  const newNom = nom !== undefined && String(nom).trim() ? String(nom).trim() : u.nom;
  const newRole = role !== undefined ? String(role).trim() : u.role;
  const newActif = actif !== undefined ? (actif ? 1 : 0) : u.actif;

  if (!ALLOWED_ROLES.includes(newRole)) {
    return res.status(400).json({ error: `Rôle invalide (${ALLOWED_ROLES.join(', ')})` });
  }

  if (u.role === 'directeur' && (newRole !== 'directeur' || !newActif)) {
    const otherDirectors = (await queryOne(
      "SELECT COUNT(*) AS c FROM users WHERE role = 'directeur' AND actif = 1 AND id != ?",
      [id]
    )).c;
    if (otherDirectors === 0) {
      return res.status(400).json({ error: 'Impossible de retirer ou désactiver le dernier Directeur actif' });
    }
  }

  const newPassHash = password && String(password).trim() ? hashPassword(String(password)) : u.passwordHash;

  await runSql(
    'UPDATE users SET nom = ?, role = ?, passwordHash = ?, actif = ? WHERE id = ?',
    [newNom, newRole, newPassHash, newActif, id]
  );

  const changes = [];
  if (newNom !== u.nom) changes.push(`Nom: ${u.nom} → ${newNom}`);
  if (newRole !== u.role) changes.push(`Rôle: ${newRole}`);
  if (password && String(password).trim()) changes.push('MDP réinitialisé');
  if (newActif !== u.actif) changes.push(newActif ? 'Activé' : 'Désactivé');

  await logAudit(req.user, 'UTILISATEUR MODIFIÉ', `${newNom}${changes.length ? ' · ' + changes.join(' · ') : ''}`);
  res.json({ ok: true });
});

router.post('/machines', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { nom, type, tauxHoraire, capaciteJourMin, intervalleEntretienH } = req.body || {};
  if (!nom?.trim()) return res.status(400).json({ error: 'Nom de machine requis' });
  const id = 'm_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const taux = Number(tauxHoraire) > 0 ? Number(tauxHoraire) : 2500;
  const cap = Number(capaciteJourMin) > 0 ? Math.round(Number(capaciteJourMin)) : 480;
  const inter = Number(intervalleEntretienH) > 0 ? Number(intervalleEntretienH) : 200;
  await runSql(
    'INSERT INTO machines (id, nom, type, tauxHoraire, capaciteJourMin, actif, enPanne, heuresCompteur, intervalleEntretienH, dernierEntretienH, dernierEntretienDate) VALUES (?,?,?,?,?,1,0,0,?,0,?)',
    [id, nom.trim(), (type || 'Usinage').trim(), taux, cap, inter, new Date().toISOString().slice(0, 10)]
  );
  await logAudit(req.user, 'MACHINE AJOUTÉE', `${nom.trim()} (${taux} DZD/h)`);
  res.status(201).json({ ok: true, id });
});

router.put('/machines/:id', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { id } = req.params;
  const m = await queryOne('SELECT * FROM machines WHERE id = ?', [id]);
  if (!m) return res.status(404).json({ error: 'Machine introuvable' });

  const { nom, type, actif, tauxHoraire, capaciteJourMin, enPanne, intervalleEntretienH, heuresCompteur } = req.body || {};
  const newNom = nom !== undefined && String(nom).trim() ? String(nom).trim() : m.nom;
  const newType = type !== undefined && String(type).trim() ? String(type).trim() : m.type;
  const newActif = actif !== undefined ? (actif ? 1 : 0) : m.actif;
  const newTaux = tauxHoraire !== undefined && Number(tauxHoraire) > 0 ? Number(tauxHoraire) : m.tauxHoraire;
  const newCap = capaciteJourMin !== undefined && Number(capaciteJourMin) > 0 ? Math.round(Number(capaciteJourMin)) : m.capaciteJourMin;
  const newPanne = enPanne !== undefined ? (enPanne ? 1 : 0) : m.enPanne;
  const newInter = intervalleEntretienH !== undefined && Number(intervalleEntretienH) > 0 ? Number(intervalleEntretienH) : (m.intervalleEntretienH || 200);
  const newHeures = heuresCompteur !== undefined && Number(heuresCompteur) >= 0 ? Number(heuresCompteur) : (m.heuresCompteur || 0);

  await transaction(async () => {
    await runSql(
      'UPDATE machines SET nom = ?, type = ?, tauxHoraire = ?, capaciteJourMin = ?, actif = ?, enPanne = ?, intervalleEntretienH = ?, heuresCompteur = ? WHERE id = ?',
      [newNom, newType, newTaux, newCap, newActif, newPanne, newInter, newHeures, id]
    );
    if (!newActif) {
      await runSql(
        `UPDATE pieces SET planningValide = 0
         WHERE machineId = ? OR id IN (SELECT pieceId FROM operations WHERE machineId = ?)`,
        [id, id]
      );
    }
  });

  await logAudit(req.user, 'MACHINE MODIFIÉE', `${newNom} (${newActif ? 'Active' : 'Désactivée'})`);
  res.json({ ok: true });
});

router.post('/machines/:id/maintenance', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { id } = req.params;
  const m = await queryOne('SELECT * FROM machines WHERE id = ?', [id]);
  if (!m) return res.status(404).json({ error: 'Machine introuvable' });

  const { description, type = 'Préventive' } = req.body || {};
  const desc = (description || '').trim() || 'Entretien préventif (graissage, contrôle géométrie, niveaux)';
  const today = new Date().toISOString().slice(0, 10);
  const logId = 'mnt_' + Date.now() + '_' + Math.floor(Math.random() * 1000);

  await transaction(async () => {
    await runSql(
      'UPDATE machines SET dernierEntretienH = ?, dernierEntretienDate = ? WHERE id = ?',
      [m.heuresCompteur || 0, today, id]
    );
    await runSql(
      'INSERT INTO maintenance_logs (id, machineId, type, description, heuresAuCompteur, effectuePar, createdAt) VALUES (?,?,?,?,?,?,?)',
      [logId, id, type, desc, m.heuresCompteur || 0, req.user.nom, new Date().toLocaleString('fr-FR')]
    );
  });

  await logAudit(req.user, 'ENTRETIEN MACHINE', `${m.nom} (${Math.round(m.heuresCompteur || 0)}h) — ${desc}`);
  res.json({ ok: true, id: logId });
});

router.delete('/machines/:id', auth, requireRole('directeur'), async (req, res) => {
  const { id } = req.params;
  const m = await queryOne('SELECT * FROM machines WHERE id = ?', [id]);
  if (!m) return res.status(404).json({ error: 'Machine introuvable' });

  const linked = await queryOne(
    `SELECT p.id FROM pieces p
     WHERE p.statut != 'Clôturé'
       AND (p.machineId = ? OR p.id IN (SELECT pieceId FROM operations WHERE machineId = ?))
     LIMIT 1`,
    [id, id]
  );
  if (linked) {
    return res.status(400).json({ error: `Impossible : des OF actifs (${linked.id}) utilisent ${m.nom}` });
  }

  await runSql('DELETE FROM machines WHERE id = ?', [id]);
  await logAudit(req.user, 'MACHINE SUPPRIMÉE', m.nom);
  res.json({ ok: true });
});

router.post('/pannes/:id/resolve', auth, requireRole('directeur', 'chef'), async (req, res) => {
  const { id } = req.params;
  const panne = await queryOne('SELECT * FROM pannes WHERE id = ?', [id]);
  if (!panne) return res.status(404).json({ error: 'Panne introuvable' });

  const dureeArretMin = panne.createdAtMs > 0
    ? Math.max(1, Math.round((Date.now() - panne.createdAtMs) / 60000))
    : 30;

  await transaction(async () => {
    await runSql(
      "UPDATE pannes SET statut = 'Résolue', dureeArretMin = ?, resolvedAt = ? WHERE id = ?",
      [dureeArretMin, new Date().toLocaleString('fr-FR'), id]
    );

    // Un arrêt qualifié « panne » et son ticket partagent le même horodatage.
    // Résoudre uniquement l'arrêt associé, jamais les autres blocages de l'opération.
    if (panne.operationId && panne.createdAtMs) {
      await runSql("UPDATE operation_stops SET statut = 'Résolu', dureeMin = ?, resolvedAt = ?, resolvedBy = ? WHERE operationId = ? AND categorie = 'panne' AND statut = 'Ouvert' AND createdAtMs = ?",
        [dureeArretMin, new Date().toLocaleString('fr-FR'), req.user.nom, panne.operationId, panne.createdAtMs]);
    }

    if (panne.machineId) {
      const remaining = (await queryOne(
        "SELECT COUNT(*) AS c FROM pannes WHERE machineId = ? AND statut = 'Ouverte'",
        [panne.machineId]
      )).c;
      if (remaining === 0) {
        await runSql('UPDATE machines SET enPanne = 0 WHERE id = ?', [panne.machineId]);
      }
    }

    if (panne.operationId) {
      const op = await queryOne('SELECT * FROM operations WHERE id = ?', [panne.operationId]);
      if (op && op.statut === 'Panne machine') {
        await runSql("UPDATE operations SET statut = 'En pause' WHERE id = ?", [op.id]);
        await syncPieceFromOperations(op.pieceId);
      }
    } else if (panne.pieceId) {
      const ops = await queryAll("SELECT id FROM operations WHERE pieceId = ? AND statut = 'Panne machine'", [panne.pieceId]);
      for (const op of ops) {
        await runSql("UPDATE operations SET statut = 'En pause' WHERE id = ?", [op.id]);
      }
      await syncPieceFromOperations(panne.pieceId);
    }
  });

  await logAudit(req.user, 'PANNE RÉSOLUE', `Ticket ${id} résolu (${dureeArretMin} min d'arrêt)`);
  if (panne.pieceId) {
    await logPieceEvent(panne.pieceId, req.user, 'panne_resolue', 'Panne machine résolue', `Durée d'arrêt : ${dureeArretMin} min`);
  }
  res.json({ ok: true, dureeArretMin });
});

// Explicitly downloaded, unencrypted snapshot. No claim of off-site storage.
router.get('/admin/download-full-backup',auth,requireRole('directeur'),async(req,res)=>{
 try {
  const {buffer,manifest}=await createFullBackup();
  await logAudit(req.user,'EXPORT SAUVEGARDE COMPLÈTE',`${manifest.files.length} fichiers · ${manifest.createdAt}`);
  res.set('Cache-Control','no-store');res.set('Content-Type','application/zip');res.set('X-Backup-Missing-Count',String(manifest.missingReferencedUploads.length));
  res.set('Content-Disposition',`attachment; filename="atelier-sauvegarde-${manifest.createdAt.slice(0,10)}.zip"`);
  res.send(buffer);
 }catch(err){res.status(500).json({error:err.message||'Échec de la sauvegarde.'})}
});

router.post('/admin/backup', auth, requireRole('directeur'), async (req, res) => {
  try {
    const file = await backupDB('manual');
    await logAudit(req.user, 'SAUVEGARDE DB', file);
    res.json({ ok: true, file });
  } catch (err) {
    res.status(500).json({ error: 'Erreur sauvegarde : ' + err.message });
  }
});

router.get('/admin/download-db', auth, requireRole('directeur'), async (req, res) => {
  try {
    const filename = await backupDB('download');
    const fullPath = path.join(BACKUP_DIR, filename);
    await logAudit(req.user, 'TÉLÉCHARGEMENT DB', filename);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const stream = fs.createReadStream(fullPath);
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: 'Erreur téléchargement DB : ' + err.message });
  }
});

router.get('/admin/export-history', auth, requireRole('directeur'), async (req, res) => {
  const payload = {
    exportedAt: new Date().toISOString(),
    exportedBy: req.user.nom,
    settings: await getSettings(),
    users: await queryAll('SELECT id, nom, username, role, actif FROM users ORDER BY role, nom'),
    machines: await queryAll('SELECT * FROM machines ORDER BY nom'),
    pieces: await getEnrichedPieces(),
    pannes: await getEnrichedPannes(),
    stops: await getEnrichedStops(),
    maintenanceLogs: await getMaintenanceLogs(),
    auditLogs: await queryAll('SELECT * FROM audit_logs ORDER BY rowid DESC LIMIT 1000')
  };
  await logAudit(req.user, 'EXPORT HISTORIQUE COMPLET', `${payload.pieces.length} OF(s) exporté(s)`);
  res.json(payload);
});

// Restauration complète depuis l'archive ZIP « Base + fichiers (.ZIP) » (corps binaire, limite 80 Mo).
const fullRestore=require('../services/fullRestore');
router.post('/admin/restore-full', auth, requireRole('directeur'), express.raw({ type: ['application/zip','application/octet-stream'], limit: '80mb' }), async (req, res) => {
  try {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return res.status(400).json({ error: 'Archive ZIP manquante.' });
    const result = await fullRestore.restoreFullBackup(buf, { uploadsDir: UPLOADS_DIR, backupDir: BACKUP_DIR, restoreDb: restoreDBFromBuffer });
    await logAudit(req.user, 'RESTAURATION COMPLÈTE', `Base + ${result.files - 1} fichier(s) restaurés depuis l’archive du ${result.createdAt}.`);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Restauration complète impossible.' });
  }
});

router.post('/admin/restore-db', auth, requireRole('directeur'), async (req, res) => {
  const { base64 } = req.body || {};
  if (!base64) return res.status(400).json({ error: 'Fichier de sauvegarde JSON manquant' });
  try {
    const clean = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
    const buf = Buffer.from(clean, 'base64');
    if (buf.length > 25 * 1024 * 1024) {
      return res.status(400).json({ error: 'Sauvegarde trop volumineuse (max 25 Mo)' });
    }
    await restoreDBFromBuffer(buf);
    await logAudit(req.user, 'RESTAURATION DB', `Base PostgreSQL restaurée (${Math.round(buf.length / 1024)} Ko)`);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
