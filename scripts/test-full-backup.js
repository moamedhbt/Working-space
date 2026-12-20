// Test sauvegarde complète PostgreSQL : ZIP (database.json + uploads + manifeste),
// empreintes, publication Git chiffrée, récupération et inspection isolée.
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const JSZip = require('jszip');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-full-backup-'));
const data = path.join(tmp, 'persistent');
const port = 3494;
const base = `http://127.0.0.1:${port}`;
let proc, testDb, sql;

async function start() {
  proc = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, ...envFor(testDb.url), PORT: String(port), DATA_DIR: data, APP_SECRET: 'test-only-secret-not-for-production' },
    stdio: 'ignore'
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/tv')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw Error('Serveur non démarré');
}
async function stop() {
  if (!proc) return;
  const p = proc; proc = null;
  await new Promise(r => { p.once('exit', r); p.kill('SIGTERM'); });
}
async function login(username) {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '1234' }) });
  return (await r.json()).token;
}

(async () => {
  try {
    testDb = await createTestDb('atelier_fullbackup');
    await start();
    sql = new Client({ connectionString: testDb.url });
    await sql.connect();

    const director = await login('directeur'), operator = await login('karim');
    assert(director && operator);
    const h = { Authorization: `Bearer ${director}`, 'Content-Type': 'application/json' };

    const statusRoute = '/api/admin/github-backup/status';
    assert.equal((await fetch(base + statusRoute)).status, 401);
    assert.equal((await fetch(base + statusRoute, { headers: { Authorization: `Bearer ${operator}` } })).status, 403);
    const status = await fetch(base + statusRoute, { headers: h }).then(r => r.json());
    assert.equal(status.enabled, false);
    assert.equal((await fetch(base + '/api/admin/github-backup/run', { method: 'POST', headers: h })).status, 409);

    const created = await fetch(base + '/api/pieces', { method: 'POST', headers: h, body: JSON.stringify({ nom: 'Sauvegarde essai', chuteDispo: true, machineId: 'm1', operateurId: 'u4' }) });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    await sql.query('INSERT INTO of_suivi_declare (pieceid, quantiteusinee, quantitefinie, quantitelivree, indicationsoperateurs, updatedatms, updatedbyid) VALUES ($1, $2, NULL, NULL, $3, $4, $5)', [id, 2, 'Moussa matin ; Nadjib soir', Date.now(), 'u1']);
    await assert.rejects(() => sql.query('UPDATE of_suivi_declare SET quantitefinie=1, quantitelivree=2 WHERE pieceid=$1', [id]));

    // Un fichier téléversé factice dans uploads (stockage disque inchangé en PostgreSQL)
    const dir = path.join(data, 'uploads', id, 'client');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plan.txt'), 'plan de test');

    assert.equal((await fetch(base + '/api/admin/download-full-backup')).status, 401);
    assert.equal((await fetch(base + '/api/admin/download-full-backup', { headers: { Authorization: `Bearer ${operator}` } })).status, 403);
    const result = await fetch(base + '/api/admin/download-full-backup', { headers: { Authorization: `Bearer ${director}` } });
    assert.equal(result.status, 200);
    const zip = await JSZip.loadAsync(Buffer.from(await result.arrayBuffer()), { checkCRC32: true });
    const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
    assert.equal(manifest.format, 'atelier-backup');
    for (const item of manifest.files) {
      const content = await zip.file(item.path).async('nodebuffer');
      assert.equal(content.length, item.size);
      assert.equal(crypto.createHash('sha256').update(content).digest('hex'), item.sha256);
    }
    assert.equal(await zip.file(`uploads/${id}/client/plan.txt`).async('string'), 'plan de test');
    // La base est un dump JSON logique PostgreSQL, plus un fichier SQLite
    const dbJson = JSON.parse(await zip.file('database.json').async('string'));
    assert.equal(dbJson.format, 'atelier-pg-backup');
    assert.ok(dbJson.tables.pieces.some(p => p.id === id && p.nom === 'Sauvegarde essai'));
    const suivi = dbJson.tables.of_suivi_declare.find(p => p.pieceId === id);
    assert(suivi, 'suivi inclus dans la sauvegarde');
    assert.equal(Number(suivi.quantiteusinee), 2);
    assert.strictEqual(suivi.quantitefinie, null);
    assert.strictEqual(suivi.quantitelivree, null);
    assert.ok(!fs.existsSync(path.join(data, 'atelier.db')));

    const archivePath = path.join(tmp, 'test.zip');
    fs.writeFileSync(archivePath, await zip.generateAsync({ type: 'nodebuffer' }));

    function git(args, cwd = tmp) { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status) throw Error(r.stderr); return r.stdout.trim(); }
    const remoteDir = path.join(tmp, 'git-remote.git'), seed = path.join(tmp, 'git-seed'), checkout = path.join(tmp, 'git-checkout'), stale = path.join(tmp, 'git-stale');
    git(['init', '--bare', remoteDir]);
    git(['init', '-b', 'main', seed]);
    fs.writeFileSync(path.join(seed, 'README.md'), 'Dedicated encrypted backups');
    git(['add', 'README.md'], seed);
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial'], seed);
    git(['remote', 'add', 'origin', remoteDir], seed);
    git(['push', 'origin', 'main'], seed);
    git(['clone', '--branch', 'main', remoteDir, checkout]);
    git(['clone', '--branch', 'main', remoteDir, stale]);
    const key = crypto.randomBytes(32);
    const published = await require('./github-backup').publishArchive(archivePath, checkout, key);
    assert(published.ok);
    assert.equal(git(['rev-parse', 'refs/heads/main'], remoteDir), published.commit);
    const encrypted = fs.readFileSync(path.join(checkout, published.file));
    assert(!encrypted.includes(Buffer.from('SQLite format')));
    assert.deepStrictEqual(require('./offsite-backup').decrypt(encrypted, key), fs.readFileSync(archivePath));

    const { recoverFile } = require('./github-recover');
    const restoreRoot = path.join(tmp, 'boot-restore');
    fs.mkdirSync(restoreRoot);
    const restoreJson = path.join(restoreRoot, 'database.json'), restoreUploads = path.join(restoreRoot, 'uploads');
    const savedKey = { BACKUP_KEY_HEX: key.toString('hex') };
    const encryptedFile = path.join(checkout, published.file);
    await assert.rejects(() => recoverFile(encryptedFile, restoreJson, restoreUploads, { BACKUP_KEY_HEX: crypto.randomBytes(32).toString('hex') }));
    assert(!fs.existsSync(restoreJson));
    const restored = await recoverFile(encryptedFile, restoreJson, restoreUploads, savedKey);
    assert(restored.files >= 2);
    const restoredDump = JSON.parse(fs.readFileSync(restoreJson, 'utf8'));
    assert.equal(restoredDump.format, 'atelier-pg-backup');
    assert.ok(restoredDump.tables.pieces.some(p => p.id === id && p.nom === 'Sauvegarde essai'));
    assert.equal(fs.readFileSync(path.join(restoreUploads, id, 'client', 'plan.txt'), 'utf8'), 'plan de test');
    await assert.rejects(() => recoverFile(encryptedFile, restoreJson, restoreUploads, savedKey), /existe déjà/);

    const mirrorRoot = path.join(tmp, 'github-mirror-recover');
    fs.mkdirSync(mirrorRoot);
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = `url.file://${remoteDir}.insteadOf`;
    process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/testowner/testrepo.git';
    try {
      const output = await require('./github-recover').recoverGithub(
        path.join(mirrorRoot, 'database.json'), path.join(mirrorRoot, 'uploads'),
        { BACKUP_KEY_HEX: key.toString('hex'), BACKUP_GITHUB_REPO: 'testowner/testrepo', BACKUP_GITHUB_TOKEN: 'test-token' },
        { privateCheck: async () => ({ private: true }) }
      );
      assert(output.files >= 2);
      assert.equal(fs.readFileSync(path.join(mirrorRoot, 'uploads', id, 'client', 'plan.txt'), 'utf8'), 'plan de test');
    } finally {
      delete process.env.GIT_CONFIG_COUNT; delete process.env.GIT_CONFIG_KEY_0; delete process.env.GIT_CONFIG_VALUE_0;
    }

    const markerRoot = path.join(tmp, 'marker');
    fs.mkdirSync(markerRoot);
    fs.writeFileSync(path.join(markerRoot, 'database.json.github-restore-in-progress'), 'incomplet');
    await assert.rejects(() => recoverFile(encryptedFile, path.join(markerRoot, 'database.json'), path.join(markerRoot, 'uploads'), savedKey), /incomplète/);

    const filesRoot = path.join(tmp, 'local-files');
    fs.mkdirSync(path.join(filesRoot, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(filesRoot, 'uploads', 'do-not-delete'), 'important');
    await assert.rejects(() => recoverFile(encryptedFile, path.join(filesRoot, 'database.json'), path.join(filesRoot, 'uploads'), savedKey), /fichiers locaux/);
    assert.equal(fs.readFileSync(path.join(filesRoot, 'uploads', 'do-not-delete'), 'utf8'), 'important');

    await assert.rejects(() => require('./github-backup').publishArchive(archivePath, stale, key), /Échec Git/);

    const sandbox = path.join(tmp, 'restauration-isolee');
    const inspected = await require('./inspect-backup').inspect(archivePath, sandbox);
    assert(inspected.files >= 2);
    assert.equal(fs.readFileSync(path.join(sandbox, 'uploads', id, 'client', 'plan.txt'), 'utf8'), 'plan de test');
    await assert.rejects(() => require('./inspect-backup').inspect(archivePath, sandbox), /existe déjà/);
    const inspectDump = JSON.parse(fs.readFileSync(path.join(sandbox, 'database.json'), 'utf8'));
    assert.equal(inspectDump.format, 'atelier-pg-backup');
    assert.ok(inspectDump.tables.pieces.some(p => p.id === id && p.nom === 'Sauvegarde essai'));

    // Redémarrage : les données PostgreSQL et les fichiers restent disponibles
    await stop(); await start();
    const again = await login('directeur');
    const state = await fetch(base + '/api/state', { headers: { Authorization: `Bearer ${again}` } }).then(r => r.json());
    assert(state.pieces.some(p => p.id === id));
    assert.equal(fs.readFileSync(path.join(dir, 'plan.txt'), 'utf8'), 'plan de test');

    // Référence de fichier absente signalée dans le manifeste
    await sql.query('INSERT INTO be_files(id,pieceId,categorie,revision,filename,url) VALUES($1,$2,$3,$4,$5,$6)',
      ['missing_test', id, 'plan', 'A', 'absent.pdf', `/uploads/${id}/client/absent.pdf`]);
    const missing = await fetch(base + '/api/admin/download-full-backup', { headers: { Authorization: `Bearer ${again}` } });
    assert.equal(missing.headers.get('x-backup-missing-count'), '1');
    const missingZip = await JSZip.loadAsync(Buffer.from(await missing.arrayBuffer()));
    const missingManifest = JSON.parse(await missingZip.file('manifest.json').async('string'));
    assert.equal(missingManifest.missingReferencedUploads.length, 1);

    const corrupted = await JSZip.loadAsync(fs.readFileSync(archivePath));
    corrupted.file(`uploads/${id}/client/plan.txt`, 'plan de tost');
    const corruptedPath = path.join(tmp, 'corrompu.zip');
    fs.writeFileSync(corruptedPath, await corrupted.generateAsync({ type: 'nodebuffer' }));
    await assert.rejects(() => require('./inspect-backup').inspect(corruptedPath, path.join(tmp, 'invalid-output')), /Empreinte incorrecte/);

    fs.symlinkSync('/etc/passwd', path.join(data, 'uploads', 'do-not-follow'));
    const failed = await fetch(base + '/api/admin/download-full-backup', { headers: { Authorization: `Bearer ${again}` } });
    assert.equal(failed.status, 500);
    assert((await failed.json()).error.includes('symbolique'));
    console.log('✅ Backup PostgreSQL : droits, database.json + fichiers, empreintes, redémarrage, symlink, Git chiffré, conflits et restauration isolée sans écrasement');
  } finally {
    await stop();
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
