// Vérifie que le vrai chemin d'appel IA (trackedFetch) alimente bien le compteur du BON fournisseur.
// On simule la réponse du fournisseur (global.fetch) : aucun appel réseau réel n'est fait.
// Prérequis : PG_ADMIN_URL
const assert = require('assert');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');

(async () => {
  let testDb, db;
  try {
    testDb = await createTestDb('atelier_trackusage');
    Object.assign(process.env, envFor(testDb.url));
    db = require('../src/db/database');
    await db.initDB();
    const usage = require('../src/services/aiUsage');

    // Réponses IA simulées : usage dans le format OpenAI (prompt_tokens/completion_tokens)
    const realFetch = global.fetch;
    global.fetch = async (url) => ({
      ok: true, status: 200,
      clone() { return { json: async () => ({ usage: { prompt_tokens: 111, completion_tokens: 44, total_tokens: 155 } }) }; },
      json: async () => ({ ok: true })
    });
    try {
      const pA = await db.upsertAiProfile({ label: 'Fournisseur A', provider: 'openrouter', apiKey: 'sk-or-v1-factice', model: 'x/y', setActive: true });
      const pB = await db.upsertAiProfile({ label: 'Fournisseur B', provider: 'nvidia', apiKey: 'nvapi-factice', model: 'nvidia/z', setActive: false });

      // 2 appels pour le fournisseur A
      await usage.inUser({ id: 'u1' }, async () => {
        const m = { providerId: pA.id, label: 'Fournisseur A', provider: 'openrouter' };
        await usage.trackedFetch('https://exemple.invalid/a', {}, 'openrouter', m);
        await usage.trackedFetch('https://exemple.invalid/a', {}, 'openrouter', m);
      });
      // 1 appel pour le fournisseur B
      await usage.inUser({ id: 'u1' }, async () => {
        await usage.trackedFetch('https://exemple.invalid/b', {}, 'nvidia', { providerId: pB.id, label: 'Fournisseur B', provider: 'nvidia' });
      });

      const day = usage.day();
      const a = await db.queryAll('SELECT * FROM ai_provider_usage WHERE providerid=? AND day=?', [pA.id, day]);
      const b = await db.queryAll('SELECT * FROM ai_provider_usage WHERE providerid=? AND day=?', [pB.id, day]);
      assert.equal(a.length, 1, 'une ligne pour A');
      assert.equal(Number(a[0].totalTokens ?? a[0].totaltokens), 310, 'A = 2 × 155 tokens');
      assert.equal(Number(a[0].calls), 2);
      assert.equal(a[0].label, 'Fournisseur A');
      assert.equal(Number(b[0].totalTokens ?? b[0].totaltokens), 155, 'B = 1 × 155 tokens');
      assert.equal(Number(b[0].calls), 1);

      // Compteur global utilisateur inchangé (465 = 310 + 155)
      const g = await db.queryAll('SELECT * FROM ai_daily_usage WHERE userid=? AND day=?', ['u1', day]);
      assert.equal(Number(g[0].totalTokens ?? g[0].totaltokens), 465, 'total utilisateur = somme des fournisseurs');

      // Réponse SANS champ usage → appel « inconnu » compté, mais pas les tokens
      global.fetch = async () => ({ ok: true, status: 200, clone() { return { json: async () => ({}) }; }, json: async () => ({}) });
      await usage.inUser({ id: 'u1' }, () => usage.trackedFetch('https://exemple.invalid/a', {}, 'openrouter', { providerId: pA.id, label: 'Fournisseur A', provider: 'openrouter' }));
      const a2 = await db.queryAll('SELECT * FROM ai_provider_usage WHERE providerid=? AND day=?', [pA.id, day]);
      assert.equal(Number(a2[0].unknownCalls ?? a2[0].unknowncalls), 1, 'appel inconnu signalé sur le bon fournisseur');
      assert.equal(Number(a2[0].totalTokens ?? a2[0].totaltokens), 310, 'les tokens inconnus ne sont pas inventés');

      console.log('✅ trackedFetch : chaque appel IA alimente le compteur du fournisseur réellement utilisé (et le total utilisateur reste juste).');
    } finally { global.fetch = realFetch; }
  } finally {
    try { if (db) await db.closePool(); } catch {}
    try { await dropTestDb(testDb && testDb.name); } catch {}
  }
})().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
