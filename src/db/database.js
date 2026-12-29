// Couche base de données — PostgreSQL uniquement (plus de SQLite).
// Toutes les fonctions sont asynchrones (pg). Les noms de colonnes sont ceux du
// code (camelCase) : pgcore remappe minuscules PostgreSQL -> camelCase JS.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pgcore = require('./pgcore');

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : null;
const BACKUP_DIR = process.env.BACKUP_DIR || (DATA_DIR ? path.join(DATA_DIR, 'backups') : path.join(__dirname, '../../backups'));
const UPLOADS_DIR = process.env.UPLOADS_DIR || (DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, '../../uploads'));

const { queryAll, queryOne, runSql, transaction, afterCommit } = pgcore;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

// ---------- Réglages atelier ----------
async function getSettings() {
  const rows = await queryAll('SELECT "key", value FROM atelier_settings');
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  let workDays = [0, 1, 2, 3, 4]; // Dimanche -> Jeudi
  try { if (map.workDays) workDays = JSON.parse(map.workDays); } catch {}
  return {
    workDays,
    shiftStart: map.shiftStart || '08:00',
    shiftEnd: map.shiftEnd || '17:00'
  };
}

async function saveSettings({ workDays, shiftStart, shiftEnd }) {
  await transaction(async () => {
    if (Array.isArray(workDays)) {
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['workDays', JSON.stringify(workDays)]);
    }
    if (shiftStart) {
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['shiftStart', shiftStart]);
    }
    if (shiftEnd) {
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['shiftEnd', shiftEnd]);
    }
  });
}

