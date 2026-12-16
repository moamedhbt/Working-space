// Restauration des FICHIERS (photos, plans, STL…) depuis la dernière sauvegarde GitHub chiffrée.
// - Ne touche JAMAIS à la base PostgreSQL : les données récentes ne sont jamais écrasées.
// - Ne remplace aucun fichier existant : ajoute uniquement ceux qui manquent (déploiement = disque neuf).
// - Déclenché au démarrage si BACKUP_GITHUB_RESTORE_FILES=1, ou à la demande du directeur.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { extract } = require('../../scripts/offsite-backup');
const { config, privateRepository } = require('../../scripts/github-backup');

function git(args, cwd, env) {
  const r = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024
  });
  if (r.error || r.status !== 0) throw Error('GitHub inaccessible ou dépôt invalide : restauration des fichiers refusée.');
  return r.stdout.trim();
}

function configured(env = process.env) {
  return !!(env.BACKUP_GITHUB_REPO && env.BACKUP_GITHUB_TOKEN && /^[a-fA-F0-9]{64}$/.test(env.BACKUP_KEY_HEX || ''));
}

// Récupère le dernier instantané publié dans le dépôt privé et l'écrit chiffré-déchiffré dans un dossier temporaire.
async function latestSnapshot(env, { privateCheck = privateRepository } = {}) {
  const c = config(env);
  await privateCheck(c);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-files-restore-'));
  try {
    const ask = path.join(tmp, 'askpass.js');
    fs.writeFileSync(ask, "#!/usr/bin/env node\nconsole.log(process.argv[2].toLowerCase().includes('username')?'x-access-token':process.env.BACKUP_GITHUB_TOKEN);\n", { mode: 0o700 });
    const auth = { GIT_ASKPASS: ask, BACKUP_GITHUB_TOKEN: c.token };
    const checkout = path.join(tmp, 'repo');
    git(['clone', '--branch', 'main', '--single-branch', `https://github.com/${c.repo}.git`, checkout], tmp, auth);
    const commits = git(['log', '--format=%H', '--', 'snapshots'], checkout, auth).split('\n').filter(Boolean);
    let name = '';
    for (const commit of commits) {
      const list = git(['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '--diff-filter=A', commit, '--', 'snapshots/'], checkout, auth)
        .split('\n').filter(n => /^snapshots\/atelier-[A-Za-z0-9-]+\.atbackup$/.test(n));
      if (list.length > 1) throw Error('Historique de sauvegarde ambigu : restauration refusée.');
      if (list.length === 1) { name = list[0]; break; }
    }
    if (!name) throw Error('Aucune sauvegarde GitHub trouvée.');
    const file = path.join(checkout, name);
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) {
      throw Error('Dernière sauvegarde absente ou invalide.');
    }
    const dest = path.join(tmp, 'extracted');
    const info = await extract(file, dest, env);
    return { tmp, dest, info };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

// Copie les fichiers du snapshot vers uploadsDir, seulement s'ils n'y sont pas déjà.
function mergeUploads(snapshotUploads, uploadsDir) {
  let added = 0, skipped = 0;
  const walk = (rel) => {
    const from = path.join(snapshotUploads, rel);
    const st = fs.lstatSync(from);
    if (st.isSymbolicLink()) throw Error('Lien symbolique dans la sauvegarde : restauration refusée.');
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(from)) walk(path.join(rel, entry));
      return;
    }
    if (!st.isFile()) return;
    const target = path.join(uploadsDir, rel);
    if (!target.startsWith(path.resolve(uploadsDir) + path.sep)) throw Error('Chemin interdit dans la sauvegarde.');
    if (fs.existsSync(target)) { skipped++; return; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
    added++;
  };
  if (!fs.existsSync(snapshotUploads)) return { added: 0, skipped: 0, files: 0 };
  walk('');
  return { added, skipped, files: added + skipped };
}

// Entrée principale : restaure les fichiers manquants depuis la dernière sauvegarde GitHub.
async function restoreUploads({ uploadsDir, env = process.env, privateCheck } = {}) {
  if (!configured(env)) return { ok: false, error: 'Sauvegarde GitHub non configurée (BACKUP_GITHUB_REPO / TOKEN / KEY_HEX).' };
  let snap;
  try {
    snap = await latestSnapshot(env, { privateCheck });
    const snapshotUploads = path.join(snap.dest, 'uploads');
    const result = mergeUploads(snapshotUploads, path.resolve(uploadsDir));
    return { ok: true, snapshotCreatedAt: snap.info.createdAt, ...result };
  } finally {
    if (snap) fs.rmSync(snap.tmp, { recursive: true, force: true });
  }
}

// Suivi simple de l'état (affiché au directeur).
let state = { running: false, lastSuccess: null, lastError: null, lastResult: null };
function getState() { return { ...state, enabled: configured(), auto: process.env.BACKUP_GITHUB_RESTORE_FILES === '1' }; }

async function runRestore(director, { uploadsDir, logAudit, env = process.env } = {}) {
  if (state.running) return { ok: false, error: 'Restauration des fichiers déjà en cours.' };
  state = { running: true, lastSuccess: state.lastSuccess, lastError: null, lastResult: null };
  try {
    const result = await restoreUploads({ uploadsDir, env });
    if (!result.ok) { state = { ...state, running: false, lastError: result.error }; return result; }
    state = { running: false, lastSuccess: new Date().toISOString(), lastError: null, lastResult: { added: result.added, skipped: result.skipped, files: result.files, snapshotCreatedAt: result.snapshotCreatedAt } };
    if (logAudit && director) await logAudit(director, 'FICHIERS RESTAURÉS', `${result.added} fichier(s) restauré(s) depuis la sauvegarde GitHub du ${new Date(result.snapshotCreatedAt).toLocaleString('fr-FR')}.`).catch(() => {});
    return result;
  } catch (e) {
    state = { ...state, running: false, lastError: String(e.message || e) };
    return { ok: false, error: state.lastError };
  }
}

module.exports = { configured, restoreUploads, runRestore, getState, mergeUploads, latestSnapshot };
