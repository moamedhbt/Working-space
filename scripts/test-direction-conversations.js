// Historique des conversations Direction : privé au directeur, sauvegardé via l'assistant IA,
// texte seul (pas de rejeu d'anciennes validations). PostgreSQL temporaire isolé.
// Prérequis : PG_ADMIN_URL
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');
const { Client } = require('pg');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, sql, proc, fake;
  try {
    testDb = await createTestDb('atelier_dirconv');
    // Faux fournisseur IA compatible OpenAI
    let lastRequest;
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        lastRequest=JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: 'Réponse de test.', action: 'none' }) }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise(r => fake.listen(0, '127.0.0.1', r));
    const port = 3533, base = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ...envFor(testDb.url), PORT: String(port) },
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
    const dir = await login('directeur'), chef = await login('chef');
    const get = (url, token) => fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });

    // 1. Route réservée au directeur
    assert.equal((await get('/api/direction/conversations', chef)).status, 403);
    // 2. Liste initialement vide
    let r = await get('/api/direction/conversations', dir);
    assert.equal(r.status, 200);
    assert.deepStrictEqual((await r.json()).chats, []);

    // 3. Identifiant de conversation invalide rejeté avant tout appel IA
    r = await fetch(base + '/api/direction/assistant', {
      method: 'POST', headers: { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Bonjour', conversationId: '../evil' })
    });
    assert.equal(r.status, 400);

    // 4. Configurer le fournisseur IA factice puis poser une question avec conversationId
    r = await fetch(base + '/api/admin/ai-settings', {
      method: 'PUT', headers: { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'custom', baseUrl: `http://127.0.0.1:${fake.address().port}`, model: 'mock' })
    });
    assert.equal(r.status, 200);
    const convId = 'conv_test_' + Date.now();
    r = await fetch(base + '/api/direction/assistant', {
      method: 'POST', headers: { Authorization: `Bearer ${dir}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Quel est l’état de l’atelier ?', conversationId: convId })
    });
    assert.equal(r.status, 200);
    const answer = await r.json();
    assert.equal(answer.conversationSaved, true);
    assert.equal(answer.sourceDetails.machines, 5);
    assert.equal(typeof answer.sourceDetails.ofsActifs, 'number');
    assert(Array.isArray(answer.sourceDetails.limitations));

    // 5. La conversation est relue avec les 2 messages (question + réponse) et le texte seul
    const chats = (await (await get('/api/direction/conversations', dir)).json()).chats;
    assert.equal(chats.length, 1);
    assert.equal(chats[0].id, convId);
    assert.deepStrictEqual(chats[0].messages.map(m => m.role), ['user', 'assistant']);
    assert.equal(chats[0].messages[0].text, 'Quel est l’état de l’atelier ?');
    assert.equal(chats[0].messages[1].text, 'Réponse de test.');
    // Aucune colonne d'action historique stockée (pas de rejeu de validation)
    const cols = (await sql.query("SELECT column_name FROM information_schema.columns WHERE table_name='direction_conversation_messages'")).rows.map(x => x.column_name);
    assert.ok(!cols.some(c => /action|proposal|approval/.test(c)), 'aucune donnée d’action historique ne doit être stockée');

    // Gestion personnelle : renommer, refuser les autres rôles, puis supprimer avec messages.
    const update=(path,method,body,token)=>fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    // Un autre directeur ne peut ni lire ni modifier cette discussion.
    r=await fetch(base+'/api/users',{method:'POST',headers:{Authorization:`Bearer ${dir}`,'Content-Type':'application/json'},body:JSON.stringify({nom:'Deuxième Directeur',username:'dir2',password:'1234',role:'directeur'})});assert.equal(r.status,201);
    const dir2=await login('dir2');assert.deepStrictEqual((await (await get('/api/direction/conversations',dir2)).json()).chats,[]);
    assert.equal((await update(`/api/direction/conversations/${convId}`,'PATCH',{title:'autre'},dir2)).status,404);
    assert.equal((await update(`/api/direction/conversations/${convId}`,'DELETE',null,dir2)).status,404);
    r=await update(`/api/direction/conversations/${convId}`,'PATCH',{title:'Planning semaine'},chef);assert.equal(r.status,403);
    r=await update(`/api/direction/conversations/${convId}`,'PATCH',{title:'Planning semaine'},dir);assert.equal(r.status,200);
    const renamed=(await (await get('/api/direction/conversations',dir)).json()).chats;assert.equal(renamed[0].title,'Planning semaine');
    r=await fetch(base+'/api/direction/assistant',{method:'POST',headers:{Authorization:`Bearer ${dir}`,'Content-Type':'application/json'},body:JSON.stringify({question:'Et celui-là ?',conversationId:convId,history:[{role:'user',text:'Parle-moi du tour CNC'}, {role:'assistant',text:'Le tour CNC est disponible.'}]})});assert.equal(r.status,200);
    assert.deepStrictEqual(lastRequest.messages.map(m=>m.role),['system','user','assistant','user']);
    assert.equal(lastRequest.messages[1].content,'Parle-moi du tour CNC');
    assert.equal(lastRequest.messages[2].content,'Le tour CNC est disponible.');
    assert(lastRequest.messages[3].content.includes('Et celui-là ?'));
    assert(!lastRequest.messages[0].content.includes('Parle-moi du tour CNC'));

    assert.equal((await update(`/api/direction/conversations/${convId}`,'PATCH',{title:' '},dir)).status,400);
    assert.equal((await update(`/api/direction/conversations/${convId}`,'DELETE',null,chef)).status,403);
    assert.equal((await update(`/api/direction/conversations/${convId}`,'DELETE',null,dir)).status,200);
    assert.equal((await (await get('/api/direction/conversations',dir)).json()).chats.length,0);
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM direction_conversation_messages WHERE conversationid=$1',[convId])).rows[0].n,0);
    console.log('✅ Conversations Direction : réservées au directeur, sauvegarde texte seul et relecture.');
  } finally {
    if (proc) { const done = new Promise(r => proc.once('exit', r)); proc.kill('SIGTERM'); await done; }
    if (fake) await new Promise(r => fake.close(r));
    try { if (sql) await sql.end(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