const AI_PROVIDERS_META = [
  { id: 'qwen', label: 'Alibaba Qwen Officiel (International / Singapour)', defaultModel: 'qwen3.8-flash', defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', note: 'API officielle Alibaba Cloud Model Studio (qwen3.8-flash, qwen3.8-max, qwen-vl-max)' },
  { id: 'qwen_us', label: 'Alibaba Qwen Officiel (Région US / Virginie)', defaultModel: 'qwen3.8-flash', defaultBaseUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', note: 'Clé Alibaba Cloud créée en région US (Virginie)' },
  { id: 'qwen_cn', label: 'Alibaba Qwen Officiel (Région Chine / Pékin)', defaultModel: 'qwen3.8-flash', defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', note: 'Clé Alibaba Cloud créée en région Chine continentale' },
  { id: 'openrouter', label: 'OpenRouter (1 clé → tous les modèles)', defaultModel: 'nvidia/nemotron-3.5-super-vl:free', defaultBaseUrl: '', note: 'Permet de tester Qwen, Gemini, Claude, GPT ou des modèles :free avec une seule clé. ⚠️ Choisissez un modèle de DISCUSSION (pas les modèles « decision », « toolcall » ou « embed »)' },
  { id: 'nvidia', label: 'NVIDIA NIM (clé nvapi-…)', defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b', defaultBaseUrl: 'https://integrate.api.nvidia.com/v1', note: 'Clé créée sur build.nvidia.com (commence par nvapi-). Modèle conseillé : nvidia/nemotron-3.5-super-vl-120b-a12b (lit les images)' },
  { id: 'gemini', label: 'Google Gemini (AI Studio)', defaultModel: 'gemini-3.8-flash', defaultBaseUrl: '', note: 'Lit directement images JPG/PNG et PDF nativement' },
  { id: 'openai', label: 'OpenAI (GPT-4o / GPT-4o-mini)', defaultModel: 'gpt-4o-mini', defaultBaseUrl: '', note: 'Très fiable sur plans mécaniques et JSON structuré' },
  { id: 'anthropic', label: 'Anthropic Claude (Sonnet 4)', defaultModel: 'claude-sonnet-4-20250514', defaultBaseUrl: '', note: 'Excellente compréhension technique & CAO' },
  { id: 'groq', label: 'Groq (Vision ultra-rapide)', defaultModel: 'meta-llama/llama-4-scout-17b-16e-instruct', defaultBaseUrl: '', note: 'Rapide, quota gratuit généreux' },
  { id: 'custom', label: 'Endpoint personnalisé (Compatible OpenAI / Ollama)', defaultModel: 'llava', defaultBaseUrl: '', note: 'Serveur local Ollama, LM Studio, Mistral, DeepSeek, etc.' },
  { id: 'auto', label: 'Automatique (détection selon clé)', defaultModel: '', defaultBaseUrl: '', note: 'Détecte Gemini (AIza), Claude (sk-ant), OpenRouter (sk-or), Groq (gsk_) ou OpenAI' }
];

function maskSecretKey(k) {
  const s = String(k || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function resolveProviderId(provider, apiKey = '') {
  let p = String(provider || 'auto').trim();
  if (p === 'auto') {
    if (!apiKey) return 'offline';
    if (apiKey.startsWith('AIza')) return 'gemini';
    if (apiKey.startsWith('sk-ant-')) return 'anthropic';
    if (apiKey.startsWith('sk-or-')) return 'openrouter';
    if (apiKey.startsWith('gsk_')) return 'groq';
    if (apiKey.startsWith('nvapi-')) return 'nvidia';
    return 'openai';
  }
  return p;
}

async function readAiProfilesState() {
  const rows = await queryAll('SELECT "key", value FROM atelier_settings WHERE "key" ILIKE ?', ['ai_%']);
  const map = {};
  for (const r of rows) map[r.key] = r.value;

  let profiles = [];
  const hasProfilesKey = Object.prototype.hasOwnProperty.call(map, 'ai_profiles');
  if (hasProfilesKey) {
    try {
      const parsed = JSON.parse(map.ai_profiles || '[]');
      if (Array.isArray(parsed)) profiles = parsed;
    } catch {}
  } else {
    const legacyKey = (map.ai_api_key || '').trim();
    const legacyProvider = (map.ai_provider || 'auto').trim();
    const legacyModel = (map.ai_model || '').trim();
    const legacyBaseUrl = (map.ai_base_url || '').trim();
    if (legacyKey || (legacyProvider === 'custom' && legacyBaseUrl)) {
      const meta = AI_PROVIDERS_META.find(m => m.id === legacyProvider);
      profiles = [{
        id: 'aip_default',
        label: meta ? meta.label.split(' (')[0] : 'Configuration IA #1',
        provider: legacyProvider,
        apiKey: legacyKey,
        model: legacyModel,
        baseUrl: legacyBaseUrl,
        enabled: true,
        createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ')
      }];
    }
  }

  let activeId = (map.ai_active_profile_id || '').trim();
  if (activeId && !profiles.some(p => p.id === activeId)) activeId = '';
  if (!activeId && profiles.length > 0) {
    const firstEnabled = profiles.find(p => p.enabled !== false);
    if (firstEnabled) activeId = firstEnabled.id;
  }
  return { profiles, activeId, map };
}

async function writeAiProfilesState(profiles, activeId) {
  await transaction(async () => {
    await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['ai_profiles', JSON.stringify(profiles)]);
    await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['ai_active_profile_id', activeId || '']);
  });
}

async function getAiProfileById(id) {
  const { profiles } = await readAiProfilesState();
  return profiles.find(p => p.id === id) || null;
}

async function upsertAiProfile({ id, label, provider, apiKey, model, baseUrl, enabled = true, setActive = true }) {
  const allowed = new Set(AI_PROVIDERS_META.map(p => p.id));
  const { profiles, activeId } = await readAiProfilesState();
  const cleanProvider = allowed.has(String(provider || '').trim()) ? String(provider).trim() : 'qwen';
  const meta = AI_PROVIDERS_META.find(m => m.id === cleanProvider);

  const existingIdx = id ? profiles.findIndex(p => p.id === id) : -1;
  const profileId = existingIdx >= 0 ? profiles[existingIdx].id : `aip_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const prev = existingIdx >= 0 ? profiles[existingIdx] : null;

  const finalKey = apiKey !== undefined && String(apiKey).trim() !== ''
    ? String(apiKey).trim()
    : (prev?.apiKey || '');
  const finalLabel = String(label || '').trim() || prev?.label || `${meta ? meta.label.split(' (')[0] : cleanProvider}${model ? ` (${model})` : ''}`;
  const finalModel = model !== undefined ? String(model).trim() : (prev?.model || meta?.defaultModel || '');
  const finalBaseUrl = baseUrl !== undefined
    ? String(baseUrl).trim()
    : (prev?.baseUrl || meta?.defaultBaseUrl || '');

  const nextProfile = {
    id: profileId,
    label: finalLabel,
    provider: cleanProvider,
    apiKey: finalKey,
    model: finalModel,
    baseUrl: finalBaseUrl,
    enabled: Boolean(enabled),
    createdAt: prev?.createdAt || new Date().toISOString().slice(0, 16).replace('T', ' ')
  };

  const nextProfiles = [...profiles];
  if (existingIdx >= 0) nextProfiles[existingIdx] = nextProfile;
  else nextProfiles.push(nextProfile);

  let nextActiveId = activeId;
  if (setActive && nextProfile.enabled) {
    nextActiveId = profileId;
  } else if (nextActiveId === profileId && !nextProfile.enabled) {
    const fallback = nextProfiles.find(p => p.enabled);
    nextActiveId = fallback ? fallback.id : '';
  }

  await writeAiProfilesState(nextProfiles, nextActiveId);
  return nextProfile;
}

async function setActiveAiProfile(id) {
  const { profiles } = await readAiProfilesState();
  const idx = profiles.findIndex(p => p.id === id);
  if (idx < 0) return null;
  const nextProfiles = profiles.map(p => (p.id === id ? { ...p, enabled: true } : p));
  await writeAiProfilesState(nextProfiles, id);
  return nextProfiles[idx];
}

async function toggleAiProfile(id, enabled) {
  const { profiles, activeId } = await readAiProfilesState();
  const idx = profiles.findIndex(p => p.id === id);
  if (idx < 0) return null;
  const isEn = Boolean(enabled);
  const nextProfiles = profiles.map(p => (p.id === id ? { ...p, enabled: isEn } : p));
  let nextActiveId = activeId;
  if (isEn && !nextActiveId) nextActiveId = id;
  else if (!isEn && nextActiveId === id) {
    const fallback = nextProfiles.find(p => p.enabled);
    nextActiveId = fallback ? fallback.id : '';
  }
  await writeAiProfilesState(nextProfiles, nextActiveId);
  return nextProfiles[idx];
}

async function deleteAiProfile(id) {
  const { profiles, activeId } = await readAiProfilesState();
  const nextProfiles = profiles.filter(p => p.id !== id);
  let nextActiveId = activeId === id ? '' : activeId;
  if (!nextActiveId) {
    const fallback = nextProfiles.find(p => p.enabled);
    nextActiveId = fallback ? fallback.id : '';
  }
  await writeAiProfilesState(nextProfiles, nextActiveId);
  if (nextProfiles.length === 0) {
    await runSql("DELETE FROM atelier_settings WHERE \"key\" IN ('ai_api_key', 'ai_provider', 'ai_model', 'ai_base_url')");
  }
  return true;
}

async function getAiSettings() {
  const { profiles, activeId, map } = await readAiProfilesState();
  const activeProfile =
    profiles.find(p => p.id === activeId && p.enabled !== false) ||
    profiles.find(p => p.enabled !== false) ||
    null;

  if (activeProfile && (activeProfile.apiKey || (activeProfile.provider === 'custom' && activeProfile.baseUrl))) {
    const resolvedProvider = resolveProviderId(activeProfile.provider, activeProfile.apiKey);
    return {
      profileId: activeProfile.id,
      label: activeProfile.label,
      provider: activeProfile.provider,
      resolvedProvider,
      apiKey: activeProfile.apiKey,
      model: activeProfile.model || '',
      baseUrl: activeProfile.baseUrl || '',
      source: 'database'
    };
  }

  if (profiles.length > 0 && profiles.every(p => p.enabled === false)) {
    return { profileId: '', label: '', provider: 'auto', resolvedProvider: 'offline', apiKey: '', model: '', baseUrl: '', source: 'offline' };
  }

  const dbModel = (map.ai_model || '').trim();
  if (process.env.DASHSCOPE_API_KEY) {
    return { profileId: '', label: 'Qwen (ENV)', provider: 'qwen', resolvedProvider: 'qwen', apiKey: process.env.DASHSCOPE_API_KEY, model: dbModel || 'qwen3.8-flash', baseUrl: '', source: 'env' };
  }
  if (process.env.GEMINI_API_KEY) {
    return { profileId: '', label: 'Gemini (ENV)', provider: 'gemini', resolvedProvider: 'gemini', apiKey: process.env.GEMINI_API_KEY, model: dbModel || 'gemini-3.8-flash', baseUrl: '', source: 'env' };
  }
  if (process.env.OPENAI_API_KEY) {
    return { profileId: '', label: 'OpenAI (ENV)', provider: 'openai', resolvedProvider: 'openai', apiKey: process.env.OPENAI_API_KEY, model: dbModel || 'gpt-4o-mini', baseUrl: '', source: 'env' };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return { profileId: '', label: 'Anthropic (ENV)', provider: 'anthropic', resolvedProvider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY, model: dbModel || 'claude-sonnet-4-20250514', baseUrl: '', source: 'env' };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return { profileId: '', label: 'OpenRouter (ENV)', provider: 'openrouter', resolvedProvider: 'openrouter', apiKey: process.env.OPENROUTER_API_KEY, model: dbModel || 'nvidia/nemotron-3.5-super-vl:free', baseUrl: '', source: 'env' };
  }
  if (process.env.GROQ_API_KEY) {
    return { profileId: '', label: 'Groq (ENV)', provider: 'groq', resolvedProvider: 'groq', apiKey: process.env.GROQ_API_KEY, model: dbModel || 'meta-llama/llama-4-scout-17b-16e-instruct', baseUrl: '', source: 'env' };
  }

  return { profileId: '', label: '', provider: 'auto', resolvedProvider: 'offline', apiKey: '', model: '', baseUrl: '', source: 'offline' };
}

async function getAiSettingsPublic() {
  const cfg = await getAiSettings();
  const { profiles, activeId } = await readAiProfilesState();
  return {
    profileId: cfg.profileId || '',
    label: cfg.label || '',
    provider: cfg.provider,
    resolvedProvider: cfg.resolvedProvider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    hasApiKey: !!cfg.apiKey,
    maskedKey: maskSecretKey(cfg.apiKey),
    source: cfg.source,
    activeProfileId: activeId || '',
    profiles: profiles.map(p => ({
      id: p.id,
      label: p.label,
      provider: p.provider,
      resolvedProvider: resolveProviderId(p.provider, p.apiKey),
      model: p.model || '',
      baseUrl: p.baseUrl || '',
      enabled: p.enabled !== false,
      isActive: p.id === cfg.profileId && p.enabled !== false,
      hasApiKey: !!p.apiKey,
      maskedKey: maskSecretKey(p.apiKey),
      createdAt: p.createdAt || ''
    })),
    availableProviders: AI_PROVIDERS_META
  };
}

async function saveAiSettings({ provider, apiKey, model, baseUrl, clearKey }) {
  if (clearKey) {
    const { profiles, activeId } = await readAiProfilesState();
    if (activeId) await deleteAiProfile(activeId);
    else if (profiles.length > 0) await deleteAiProfile(profiles[0].id);
    await runSql("DELETE FROM atelier_settings WHERE \"key\" IN ('ai_api_key', 'ai_provider', 'ai_model', 'ai_base_url')");
    return;
  }
  const { activeId } = await readAiProfilesState();
  await upsertAiProfile({
    id: activeId || undefined,
    provider: provider || 'auto',
    apiKey,
    model,
    baseUrl,
    enabled: true,
    setActive: true
  });
}

// ---------- Séquences / révisions ----------
async function getNextOfId() {
  const year = new Date().getFullYear();
  const key = `OF-${year}`;
  return transaction(async () => {
    // Verrouille aussi le premier numéro, avant que la ligne de séquence existe.
    await runSql('SELECT pg_advisory_xact_lock(hashtext(?))', [key]);
    const row = await queryOne('SELECT lastvalue FROM sequences WHERE "key" = ? FOR UPDATE', [key]);
    let next = 1;
    if (row) {
      next = row.lastValue + 1;
      await runSql('UPDATE sequences SET lastvalue = ? WHERE "key" = ?', [next, key]);
    } else {
      const existing = await queryAll('SELECT id FROM pieces WHERE id ILIKE ?', [`${key}-%`]);
      const maxNum = existing.reduce((max, r) => {
        const num = parseInt(r.id.split('-').pop(), 10);
        return Number.isFinite(num) && num > max ? num : max;
      }, 0);
      next = maxNum + 1;
      await runSql('INSERT INTO sequences ("key", lastvalue) VALUES (?, ?)', [key, next]);
    }
    let candidate = `${key}-${String(next).padStart(4, '0')}`;
    while (await queryOne('SELECT id FROM pieces WHERE lower(id)=lower(?)',[candidate]) || await queryOne('SELECT number FROM of_reserved_numbers WHERE lower(number)=lower(?)',[candidate])) {
      next++; candidate = `${key}-${String(next).padStart(4, '0')}`;
    }
    await runSql('UPDATE sequences SET lastvalue=? WHERE "key"=?',[next,key]);
    return candidate;
  });
}

async function nextRevisionLabel(pieceId, categorie) {
  const row = await queryOne(
    'SELECT COUNT(*) AS c FROM be_files WHERE pieceid = ? AND categorie = ?',
    [pieceId, categorie]
  );
  const count = Number(row?.c || 0);
  const letter = String.fromCharCode(65 + (count % 26));
  const cycle = count >= 26 ? Math.floor(count / 26) + 1 : '';
  return `Rev ${letter}${cycle}`;
}

function computeOpPlannedMin(tempsReglageMin, tempsUnitaireMin, quantitePrevue, fallbackMin = 60) {
  const reg = Math.max(0, Number(tempsReglageMin) || 0);
  const unit = Math.max(0, Number(tempsUnitaireMin) || 0);
  const qty = Math.max(1, Number(quantitePrevue) || 1);
  if (unit > 0) return Math.max(5, Math.round(reg + unit * qty));
  return Math.max(5, Math.round(Number(fallbackMin) || reg || 60));
}

// ---------- Journalisation ----------
async function logAudit(user, action, details) {
  const auditId = 'log_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  await runSql(
    'INSERT INTO audit_logs (id, userid, "user", "role", action, details, createdat) VALUES (?,?,?,?,?,?,?)',
    [
      auditId,
      user?.id || null,
      user?.nom || 'Système',
      user?.role || 'system',
      action,
      details,
      new Date().toLocaleString('fr-FR')
    ]
  );
  // Dispatch push après COMMIT (jamais pendant la transaction).
  const push = require('../services/pushNotifications');
  if (push.isSupportedAction(action)) {
    afterCommit(async () => {
      try {
        const exists = await queryOne('SELECT id FROM audit_logs WHERE id = ?', [auditId]);
        if (exists) await push.dispatch(action, user?.id, details);
      } catch (err) {
        console.warn('Notification non envoyée:', err.message);
      }
    });
  }
}

async function logPieceEvent(pieceId, user, eventType, title, details = '') {
  if (!pieceId) return;
  await runSql(
    `INSERT INTO piece_events (id, pieceid, userid, usernom, userrole, eventtype, title, details, createdat, createdatms)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      'evt_' + Date.now() + '_' + Math.floor(Math.random() * 100000),
      pieceId,
      user?.id || null,
      user?.nom || 'Système',
      user?.role || 'system',
      eventType || 'info',
      title,
      details,
      new Date().toLocaleString('fr-FR'),
      Date.now()
    ]
  );
}

// ---------- Sauvegarde logique (JSON) — remplace la copie du fichier SQLite ----------
const BACKUP_TABLES = [
  'users', 'machines', 'atelier_settings', 'sequences', 'of_reserved_numbers', 'pieces', 'of_suivi_declare', 'ai_new_of_requests', 'operations', 'be_files',
  'pannes', 'maintenance_logs', 'piece_events', 'operation_stops', 'audit_logs',
  'planning_drafts', 'planning_published_segments', 'material_estimates', 'planning_unavailability',
  'trs_records', 'trs_record_batches', 'ai_daily_usage', 'ai_provider_usage', 'ai_user_limits',
  'web_push_keys', 'web_push_subscriptions', 'direction_conversations', 'direction_conversation_messages',
  'tv_pairing_codes', 'tv_sessions', 'direction_insight_decisions', 'direction_insight_journal'
];
const RESTORE_ORDER = [
  'users', 'machines', 'atelier_settings', 'sequences', 'of_reserved_numbers', 'pieces', 'of_suivi_declare', 'ai_new_of_requests', 'operations', 'be_files',
  'pannes', 'maintenance_logs', 'piece_events', 'operation_stops', 'audit_logs',
  'planning_drafts', 'planning_published_segments', 'material_estimates', 'planning_unavailability',
  'trs_records', 'trs_record_batches', 'ai_daily_usage', 'ai_provider_usage', 'ai_user_limits',
  'web_push_keys', 'web_push_subscriptions', 'direction_conversations', 'direction_conversation_messages',
  'tv_pairing_codes', 'tv_sessions', 'direction_insight_decisions', 'direction_insight_journal'
];

async function backupDB(tag = 'auto') {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const target = path.join(BACKUP_DIR, `atelier_${tag}_${stamp}.json`);
  const dump = {};
  for (const table of BACKUP_TABLES) {
    dump[table] = await queryAll(`SELECT * FROM ${table} ORDER BY rowid`);
  }
  fs.writeFileSync(target, JSON.stringify({ format: 'atelier-pg-backup', version: 1, createdAt: new Date().toISOString(), tables: dump }));
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map(x => x.name);
  const createdName = path.basename(target);
  files.slice(20).forEach(f => {
    if (f === createdName) return;
    try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
  });
  return createdName;
}

async function restoreDBFromBuffer(buffer) {
  let payload;
  try {
    payload = JSON.parse(String(buffer));
  } catch {
    throw new Error('Le fichier envoyé n’est pas une sauvegarde JSON valide (.json).');
  }
  if (!payload || payload.format !== 'atelier-pg-backup' || !payload.tables || typeof payload.tables !== 'object') {
    throw new Error('Format de sauvegarde incompatible.');
  }
  if (!payload.tables.users || !payload.tables.pieces) {
    throw new Error('Sauvegarde incomplète (tables users/pieces manquantes).');
  }
  try { await backupDB('pre_restore'); } catch (err) {
    throw new Error('Sauvegarde de sécurité impossible : restauration annulée.');
  }
  await transaction(async () => {
    await runSql('DELETE FROM ai_suivi_previews');
    await runSql('DELETE FROM be_fiche_previews');
    await runSql('DELETE FROM direction_insight_push');
    for (const table of [...RESTORE_ORDER].reverse()) {
      await runSql(`DELETE FROM ${table}`);
    }
    await runSql("SELECT setval(pg_get_serial_sequence('users','rowid'), 1, false)").catch(() => {});
    for (const table of RESTORE_ORDER) {
      const rows = payload.tables[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;
      // Colonnes présentes dans la sauvegarde (rowid régénéré automatiquement)
      const cols = Object.keys(rows[0]).filter(c => c !== 'rowid');
      for (const row of rows) {
        const values = cols.map(c => row[c] ?? null);
        const marks = cols.map(() => '?').join(',');
        const colList = cols.map(c => ['user', 'role', 'key'].includes(c) ? `"${c}"` : c).join(',');
        await runSql(`INSERT INTO ${table} (${colList}) VALUES (${marks}) ON CONFLICT DO NOTHING`, values);
      }
    }
  });
  // Messages Direction restaurés avec seq explicite : recaler l'identité pour les prochains ajouts.
  await runSql("SELECT setval(pg_get_serial_sequence('direction_conversation_messages','seq'), COALESCE((SELECT MAX(seq) FROM direction_conversation_messages), 1), true)").catch(() => {});
}

// ---------- Synchronisation pièce <- opérations ----------
async function syncPieceFromOperations(pieceId) {
  const piece = await queryOne('SELECT * FROM pieces WHERE id = ?', [pieceId]);
  if (!piece) return;
  const ops = await queryAll('SELECT * FROM operations WHERE pieceid = ? ORDER BY ordre ASC, rowid ASC', [pieceId]);
  if (ops.length === 0) return;

  let totalPrevu = 0;
  for (const o of ops) {
    // Une sous-traitance sans durée renseignée est inconnue, pas 60 minutes fabriquées.
    let planned = o.remainingEstimateJson ? (Number(o.tempsPrevuMin) || 0) : o.estSousTraitance ? (Number(o.tempsPrevuMin) || 0) : (o.tempsPrevuMin || 60);
    // Quantité réellement attendue à cette étape : la quantité de l'OF, sauf si un rebut
    // à l'étape précédente l'a réduite (quantiteAttendue > 0).
    const qtyForOp = Number(o.quantiteAttendue) > 0 ? Number(o.quantiteAttendue) : piece.quantitePrevue;
    if (Number(o.tempsUnitaireMin) > 0) {
      planned = computeOpPlannedMin(o.tempsReglageMin, o.tempsUnitaireMin, qtyForOp, planned);
      if (planned !== o.tempsPrevuMin) {
        await runSql('UPDATE operations SET tempsprevuMin = ? WHERE id = ?', [planned, o.id]);
        o.tempsPrevuMin = planned;
      }
    }
    totalPrevu += planned;
  }

  const totalReel = ops.reduce((s, o) => s + (o.tempsReelMin || 0), 0);
  const totalRebut = ops.reduce((s, o) => s + (o.quantiteRebut || 0), 0);

  const runningOp = ops.find(o => o.statut === 'En cours');
  const panneOp = ops.find(o => o.statut === 'Panne machine');
  const pausedOp = ops.find(o => o.statut === 'En pause');
  const nextPendingOp = ops.find(o => o.statut !== 'Terminée');
  const lastOp = ops[ops.length - 1];
  const allDone = ops.every(o => o.statut === 'Terminée');
  const anyStarted = ops.some(o => o.statut !== 'En attente');

  const currentOp = runningOp || panneOp || pausedOp || nextPendingOp || lastOp;

  let statut = piece.statut;
  if (piece.statut !== 'Clôturé' && piece.statut !== 'Refusé') {
    if (piece.validationDirection === 0) statut = 'À valider';
    else if (!piece.chuteDispo && !piece.achatFait && !anyStarted) statut = 'À acheter';
    else if (panneOp) statut = 'Panne machine';
    else if (runningOp) statut = 'En cours';
    else if (pausedOp) statut = 'En pause';
    else if (allDone) statut = 'À clôturer';
    else if (anyStarted) statut = 'Prêt atelier';
    else if (piece.statut === 'À acheter' && (piece.chuteDispo || piece.achatFait)) statut = 'Prêt atelier';
    else if ((piece.beValide || piece.beNonRequis) && piece.chefValide && (piece.chuteDispo || piece.achatFait)) statut = 'Prêt atelier';
  }

  let quantiteRealisee = piece.quantiteRealisee;
  // Sur une reprise multi-étapes, les pièces du premier usinage ne sont pas
  // automatiquement des pièces finies. La progression globale des étapes suit
  // uniquement la dernière étape ; le suivi déclaré finies/livrées reste séparé.
  if (ops.some(o=>o.remainingEstimateJson)) quantiteRealisee = lastOp.quantiteBonne || 0;
  else if (allDone) quantiteRealisee = lastOp.quantiteBonne || 0;
  else if (ops.length === 1) quantiteRealisee = ops[0].quantiteBonne || 0;
  else {
    const lastDone = [...ops].reverse().find(o => o.statut === 'Terminée');
    quantiteRealisee = lastOp.quantiteBonne > 0 ? lastOp.quantiteBonne : (lastDone ? lastDone.quantiteBonne : (currentOp?.quantiteBonne || 0));
  }

  const startedAt = runningOp ? (runningOp.startedAt || 0) : 0;
  const firstStart = ops.find(o => o.debutStr)?.debutStr || piece.debutStr || '';
  const lastEnd = [...ops].reverse().find(o => o.finStr)?.finStr || piece.finStr || '';

  await runSql(
    `UPDATE pieces
     SET machineid = ?, operateurid = ?, tempsprevumin = ?, tempsreelmin = ?,
         quantiterealisee = ?, quantiterebut = ?, statut = ?, startedat = ?,
         debutstr = ?, finstr = ?
     WHERE id = ?`,
    [
      currentOp?.machineId ?? piece.machineId,
      currentOp?.operateurId ?? piece.operateurId,
      (totalPrevu > 0 || ops.some(o=>o.remainingEstimateJson)) ? totalPrevu : piece.tempsPrevuMin,
      totalReel,
      quantiteRealisee,
      totalRebut,
      statut,
      startedAt,
      firstStart,
      lastEnd,
      pieceId
    ]
  );
}

// ---------- Lectures enrichies ----------
async function getEnrichedPieces(whereClause = '', params = []) {
  whereClause = whereClause ? `${whereClause} AND COALESCE(p.trashedatms,0)=0` : 'WHERE COALESCE(p.trashedatms,0)=0';
  const pieces = await queryAll(
    `SELECT p.*,
            m.nom AS machine,
            m.type AS machineType,
            m.actif AS machineActif,
            m.enpanne AS "machineEnPanne",
            m.tauxhoraire AS "machineTauxHoraire",
            u.nom AS operateur,
            u.username AS operateurUsername
     FROM pieces p
     LEFT JOIN machines m ON m.id = p.machineid
     LEFT JOIN users u ON u.id = p.operateurid
     ${whereClause}
     ORDER BY p.ordreplanning ASC, p.id ASC`,
    params
  );

  const allOps = await queryAll(
    `SELECT o.*,
            m.nom AS machine,
            m.type AS machineType,
            m.actif AS machineActif,
            m.enpanne AS "machineEnPanne",
            m.tauxhoraire AS "machineTauxHoraire",
            u.nom AS operateur,
            u.username AS operateurUsername
     FROM operations o
     LEFT JOIN machines m ON m.id = o.machineid
     LEFT JOIN users u ON u.id = o.operateurid
     ORDER BY o.ordre ASC, o.rowid ASC`
  );

  const suiviRows = await queryAll('SELECT * FROM of_suivi_declare');
  const suiviByPiece = new Map(suiviRows.map(row => [row.pieceId, row]));

  const allBeFiles = await queryAll(
    `SELECT f.*, u.nom AS uploaderNom
     FROM be_files f
     LEFT JOIN users u ON u.id = f.uploadedbyid
     ORDER BY f.isactive DESC, f.rowid DESC`
  );

  const allEvents = await queryAll(
    'SELECT * FROM piece_events ORDER BY createdatms DESC, rowid DESC'
  );

  const allStops = await queryAll(
    `SELECT s.*, m.nom AS machineNom, o.libelle AS operationLibelle
     FROM operation_stops s
     LEFT JOIN machines m ON m.id = s.machineid
     LEFT JOIN operations o ON o.id = s.operationid
     ORDER BY CASE WHEN s.statut = 'Ouvert' THEN 0 ELSE 1 END, s.createdatms DESC`
  );

  // Date du jour en Algérie (AAAA-MM-JJ) pour repérer une sous-traitance en retard.
  const todayAlger = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

  const opsByPiece = new Map();
  for (const op of allOps) {
    if (!opsByPiece.has(op.pieceId)) opsByPiece.set(op.pieceId, []);
    const isST = !!op.estSousTraitance;
    const due = String(op.dateRetourPrevue || '').trim();
    const enRetard = isST && op.statut !== 'Terminée' && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < todayAlger;
    let retardJours = 0;
    if (enRetard) retardJours = Math.max(1, Math.round((Date.parse(todayAlger + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 86400000));
    opsByPiece.get(op.pieceId).push({
      ...op,
      machine: op.estSousTraitance ? `Sous-traitance (${op.sousTraitant || 'Externe'})` : (op.machine || 'Non affectée'),
      operateur: op.estSousTraitance ? (op.sousTraitant || 'Sous-traitant') : (op.operateur || 'Non affecté'),
      machineActif: op.machineActif === null ? true : !!op.machineActif,
      machineEnPanne: !!op.machineEnPanne,
      estSousTraitance: isST,
      sousTraitanceEnRetard: enRetard,
      sousTraitanceRetardJours: retardJours,
      coutSousTraitance: Number(op.coutSousTraitance) || 0,
      quantiteAttendue: Number(op.quantiteAttendue) || 0
    });
  }

  const filesByPiece = new Map();
  for (const f of allBeFiles) {
    if (!filesByPiece.has(f.pieceId)) filesByPiece.set(f.pieceId, []);
    filesByPiece.get(f.pieceId).push({
      ...f,
      isActive: !!f.isActive,
      uploadedBy: f.uploaderNom || f.uploadedBy || 'BE'
    });
  }

  const eventsByPiece = new Map();
  for (const ev of allEvents) {
    if (!eventsByPiece.has(ev.pieceId)) eventsByPiece.set(ev.pieceId, []);
    eventsByPiece.get(ev.pieceId).push(ev);
  }

  const stopsByPiece = new Map();
  for (const st of allStops) {
    if (!stopsByPiece.has(st.pieceId)) stopsByPiece.set(st.pieceId, []);
    stopsByPiece.get(st.pieceId).push(st);
  }

  return pieces.map(p => {
    const operations = opsByPiece.get(p.id) || [];
    const beFiles = filesByPiece.get(p.id) || [];
    const events = eventsByPiece.get(p.id) || [];
    const stops = stopsByPiece.get(p.id) || [];
    const opsTerminees = operations.filter(o => o.statut === 'Terminée').length;
    const opsTotal = operations.length;
    const totalReglageMin = operations.reduce((s, o) => s + (o.tempsReglageMin || 0), 0);

    let progressPct = 0;
    if (p.statut === 'Clôturé' || (opsTotal > 0 && opsTerminees === opsTotal)) {
      progressPct = 100;
    } else if (opsTotal > 0) {
      const sumFrac = operations.reduce((acc, o) => {
        if (o.statut === 'Terminée') return acc + 1;
        if (o.quantiteBonne > 0 && p.quantitePrevue > 0) return acc + Math.min(0.95, o.quantiteBonne / p.quantitePrevue);
        return acc;
      }, 0);
      progressPct = Math.min(100, Math.round((sumFrac / opsTotal) * 100));
    } else {
      progressPct = Math.min(100, Math.round(((p.quantiteRealisee || 0) / (p.quantitePrevue || 1)) * 100));
    }

    const activeClient = beFiles.find(f => f.categorie === 'client' && f.isActive) || null;
    const activePlan = beFiles.find(f => f.categorie === 'plan' && f.isActive) || null;
    const activeCnc = beFiles.find(f => f.categorie === 'cnc' && f.isActive) || null;
    const active3d = beFiles.find(f => f.categorie === '3d' && f.isActive) || null;

    let cadSpec = null;
    let ficheTechnique = null;
    let beChat = [];
    try { if (p.cadSpecJson) cadSpec = JSON.parse(p.cadSpecJson); } catch {}
    try { if (p.ficheTechniqueJson) ficheTechnique = JSON.parse(p.ficheTechniqueJson); } catch {}
    try { if (p.beChatJson) beChat = JSON.parse(p.beChatJson); } catch {}

    return {
      ...p,
      suiviDeclare: (()=>{const r=suiviByPiece.get(p.id);return r?{usinees:r.quantiteusinee,finies:r.quantitefinie,livrees:r.quantitelivree,etape:r.etape,operateurs:r.indicationsoperateurs,delaiEstime:r.delaiestime,dateDebutDeclaree:r.datedebutdeclaree||'',reprise:(()=>{try{return r.reprisejson?JSON.parse(r.reprisejson):null}catch{return null}})(),misAJour:r.updatedAtMs}:null})(),
      cadSpec,
      ficheTechnique,
      beChat: Array.isArray(beChat) ? beChat : [],
      machine: p.machine || 'Non affectée',
      operateur: p.operateur || 'Non affecté',
      machineActif: p.machineActif === null ? true : !!p.machineActif,
      machineEnPanne: !!p.machineEnPanne,
      chuteDispo: !!p.chuteDispo,
      achatFait: !!p.achatFait,
      planningValide: !!p.planningValide,
      archived: !!p.archived,
      validationDirection: p.validationDirection !== 0,
      beValide: !!p.beValide,
      beNonRequis: !!p.beNonRequis,
      chefValide: !!p.chefValide,
      estRepriseEnCours: !!p.estRepriseEnCours,
      be: {
        nomFichier: activePlan?.filename || p.beNomFichier || '',
        programme: activeCnc?.filename || p.beProgramme || '',
        dessin3d: active3d?.filename || p.beDessin3d || '',
        clientFile: activeClient,
        planFile: activePlan,
        cncFile: activeCnc,
        model3dFile: active3d
      },
      beFiles,
      events,
      stops,
      openStopsCount: stops.filter(s => s.statut === 'Ouvert').length,
      operations,
      opsTerminees,
      opsTotal,
      totalReglageMin,
      progressPct
    };
  });
}

async function getEnrichedStops() {
  return queryAll(
    `SELECT s.*, m.nom AS machineNom, p.nom AS pieceNom, o.libelle AS operationLibelle
     FROM operation_stops s
     LEFT JOIN machines m ON m.id = s.machineid
     LEFT JOIN pieces p ON p.id = s.pieceid
     LEFT JOIN operations o ON o.id = s.operationid
     WHERE COALESCE(p.trashedatms,0)=0
     ORDER BY CASE WHEN s.statut = 'Ouvert' THEN 0 ELSE 1 END, s.createdatms DESC
     LIMIT 150`
  );
}

async function getEnrichedPannes() {
  const rows = await queryAll(
    `SELECT pa.*,
            m.nom AS machineNom,
            p.nom AS pieceNom,
            o.libelle AS operationLibelle,
            u.nom AS "declareParNom"
     FROM pannes pa
     LEFT JOIN machines m ON m.id = pa.machineid
     LEFT JOIN pieces p ON p.id = pa.pieceid
     LEFT JOIN operations o ON o.id = pa.operationid
     LEFT JOIN users u ON u.id = pa.declareparid
     WHERE COALESCE(p.trashedatms,0)=0
     ORDER BY CASE WHEN pa.statut = 'Ouverte' THEN 0 ELSE 1 END, pa.rowid DESC
     LIMIT 100`
  );
  return rows.map(r => ({
    ...r,
    machineNom: r.machineNom || 'Machine inconnue',
    declarePar: r.declareParNom || r.declarePar || 'Opérateur'
  }));
}

async function getMaintenanceLogs() {
  return queryAll(
    `SELECT ml.*, m.nom AS machineNom
     FROM maintenance_logs ml
     LEFT JOIN machines m ON m.id = ml.machineid
     ORDER BY ml.rowid DESC
     LIMIT 50`
  );
}

// ---------- Initialisation ----------
async function createSchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.pg.sql'), 'utf8');
  // Un déploiement peut démarrer plusieurs instances ensemble. Toutes doivent
  // prendre le même verrou AVANT les DDL, dans une transaction dédiée.
  // L'ancienne version peut encore être active : si elle cause un interblocage,
  // PostgreSQL annule la transaction et on recommence proprement.
  const retryable = new Set(['40P01', '55P03', '40001']);
  for (let attempt = 0; attempt < 5; attempt++) {
    const client = await pgcore.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('atelier-schema-v1'))");
      await client.query(sql);
      await client.query('COMMIT');
      return;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      if (!retryable.has(err.code) || attempt === 4) throw err;
      console.warn(`PostgreSQL : schéma occupé (${err.code}), nouvelle tentative ${attempt + 2}/5.`);
    } finally {
      client.release();
    }
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1) + Math.floor(Math.random() * 250)));
  }
}

