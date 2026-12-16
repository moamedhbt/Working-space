// Restauration des fichiers (photos, plans…) depuis la dernière sauvegarde GitHub chiffrée.
// Simulation locale d'un dépôt GitHub (même méthode que test-full-backup) — aucun accès réseau.
// Prérequis : PG_ADMIN_URL (pour createTestDb)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const JSZip = require('jszip');
const { createTestDb, dropTestDb } = require('./test-db-pg');

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status) throw Error(r.stderr || 'git a échoué');
  return r.stdout.trim();
}

(async () => {
  let testDb;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-restore-files-'));
  try {
    testDb = await createTestDb('atelier_restorefiles');
    const { pub } = {}; // eslint

    // --- Prépare une archive valide (database.json + uploads) et la publie comme la sauvegarde GitHub ---
    const zip = new JSZip();
    const planContent = Buffer.from('plan de test à restaurer');
    zip.file('uploads/OF-REST-1/client/plan.txt', planContent);
    zip.file('uploads/OF-REST-1/photos/1_debut_photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]));
    const databaseJson = Buffer.from(JSON.stringify({
      format: 'atelier-pg-backup', version: 1, createdAt: new Date().toISOString(),
      tables: {
        users: [{ id: 'u1', nom: 'Directeur', username: 'directeur', role: 'directeur', actif: 1 }],
        pieces: [{ id: 'OF-REST-1', nom: 'Pièce à restaurer', chuteDispo: 1 }]
      }
    }));
    zip.file('database.json', databaseJson);
    const files = [
      { path: 'database.json', size: databaseJson.length, sha256: crypto.createHash('sha256').update(databaseJson).digest('hex') },
      { path: 'uploads/OF-REST-1/client/plan.txt', size: planContent.length, sha256: crypto.createHash('sha256').update(planContent).digest('hex') },
      { path: 'uploads/OF-REST-1/photos/1_debut_photo.jpg', size: 5, sha256: crypto.createHash('sha256').update(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])).digest('hex') }
    ];
    zip.file('manifest.json', JSON.stringify({ format: 'atelier-backup', version: 1, createdAt: new Date().toISOString(), files, missingReferencedUploads: [], warning: 'test' }));
    const archivePath = path.join(tmp, 'archive.zip');
    fs.writeFileSync(archivePath, await zip.generateAsync({ type: 'nodebuffer' }));

    // Dépôt git « distant » simulé + arborescence de sauvegarde publiée
    const remoteDir = path.join(tmp, 'git-remote.git'), seed = path.join(tmp, 'git-seed'), checkout = path.join(tmp, 'git-checkout');
    git(['init', '--bare', remoteDir]);
    git(['init', '-b', 'main', seed]);
    fs.writeFileSync(path.join(seed, 'README.md'), 'Dedicated encrypted backups');
    git(['add', 'README.md'], seed);
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial'], seed);
    git(['remote', 'add', 'origin', remoteDir], seed);
    git(['push', 'origin', 'main'], seed);
    git(['clone', '--branch', 'main', remoteDir, checkout]);
    const key = crypto.randomBytes(32);
    const published = await require('./github-backup').publishArchive(archivePath, checkout, key);
    assert(published.ok, 'publication de la sauvegarde');

    // --- Simule un déploiement (disque neuf) : dossier uploads vide + env GitHub pointant vers le dépôt local ---
    const restoredUploads = path.join(tmp, 'uploads-apres-deploiement');
    fs.mkdirSync(restoredUploads, { recursive: true });
    const env = {
      BACKUP_GITHUB_REPO: 'testowner/testrepo',
      BACKUP_GITHUB_TOKEN: 'test-token',
      BACKUP_KEY_HEX: key.toString('hex')
    };
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = `url.file://${remoteDir}.insteadOf`;
    process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/testowner/testrepo.git';
    try {
      const { restoreUploads } = require('../src/services/uploadsRestore');
      // privateCheck remplacé : pas de réseau dans ce test
      const stubbed = require('../src/services/uploadsRestore');
      // On passe par latestSnapshot via restoreUploads : il faut neutraliser l'appel API GitHub.
      // -> utilise la même astuce que test-full-backup : on intercepte fetch.
      const realFetch = global.fetch;
      global.fetch = async () => ({ ok: true, json: async () => ({ private: true, full_name: 'testowner/testrepo', archived: false }) });
      let result;
      try { result = await stubbed.restoreUploads({ uploadsDir: restoredUploads, env }); }
      finally { global.fetch = realFetch; }
      assert(result.ok, 'restauration ok: ' + (result.error || ''));
      assert.equal(result.added, 2, 'deux fichiers restaurés');
      assert.equal(fs.readFileSync(path.join(restoredUploads, 'OF-REST-1/client/plan.txt'), 'utf8'), 'plan de test à restaurer');
      assert(fs.existsSync(path.join(restoredUploads, 'OF-REST-1/photos/1_debut_photo.jpg')));

      // 2e passage : rien à ajouter (ne remplace jamais un fichier existant)
      global.fetch = async () => ({ ok: true, json: async () => ({ private: true, full_name: 'testowner/testrepo', archived: false }) });
      try { result = await stubbed.restoreUploads({ uploadsDir: restoredUploads, env }); }
      finally { global.fetch = realFetch; }
      assert.equal(result.added, 0);
      assert.equal(result.skipped, 2);

      // Un fichier modifié localement n'est JAMAIS écrasé
      fs.writeFileSync(path.join(restoredUploads, 'OF-REST-1/client/plan.txt'), 'version récente locale');
      global.fetch = async () => ({ ok: true, json: async () => ({ private: true, full_name: 'testowner/testrepo', archived: false }) });
      try { await stubbed.restoreUploads({ uploadsDir: restoredUploads, env }); }
      finally { global.fetch = realFetch; }
      assert.equal(fs.readFileSync(path.join(restoredUploads, 'OF-REST-1/client/plan.txt'), 'utf8'), 'version récente locale');

      // Mauvaise clé : refusé, aucun fichier écrit
      const otherDir = path.join(tmp, 'uploads-mauvaise-cle'); fs.mkdirSync(otherDir);
      global.fetch = async () => ({ ok: true, json: async () => ({ private: true, full_name: 'testowner/testrepo', archived: false }) });
      try {
        await assert.rejects(() => stubbed.restoreUploads({ uploadsDir: otherDir, env: { ...env, BACKUP_KEY_HEX: crypto.randomBytes(32).toString('hex') } }));
      } finally { global.fetch = realFetch; }
      assert.equal(fs.readdirSync(otherDir).length, 0);
    } finally {
      delete process.env.GIT_CONFIG_COUNT; delete process.env.GIT_CONFIG_KEY_0; delete process.env.GIT_CONFIG_VALUE_0;
    }
    console.log('✅ Fichiers après déploiement : restauration depuis la sauvegarde GitHub chiffrée, sans écrasement ni toucher la base.');
  } finally {
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
