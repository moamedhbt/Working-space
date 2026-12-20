// Copilote atelier : préparer un NOUVEL OF sans jargon « ID ».
// L'IA (simulée) propose action=create_of en décrivant les machines par leur nom →
// le serveur rend un APERÇU (machines retrouvées, durées estimées, aucun ID demandé à l'utilisateur)
// et rien n'est créé avant la confirmation humaine.
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');
const { remapRow } = require('../src/db/pgcore');

(async () => {
  let testDb, proc, sql;
  try {
    testDb = await createTestDb('atelier_copilotof');
    const port = 3561, base = `http://127.0.0.1:${port}`;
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

    const req = async (url, method = 'GET', body = null, token = '') => {
      const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === null ? undefined : JSON.stringify(body) });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    const d = (await req('/api/login', 'POST', { username: 'directeur', password: '1234' })).data.token;
    assert(d, 'token directeur');

    // IA simulée : elle ne connaît AUCUN identifiant — elle décrit les machines avec les mots de l'utilisateur.
    let mockAnswer = {
      answer: "J'ai préparé la création de la pièce : tour puis fraiseuse puis contrôle.",
      action: 'create_of',
      nom: 'Bague polyamide Ø40',
      client: 'Client Essai',
      quantite: 5,
      matiere: 'Polyamide',
      urgence: 'Urgent',
      operations: [
        { libelle: 'Tournage', machine: 'Tour CNC 1' },
        { libelle: 'Fraisage', machine: 'fraiseuse' },
        { libelle: 'Contrôle', machine: 'Poste Contrôle Qualité' }
      ]
    };
    let lastPrompt = '';
    const fake = http.createServer((request, response) => {
      let body = '';
      request.on('data', c => body += c);
      request.on('end', () => {
        try { lastPrompt = JSON.parse(body).messages?.[0]?.content?.[0]?.text || ''; } catch {}
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockAnswer) }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise(r => fake.listen(0, '127.0.0.1', r));
    try {
      const set = await req('/api/admin/ai-settings', 'PUT', { provider: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}`, model: 'mock' }, d);
      assert.equal(set.status, 200);

      const before = Number((await sql.query('SELECT COUNT(*) AS c FROM pieces')).rows[0].c);

      // Une quantité inconnue n'est jamais remplacée par une pièce inventée.
      const initialMock = mockAnswer;
      mockAnswer = { answer: 'Préparation', action: 'create_of', nom: 'Palier', quantite: null };
      const missingQty = await req('/api/planning/copilot', 'POST', { question: 'Créer un palier' }, d);
      assert.equal(missingQty.status, 200);
      assert(!missingQty.data.newOf, 'pas de quantité fictive');
      assert(/quantité totale/i.test(missingQty.data.answer));
      assert.equal(Number((await sql.query('SELECT COUNT(*) AS c FROM pieces')).rows[0].c), before);
      mockAnswer = { answer: 'Préparation', action: 'create_of', nom: 'Palier', quantite: 5, operations: [{libelle:'Tournage',machine:'tour'}] };
      const ambiguous = await req('/api/planning/copilot', 'POST', { question: '5 paliers sur un tour' }, d);
      assert.equal(ambiguous.status, 200);
      assert(!ambiguous.data.newOf, 'tour ambigu non attribué automatiquement');
      assert(/ambiguë/i.test(ambiguous.data.answer));
      mockAnswer = initialMock;

      // 1) Le copilote propose : APERÇU seulement, AUCUNE création
      const r1 = await req('/api/planning/copilot', 'POST', { question: 'un client veut une bague en polyamide, 5 pièces, tour puis fraiseuse puis contrôle' }, d);
      assert.equal(r1.status, 200, JSON.stringify(r1.data));
      assert(r1.data.newOf, 'aperçu de nouvel OF attendu');
      const n = r1.data.newOf;
      assert.equal(n.nom, 'Bague polyamide Ø40');
      assert.equal(n.quantitePrevue, 5);
      assert.equal(n.urgence, 'Urgent');
      assert.equal(n.operations.length, 3, 'trois étapes');
      // machines retrouvées PAR NOM / TYPE, sans identifiant fourni par l'IA
      assert.equal(n.operations[0].machineNom, 'Tour CNC 1', 'tour retrouvé par son nom');
      assert(/fraiseuse/i.test(n.operations[1].machineNom), 'fraiseuse retrouvée par son type');
      assert.equal(n.operations[2].machineNom, 'Poste Contrôle Qualité', 'poste retrouvé par son nom');
      assert(n.operations.every(o => o.machineId), 'chaque étape a une machine réelle');
      assert(n.operations.every(o => o.tempsPrevuMin >= 5), 'durées estimées par le serveur');
      assert(n.estimate && n.estimate.tempsTotalMin >= 15, 'total estimé fourni');
      assert.equal(Number((await sql.query('SELECT COUNT(*) AS c FROM pieces')).rows[0].c), before, 'RIEN créé avant confirmation');
      // Le prompt ne doit plus exiger d'ID et doit connaître les machines
      assert(/Ne dois JAMAIS réclamer/i.test(lastPrompt), 'consigne « ne pas réclamer d ID » présente');
      assert(/Tour CNC 1/.test(lastPrompt), 'noms des machines transmis au copilote');

      // 2) Un opérateur ne peut pas confirmer (403) ; un snapshot falsifié → 409 ; un mauvais snapshot → 400
      const u = (await req('/api/login', 'POST', { username: 'karim', password: '1234' })).data.token;
      const payload = { requestKey: 'req-test-0001', snapshot: n.snapshot, nom: n.nom, client: n.client, quantite: n.quantitePrevue, urgence: n.urgence, matiere: 'Polyamide', delai: '', operations: n.operations.map(o => ({ libelle: o.libelle, machine: o.machineNom })) };
      assert.equal((await req('/api/direction/confirm-new-of', 'POST', payload, u)).status, 403, 'opérateur refusé');
      assert.equal((await req('/api/direction/confirm-new-of', 'POST', { ...payload, quantite: 999 }, d)).status, 409, 'aperçu modifié refusé');
      assert.equal((await req('/api/direction/confirm-new-of', 'POST', { ...payload, snapshot: 'abc' }, d)).status, 400, 'snapshot invalide');
      assert.equal(Number((await sql.query('SELECT COUNT(*) AS c FROM pieces')).rows[0].c), before, 'toujours rien créé');

      // 3) Confirmation humaine → l'OF est créé avec ses 3 étapes et les bonnes machines
      await sql.query("DELETE FROM sequences WHERE \"key\" LIKE 'OF-%'");
      const [conf,concurrent] = await Promise.all([req('/api/direction/confirm-new-of','POST',payload,d),req('/api/direction/confirm-new-of','POST',payload,d)]);
      assert.equal(conf.status, 200, JSON.stringify(conf.data));
      assert.equal(concurrent.status, 200, JSON.stringify(concurrent.data));
      assert.equal(conf.data.id,concurrent.data.id,'double-clic simultané : un seul OF');
      assert(conf.data.id && /^OF-/.test(conf.data.id), 'identifiant OF attribué');
      const piece = (await sql.query('SELECT * FROM pieces WHERE id=$1', [conf.data.id])).rows[0];
      assert(piece && piece.nom === 'Bague polyamide Ø40' && Number(piece.quantiteprevue) === 5 && piece.urgence === 'Urgent');
      assert.equal(piece.operateurid, null, 'aucun opérateur inventé');
      assert.equal(piece.delai, null, 'aucune date inventée');
      assert.equal(Number(piece.chutedispo), 0, 'stock non supposé disponible');
      assert.equal(Number(piece.achatfait), 0, 'achat non supposé validé');
      assert(n.warnings.some(w=>/Aucun opérateur/.test(w)));
      const ops = (await sql.query('SELECT libelle, machineid, statut FROM operations WHERE pieceid=$1 ORDER BY ordre', [conf.data.id])).rows;
      assert.equal(ops.length, 3, 'trois opérations créées');
      assert.equal(ops[0].libelle, 'Tournage');
      assert(ops.every(o => o.statut === 'En attente'));
      const mNames = Object.fromEntries((await sql.query('SELECT id, nom FROM machines')).rows.map(m => [m.id, m.nom]));
      assert.equal(mNames[ops[0].machineid], 'Tour CNC 1');
      assert(/fraiseuse/i.test(mNames[ops[1].machineid]));
      assert.equal(mNames[ops[2].machineid], 'Poste Contrôle Qualité');
      // 3 bis) le même clic renvoyé deux fois (double-clic, réseau) ne crée PAS un deuxième OF : même clé → même OF
      const replay = await req('/api/direction/confirm-new-of', 'POST', payload, d);
      assert.equal(replay.status, 200, 'rejeu accepté mais sans nouvelle création');
      assert.equal(replay.data.id, conf.data.id, 'même clé → même OF');
      assert.equal(replay.data.already, true, 'rejeu signalé');
      assert.equal(Number((await sql.query('SELECT COUNT(*) AS c FROM pieces')).rows[0].c), before + 1, 'un seul OF créé au total');
      // sans clé de demande → refus (400)
      assert.equal((await req('/api/direction/confirm-new-of', 'POST', { ...payload, requestKey: undefined }, d)).status, 400, 'clé manquante refusée');

      // 4) Sans nom → message simple, aucune création
      mockAnswer = { answer: 'Il me faut au moins le nom de la pièce.', action: 'create_of', nom: '', quantite: 2 };
      const r2 = await req('/api/planning/copilot', 'POST', { question: 'je veux une pièce' }, d);
      assert.equal(r2.status, 200);
      assert(!r2.data.newOf, 'pas d aperçu sans nom');

      // 5) Question générale sans OF existant : le prompt rappelle les machines, pas « aucune donnée »
      await sql.query('DELETE FROM operations'); await sql.query('DELETE FROM pieces');
      mockAnswer = { answer: 'Vos machines : Tour CNC 1, Tour Conventionnel, Fraiseuse CNC 2, Poste Contrôle Qualité.', action: 'none' };
      const r3 = await req('/api/planning/copilot', 'POST', { question: 'quelles sont mes machines ?' }, d);
      assert.equal(r3.status, 200);
      assert(/Tour CNC 1/.test(lastPrompt) && /Fraiseuse CNC 2/.test(lastPrompt), 'machines toujours transmises même sans OF');

      console.log('✅ Copilote : nouvel OF préparé sans jargon (machines par nom/type), aperçu, confirmation humaine, rien sans accord.');
    } finally { fake.close(); }
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
