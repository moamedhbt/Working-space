// Best-effort asynchronous snapshots. Not a transaction journal and not boot restore.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const {createFullBackup}=require('./fullBackup');
function makeManager({enabled, snapshot, publish, delay=3000, retry=60000, intervalMs=600000}){
 let revision=0,completed=0,running=false,timer=null,lastSuccess=null,lastError=null;
 function state(){return {enabled,running,pending:revision>completed,lastSuccess,lastError,intervalMs,restoreConfigured:process.env.BACKUP_GITHUB_RESTORE==='1',requirements:{privateRepository:!!process.env.BACKUP_GITHUB_REPO,token:!!process.env.BACKUP_GITHUB_TOKEN,independentKey:!!process.env.BACKUP_KEY_HEX},scope:'État de cette instance uniquement ; sauvegarde asynchrone et capture non atomique.'}}
 function schedule(ms){if(!enabled||running||timer)return;timer=setTimeout(()=>{timer=null;flush()},ms);timer.unref?.()}
 function changed(){if(!enabled)return;revision++;schedule(delay)}
 async function flush(){if(!enabled||running||revision<=completed)return;running=true;const target=revision;try{const archive=await snapshot();if(archive.manifest.missingReferencedUploads.length)throw Error('Des fichiers référencés sont absents.');await publish(archive.buffer);completed=target;lastSuccess=new Date().toISOString();lastError=null}catch(e){lastError=String(e.message||'Échec de la sauvegarde.').slice(0,300)}finally{running=false;if(revision>completed)schedule(lastError?retry:delay)}}
 // Only runs while this Node process is alive; no scheduling while Render sleeps.
 // Coalesce with an already pending/running attempt to avoid a queue of snapshots.
 let periodic=null;
 function startPeriodic(){if(enabled&&!periodic){periodic=setInterval(()=>{if(!running&&revision===completed)changed()},intervalMs);periodic.unref?.()}}
 function setEnabled(value){enabled=!!value;if(enabled){startPeriodic();changed()}else{if(timer){clearTimeout(timer);timer=null}if(periodic){clearInterval(periodic);periodic=null}}}
 startPeriodic();
 function close(){if(timer)clearTimeout(timer);if(periodic)clearInterval(periodic);timer=null;periodic=null}
 return {changed,state,flush,close,setEnabled};
}
function publish(buffer){return new Promise((resolve,reject)=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-auto-')),archive=path.join(dir,'archive.zip');try{fs.writeFileSync(archive,buffer,{mode:0o600})}catch(e){fs.rmSync(dir,{recursive:true,force:true});return reject(e)}let done=false,diagnostic='';const cleanup=(error)=>{if(done)return;done=true;fs.rmSync(dir,{recursive:true,force:true});error?reject(error):resolve()};const child=spawn(process.execPath,[path.join(__dirname,'../../scripts/github-backup.js'),archive],{env:process.env,stdio:['ignore','ignore','pipe']});child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk.toString()).slice(0,4000)});const timer=setTimeout(()=>{child.kill('SIGKILL')},180000);child.on('error',()=>{clearTimeout(timer);cleanup(new Error('Impossible de démarrer la sauvegarde GitHub.'))});child.on('close',code=>{clearTimeout(timer);if(code===0)return cleanup();const allowed=[[/Impossible de vérifier le dépôt GitHub \(HTTP (401|403|404)\)/,'Dépôt GitHub inaccessible : vérifier le nom du dépôt et les droits du jeton.'],[/Dépôt public, archivé ou incorrect/,'Dépôt GitHub public, archivé ou incorrect : envoi refusé.'],[/BACKUP_GITHUB_REPO attendu/,'Nom du dépôt de sauvegarde invalide sur Render.'],[/BACKUP_GITHUB_TOKEN manquant/,'Jeton de sauvegarde manquant sur Render.'],[/BACKUP_KEY_HEX doit contenir/,'Clé de sauvegarde invalide sur Render : 64 caractères hexadécimaux requis.'],[/Dépôt non dédié/,'Le dépôt GitHub configuré n’est pas réservé aux sauvegardes.'],[/Archive trop volumineuse/,'Archive trop volumineuse pour cette sauvegarde.'],[/Fichiers référencés manquants/,'Des fichiers référencés manquent dans la sauvegarde.'],[/Échec Git/,'Opération Git refusée : vérifier les droits du jeton et la branche main.']];const found=allowed.find(([pattern])=>pattern.test(diagnostic));cleanup(new Error(found?found[1]:'Envoi GitHub impossible : vérifier le dépôt privé, les accès et la connexion.'))})})}
const enabled=process.env.BACKUP_GITHUB_AUTO==='1';
const manager=makeManager({enabled,snapshot:createFullBackup,publish});
module.exports={manager,makeManager};
