// Nouvelle base PostgreSQL sans OF de démonstration ; donnée existante conservée au redémarrage.
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb;
  try {
    testDb = await createTestDb('atelier_empty');
    const port = 3521;
    const env = { ...process.env, ...envFor(testDb.url), PORT: String(port) };
    delete env.SEED_DEMO_DATA; delete env.UPLOADS_DIR; delete env.DATA_DIR;

    async function run() {
      const proc = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
      const client = new Client({ connectionString: testDb.url });
      try {
        let ready = false;
        for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/tv`)).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
        assert(ready, 'serveur indisponible');
        await client.connect();
        const pieces = Number((await client.query('SELECT COUNT(*) AS n FROM pieces')).rows[0].n);
        const ops = Number((await client.query('SELECT COUNT(*) AS n FROM operations')).rows[0].n);
        const users = Number((await client.query('SELECT COUNT(*) AS n FROM users')).rows[0].n);
        return { pieces, ops, users, client };
      } catch (e) { try { await client.end(); } catch {} throw e; }
      finally { const done = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await done; }
    }

    const first = await run();
    try {
      assert.equal(first.pieces, 0);
      assert.equal(first.ops, 0);
      assert(first.users > 0);
      await first.client.query("INSERT INTO pieces (id, nom) VALUES ($1, $2)", ['USER-TEST', 'Donnée de test à conserver']);
    } finally { await first.client.end(); }

    const second = await run();
    try { assert.equal(second.pieces, 1); } finally { await second.client.end(); }
    console.log('✅ Nouvelle base sans OF de démonstration ; donnée existante conservée au redémarrage.');
  } finally {
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
