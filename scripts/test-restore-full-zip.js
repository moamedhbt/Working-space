// Restauration complète depuis l'archive ZIP « Base + fichiers » :
// données + fichiers → ZIP → base et dossier vidés (comme une appli neuve) → restauration → tout revient.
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
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-restore-full-'));
  try {
    testDb = await createTestDb('atelier_restorefull');
    const port = 3537, base = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), SEED_DEMO_DATA: '1', DATA_DIR: data, APP_SECRET: 'test-only-secret-full-restore', PORT: String(port) },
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
    const dir = await login('directeur');
    const H = { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/json' };

    // 1. Crée une pièce + une opération, et un fichier envoyé (photo/plan)
    const created = await fetch(base + '/api/pieces', { method: 'POST', headers: H, body: JSON.stringify({ nom: 'Pièce à sauvegarder', chuteDispo: true, machineId: 'm1', operateurId: 'u4' }) });
    assert.equal(created.status, 201);
    const pid = (await created.json()).id;
    await sql.query('INSERT INTO of_suivi_declare (pieceid,quantiteusinee,quantitefinie,quantitelivree,updatedatms,updatedbyid) VALUES ($1,2,1,NULL,$2,$3)',[pid,Date.now(),'u1']);
    await sql.query('UPDATE of_suivi_declare SET reprisejson=$1 WHERE pieceid=$2',[JSON.stringify({tempsPasseMin:null,tempsRestantMin:90,matiereStatut:'inconnu',beStatut:'pret'}),pid]);
    await sql.query('INSERT INTO ai_new_of_requests (requestkey,userid,pieceid,createdat) VALUES ($1,$2,$3,$4)',['restore-check-1234','u1',pid,Date.now()]);
    await sql.query("INSERT INTO direction_insight_decisions (owner,alert_id,fingerprint,disposition,until_ms,updated_ms) VALUES ('u1','test-alert','test-revision','ignored',0,$1)",[Date.now()]);
    await sql.query("INSERT INTO direction_insight_journal (id,owner,alert_id,fingerprint,title,event,created_ms) VALUES ('test-journal','u1','test-alert','test-revision','Alerte test','ignore',$1)",[Date.now()]);
    const up = await fetch(base + '/api/upload', { method: 'POST', headers: H, body: JSON.stringify({ pieceId: pid, filename: 'plan_test.txt', base64: Buffer.from('contenu du plan').toString('base64') }) });
    assert.equal(up.status, 200);
    const fileUrl = (await up.json()).url;
    // L'URL du fichier doit répondre pour le directeur
    assert.equal((await fetch(base + fileUrl, { headers: { Authorization: `Bearer ${dir}` } })).status, 200);

    const estimateMeta=JSON.stringify({mode:'fixed',baseCompleted:0,baseElapsed:0});
    const materialMeta=JSON.stringify({name:'inox',confirmedAvailable:false});
    await sql.query('UPDATE operations SET remainingestimatejson=$1,materialrequirementjson=$2 WHERE pieceid=$3',[estimateMeta,materialMeta,pid]);

    // 2. Télécharge l'archive ZIP complète
    const zipRes = await fetch(base + '/api/admin/download-full-backup', { headers: { Authorization: `Bearer ${dir}` } });
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert(zipBuf.length > 100);

    // 3. Simule une application neuve : plus aucune pièce, plus aucun fichier
    await sql.query("DELETE FROM operations WHERE pieceid = $1", [pid]);
    await sql.query("DELETE FROM pieces WHERE id = $1", [pid]);
    fs.rmSync(path.join(data, 'uploads'), { recursive: true, force: true });
    fs.mkdirSync(path.join(data, 'uploads'), { recursive: true });
    assert.equal((await sql.query('SELECT COUNT(*)::int AS n FROM pieces WHERE id = $1', [pid])).rows[0].n, 0);
    assert.equal((await fetch(base + fileUrl, { headers: { Authorization: `Bearer ${dir}` } })).status, 404);

    // 4. Restaure l'archive ZIP (corps binaire)
    const restored = await fetch(base + '/api/admin/restore-full', { method: 'POST', headers: { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/zip' }, body: zipBuf });
    assert.equal(restored.status, 200, await restored.clone().text());
    const result = await restored.json();
    assert.equal(result.ok, true);
    assert(result.files >= 2, 'au moins database.json + un fichier');
    assert.deepStrictEqual(result.missingReferencedUploads, []);

    // 5. Tout est revenu : la pièce existe, le fichier est là et son contenu est intact
    const st = await (await fetch(base + '/api/state', { headers: { Authorization: `Bearer ${dir}` } })).json();
    assert.ok(st.pieces.some(p => p.id === pid), 'la pièce restaurée est présente');
    const suivi = (await sql.query('SELECT * FROM of_suivi_declare WHERE pieceid=$1',[pid])).rows[0];
    assert(suivi && Number(suivi.quantiteusinee)===2 && Number(suivi.quantitefinie)===1 && suivi.quantitelivree===null, 'suivi restauré avec quantités inconnues');
    assert.equal(JSON.parse(suivi.reprisejson).tempsRestantMin,90,'informations reprise restaurées');
    const restoredMeta=(await sql.query('SELECT remainingestimatejson,materialrequirementjson FROM operations WHERE pieceid=$1',[pid])).rows[0];assert.equal(restoredMeta.remainingestimatejson,estimateMeta,'estimation restante conservée dans la sauvegarde');assert.equal(restoredMeta.materialrequirementjson,materialMeta,'condition matière conservée après restauration');
    const dedupe = (await sql.query('SELECT * FROM ai_new_of_requests WHERE requestkey=$1',['restore-check-1234'])).rows[0];assert(dedupe && dedupe.pieceid===pid, 'clé anti-doublon restaurée');
    assert.equal((await fetch(base + fileUrl, { headers: { Authorization: `Bearer ${dir}` } })).status, 200);
    assert.equal((await sql.query("SELECT count(*)::int AS n FROM direction_insight_decisions WHERE alert_id='test-alert'")).rows[0].n,1);
    assert.equal((await sql.query("SELECT count(*)::int AS n FROM direction_insight_journal WHERE id='test-journal'")).rows[0].n,1);

    // 6. Un compte non-directeur ne peut pas restaurer
    const chef = await login('chef');
    assert.equal((await fetch(base + '/api/admin/restore-full', { method: 'POST', headers: { Authorization: `Bearer ${chef}`, 'Content-Type': 'application/zip' }, body: zipBuf })).status, 403);
    // Archive invalide : refusée sans rien casser
    const bad = await fetch(base + '/api/admin/restore-full', { method: 'POST', headers: { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/zip' }, body: Buffer.from('pas un zip') });
    assert.equal(bad.status, 400);
    assert.ok((await (await fetch(base + '/api/state', { headers: { Authorization: `Bearer ${dir}` } })).json()).pieces.some(p => p.id === pid), 'la base reste intacte après une archive invalide');

    console.log('✅ Restauration ZIP complète : base + fichiers reviennent integralement, archive invalide refusée sans dégât.');
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
