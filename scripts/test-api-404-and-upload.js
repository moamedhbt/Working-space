#!/usr/bin/env node
// Correctifs 15/12/2026 :
//  1) /api/* inconnu -> 404 JSON (jamais de page HTML)
//  2) uploads : taille max, signature binaire (magic bytes), quota total,
//     anti-doublon (même contenu -> même URL, pas de seconde copie)
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

const ROOT = path.join(__dirname, '..');

async function startServer({ dataDir, port, extraEnv = {} }) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, SEED_DEMO_DATA: '1', DATA_DIR: dataDir, PORT: String(port), APP_SECRET: 'local-test-secret-not-for-production', ...extraEnv },
    stdio: 'ignore'
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(`${base}/api/tv`)).ok) return { child, base }; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  child.kill('SIGKILL');
  throw new Error('Serveur non démarré');
}

function makeClient(base) {
  return function request(url, method = 'GET', body, token) {
    return fetch(base + url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  };
}

async function login(base, username) {
  const r = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: '1234' })
  });
  return (await r.json()).token;
}

let testDb;
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-fix-'));
  const checks = [];
  const check = (name, cond) => { checks.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name}`); };
  testDb = await createTestDb('atelier_upload');
  const { child, base } = await startServer({ dataDir: path.join(tmp, 'data'), port: 3697, extraEnv: envFor(testDb.url) });
  const req = makeClient(base);
  try {
    const dir = await login(base, 'directeur');
    const karim = await login(base, 'karim');

    // ---- 1. /api inconnu -> 404 JSON ----
    for (const u of ['/api/unknownpath', '/api/users', '/api/pieces', '/api/admin/github-backup']) {
      const r = await req(u);
      const ct = r.headers.get('content-type') || '';
      const j = await r.json().catch(() => null);
      check(`404 JSON sur ${u} (${r.status}, ${ct.split(';')[0]})`, r.status === 404 && ct.includes('application/json') && !!j && !!j.error);
    }
    const post404 = await req('/api/doesnotexist', 'POST', { a: 1 }, dir);
    check('POST /api inconnu -> 404 JSON', post404.status === 404 && !!(await post404.json()).error);
    check('GET /api/state toujours 200', (await req('/api/state', 'GET', null, dir)).status === 200);
    const spa = await req('/some/page');
    check('fallback SPA toujours 200 HTML', spa.status === 200 && (spa.headers.get('content-type') || '').includes('text/html'));

    // ---- 2. Uploads ----
    const pid = 'OF-2026-0101';
    let r = await req('/api/upload', 'POST', { pieceId: pid, filename: 'fake.jpg', base64: Buffer.from('pas une image').toString('base64') }, karim);
    let j = await r.json();
    check(`faux .jpg rejeté (${r.status} : ${j.error})`, r.status === 400);

    const big = Buffer.alloc(16 * 1024 * 1024, 0); big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
    r = await req('/api/upload', 'POST', { pieceId: pid, filename: 'big.jpg', base64: big.toString('base64') }, karim);
    j = await r.json().catch(() => ({}));
    check(`fichier 16 Mo rejeté (${r.status} : ${j.error || ''})`, r.status === 413 || r.status === 400);

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    r = await req('/api/upload', 'POST', { pieceId: pid, filename: 'debut_ok.png', base64: png.toString('base64') }, karim);
    j = await r.json();
    check(`png valide accepté (${r.status})`, r.status === 200 && j.ok && j.deduped === false);
    const firstUrl = j.url;

    r = await req('/api/upload', 'POST', { pieceId: pid, filename: 'debut_ok_same.png', base64: png.toString('base64') }, karim);
    j = await r.json();
    check(`même contenu 2e fois -> même URL, deduped=true (${r.status})`, r.status === 200 && j.deduped === true && j.url === firstUrl);
    const upDir = path.join(tmp, 'data', 'uploads', pid, 'photos');
    check(`un seul fichier physique stocké (${fs.readdirSync(upDir).length})`, fs.readdirSync(upDir).length === 1);

    const png2 = Buffer.from(png); png2[png2.length - 1] ^= 0xff;
    r = await req('/api/upload', 'POST', { pieceId: pid, filename: 'fin_ok.png', base64: png2.toString('base64') }, karim);
    j = await r.json();
    check(`contenu différent -> nouveau fichier (${r.status})`, r.status === 200 && j.deduped === false && j.url !== firstUrl);
    check(`2 fichiers physiques (${fs.readdirSync(upDir).length})`, fs.readdirSync(upDir).length === 2);

    r = await req(`/api/pieces/${pid}/be-files`, 'POST', { categorie: 'plan', filename: 'plan.png', base64: png.toString('base64') }, dir);
    j = await r.json();
    check(`be-files plan ok (${r.status}, ${j.revision})`, r.status === 201 && j.ok);
    const beDir = path.join(tmp, 'data', 'uploads', pid, 'be');
    r = await req(`/api/pieces/${pid}/be-files`, 'POST', { categorie: 'plan', filename: 'plan2.png', base64: png.toString('base64') }, dir);
    check(`be-files même contenu -> pas de copie physique (${fs.readdirSync(beDir).length} fichier)`, r.status === 201 && fs.readdirSync(beDir).length === 1);

    // ---- 3. Quota global (2e instance, MAX_UPLOADS_MB=1) ----
    const testDb2 = await createTestDb('atelier_upload2');
    const { child: child2, base: base2 } = await startServer({ dataDir: path.join(tmp, 'data2'), port: 3698, extraEnv: { ...envFor(testDb2.url), MAX_UPLOADS_MB: '1', MAX_UPLOAD_MB: '15' } });
    try {
      const req2 = makeClient(base2);
      const k2 = await login(base2, 'karim');
      const oneMo = Buffer.alloc(700 * 1024, 0); oneMo[0] = 0xff; oneMo[1] = 0xd8; oneMo[2] = 0xff;
      const a = await req2('/api/upload', 'POST', { pieceId: pid, filename: 'a.jpg', base64: oneMo.toString('base64') }, k2);
      check(`1er fichier 700 Ko accepté (${a.status})`, a.status === 200);
      const b2 = Buffer.from(oneMo); b2[100] = 7;
      const b = await req2('/api/upload', 'POST', { pieceId: pid, filename: 'b.jpg', base64: b2.toString('base64') }, k2);
      const bj = await b.json().catch(() => ({}));
      check(`2e fichier 700 Ko -> quota dépassé (${b.status} : ${bj.error || ''})`, b.status === 507);
    } finally {
      const d2 = new Promise(res => child2.once('exit', res)); child2.kill('SIGTERM'); await d2;
      try { await dropTestDb(testDb2.name); } catch {}
    }

    const failed = checks.filter(([, ok]) => !ok);
    console.log(failed.length ? `\n❌ ${failed.length} échec(s)` : '\n✅ Tous les tests passent');
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    const done = new Promise(res => child.once('exit', res)); child.kill('SIGTERM'); await done;
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
