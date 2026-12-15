const assert=require('assert');const {createLocalTestDatabase}=require('./postgres-local-db-test');
const connectionString=process.env.PG_LOCAL_TEST_URL;if(!connectionString)throw Error('Base locale de test requise.');
(async()=>{
 assert.throws(()=>createLocalTestDatabase('postgresql://x:y@distant.example/atelier_migration_test'),/locale/);
 assert.throws(()=>createLocalTestDatabase('postgresql://x:y@localhost/production'),/locale/);
 const db=createLocalTestDatabase(connectionString),table=`atelier_test_tx_${Date.now()}`;assert(/^atelier_test_tx_\d+$/.test(table));
 try{
  await db.query(`CREATE TABLE "${table}" (id BIGINT PRIMARY KEY, valeur BIGINT NOT NULL)`);
  await db.query(`INSERT INTO "${table}" (id,valeur) VALUES (?,?)`,[1,0]);
  const result=await db.transaction(async tx=>{await tx.query(`UPDATE "${table}" SET valeur=valeur+? WHERE id=?`,[2,1]);return 'ok'});assert.equal(result,'ok');
  await assert.rejects(()=>db.transaction(async tx=>{await tx.query(`UPDATE "${table}" SET valeur=valeur+? WHERE id=?`,[9,1]);throw Error('erreur simulée')}),/erreur simulée/);
  assert.equal((await db.query(`SELECT valeur FROM "${table}" WHERE id=?`,[1])).rows[0].valeur,'2');
  await Promise.all(Array.from({length:20},()=>db.transaction(tx=>tx.query(`UPDATE "${table}" SET valeur=valeur+? WHERE id=?`,[1,1]))));
  assert.equal((await db.query(`SELECT valeur FROM "${table}" WHERE id=?`,[1])).rows[0].valeur,'22');
  assert.throws(()=>db.query(`SELECT ?`,[]),/paramètres/);
  console.log('✅ PostgreSQL local : paramètres, transaction annulée et 20 écritures simultanées contrôlées.');
 }finally{await db.query(`DROP TABLE IF EXISTS "${table}"`);await db.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