async function seedInitialData() {
  await transaction(async () => {
    // Une base neuve peut être ouverte simultanément par plusieurs instances.
    // Le contrôle doit être fait après acquisition du même verrou transactionnel.
    await queryOne('SELECT pg_advisory_xact_lock(?) AS locked', [184729013]);
    const row = await queryOne('SELECT COUNT(*) AS c FROM users');
    if (Number(row?.c || 0) > 0) return;
    const users = [
      ['u1', 'Directeur', 'directeur', hashPassword('1234'), 'directeur', 1],
      ['u2', 'Bureau Études', 'be', hashPassword('1234'), 'be', 1],
      ['u3', 'Chef Atelier', 'chef', hashPassword('1234'), 'chef', 1],
      ['u4', 'Karim B.', 'karim', hashPassword('1234'), 'operateur', 1],
      ['u5', 'Yacine M.', 'yacine', hashPassword('1234'), 'operateur', 1],
      ['u6', 'Sofiane K.', 'sofiane', hashPassword('1234'), 'operateur', 1]
    ];
    for (const u of users) {
      await runSql('INSERT INTO users (id, nom, username, passwordhash, "role", actif) VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING', u);
    }

    const machines = [
      ['m1', 'Tour CNC 1', 'Tournage CNC', 2800, 480, 1, 0, 188.5, 200, 0, '2026-09-01'],
      ['m2', 'Fraiseuse CNC 2', 'Fraisage CNC', 3000, 480, 1, 0, 112.0, 200, 0, '2026-10-05'],
      ['m3', 'Tour Conventionnel', 'Tournage Manuel', 1800, 480, 1, 0, 265.0, 250, 0, '2026-07-15'],
      ['m4', 'Poste Contrôle Qualité', 'Métrologie / Contrôle', 1500, 480, 1, 0, 45.0, 500, 0, '2026-10-20'],
      ['m5', 'Scie à ruban', 'Découpage', 1200, 480, 1, 0, 0, 300, 0, new Date().toISOString().slice(0, 10)]
    ];
    for (const m of machines) {
      await runSql(
        'INSERT INTO machines (id, nom, type, tauxhoraire, capacitejourmin, actif, enpanne, heurescompteur, intervalleentretienh, dernierentretienh, dernierentretiendate) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING',
        m
      );
    }

    const hasWorkDays = await queryOne(`SELECT value FROM atelier_settings WHERE "key" = 'workDays'`);
    if (!hasWorkDays) {
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO NOTHING', ['workDays', '[0,1,2,3,4]']);
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO NOTHING', ['shiftStart', '08:00']);
      await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO NOTHING', ['shiftEnd', '17:00']);
    }

    // Demo orders are created only for isolated development/test fixtures.
    // Never delete existing data: this only affects the first initialization.
    if (process.env.SEED_DEMO_DATA !== '1') return;

    const nowStr = new Date().toLocaleString('fr-FR');
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    const pieces = [
      ['OF-2026-0101', 'Arbre de transmission Ø45', 'SARL MécaSud', 10, 6, 0, today, 'Critique', 'En cours', 'm1', 'u4', 'Acier 42CrMo4 Ø50', 1, 1, 'AcierPro DZ', 'Plaquette CNMG 120408, Foret Ø12', 'ARB-101-REV2.pdf', 'O0101_ARB_CNC1.nc', 'ARB-101.step', 'ok', null, 180, 85, Date.now() - 1800000, '08:00', '11:00', 1, 1, 0, 0, '', 0, nowStr, null],
      ['OF-2026-0102', 'Bride de fixation hydraulique', 'HydroTech', 25, 0, 0, tomorrow, 'Urgent', 'À acheter', 'm2', 'u5', 'Alu 7075 Plat 80x20', 0, 0, 'AluMag', 'Fraise Ø16 4 dents, Taraud M8', 'BRI-102-V1.pdf', 'O0102_BRIDE.nc', 'BRI-102.step', null, null, 255, 0, 0, '08:00', '12:15', 0, 2, 0, 0, '', 0, nowStr, null],
      ['OF-2026-0103', 'Bague de centrage', 'Industrie Nord', 50, 49, 1, yesterday, 'Normal', 'À clôturer', 'm3', 'u6', 'Bronze CuSn12 Ø35', 1, 1, 'MétalPlus', 'Outil à aléser Ø20', 'BAG-103-FINAL.pdf', 'Manuel', 'BAG-103.stl', 'ok', 'ok', 170, 155, 0, '08:00', '10:50', 1, 3, 0, 0, '1 pièce hors tolérance alésage', 0, nowStr, null]
    ];
    for (const p of pieces) {
      await runSql(
        `INSERT INTO pieces (
          id, nom, client, quantiteprevue, quantiterealisee, quantiterebut,
          delai, urgence, statut, machineid, operateurid, matiere,
          chutedispo, achatfait, fournisseur, outils,
          benomfichier, beprogramme, bedessin3d,
          photodebut, photofin, tempsprevumin, tempsreelmin, startedat, debutstr, finstr,
          planningvalide, ordreplanning, prixestime, prixfinal, notesqualite, archived, createdat, closedat
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING`,
        p
      );
    }

    const ops = [
      ['op_101_10', 'OF-2026-0101', 10, 'Tournage CNC (ébauche + finition)', 'm1', 'u4', 30, 9, 120, 85, Date.now() - 1800000, 'En cours', 6, 0, '', 'ok', null, '08:00', '10:00', today, 0, '', '', ''],
      ['op_101_20', 'OF-2026-0101', 20, 'Fraisage rainure clavette', 'm2', 'u5', 20, 4, 60, 0, 0, 'En attente', 0, 0, '', null, null, '10:00', '11:00', today, 0, '', '', ''],
      ['op_102_10', 'OF-2026-0102', 10, 'Fraisage CNC + taraudage M8', 'm2', 'u5', 45, 7, 220, 0, 0, 'En attente', 0, 0, '', null, null, '08:00', '11:40', tomorrow, 0, '', '', ''],
      ['op_102_20', 'OF-2026-0102', 20, 'Contrôle dimensionnel', 'm4', 'u6', 10, 1, 35, 0, 0, 'En attente', 0, 0, '', null, null, '11:40', '12:15', tomorrow, 0, '', '', ''],
      ['op_103_10', 'OF-2026-0103', 10, 'Tournage + alésage Ø20', 'm3', 'u6', 20, 3, 170, 155, 0, 'Terminée', 49, 1, 'Côte alésage hors tolérance', 'ok', 'ok', '08:00', '10:50', yesterday, 0, '', '', '']
    ];
    for (const o of ops) {
      await runSql(
        `INSERT INTO operations (
          id, pieceid, ordre, libelle, machineid, operateurid,
          tempsreglagemin, tempsunitairemin, tempsprevumin, tempsreelmin, startedat, statut,
          quantitebonne, quantiterebut, motifrebut, photodebut, photofin, debutstr, finstr,
          dateplanifiee, estsoustraitance, soustraitant, dateenvoi, dateretourprevue
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING`,
        o
      );
    }

    await runSql('INSERT INTO sequences ("key", lastvalue) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET lastvalue=excluded.lastvalue', [`OF-${new Date().getFullYear()}`, 103]);
  });
}

