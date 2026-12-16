// Test des notifications push sur PostgreSQL (base temporaire isolée).
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createTestDb, dropTestDb } = require('./test-db-pg');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-push-test-'));
process.env.DATA_DIR = tmp;
process.env.DATABASE_ALLOW_LOCAL = '1';
process.env.SEED_DEMO_DATA = '1';

const db = require('../src/db/database');
const webpush = require('web-push');
const push = require('../src/services/pushNotifications');

const pause = () => new Promise(r => setTimeout(r, 30));

(async () => {
  let testDb;
  try {
    testDb = await createTestDb('atelier_push');
    process.env.DATABASE_URL = testDb.url;
    await db.initDB();

    const keys = await push.getKeys();
    assert.equal((await push.getKeys()).publicKey, keys.publicKey);

    const fakeKey = webpush.generateVAPIDKeys().publicKey;
    const auth = Buffer.alloc(16, 1).toString('base64url');
    const targets = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'];
    for (const [i, user] of targets.entries()) {
      const sub = { endpoint: `https://fcm.googleapis.com/fcm/send/test${i}`, keys: { p256dh: fakeKey, auth } };
      const valid = push.validateSubscription(sub);
      await db.runSql('INSERT INTO web_push_subscriptions(endpoint,userId,p256dh,auth,createdAt) VALUES(?,?,?,?,?)',
        [valid.endpoint, user, valid.p256dh, valid.auth, Date.now()]);
    }

    assert.throws(() => push.validateSubscription({ endpoint: 'http://127.0.0.1/', keys: { p256dh: fakeKey, auth } }));
    assert.throws(() => push.validateSubscription({ endpoint: 'https://fcm.googleapis.com.attacker.invalid/', keys: { p256dh: fakeKey, auth } }));

    let sent = [];
    const original = webpush.sendNotification;
    webpush.sendNotification = async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }); };

    await push.dispatch('PANNE SIGNALÉE', 'u4', 'motif privé');
    assert.deepStrictEqual(sent.map(x => x.endpoint).sort(), ['https://fcm.googleapis.com/fcm/send/test0', 'https://fcm.googleapis.com/fcm/send/test2']);
    assert(!JSON.stringify(sent).includes('motif privé'));

    sent = [];
    await push.dispatch('CONSIGNE ATELIER', 'u3', 'OF-2026-0102 · instruction privée');
    assert.deepStrictEqual(sent.map(x => x.endpoint).sort(), ['https://fcm.googleapis.com/fcm/send/test0', 'https://fcm.googleapis.com/fcm/send/test4', 'https://fcm.googleapis.com/fcm/send/test5']);
    assert(!JSON.stringify(sent).includes('privée'));

    sent = [];
    await push.testUser('u4', 'https://fcm.googleapis.com/fcm/send/test3');
    assert.equal(sent.length, 1);
    await assert.rejects(() => push.testUser('u5', 'https://fcm.googleapis.com/fcm/send/test3'));

    sent = [];
    try {
      await db.transaction(async () => {
        await db.logAudit({ id: 'u4', nom: 'test' }, 'PANNE SIGNALÉE', 'x');
        throw Error('rollback');
      });
    } catch {}
    await pause();
    assert.equal(sent.length, 0);

    await db.logAudit({ id: 'u4', nom: 'test' }, 'PANNE SIGNALÉE', 'x');
    await pause();
    assert.equal(sent.length, 2);

    sent = [];
    webpush.sendNotification = async () => { const e = Error('gone'); e.statusCode = 410; throw e; };
    await push.dispatch('PANNE SIGNALÉE', 'u4');
    const remaining = await db.queryOne('SELECT COUNT(*) c FROM web_push_subscriptions WHERE userId IN (?,?)', ['u1', 'u3']);
    assert.equal(Number(remaining.c), 0);
    webpush.sendNotification = original;
    console.log('✅ Push : clés, rôles et affectations, confidentialité, transaction annulée, expirations et test appareil.');
  } finally {
    try { await db.closePool && await db.closePool(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
