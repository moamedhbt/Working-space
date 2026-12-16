// Prix : champs et clôture masqués hors Direction ; export complet réservé au directeur.
// PostgreSQL temporaire isolé avec données de démonstration (SEED_DEMO_DATA=1).
// Prérequis : PG_ADMIN_URL
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, child, sql;
  try {
    testDb = await createTestDb('atelier_pricing');
    const port = 3529, base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), SEED_DEMO_DATA: '1', PORT: String(port) },
      stdio: 'ignore'
    });
    let ok = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) { ok = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    assert(ok, 'serveur indisponible');
    sql = new Client({ connectionString: testDb.url });
    await sql.connect();
    await sql.query("UPDATE pieces SET prixfinal=1234567, prixestime=7654321 WHERE id='OF-2026-0101'");
    await sql.query("INSERT INTO piece_events(id,pieceid,eventtype,title,details,createdatms) VALUES('ev_test','OF-2026-0101','cloture','Clôture','Prix final : 1 234 567 DZD',1)");
    await sql.query("INSERT INTO audit_logs(id,action,details) VALUES('audit_test','CLÔTURE','Prix final : 1 234 567 DZD')");

    async function login(username) {
      const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: '1234' }) });
      return (await r.json()).token;
    }
    async function get(endpoint, token) { return fetch(base + endpoint, { headers: { Authorization: `Bearer ${token}` } }); }

    const director = await login('directeur'), chef = await login('chef'), operator = await login('karim');
    for (const token of [chef, operator]) {
      const r = await get('/api/state', token), data = await r.json(), p = data.pieces.find(x => x.id === 'OF-2026-0101');
      assert(!('prixFinal' in p));
      assert(!('prixEstime' in p));
      assert(!JSON.stringify(p.events).includes('1 234 567'));
      assert(!JSON.stringify(data.auditLogs).includes('1 234 567'));
    }
    const data = await (await get('/api/state', director)).json();
    assert.equal(data.pieces.find(x => x.id === 'OF-2026-0101').prixFinal, 1234567);
    assert.equal((await get('/api/admin/export-history', chef)).status, 403);
    assert.equal((await get('/api/admin/export-history', director)).status, 200);
    console.log('✅ Prix : champs et clôture masqués hors Direction ; export complet réservé au directeur.');
  } finally {
    if (child) { const stopped = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
