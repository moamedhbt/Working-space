// Nouveautés « étapes multiples » et « sous-traitance » :
// 1) la scie à ruban (Découpage) est dans le parc, même sur une base déjà en service ;
// 2) les rebuts d'une étape sont répercutés sur l'étape suivante (quantité attendue + temps recalculé) ;
// 3) une sous-traitance dont la date de retour est dépassée est signalée EN RETARD ;
// 4) le coût de sous-traitance (DZD) est saisi et conservé sur l'étape.
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, proc, sql;
  try {
    testDb = await createTestDb('atelier_rebuts_st');
    const port = 3571, base = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: (() => { const e = { ...process.env, ...envFor(testDb.url), PORT: String(port) }; delete e.SEED_DEMO_DATA; return e; })(),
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
    const login = async u => (await req('/api/login', 'POST', { username: u, password: '1234' })).data.token;
    const d = await login('directeur'), chef = await login('chef'), karim = await login('karim');

    // ---------- 1) LA SCIE EST DANS LE PARC ----------
    const machines = (await sql.query('SELECT id, nom, type, actif FROM machines ORDER BY id')).rows;
    const scie = machines.find(m => /découpage|decoupage/i.test(m.type || ''));
    assert(scie, 'une machine de découpage doit exister dans le parc');
    assert(/scie/i.test(scie.nom), 'la scie est nommée explicitement');
    assert.equal(Number(scie.actif), 1);
    console.log('  ✓ scie présente :', scie.nom, '(' + scie.type + ')');

    // ---------- OF 2 étapes : Tournage (m1) puis Fraisage (m2) ----------
    const created = await req('/api/pieces', 'POST', {
      nom: 'Bride à rebuts', client: 'Client Essai', quantitePrevue: 10, chuteDispo: true,
      machineId: 'm1', operateurId: 'u4', tempsReglageMin: 10, tempsUnitaireMin: 5, delai: '2027-01-30'
    }, d);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.id;
    const step2 = await req(`/api/pieces/${id}/operations`, 'POST', {
      libelle: 'Fraisage', machineId: 'm2', operateurId: 'u4', tempsReglageMin: 20, tempsUnitaireMin: 4
    }, d);
    assert.equal(step2.status, 201, JSON.stringify(step2.data));
    // l'OF a une étape « Découpage » possible avec la scie
    const step0 = await req(`/api/pieces/${id}/operations`, 'POST', { libelle: 'Découpage barre', machineId: scie.id, operateurId: 'u4', tempsPrevuMin: 10, ordre: 5 }, d);
    assert.equal(step0.status, 201);

    // validations pour pouvoir démarrer
    for (const a of ['validate-direction', 'be-validate', 'chef-validate']) { const rr = await req(`/api/pieces/${id}/${a}`, 'POST', {}, d); if (rr.status !== 200) console.error('ÉCHEC ' + a, rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200, a); }
    const draft = await req('/api/planning/drafts', 'POST', { preservePublished: false }, d);
    if (draft.status !== 201) console.error('ÉCHEC draft', draft.status, JSON.stringify(draft.data).slice(0, 300));
    assert.equal(draft.status, 201);
    const pub = await req(`/api/planning/drafts/${draft.data.id}/publish`, 'POST', {}, d);
    if (pub.status !== 200) console.error('ÉCHEC publish', pub.status, JSON.stringify(pub.data).slice(0, 300));
    assert.equal(pub.status, 200);

    // ---------- 2) REBUTS RÉPERCUTÉS SUR L'ÉTAPE SUIVANTE ----------
    const ops = (await sql.query('SELECT id, ordre, libelle, tempsPrevuMin, tempsReglageMin, tempsUnitaireMin FROM operations WHERE pieceId=$1 ORDER BY ordre', [id])).rows;
    assert.equal(ops.length, 3, '3 étapes : découpage, tournage, fraisage');
    const [dec, turn, mill] = ops;
    // Découpage : 10/10 bonnes → rien de perdu
    { const rr = await req(`/api/operations/${dec.id}/start`, 'POST', {}, chef); if (rr.status !== 200) console.error('ÉCHEC start dec', rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200); }
    { const rr = await req(`/api/operations/${dec.id}/finish`, 'POST', { quantiteBonne: 10, quantiteRebut: 0 }, chef); if (rr.status !== 200) console.error('ÉCHEC finish dec', rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200); }
    let s2 = (await sql.query('SELECT quantiteAttendue FROM operations WHERE id=$1', [turn.id])).rows[0];
    assert.equal(Number(s2.quantiteattendu ?? s2.quantiteAttendue ?? 0), 0, 'aucun rebut → quantité normale');

    // Tournage : 10 prévues, 7 bonnes + 3 rebuts → le fraisage n'attend plus que 7 pièces
    const millBefore = (await sql.query('SELECT tempsPrevuMin FROM operations WHERE id=$1', [mill.id])).rows[0];
    assert.equal(Number(millBefore.tempsprevumin ?? millBefore.tempsPrevuMin), 20 + 4 * 10, 'temps fraisage avant rebut = 60 min');
    assert.equal((await req(`/api/operations/${turn.id}/start`, 'POST', {}, chef)).status, 200);
    const finTurn = await req(`/api/operations/${turn.id}/finish`, 'POST', { quantiteBonne: 7, quantiteRebut: 3, motifRebut: 'Cotes hors tolérance' }, chef);
    assert.equal(finTurn.status, 200, JSON.stringify(finTurn.data));
    assert.equal(finTurn.data.nextOperationQuantiteAttendue, 7, 'retour : la suite attend 7 pièces');
    assert.equal(finTurn.data.nextOperationLibelle, 'Fraisage');
    assert.equal(finTurn.data.shortfall, 3);
    const millAfter = (await sql.query('SELECT quantiteattendue AS "q", tempsprevumin AS "t" FROM operations WHERE id=$1', [mill.id])).rows[0];
    assert.equal(Number(millAfter.q), 7, 'quantité attendue enregistrée = 7');
    assert.equal(Number(millAfter.t), 20 + 4 * 7, 'temps prévu recalculé = 48 min');
    // l'état renvoyé aux écrans porte l'information
    const st = await req('/api/state', 'GET', null, d);
    const pState = st.data.pieces.find(p => p.id === id);
    const millState = pState.operations.find(o => o.id === mill.id);
    assert.equal(millState.quantiteAttendue, 7);
    assert.equal(millState.tempsPrevuMin, 48);
    // trace dans le journal de l'OF
    const ev = await sql.query("SELECT title, details FROM piece_events WHERE pieceId=$1 AND eventtype='rebut_report'", [id]);
    assert.equal(ev.rows.length, 1, 'événement « rebut répercuté » journalisé');
    console.log('  ✓ rebuts répercutés : fraisage attend 7 au lieu de 10, temps 60 → 48 min');

    // ---------- 4) COÛT DE SOUS-TRAITANCE ----------
    // On termine d'abord l'étape « Fraisage » (interne, le planning est encore publié).
    { const rr = await req(`/api/operations/${mill.id}/start`, 'POST', {}, chef); if (rr.status !== 200) console.error('ÉCHEC start mill', rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200); }
    { const rr = await req(`/api/operations/${mill.id}/finish`, 'POST', { quantiteBonne: 7, quantiteRebut: 0 }, chef); if (rr.status !== 200) console.error('ÉCHEC finish mill', rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200); }
    const st1 = await req(`/api/pieces/${id}/operations`, 'POST', {
      libelle: 'Traitement thermique', estSousTraitance: true, sousTraitant: 'ThermiDZ',
      dateEnvoi: '2026-01-05', dateRetourPrevue: '2026-12-10', coutSousTraitance: 15000
    }, d);
    assert.equal(st1.status, 201, JSON.stringify(st1.data));
    const stOp = (await sql.query("SELECT id, coutsoustraitance AS c FROM operations WHERE pieceId=$1 AND estsoustraitance=1", [id])).rows[0];
    assert.equal(Number(stOp.c), 15000, 'coût enregistré à la création');
    // modifier le coût (ne doit pas retirer la validation du chef)
    assert.equal((await req(`/api/operations/${stOp.id}`, 'PUT', { coutSousTraitance: 18000 }, d)).status, 200);
    assert.equal(Number((await sql.query('SELECT coutsoustraitance AS c FROM operations WHERE id=$1', [stOp.id])).rows[0].c), 18000, 'coût modifié');
    // retour de la pièce avec un coût final (la validation du chef suffit pour une sous-traitance)
    { const rr = await req(`/api/pieces/${id}/chef-validate`, 'POST', {}, d); if (rr.status !== 200) console.error('ÉCHEC chef-validate', rr.status, JSON.stringify(rr.data)); assert.equal(rr.status, 200); }
    const finSt = await req(`/api/operations/${stOp.id}/finish`, 'POST', { quantiteBonne: 7, coutSousTraitance: 17500 }, chef);
    if (finSt.status !== 200) console.error('ÉCHEC finish ST', finSt.status, JSON.stringify(finSt.data));
    assert.equal(finSt.status, 200, JSON.stringify(finSt.data));
    assert.equal(Number((await sql.query('SELECT coutsoustraitance AS c FROM operations WHERE id=$1', [stOp.id])).rows[0].c), 17500, 'coût final enregistré au retour');

    // ---------- 3) ALERTE RETARD DE SOUS-TRAITANCE ----------
    // Une 2e sous-traitance, pas encore revenue, avec un retour prévu dépassé → EN RETARD.
    const stLate = await req(`/api/pieces/${id}/operations`, 'POST', {
      libelle: 'Rectification', estSousTraitance: true, sousTraitant: 'RectiDZ',
      dateEnvoi: '2026-01-05', dateRetourPrevue: '2026-12-10', coutSousTraitance: 5000
    }, d);
    assert.equal(stLate.status, 201, JSON.stringify(stLate.data));
    // Une 3e avec un retour prévu dans le futur → PAS en retard.
    const stOK = await req(`/api/pieces/${id}/operations`, 'POST', {
      libelle: 'Zingage', estSousTraitance: true, sousTraitant: 'ZincPlus',
      dateEnvoi: '2026-12-01', dateRetourPrevue: '2099-01-01', coutSousTraitance: 0
    }, d);
    assert.equal(stOK.status, 201);
    const st2 = await req('/api/state', 'GET', null, d);
    const opsState = st2.data.pieces.find(p => p.id === id).operations;
    const lateOp = opsState.find(o => o.libelle === 'Rectification');
    const okOp = opsState.find(o => o.libelle === 'Zingage');
    const doneOp = opsState.find(o => o.id === stOp.id);
    assert.equal(lateOp.sousTraitanceEnRetard, true, 'sous-traitance signalée en retard');
    assert(lateOp.sousTraitanceRetardJours >= 1, 'nombre de jours de retard calculé');
    assert.equal(okOp.sousTraitanceEnRetard, false, 'retour dans le futur → pas en retard');
    assert.equal(doneOp.sousTraitanceEnRetard, false, 'sous-traitance terminée → plus en retard');
    assert.equal(doneOp.coutSousTraitance, 17500, 'coût conservé visible côté écrans');
    console.log('  ✓ sous-traitance en retard :', lateOp.sousTraitanceRetardJours, 'jour(s), coût ST terminée =', doneOp.coutSousTraitance, 'DZD');

    // Le copilote IA reçoit l'information (machines dont la scie + étapes sous-traitées avec retard)
    console.log('✅ Scie au parc, rebuts répercutés sur l’étape suivante, coût de sous-traitance et alerte de retard : tout est en place.');
  } finally {
    if (proc) { const stopped = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await stopped; }
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
