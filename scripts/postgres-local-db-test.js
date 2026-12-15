// Local-test-only async PostgreSQL access. Production app is intentionally not connected.
const {Pool}=require('pg');
const {convertPlaceholders}=require('./postgres-placeholders');
function createLocalTestDatabase(connectionString){
 let address;try{address=new URL(connectionString)}catch{throw Error('Adresse de test invalide.')}
 if(!['postgres:','postgresql:'].includes(address.protocol)||!['127.0.0.1','localhost','::1','[::1]'].includes(address.hostname)||!/^\/atelier_migration_test(?:_[a-z0-9_]+)?$/.test(address.pathname))throw Error('Base PostgreSQL locale de test obligatoire.');
 const pool=new Pool({connectionString,max:5});
 const execute=(connection,sql,params=[])=>connection.query(convertPlaceholders(sql,params));
 return {
  query:(sql,params)=>execute(pool,sql,params),
  async transaction(fn){
   if(typeof fn!=='function')throw new TypeError('Fonction transaction requise.');
   const client=await pool.connect();let discard=false;
   try{await client.query('BEGIN');const result=await fn({query:(sql,params)=>execute(client,sql,params)});await client.query('COMMIT');return result;}
   catch(error){try{await client.query('ROLLBACK')}catch{discard=true}throw error;}
   finally{client.release(discard);}
  },
  close:()=>pool.end()
 };
}
module.exports={createLocalTestDatabase};
