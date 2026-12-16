// Test API push sur PostgreSQL (base temporaire isolée).
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const webpush = require('web-push');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'push-api-'));
const port = 3499, base = `http://127.0.0.1:${port}`;

(async () => {
  let child, testDb, sql;
  try {
    testDb = await createTestDb('atelier_pushapi');
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), DATA_DIR: tmp, PORT: String(port) },
      stdio: 'ignore'
    });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(base + '/api/tv')).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    sql = new Client({ connectionString: testDb.url });
    await sql.connect();

    async function login(username) {
      return (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '1234' }) }).then(r => r.json())).token;
    }
    const a = await login('directeur'), b = await login('karim');
    assert(a && b);
    const req = (url, token, body) => fetch(base + url, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    assert.equal((await req('/api/push/public-key')).status, 401);
    const result = await req('/api/push/public-key', a).then(r => r.json());
    assert(result.publicKey && !result.privateKey);
    const invalid = { endpoint: 'https://127.0.0.1/', keys: { p256dh: webpush.generateVAPIDKeys().publicKey, auth: Buffer.alloc(16, 1).toString('base64url') } };
    assert.equal((await req('/api/push/subscribe', a, invalid)).status, 400);
    const sub = { ...invalid, endpoint: 'https://fcm.googleapis.com/fcm/send/test' };
    assert.equal((await req('/api/push/subscribe', a, sub)).status, 200);
    assert.equal((await req('/api/push/unsubscribe', b, { endpoint: sub.endpoint })).status, 200);

    const owner = async () => (await sql.query('SELECT userid FROM web_push_subscriptions WHERE endpoint=$1', [sub.endpoint])).rows[0];
    assert.equal((await owner()).userid, 'u1');
    assert.equal((await req('/api/push/subscribe', b, sub)).status, 200);
    assert.equal((await owner()).userid, 'u4');
    await req('/api/push/unsubscribe', b, { endpoint: sub.endpoint });
    assert(!(await owner()));
    console.log('✅ Push API : authentification, validation, changement de compte et désabonnement.');
  } finally {
    if (child) { const done = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await done; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
