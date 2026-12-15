const fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert'),Database=require('better-sqlite3');
const {inspectCopy}=require('./postgres-migration-audit');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-migration-audit-'));
try {
 const filename=path.join(dir,'copy.db'), db=new Database(filename);
 db.pragma('foreign_keys = ON');db.exec('CREATE TABLE parents(id TEXT PRIMARY KEY, secret TEXT); CREATE TABLE enfants(id INTEGER PRIMARY KEY, parentId TEXT REFERENCES parents(id)); CREATE INDEX idx_enfants ON enfants(parentId);');
 db.prepare('INSERT INTO parents VALUES(?,?)').run('parent','DONNEE_PRIVEE_EXEMPLE');db.prepare('INSERT INTO enfants VALUES(?,?)').run(1,'parent');db.close();
 const result=inspectCopy(filename);assert(result.integrityOk);assert.equal(result.foreignKeyViolations,0);assert.equal(result.totals.tables,2);assert.equal(result.totals.rows,2);assert.equal(result.tables.find(t=>t.name==='enfants').foreignKeys[0].table,'parents');assert(!JSON.stringify(result).includes('DONNEE_PRIVEE_EXEMPLE'));
 const broken=new Database(filename);broken.pragma('foreign_keys=OFF');broken.prepare('INSERT INTO enfants VALUES(?,?)').run(2,'absent');broken.close();assert.equal(inspectCopy(filename).foreignKeyViolations,1);
 assert.throws(()=>inspectCopy(path.join(dir,'absent.db')),/introuvable/);assert(!fs.existsSync(path.join(dir,'absent.db')));
 console.log('✅ Préparation PostgreSQL : copie SQLite contrôlée, intégrité et références testées, aucune donnée privée imprimée.');
} finally {fs.rmSync(dir,{recursive:true,force:true})}
