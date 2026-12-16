// Helper de test PostgreSQL : chaque script de test crée une base temporaire isolée.
// Prérequis : variable PG_ADMIN_URL pointant vers un PostgreSQL local (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)
// Usage : const {createTestDb, dropTestDb, pgEnv} = require('./test-db-pg');
const {Client} = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function adminUrl(){
  const base = process.env.PG_ADMIN_URL;
  if (!base) throw new Error('PG_ADMIN_URL requis pour les tests PostgreSQL (ex. postgresql://postgres:postgres@127.0.0.1:5432/postgres)');
  return base;
}

function envFor(databaseUrl){
  return { DATABASE_URL: databaseUrl, DATABASE_ALLOW_LOCAL: '1', APP_SECRET: 'local-test-secret-not-for-production' };
}

async function createTestDb(prefix = 'atelier_test'){
  const url = new URL(adminUrl());
  const name = `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try { await client.query(`CREATE DATABASE "${name}"`); } finally { await client.end(); }
  const testUrl = new URL(url.toString());
  testUrl.pathname = '/' + name;
  return { name, url: testUrl.toString() };
}

async function dropTestDb(name){
  if (!name) return;
  const url = new URL(adminUrl());
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [name]);
    await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  } finally { await client.end(); }
}

module.exports = { createTestDb, dropTestDb, envFor };
