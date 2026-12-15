#!/usr/bin/env node
// Inspect a COPY of a SQLite database before migration. This tool never writes to
// the database or prints row contents, passwords, API keys or configuration.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

function quoteIdentifier(name) { return `"${String(name).replace(/"/g, '""')}"`; }
function inspectCopy(input) {
  if (!input || typeof input !== 'string') throw new Error('Indiquez le chemin d’une copie de la base SQLite.');
  const filename = path.resolve(input);
  if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) throw new Error('La copie SQLite est introuvable.');
  const db = new Database(filename, {readonly:true, fileMustExist:true});
  try {
    db.exec('BEGIN');
    const integrity = db.pragma('integrity_check', {simple:true});
    const catalog = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const tables = catalog.filter(o => o.type === 'table').map(t => {
      const name = quoteIdentifier(t.name);
      const columns = db.pragma(`table_xinfo(${name})`).map(c => ({name:c.name,type:c.type || '',notNull:!!c.notnull,primaryKeyPosition:c.pk,hidden:c.hidden}));
      const foreignKeys = db.pragma(`foreign_key_list(${name})`).map(f => ({table:f.table,from:f.from,to:f.to,onUpdate:f.on_update,onDelete:f.on_delete}));
      const indexes = db.pragma(`index_list(${name})`).map(i => ({name:i.name,unique:!!i.unique,origin:i.origin,partial:!!i.partial}));
      const rowCount = db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n;
      const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(t.sql || '');
      return {name:t.name,rowCount,columns,foreignKeys,indexes,withoutRowid};
    });
    let foreignKeyViolations = 0;
    for (const ignored of db.prepare('PRAGMA foreign_key_check').iterate()) foreignKeyViolations++;
    db.exec('COMMIT');
    return {
      format:'atelier-postgres-readiness', version:1, integrityOk:integrity === 'ok', foreignKeyViolations,
      totals:{tables:tables.length,rows:tables.reduce((n,t)=>n+t.rowCount,0),views:catalog.filter(o=>o.type==='view').length,triggers:catalog.filter(o=>o.type==='trigger').length},
      tables,
      notes:[
        'Inspection en lecture seule : aucune donnée métier ni aucun secret n’est inclus dans ce rapport.',
        'Les types, clés, index, ordre des lignes et requêtes SQLite nécessitent une adaptation et des tests PostgreSQL.',
        'Le contrôle des fichiers joints, des secrets de déploiement et une restauration réelle sont séparés.',
        'Ne pas utiliser ce rapport comme une sauvegarde ni comme une preuve que la migration fonctionne.'
      ]
    };
  } finally { db.close(); }
}
if (require.main === module) {
  try {const result=inspectCopy(process.argv[2]);process.stdout.write(JSON.stringify(result,null,2)+'\n');if(!result.integrityOk||result.foreignKeyViolations)process.exitCode=2;}
  catch(error){console.error(`Inspection impossible : ${error.message}`);process.exitCode=1;}
}
module.exports={inspectCopy,quoteIdentifier};
