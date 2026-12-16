// Écran TV : appairage par code (directeur), échange unique, session longue, révocation.
// PostgreSQL temporaire isolé, sans données de démonstration.
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, proc, sql;
  try {
    testDb = await createTestDb('atelier_tvpair');
    const port = 3531, base = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), PORT: String(port) },
      stdio: 'ignore'
    });
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    assert(ready, 'serveur indisponible');
    sql = new Client({ connectionString: testDb.url });
    await sql.connect();

    async function login(username) {
      const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '1234' }) });
      return (await r.json()).token;
    }
    const dir = await login('directeur'), chef = await login('chef');
    const post = (url, token, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body || {}) });

    // 1. Seul le directeur peut générer un code
    assert.equal((await post('/api/tv/pairing/code', chef)).status, 403);
    assert.equal((await post('/api/tv/pairing/code', null)).status, 401);
    assert.equal((await fetch(base + '/api/tv/pairing/status', { headers: { Authorization: `Bearer ${chef}` } })).status, 403);

    // 2. Le directeur génère un code ; un mauvais code est refusé avec un message générique
    let r = await post('/api/tv/pairing/code', dir);
    assert.equal(r.status, 200);
    const { code } = await r.json();
    assert.match(code, /^\d{4} \d{4}$/);
    assert.equal((await post('/api/tv/pairing/exchange', null, { code: '0000 0000' })).status, 401);

    // 3. Échange valide : jeton TV (rôle tv), accès au tableau TV mais pas aux données complètes
    r = await post('/api/tv/pairing/exchange', null, { code: code.replace(' ', '') });
    assert.equal(r.status, 200);
    const exchanged = await r.json();
    assert.equal(exchanged.user.role, 'tv');
    assert(exchanged.token);
    const tvHeaders = { Authorization: `Bearer ${exchanged.token}` };
    const board = await fetch(base + '/api/tv/board', { headers: tvHeaders });
    assert.equal(board.status, 200);
    assert.equal((await fetch(base + '/api/state', { headers: tvHeaders })).status, 200);
    const stateTv = await (await fetch(base + '/api/state', { headers: tvHeaders })).json();
    assert.ok(stateTv.pieces.every(p => !('prixFinal' in p) && !('prixEstime' in p)), 'aucun prix pour le rôle tv');
    assert.ok(Array.isArray(stateTv.auditLogs) && stateTv.auditLogs.length === 0, 'aucun journal d’audit pour le rôle tv');
    // Le rôle tv ne peut pas piloter l'atelier ni générer de code
    assert.equal((await post('/api/tv/pairing/code', exchanged.token)).status, 403);

    // 4. Le code est à usage unique : un 2e échange avec le même code échoue
    assert.equal((await post('/api/tv/pairing/exchange', null, { code: code.replace(' ', '') })).status, 401);

    // 5. Statut : TV appairée visible par le directeur
    const status = await (await fetch(base + '/api/tv/pairing/status', { headers: { Authorization: `Bearer ${dir}` } })).json();
    assert.ok(status.tv && status.tv.lastLoginAt > 0);

    // 6. Un nouveau code révoque l'ancien
    const r2 = await post('/api/tv/pairing/code', dir);
    const code2 = (await r2.json()).code;
    assert.equal((await post('/api/tv/pairing/exchange', null, { code: code.replace(' ', '') })).status, 401);
    assert.equal((await post('/api/tv/pairing/exchange', null, { code: code2.replace(' ', '') })).status, 200);

    // 7. « Déconnecter les TV » : les sessions TV en cours deviennent invalides
    const r3 = await post('/api/tv/pairing/revoke', dir);
    assert.equal(r3.status, 200);
    assert.equal((await fetch(base + '/api/tv/board', { headers: tvHeaders })).status, 401, 'ancien jeton TV invalide après révocation');

    // 8. Trop d'essais faux : le code actif est supprimé
    const r4 = await post('/api/tv/pairing/code', dir);
    const code3 = (await r4.json()).code;
    for (let i = 0; i < 9; i++) await post('/api/tv/pairing/exchange', null, { code: '1111 1111' });
    assert.equal((await post('/api/tv/pairing/exchange', null, { code: code3.replace(' ', '') })).status, 401, 'code bloqué après trop d’essais');

    console.log('✅ TV appairage : code directeur unique, session tv lecture seule, révocation et anti-bourrage.');
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
