// Fichiers /uploads privés : accès anonyme refusé, cookie HttpOnly et bearer valides,
// API inchangée, déconnexion. PostgreSQL temporaire isolé.
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-private-files-'));
const port = 3528, base = `http://127.0.0.1:${port}`;

(async () => {
  let testDb, proc;
  try {
    testDb = await createTestDb('atelier_privupload');
    fs.mkdirSync(path.join(dir, 'uploads', 'test'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'uploads', 'test', 'document.txt'), 'document fictif');
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), DATA_DIR: dir, PORT: String(port) },
      stdio: 'ignore'
    });
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    assert(ready, 'serveur indisponible');
    const url = base + '/uploads/test/document.txt';
    assert.equal((await fetch(url)).status, 401);
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'directeur', password: '1234' }) });
    const cookie = login.headers.get('set-cookie');
    assert(cookie.includes('HttpOnly') && cookie.includes('Path=/uploads') && cookie.includes('SameSite=Strict'));
    const token = (await login.json()).token;
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).status, 200);
    const cookieHeader = cookie.split(';')[0];
    const file = await fetch(url, { headers: { Cookie: cookieHeader } });
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'document fictif');
    assert.match(file.headers.get('cache-control'), /no-store/);
    assert.equal((await fetch(base + '/api/state', { headers: { Cookie: cookieHeader } })).status, 401);
    const invalid = await fetch(url, { headers: { Cookie: 'atelier_media=bad' } });
    assert.equal(invalid.status, 401);
    const logout = await fetch(base + '/api/logout', { method: 'POST' });
    assert.match(logout.headers.get('set-cookie'), /atelier_media=;/);
    console.log('✅ Fichiers privés : accès anonyme refusé, cookie HttpOnly et bearer valides, API inchangée, déconnexion.');
  } finally {
    if (proc) { const done = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await done; }
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
