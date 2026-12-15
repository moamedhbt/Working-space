const assert=require('assert'),{createPostgres}=require('../src/db/postgres');
(async()=>{
 for(const value of ['', 'https://example.test/db','postgres://host/db?sslmode=disable','postgres://host/db?sslkey=/etc/passwd'])assert.throws(()=>createPostgres({connectionString:value}),/invalide|TLS|chiffrée/i);
 assert.throws(()=>createPostgres({connectionString:'postgres://example.test/db',allowLocalUnencrypted:true}),/locaux/);
 const connectionString=process.env.PG_LOCAL_TEST_URL;if(!connectionString)throw Error('Connexion locale de test requise.');const parsed=new URL(connectionString);assert(['localhost','127.0.0.1'].includes(parsed.hostname));assert.equal(parsed.pathname,'/atelier_migration_test');
 const db=createPostgres({connectionString,allowLocalUnencrypted:true}),table=`atelier_test_runtime_${Date.now()}`;let savedTx;
 try{
  await db.query(`CREATE TABLE "${table}" (id BIGINT PRIMARY KEY, valeur BIGINT NOT NULL)`);
  await db.query(`INSERT INTO "${table}" VALUES ($1,$2)`,[1,0]);
  const result=await db.transaction(async tx=>{savedTx=tx;await tx.query(`UPDATE "${table}" SET valeur=valeur+$1 WHERE id=$2`,[2,1]);return 'ok'});assert.equal(result,'ok');
  assert.throws(()=>savedTx.query('SELECT 1'),/terminée/);
  await assert.rejects(()=>db.transaction(async tx=>{await tx.query(`UPDATE "${table}" SET valeur=valeur+$1 WHERE id=$2`,[100,1]);throw Error('annulation fictive')}),/annulation fictive/);
  await Promise.all(Array.from({length:30},()=>db.transaction(tx=>tx.query(`UPDATE "${table}" SET valeur=valeur+1 WHERE id=$1`,[1]))));
  const read=await db.query(`SELECT valeur FROM "${table}" WHERE id=$1`,[1]);assert.equal(read.rows[0].valeur,'32');
  await assert.rejects(()=>db.query('SELECT $1',[1,2]));
  console.log('✅ PostgreSQL : TLS imposé hors local, transaction annulée et 30 écritures simultanées vérifiées.');
 }finally{await db.query(`DROP TABLE IF EXISTS "${table}"`);await db.close()}
 await assert.rejects(()=>db.query('SELECT 1'),/fermée/);
})().catch(e=>{console.error(e.message);process.exitCode=1});
