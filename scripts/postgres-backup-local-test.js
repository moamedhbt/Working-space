// Experimental PostgreSQL backup/restore: local fictitious database and schemas
// ONLY. This is not wired to the application and does not back up uploads.
const {spawn}=require('child_process');
const MAX=64*1024*1024;
function localEnv(connectionString,schema){
 let u;try{u=new URL(connectionString)}catch{throw Error('Connexion locale de test invalide.')}
 if(!['postgres:','postgresql:'].includes(u.protocol)||!['localhost','127.0.0.1'].includes(u.hostname)||u.pathname!=='/atelier_migration_test'||u.search||u.hash||!u.username||!/^atelier_test_backup_[a-z0-9_]{1,30}$/.test(schema||''))throw Error('Base et schéma de test locaux obligatoires.');
 const port=u.port||'5432';if(!/^\d+$/.test(port))throw Error('Port invalide.');
 return {...process.env,PGHOST:u.hostname,PGPORT:port,PGDATABASE:'atelier_migration_test',PGUSER:decodeURIComponent(u.username),PGPASSWORD:decodeURIComponent(u.password),PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'5'};
}
function run(executable,args,env,input){return new Promise((resolve,reject)=>{
 const child=spawn(executable,args,{env,stdio:['pipe','pipe','pipe']});let size=0,chunks=[],failed=false;
 child.stdout.on('data',c=>{size+=c.length;if(size>MAX){failed=true;child.kill('SIGKILL')}else chunks.push(c)});child.stderr.resume();child.on('error',()=>reject(Error('Outil PostgreSQL local indisponible.')));child.on('close',code=>{if(failed)return reject(Error('Sauvegarde de test trop volumineuse.'));if(code!==0)return reject(Error('Opération PostgreSQL locale échouée.'));resolve(Buffer.concat(chunks))});child.stdin.on('error',()=>{});child.stdin.end(input);
 });}
async function backupLocal(connectionString,schema){const env=localEnv(connectionString,schema);return run('pg_dump',['--format=custom','--no-owner','--no-privileges','--schema',schema],env);}
async function restoreLocal(connectionString,schema,archive){const env=localEnv(connectionString,schema);if(!Buffer.isBuffer(archive)||archive.length<10||archive.length>MAX)throw Error('Archive de test invalide.');return run('pg_restore',['--exit-on-error','--no-owner','--no-privileges','--schema',schema,'--dbname','atelier_migration_test'],env,archive);}
module.exports={backupLocal,restoreLocal};
