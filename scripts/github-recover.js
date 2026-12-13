// Fail-closed boot recovery. Does not overwrite any existing database or uploads.
const fs=require('fs'),path=require('path'),os=require('os'),{spawnSync}=require('child_process');
const {config,privateRepository}=require('./github-backup');
const {extract}=require('./offsite-backup');
function git(args,cwd,env){const r=spawnSync('git',args,{cwd,env:{...process.env,...env,GIT_TERMINAL_PROMPT:'0'},encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error('GitHub inaccessible ou dépôt invalide : récupération refusée.');return r.stdout.trim()}
function checkDestination(db,uploads){
 if(fs.existsSync(`${db}.github-restore-in-progress`))throw Error('Une restauration précédente est incomplète : intervention nécessaire.');
 if([db,`${db}-wal`,`${db}-shm`].some(p=>fs.existsSync(p)))throw Error('Une base locale existe déjà : aucun écrasement automatique.');
 if(fs.existsSync(uploads)){const s=fs.lstatSync(uploads);if(!s.isDirectory()||s.isSymbolicLink()||fs.readdirSync(uploads).length)throw Error('Des fichiers locaux existent déjà : aucun écrasement automatique.');}
}
async function recoverFile(archive,dbPath,uploadsPath,env=process.env){
 const db=path.resolve(dbPath),uploads=path.resolve(uploadsPath);if(db===uploads||db.startsWith(uploads+path.sep)||uploads.startsWith(db+path.sep))throw Error('Chemins de récupération invalides.');checkDestination(db,uploads);
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-recover-'));const marker=`${db}.github-restore-in-progress`;let started=false;
 try{
  const verified=await extract(archive,path.join(tmp,'checked'),env);if(verified.missingReferencedUploads.length)throw Error('Sauvegarde incomplète : fichiers référencés absents.');
  fs.mkdirSync(path.dirname(db),{recursive:true});fs.mkdirSync(path.dirname(uploads),{recursive:true});checkDestination(db,uploads);
  fs.writeFileSync(marker,'Restauration interrompue ou en cours. Ne pas effacer sans vérification manuelle.\n',{flag:'wx',mode:0o600});started=true;
  const uploadStage=path.join(path.dirname(uploads),`.atelier-uploads-${require('crypto').randomUUID()}`);
  fs.mkdirSync(uploadStage,{mode:0o700});const from=path.join(tmp,'checked','uploads');if(fs.existsSync(from))fs.cpSync(from,uploadStage,{recursive:true,errorOnExist:true,force:false});
  // Refuse unexpected concurrent data, never replace it.
  if(fs.existsSync(uploads)){const s=fs.lstatSync(uploads);if(!s.isDirectory()||s.isSymbolicLink()||fs.readdirSync(uploads).length)throw Error('Dossier de fichiers modifié pendant la restauration.');fs.rmdirSync(uploads)}
  fs.renameSync(uploadStage,uploads);fs.copyFileSync(path.join(tmp,'checked','atelier.db'),db,fs.constants.COPYFILE_EXCL);fs.chmodSync(db,0o600);
  fs.unlinkSync(marker);return{createdAt:verified.createdAt,files:verified.files};
 }catch(e){if(started)throw Error(`${e.message} Restauration interrompue : démarrage bloqué et vérification manuelle requise.`);throw e}finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
async function recoverGithub(db,uploads,env=process.env,{privateCheck=privateRepository}={}){
 checkDestination(db,uploads);const c=config(env);await privateCheck(c);
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-github-fetch-'));try{
  const ask=path.join(tmp,'askpass.js');fs.writeFileSync(ask,"#!/usr/bin/env node\nconsole.log(process.argv[2].toLowerCase().includes('username')?'x-access-token':process.env.BACKUP_GITHUB_TOKEN);\n",{mode:0o700});
  const auth={GIT_ASKPASS:ask,BACKUP_GITHUB_TOKEN:c.token};const checkout=path.join(tmp,'repo');git(['clone','--branch','main','--single-branch',`https://github.com/${c.repo}.git`,checkout],tmp,auth);
  const commits=git(['log','--format=%H','--','snapshots'],checkout,auth).split('\n').filter(Boolean);let name='';
  for(const commit of commits){const list=git(['diff-tree','--root','--no-commit-id','--name-only','-r','--diff-filter=A',commit,'--','snapshots/'],checkout,auth).split('\n').filter(n=>/^snapshots\/atelier-[A-Za-z0-9-]+\.atbackup$/.test(n));if(list.length>1)throw Error('Historique de sauvegarde ambigu : intervention nécessaire.');if(list.length===1){name=list[0];break}}
  if(!name)throw Error('Aucune sauvegarde GitHub trouvée : démarrage bloqué.');const file=path.join(checkout,name);if(!fs.existsSync(file)||!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('Dernière sauvegarde absente ou invalide.');
  return await recoverFile(file,db,uploads,env);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
module.exports={recoverFile,recoverGithub,checkDestination};
