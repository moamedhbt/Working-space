#!/usr/bin/env node
// Supprime les OF de démonstration (OF-2026-0101/0102/0103 et leurs opérations) d'une base PostgreSQL existante.
// Utile après mise à jour : par défaut, l'application ne crée plus ces données d'exemple.
// Usage : DATABASE_URL="..." node scripts/remove-demo-data.js [--dry-run]
const { initDB, queryAll, runSql, closePool } = require('../src/db/database');

const DEMO_PIECE_IDS = ['OF-2026-0101', 'OF-2026-0102', 'OF-2026-0103'];
const DEMO_OP_IDS = ['op_101_10', 'op_101_20', 'op_102_10', 'op_102_20', 'op_103_10'];

(async () => {
  const dryRun = process.argv.includes('--dry-run');
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL manquant.');
    process.exit(1);
  }
  try {
    await initDB();
    const pieces = await queryAll('SELECT id, nom FROM pieces WHERE id = ANY(?)', [DEMO_PIECE_IDS]);
    if (!pieces.length) {
      console.log('Aucun OF de démonstration trouvé : rien à supprimer.');
      return;
    }
    console.log(`OF de démonstration trouvés : ${pieces.map(p => `${p.id} (${p.nom})`).join(', ')}`);
    if (dryRun) {
      console.log('Mode --dry-run : aucune suppression effectuée.');
      return;
    }
    // Les opérations, arrêts, événements, fichiers BE et estimations liés aux OF sont supprimés en cascade.
    await runSql('DELETE FROM pannes WHERE pieceid = ANY(?) OR operationid = ANY(?)', [DEMO_PIECE_IDS, DEMO_OP_IDS]);
    await runSql('DELETE FROM pieces WHERE id = ANY(?)', [DEMO_PIECE_IDS]);
    await runSql('DELETE FROM operations WHERE id = ANY(?)', [DEMO_OP_IDS]);
    // Remet la séquence annuelle à zéro : le prochain numéro repartira du maximum réellement présent.
    const seqKey = `OF-${new Date().getFullYear()}`;
    const remaining = await queryAll('SELECT id FROM pieces WHERE id ILIKE ?', [`${seqKey}-%`]);
    const maxNum = remaining.reduce((m, r) => { const n = parseInt(String(r.id).split('-').pop(), 10); return Number.isFinite(n) && n > m ? n : m; }, 0);
    await runSql('UPDATE sequences SET lastvalue = ? WHERE "key" = ?', [maxNum, seqKey]);
    console.log(`✅ ${pieces.length} OF de démonstration supprimés (données liées en cascade).`);
  } catch (err) {
    console.error('Échec de la suppression :', err.message);
    process.exitCode = 1;
  } finally {
    try { await closePool(); } catch {}
  }
})();
