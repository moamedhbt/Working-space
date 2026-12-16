// Couche PostgreSQL unique de l'application (plus de SQLite).
// - Pool pg unique, TLS obligatoire hors localhost (comme src/db/postgres.js).
// - Les requêtes gardent la syntaxe `?` de l'app et sont traduites en `$n`.
// - Les colonnes PostgreSQL sont en minuscules non quotées ; les résultats sont
//   remappés vers les noms camelCase attendus par le code (machineId, createdAtMs…).
'use strict';
const { Pool } = require('pg');

// ---------- Identifiants : camelCase JS  <->  minuscules PostgreSQL ----------
const RESERVED = new Set(['user', 'role', 'key']); // seuls mots réservés présents dans le schéma

function pgColumn(camelName) {
  const lower = String(camelName).toLowerCase();
  return RESERVED.has(lower) ? `"${lower}"` : lower;
}

// Transforme un nom de colonne renvoyé par pg en nom attendu par le code JS.
// On applique une table de correspondance construite au démarrage depuis le schéma.
let COLUMN_MAP = null; // lower -> camel

// Chargé depuis src/db/columns.json (colonnes camelCase du schéma + alias SQL).
try { COLUMN_MAP = new Map(Object.entries(require('./columns.json'))); } catch { COLUMN_MAP = new Map(); }

function buildColumnMap(columnsByTable) {
  const map = new Map();
  for (const cols of Object.values(columnsByTable)) {
    for (const c of cols) {
      const lower = c.toLowerCase();
      if (c !== lower) map.set(lower, c);
    }
  }
  COLUMN_MAP = map;
}

function remapRow(row) {
  if (!row || !COLUMN_MAP || COLUMN_MAP.size === 0) return row;
  let out = null;
  for (const k of Object.keys(row)) {
    const mapped = COLUMN_MAP.get(k);
    if (mapped && mapped !== k) {
      if (!out) out = { ...row };
      out[mapped] = row[k];
      delete out[k];
    }
  }
  return out || row;
}

// ---------- Traduction `?` -> `$n` (respecte chaînes, dollar-quotes, commentaires) ----------
function convertPlaceholders(sql) {
  let out = '';
  let i = 0;
  let count = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch; i++;
      while (i < n) {
        const c = sql[i++];
        out += c;
        if (c === quote) {
          if (sql[i] === quote) { out += sql[i++]; continue; }
          break;
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      if (end < 0) { out += sql.slice(i); i = n; } else { out += sql.slice(i, end + 1); i = end + 1; }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) { out += sql.slice(i); i = n; } else { out += sql.slice(i, end + 2); i = end + 2; }
      continue;
    }
    if (ch === '$') {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) { out += sql.slice(i); i = n; } else { out += sql.slice(i, end + tag[0].length); i = end + tag[0].length; }
        continue;
      }
    }
    if (ch === '?') { count++; out += '$' + count; i++; continue; }
    out += ch; i++;
  }
  return out;
}

