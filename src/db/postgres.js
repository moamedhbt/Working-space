// PostgreSQL primitives for the migration. Existing application routes still use
// SQLite: importing this module does not change the active database.
const {Pool} = require('pg');

function createPostgres({connectionString, allowLocalUnencrypted=false, max=5}={}) {
 let url;
 try { url = new URL(connectionString); } catch { throw new Error('Configuration PostgreSQL invalide.'); }
 if(!['postgres:','postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname || url.pathname==='/') throw new Error('Configuration PostgreSQL invalide.');
 const local=['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
 if(allowLocalUnencrypted&&!local) throw new Error('La connexion non chiffrée est réservée aux tests locaux.');
 if(!Number.isInteger(max)||max<1||max>20) throw new Error('Taille du pool PostgreSQL invalide.');
 // Do not allow connection-string settings to silently turn off certificate checks
 // or read certificate files from arbitrary paths. TLS is configured explicitly.
 for(const key of ['sslmode','ssl','sslcert','sslkey','sslrootcert']){
  if(url.searchParams.has(key)) {
   if(key==='sslmode' && !['require','verify-ca','verify-full'].includes(url.searchParams.get(key))) throw new Error('La connexion PostgreSQL doit vérifier TLS.');
   if(key!=='sslmode') throw new Error('Configuration TLS PostgreSQL non prise en charge.');
   url.searchParams.delete(key);
  }
 }
 const pool=new Pool({connectionString:url.toString(),ssl:local&&allowLocalUnencrypted?false:{rejectUnauthorized:true},max,connectionTimeoutMillis:10000,idleTimeoutMillis:30000});
 // Pool idle-client errors must be handled rather than terminating the process.
 let closed=false;pool.on('error',()=>{console.warn('PostgreSQL : connexion inactive interrompue.');});
 const assertArgs=(sql,values)=>{if(typeof sql!=='string'||!sql.trim()||!Array.isArray(values))throw new TypeError('Requête PostgreSQL invalide.');};
 async function query(sql,values=[]){assertArgs(sql,values);if(closed)throw new Error('Connexion PostgreSQL fermée.');return pool.query(sql,values);}
 async function transaction(work){
  if(typeof work!=='function')throw new TypeError('Transaction PostgreSQL invalide.');
  if(closed)throw new Error('Connexion PostgreSQL fermée.');
  const client=await pool.connect();let discard=false,active=true;
  const tx={query(sql,values=[]){assertArgs(sql,values);if(!active)throw new Error('Transaction PostgreSQL terminée.');return client.query(sql,values);}};
  try {await client.query('BEGIN');const value=await work(tx);active=false;await client.query('COMMIT');return value;}
  catch(error){active=false;try{await client.query('ROLLBACK')}catch{discard=true}throw error;}
  finally{client.release(discard);}
 }
 async function close(){if(!closed){closed=true;await pool.end();}}
 return {query,transaction,close};
}
module.exports={createPostgres};