// Ajoute la scie à ruban au parc des bases déjà en service (une seule fois, si aucun poste « Découpage » n'existe).
async function ensureSawMachine() {
  try {
    const anyMachine = await queryOne('SELECT id FROM machines LIMIT 1');
    if (!anyMachine) return; // base neuve : le seed initial la crée
    const saw = await queryOne("SELECT id FROM machines WHERE type ILIKE '%découpage%' OR type ILIKE '%decoupage%' LIMIT 1");
    if (saw) return;
    await runSql(
      'INSERT INTO machines (id, nom, type, tauxhoraire, capacitejourmin, actif, enpanne, heurescompteur, intervalleentretienh, dernierentretienh, dernierentretiendate) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING',
      ['m5', 'Scie à ruban', 'Découpage', 1200, 480, 1, 0, 0, 300, 0, new Date().toISOString().slice(0, 10)]
    );
    await logAudit({ id: 'system', nom: 'Système', role: 'system' }, 'MACHINE AJOUTÉE', 'Scie à ruban (Découpage) — ajoutée au parc automatiquement');
  } catch (e) {
    console.warn('Scie à ruban non ajoutée :', e.message);
  }
}

async function initDB() {
  const started = Date.now();
  await pgcore.initPool();
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const t0 = Date.now();
  await pgcore.rawQuery('SELECT 1');
  console.log(`PostgreSQL : connexion établie (${Date.now() - t0} ms).`);
  await createSchema();
  console.log('PostgreSQL : schéma vérifié.');
  await seedInitialData();
  await ensureSawMachine();
  const pieces = await queryAll('SELECT id FROM pieces');
  for (const p of pieces) {
    await syncPieceFromOperations(p.id);
  }
  console.log(`PostgreSQL : initialisation terminée en ${Date.now() - started} ms (${pieces.length} pièce(s)).`);
  return pgcore.getPool();
}

module.exports = {
  BACKUP_DIR,
  BACKUP_TABLES,
  UPLOADS_DIR,
  initDB,
  queryAll,
  queryOne,
  runSql,
  transaction,
  afterCommit,
  hashPassword,
  logAudit,
  logPieceEvent,
  getSettings,
  saveSettings,
  getAiSettings,
  getAiSettingsPublic,
  saveAiSettings,
  getAiProfileById,
  upsertAiProfile,
  setActiveAiProfile,
  toggleAiProfile,
  deleteAiProfile,
  getNextOfId,
  nextRevisionLabel,
  computeOpPlannedMin,
  backupDB,
  restoreDBFromBuffer,
  syncPieceFromOperations,
  getEnrichedPieces,
  getEnrichedPannes,
  getEnrichedStops,
  getMaintenanceLogs,
  closePool: pgcore.closePool
};