// ---------- Traduction SQL SQLite -> PostgreSQL ----------
// Réécrit les rares constructions SQLite utilisées par l'app.
function translateSql(sql) {
  let s = sql;
  // rowid -> createdat/id fallback (les tables de l'app n'ont pas de rowid PG)
  // (géré au cas par cas dans database.js — ici on laisse tel quel pour détecter les oublis)
  // INSERT OR REPLACE -> INSERT ... ON CONFLICT (pk) DO UPDATE
  //   géré explicitement par les appels ; on convertit les formes simples ici :
  s = s.replace(/INSERT\s+OR\s+IGNORE\s+INTO\s+([a-zA-Z_]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/gi,
    (m, table, cols, vals) => `INSERT INTO ${table} (${cols}) VALUES (${vals}) ON CONFLICT DO NOTHING`);
  return s;
}

// ---------- Pool ----------
let pool = null;
let poolInfo = null;
let closed = false;

function isLocalHost(hostname) {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

function parseConnectionString(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    throw new Error('DATABASE_URL manquant : cette application fonctionne uniquement avec PostgreSQL.');
  }
  let url;
  try { url = new URL(raw); } catch { throw new Error('DATABASE_URL invalide.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname || url.pathname === '/') {
    throw new Error('DATABASE_URL invalide (attendu postgresql://utilisateur:motdepasse@hôte/base).');
  }
  // TLS : obligatoire partout sauf PostgreSQL local de développement (DATABASE_ALLOW_LOCAL=1)
  const local = isLocalHost(url.hostname);
  const allowLocalPlain = local && (process.env.DATABASE_ALLOW_LOCAL === '1' || process.env.NODE_ENV === 'test');
  let ssl;
  if (allowLocalPlain) ssl = false;
  else {
    // Ne jamais laisser la chaîne désactiver la vérification du certificat.
    if (url.searchParams.get('sslmode') === 'disable' || url.searchParams.get('sslmode') === 'no-verify') {
      throw new Error('sslmode=disable interdit : la connexion PostgreSQL doit être chiffrée.');
    }
    url.searchParams.delete('sslmode');
    ssl = { rejectUnauthorized: true };
  }
  return { connectionString: url.toString(), ssl, local, allowLocalPlain };
}

async function initPool() {
  if (pool) return pool;
  const cfg = parseConnectionString(process.env.DATABASE_URL);
  pool = new Pool({
    connectionString: cfg.connectionString,
    ssl: cfg.ssl,
    max: Math.min(20, Math.max(1, Number(process.env.PG_POOL_MAX) || 10)),
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    // Garde-fous : sans eux, une requête bloquée (verrou, base en veille) attendrait indéfiniment.
    statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 20000,
    query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS) || 25000,
    lock_timeout: Number(process.env.PG_LOCK_TIMEOUT_MS) || 10000,
    idle_in_transaction_session_timeout: 60000,
    application_name: 'atelier'
  });
  pool.on('error', () => console.warn('PostgreSQL : connexion inactive interrompue.'));
  poolInfo = cfg;
  // BIGINT (int8) -> number JS (les valeurs de l'app tiennent dans 2^53)
  const { types } = require('pg');
  types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));
  return pool;
}

function getPool() {
  if (!pool) throw new Error('PostgreSQL non initialisé : appelez initDB() d\'abord.');
  return pool;
}

async function rawQuery(sql, params = []) {
  if (closed) throw new Error('Connexion PostgreSQL fermée.');
  const text = convertPlaceholders(translateSql(sql));
  const client = currentClient();
  if (client) return client.query(text, params);
  return getPool().query(text, params);
}

async function queryAll(sql, params = []) {
  const res = await rawQuery(sql, params);
  return res.rows.map(remapRow);
}

async function queryOne(sql, params = []) {
  const res = await rawQuery(sql, params);
  return res.rows.length ? remapRow(res.rows[0]) : null;
}

async function runSql(sql, params = []) {
  const res = await rawQuery(sql, params);
  return { changes: res.rowCount || 0, rowCount: res.rowCount || 0 };
}

// Transaction : fn reçoit un client dédié ; tous les helpers (queryAll/queryOne/runSql)
// détectent le client courant via AsyncLocalStorage et l'utilisent.
const { AsyncLocalStorage } = require('async_hooks');
const txContext = new AsyncLocalStorage();

function currentClient() {
  return txContext.getStore()?.client || null;
}

async function txQuery(sql, params = []) {
  const client = currentClient();
  const text = convertPlaceholders(translateSql(sql));
  if (client) return client.query(text, params);
  return getPool().query(text, params);
}

async function transaction(fn) {
  const p = getPool();
  const client = await p.connect();
  let discard = false;
  const queue = [];
  try {
    await client.query('BEGIN');
    const result = await txContext.run({ client, queue }, () => fn());
    await client.query('COMMIT');
    for (const task of queue) {
      try { await task(); } catch (err) { console.warn('Post-commit :', err?.message || err); }
    }
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw err;
  } finally {
    client.release(discard);
  }
}

// Exécute fn après COMMIT si une transaction est en cours, sinon tout de suite.
function afterCommit(fn) {
  const store = txContext.getStore();
  if (store && store.queue) { store.queue.push(fn); return; }
  setImmediate(() => { try { Promise.resolve(fn()).catch(() => {}); } catch {} });
}

async function closePool() {
  if (pool && !closed) {
    closed = true;
    await pool.end().catch(() => {});
    pool = null;
  }
}

module.exports = {
  initPool,
  afterCommit,
  getPool,
  closePool,
  rawQuery,
  txQuery,
  queryAll,
  queryOne,
  runSql,
  transaction,
  convertPlaceholders,
  translateSql,
  remapRow,
  buildColumnMap,
  pgColumn,
  RESERVED
};
