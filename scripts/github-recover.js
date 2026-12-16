// Fail-closed recovery helper for PostgreSQL logical backups (database.json + uploads).
// It extracts a verified snapshot into a NEW location; it never overwrites existing files.
// Restoring the data into PostgreSQL is then done explicitly (e.g. POST /api/admin/restore-db
// with the base64 of database.json, or a direct import).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { config, privateRepository } = require('./github-backup');
const { extract } = require('./offsite-backup');

function git(args, cwd, env) {
  const r = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024
  });
  if (r.error || r.status !== 0) throw Error('GitHub inaccessible ou dépôt invalide : récupération refusée.');
  return r.stdout.trim();
}

function checkDestination(jsonPath, uploads) {
  if (fs.existsSync(`${jsonPath}.github-restore-in-progress`)) {
    throw Error('Une restauration précédente est incomplète : intervention nécessaire.');
  }
  if (fs.existsSync(jsonPath)) throw Error('Un fichier de sauvegarde existe déjà : aucun écrasement automatique.');
  if (fs.existsSync(uploads)) {
    const s = fs.lstatSync(uploads);
    if (!s.isDirectory() || s.isSymbolicLink() || fs.readdirSync(uploads).length) {
      throw Error('Des fichiers locaux existent déjà : aucun écrasement automatique.');
    }
  }
}

function validatePgDump(file) {
  let dump;
  try { dump = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw Error('Sauvegarde JSON illisible.'); }
  if (!dump || dump.format !== 'atelier-pg-backup' || !dump.tables || typeof dump.tables !== 'object' || !dump.tables.users || !dump.tables.pieces) {
    throw Error('Sauvegarde PostgreSQL incompatible (format ou tables users/pieces manquantes).');
  }
  return dump;
}

async function recoverFile(archive, jsonPath, uploadsPath, env = process.env) {
  const jsonFile = path.resolve(jsonPath);
  const uploads = path.resolve(uploadsPath);
  if (jsonFile === uploads || jsonFile.startsWith(uploads + path.sep) || uploads.startsWith(jsonFile + path.sep)) {
    throw Error('Chemins de récupération invalides.');
  }
  checkDestination(jsonFile, uploads);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-recover-'));
  const marker = `${jsonFile}.github-restore-in-progress`;
  let started = false;
  try {
    const verified = await extract(archive, path.join(tmp, 'checked'), env);
    if (verified.missingReferencedUploads.length) throw Error('Sauvegarde incomplète : fichiers référencés absents.');
    const stagedJson = path.join(tmp, 'checked', 'database.json');
    if (!fs.existsSync(stagedJson)) throw Error('Base PostgreSQL absente de la sauvegarde (database.json).');
    validatePgDump(stagedJson);
    fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
    fs.mkdirSync(path.dirname(uploads), { recursive: true });
    checkDestination(jsonFile, uploads);
    fs.writeFileSync(marker, 'Restauration interrompue ou en cours. Ne pas effacer sans vérification manuelle.\n', { flag: 'wx', mode: 0o600 });
    started = true;
    const uploadStage = path.join(path.dirname(uploads), `.atelier-uploads-${require('crypto').randomUUID()}`);
    fs.mkdirSync(uploadStage, { mode: 0o700 });
    const from = path.join(tmp, 'checked', 'uploads');
    if (fs.existsSync(from)) fs.cpSync(from, uploadStage, { recursive: true, errorOnExist: true, force: false });
    // Refuse unexpected concurrent data, never replace it.
    if (fs.existsSync(uploads)) {
      const s = fs.lstatSync(uploads);
      if (!s.isDirectory() || s.isSymbolicLink() || fs.readdirSync(uploads).length) {
        throw Error('Dossier de fichiers modifié pendant la restauration.');
      }
      fs.rmdirSync(uploads);
    }
    fs.renameSync(uploadStage, uploads);
    fs.copyFileSync(stagedJson, jsonFile, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(jsonFile, 0o600);
    fs.unlinkSync(marker);
    return { createdAt: verified.createdAt, files: verified.files, databaseJson: jsonFile };
  } catch (e) {
    if (started) throw Error(`${e.message} Restauration interrompue : vérification manuelle requise.`);
    throw e;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function recoverGithub(jsonPath, uploads, env = process.env, { privateCheck = privateRepository } = {}) {
  checkDestination(jsonPath, uploads);
  const c = config(env);
  await privateCheck(c);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-github-fetch-'));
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
      if (list.length > 1) throw Error('Historique de sauvegarde ambigu : intervention nécessaire.');
      if (list.length === 1) { name = list[0]; break; }
    }
    if (!name) throw Error('Aucune sauvegarde GitHub trouvée : récupération bloquée.');
    const file = path.join(checkout, name);
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) {
      throw Error('Dernière sauvegarde absente ou invalide.');
    }
    return await recoverFile(file, jsonPath, uploads, env);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { recoverFile, recoverGithub, checkDestination };
