// TV : la route publique /api/tv ne renvoie qu'un état de santé, l'écran passe par /api/tv/board authentifié.
// PostgreSQL temporaire isolé avec données de démonstration (SEED_DEMO_DATA=1).
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, proc, sql;
  try {
    testDb = await createTestDb('atelier_tvprivacy');
    const port = 3519, base = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), SEED_DEMO_DATA: '1', PORT: String(port) },
      stdio: 'ignore'
    });
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    assert(ready, 'serveur indisponible');
    sql = new Client({ connectionString: testDb.url });
    await sql.connect();
    await sql.query("UPDATE pieces SET prixfinal=12345, planningvalide=1 WHERE id='OF-2026-0101'");
    const publicResponse = await fetch(base + '/api/tv');
    assert.deepStrictEqual(await publicResponse.json(), { ok: true });
    assert.equal((await fetch(base + '/api/tv/board')).status, 401);
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'directeur', password: '1234' }) }).then(r => r.json());
    assert(login.token);
    const board = await fetch(base + '/api/tv/board', { headers: { Authorization: `Bearer ${login.token}` } });
    assert.equal(board.status, 200);
    assert(!JSON.stringify(await board.json()).includes('12345'));
    console.log('✅ TV : aucune donnée exposée sur la route historique, écran authentifié fonctionnel.');
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
