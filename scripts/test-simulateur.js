const assert = require('assert');
const { spawn } = require('child_process');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');
const port = 3498, base = `http://127.0.0.1:${port}`;
async function request(path, method = 'GET', body, token) {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, data: await r.json() };
}
(async () => {
  const db = await createTestDb('atelier_simulateur');
  const server = spawn(process.execPath, ['src/server.js'], { cwd: __dirname + '/..', env: { ...process.env, ...envFor(db.url), PORT: String(port) }, stdio: 'ignore' });
  const sql = new Client({ connectionString: db.url });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/tv')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
    await sql.connect();
    const token = (await request('/api/login', 'POST', { username: 'directeur', password: '1234' })).data.token;
    assert(token);
    await sql.query('DELETE FROM pieces');
    const sim = { machineId:'m1', quantite:20, tempsReglageMin:20, tempsParPieceMin:10, delai:'2035-01-01', matiereDispo:true };
    const run = async b => (await request('/api/planning/simulate', 'POST', b, token)).data;
    assert.equal((await run({ ...sim, tempsParPieceMin:0 })).ok, false);
    assert.equal((await run({ ...sim, machineId:'' })).ok, false);
    assert.equal((await run({ ...sim, matiereDispo:false, delaiFournisseurJours:0 })).ok, false);
    let result = await run(sim); assert.equal(result.ok, true); assert.equal(result.newLoadMin, 220); assert.equal(result.deadlineOk, true);
    const short = await run({ ...sim, delai:'2000-01-01' }); assert.equal(short.deadlineOk, false);
    const create = await request('/api/pieces', 'POST', { nom:'Test simulation', client:'Client test', urgence:'Normal', machineId:'m1', quantitePrevue:100, tempsReglageMin:60, tempsUnitaireMin:30, matiereDispo:false, delaiFournisseurSimulation:5 }, token);
    assert.equal(create.status, 201);
    const piece = (await sql.query('SELECT client, urgence, achatfait, chutedispo FROM pieces WHERE id=$1', [create.data.id])).rows[0];
    assert.equal(piece.client, 'Client test'); assert.equal(piece.urgence, 'Normal'); assert.equal(piece.achatfait, 0); assert.equal(piece.chutedispo, 0);
    const event = await sql.query("SELECT details FROM piece_events WHERE pieceid=$1 AND eventtype='simulation'", [create.data.id]); assert.match(event.rows[0].details, /5 jour/);
    result = await run(sim); assert(Number(result.currentLoadHours) >= 51);
    await sql.query('UPDATE pieces SET archived=1 WHERE id=$1', [create.data.id]);
    assert.equal((await run(sim)).currentLoadHours, '0.0');
    await sql.query('UPDATE pieces SET archived=0 WHERE id=$1', [create.data.id]);
    await sql.query('UPDATE machines SET enpanne=1 WHERE id=$1', ['m1']);
    result = await run({ ...sim, delai:'2000-01-01' });
    assert(result.warnings.some(w => w.includes('panne'))); assert(result.warnings.some(w => w.includes('délai')));
    console.log('Simulateur : validations, délai, charge, archives, panne et création OF OK');
  } finally { server.kill('SIGTERM'); await sql.end().catch(() => {}); await dropTestDb(db.name); }
})().catch(e => { console.error(e); process.exitCode = 1; });
