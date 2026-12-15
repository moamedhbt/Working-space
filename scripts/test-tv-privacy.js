// Isolated test fixture: demo orders must never be enabled in production.
process.env.SEED_DEMO_DATA = '1';
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-tv-privacy-'));
  const port = 3519, base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: dir, PORT: String(port), APP_SECRET: 'test-tv-privacy-only', BACKUP_GITHUB_AUTO: '0', BACKUP_GITHUB_RESTORE: '0' }, stdio: 'ignore' });
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    assert(ready, 'serveur indisponible');
    const db = new Database(path.join(dir, 'atelier.db'));
    try { db.prepare("UPDATE pieces SET prixFinal=12345, planningValide=1 WHERE id='OF-2026-0101'").run(); } finally { db.close(); }
    const publicResponse = await fetch(base + '/api/tv');
    assert.deepStrictEqual(await publicResponse.json(), { ok: true });
    assert.equal((await fetch(base + '/api/tv/board')).status, 401);
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'directeur', password: '1234' }) }).then(r => r.json());
    assert(login.token);
    const board = await fetch(base + '/api/tv/board', { headers: { Authorization: `Bearer ${login.token}` } });
    assert.equal(board.status, 200);
    assert(!JSON.stringify(await board.json()).includes('12345'));
    console.log('✅ TV : aucune donnée exposée sur la route historique, écran authentifié fonctionnel.');
  } finally { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(err => { console.error(err); process.exitCode = 1; });
