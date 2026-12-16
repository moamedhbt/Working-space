// Helper de lancement serveur pour les tests UI Playwright : crée une base PostgreSQL
// temporaire isolée et renvoie les variables d'environnement à passer au serveur.
// Prérequis : PG_ADMIN_URL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');
module.exports = { createTestDb, dropTestDb, envFor };
