// Sauvegarde complète PostgreSQL + fichiers (archive ZIP, non chiffrée, non atomique).
// Remplace l'ancienne copie du fichier SQLite : la base est exportée en JSON logique.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const JSZip = require('jszip');
const { BACKUP_DIR, UPLOADS_DIR, queryAll } = require('../db/database');
const MAX_TOTAL = 64 * 1024 * 1024, MAX_FILES = 10000;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

// Tables exportées dans la sauvegarde (même liste que backupDB).
const BACKUP_TABLES = [
  'users', 'machines', 'atelier_settings', 'sequences', 'pieces', 'of_suivi_declare', 'ai_new_of_requests', 'operations', 'be_files',
  'pannes', 'maintenance_logs', 'piece_events', 'operation_stops', 'audit_logs',
  'planning_drafts', 'planning_published_segments', 'material_estimates', 'planning_unavailability',
  'trs_records', 'trs_record_batches', 'ai_daily_usage', 'ai_provider_usage', 'ai_user_limits',
  'web_push_keys', 'web_push_subscriptions', 'direction_conversations', 'direction_conversation_messages',
  'tv_pairing_codes', 'tv_sessions'
];

// Read only regular files, never follow symlinks. Abort rather than silently omit.
function listFiles(root, relative = '', files = []) {
  const base = path.join(root, relative);
  if (!fs.existsSync(base)) return files;
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    const rel = path.posix.join(relative.replace(/\\/g, '/'), entry.name);
    const absolute = path.join(root, rel);
    if (entry.isSymbolicLink()) throw new Error('Sauvegarde interrompue : un lien symbolique est présent dans les fichiers atelier.');
    if (entry.isDirectory()) listFiles(root, rel, files);
    else if (entry.isFile()) {
      files.push({ rel, absolute });
      if (files.length > MAX_FILES) throw new Error('Trop de fichiers pour cette sauvegarde.');
    } else throw new Error('Sauvegarde interrompue : fichier atelier non ordinaire.');
  }
  return files;
}

async function createFullBackup() {
  const tables = {};
  for (const table of BACKUP_TABLES) {
    tables[table] = await queryAll(`SELECT * FROM ${table} ORDER BY rowid`);
  }
  const dbJson = Buffer.from(JSON.stringify({ format: 'atelier-pg-backup', version: 1, createdAt: new Date().toISOString(), tables }));
  const files = listFiles(UPLOADS_DIR), zip = new JSZip();
  let total = dbJson.length;
  if (total > MAX_TOTAL) throw new Error('Sauvegarde trop volumineuse pour cet export (limite de 64 Mio non compressés).');
  zip.file('database.json', dbJson);
  const entries = [{ path: 'database.json', size: dbJson.length, sha256: hash(dbJson) }];
  for (const file of files) {
    const before = fs.statSync(file.absolute); total += before.size;
    if (total > MAX_TOTAL) throw new Error('Sauvegarde trop volumineuse pour cet export (limite de 64 Mio non compressés).');
    const data = fs.readFileSync(file.absolute), after = fs.statSync(file.absolute);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw new Error('Un fichier a changé pendant la sauvegarde : réessayez lorsque l’atelier est calme.');
    const name = `uploads/${file.rel}`; zip.file(name, data); entries.push({ path: name, size: data.length, sha256: hash(data) });
  }
  const afterFiles = listFiles(UPLOADS_DIR).map(f => f.rel).sort();
  if (JSON.stringify(afterFiles) !== JSON.stringify(files.map(f => f.rel).sort())) throw new Error('La liste des fichiers a changé pendant la sauvegarde : réessayez lorsque l’atelier est calme.');
  // Contrôle des références de fichiers (même logique que l'ancienne requête SQLite UNION).
  const refs = new Set();
  const addRef = v => { if (typeof v === 'string' && v.startsWith('/uploads/')) refs.add(v); };
  for (const t of ['be_files', 'pieces', 'operations']) for (const row of tables[t] || []) { addRef(row.url); addRef(row.photoDebut); addRef(row.photoFin); }
  const names = new Set(entries.map(e => '/' + e.path));
  const missing = [...new Set([...refs].filter(url => !names.has(url)))].sort();
  const manifest = { format: 'atelier-backup', version: 1, createdAt: new Date().toISOString(), files: entries, missingReferencedUploads: missing, warning: 'Non chiffrée et non atomique. Contrôle des références BE et photos uniquement ; vérifier les fichiers avant restauration.' };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }), manifest };
}
module.exports = { createFullBackup, BACKUP_TABLES };
