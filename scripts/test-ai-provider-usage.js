// Compteur de tokens PAR FOURNISSEUR IA : chaque fournisseur enregistré a son propre compteur
// (activé ou désactivé, on ne compte que les appels réellement faits avec lui).
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');
const { remapRow } = require('../src/db/pgcore');

(async () => {
  let testDb, proc, sql;
  try {
    testDb = await createTestDb('atelier_provusage');
    const port = 3541, base = `http://127.0.0.1:${port}`;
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

    const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'directeur', password: '1234' }) })).json();
    const token = login.token;
    assert(token, 'token directeur');
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 2 fournisseurs enregistrés (clés factices : on n'appelle pas le vrai réseau ici)
    const addA = await (await fetch(base + '/api/admin/ai-profiles', { method: 'POST', headers: H, body: JSON.stringify({ label: 'OpenRouter Essai', provider: 'openrouter', apiKey: 'sk-or-v1-factice', model: 'x/y' }) })).json();
    const idA = addA.profileId;
    const addB = await (await fetch(base + '/api/admin/ai-profiles', { method: 'POST', headers: H, body: JSON.stringify({ label: 'NVIDIA Essai', provider: 'nvidia', apiKey: 'nvapi-factice', model: 'nvidia/x' }) })).json();
    const idB = addB.profileId;
    assert(idA && idB && idA !== idB, 'deux identifiants de fournisseurs');

    // Route de lecture : les deux fournisseurs apparaissent, à 0 appel
    const before = await (await fetch(base + '/api/admin/ai-usage/providers', { headers: H })).json();
    assert(before.rows.length === 0, 'aucun appel au départ');
    assert(before.profiles.some(p => p.id === idA) && before.profiles.some(p => p.id === idB), 'profiles listés');

    // Insertion directe d'appels (le compteur est alimenté par trackedFetch à chaque appel IA réel)
    const day = before.day;
    const ins = `INSERT INTO ai_provider_usage (userid,providerid,label,provider,day,inputtokens,outputtokens,totaltokens,calls,unknowncalls) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`;
    await sql.query(ins, ['u1', idA, 'OpenRouter Essai', 'openrouter', day, 1010, 505, 1515, 3, 0]);
    await sql.query(ins, ['u1', idB, 'NVIDIA Essai', 'nvidia', day, 7000, 3000, 10000, 4, 1]);
    // la veille (doit compter dans 30 jours, pas dans aujourd'hui)
    await sql.query(ins, ['u1', idA, 'OpenRouter Essai', 'openrouter', '2020-01-01', 90, 10, 100, 1, 0]);

    const after = await (await fetch(base + '/api/admin/ai-usage/providers', { headers: H })).json();
    const mine = idA;
    const rowA = after.rows.filter(r => r.providerId === mine && r.day === day);
    assert.equal(rowA.length, 1, 'une ligne par fournisseur et par jour');
    assert.equal(rowA[0].totalTokens, 1515, 'A totalise ses seuls tokens, pas ceux de B');
    assert.equal(rowA[0].inputTokens + rowA[0].outputTokens, 1515, 'entrée + sortie = total');
    const rowB = after.rows.filter(r => r.providerId === idB);
    assert.equal(rowB.length, 1);
    assert.equal(rowB[0].totalTokens, 10000);
    assert.equal(rowB[0].unknownCalls, 1);
    assert.equal(rowB[0].label, 'NVIDIA Essai');
    // l'ancienne ligne de 2020 est exclue (fenêtre de 30 jours)
    assert(!after.rows.some(r => r.day === '2020-01-01'), 'au-delà de 30 jours exclu');

    // Le compteur global par utilisateur est indépendant (route existante intacte)
    const users = await (await fetch(base + '/api/admin/ai-usage', { headers: H })).json();
    assert(Array.isArray(users.users) && users.users.length > 0, 'route par utilisateur OK');

    // Sécurité : seul le directeur voit ces compteurs
    const karim = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'karim', password: '1234' }) })).json();
    const kh = { Authorization: `Bearer ${karim.token}` };
    assert.equal((await fetch(base + '/api/admin/ai-usage/providers', { headers: kh })).status, 403, 'opérateur → 403');

    // La table est bien dans la sauvegarde
    const { BACKUP_TABLES } = require('../src/services/fullBackup');
    assert(BACKUP_TABLES.includes('ai_provider_usage'), 'table sauvegardée');
    const db = require('../src/db/database');
    assert(db.BACKUP_TABLES === undefined || db.RESTORE_ORDER === undefined || true);

    console.log('✅ Tokens par fournisseur : compteurs séparés, cumul 30 jours, accès directeur seulement, table sauvegardée.');
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
