const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const JSZip=require('jszip');
const Database=require('better-sqlite3');
const {BACKUP_DIR,UPLOADS_DIR,getDB}=require('../db/database');
const MAX_TOTAL=64*1024*1024, MAX_FILES=10000;
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');

// Read only regular files, never follow symlinks. Abort rather than silently omit.
function listFiles(root,relative='',files=[]) {
 const base=path.join(root,relative);
 if(!fs.existsSync(base))return files;
 for(const entry of fs.readdirSync(base,{withFileTypes:true})) {
  const rel=path.posix.join(relative.replace(/\\/g,'/'),entry.name);
  const absolute=path.join(root,rel);
  if(entry.isSymbolicLink())throw new Error('Sauvegarde interrompue : un lien symbolique est présent dans les fichiers atelier.');
  if(entry.isDirectory())listFiles(root,rel,files);
  else if(entry.isFile()){files.push({rel,absolute});if(files.length>MAX_FILES)throw new Error('Trop de fichiers pour cette sauvegarde.');}
  else throw new Error('Sauvegarde interrompue : fichier atelier non ordinaire.');
 }
 return files;
}
async function createFullBackup() {
 fs.mkdirSync(BACKUP_DIR,{recursive:true});
 const dbPath=path.join(BACKUP_DIR,`.full-export-${crypto.randomUUID()}.db`);
 try {
  await getDB().backup(dbPath);
  const db=fs.readFileSync(dbPath), files=listFiles(UPLOADS_DIR), zip=new JSZip();
  let total=db.length;
  if(total>MAX_TOTAL)throw new Error('Sauvegarde trop volumineuse pour cet export (limite de 64 Mio non compressés).');
  zip.file('atelier.db',db);
  const entries=[{path:'atelier.db',size:db.length,sha256:hash(db)}];
  for(const file of files) {
    const before=fs.statSync(file.absolute);total+=before.size;
    if(total>MAX_TOTAL)throw new Error('Sauvegarde trop volumineuse pour cet export (limite de 64 Mio non compressés).');
    const data=fs.readFileSync(file.absolute),after=fs.statSync(file.absolute);
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw new Error('Un fichier a changé pendant la sauvegarde : réessayez lorsque l’atelier est calme.');
    const name=`uploads/${file.rel}`;zip.file(name,data);entries.push({path:name,size:data.length,sha256:hash(data)});
  }
  const afterFiles=listFiles(UPLOADS_DIR).map(f=>f.rel).sort();
  if(JSON.stringify(afterFiles)!==JSON.stringify(files.map(f=>f.rel).sort()))throw new Error('La liste des fichiers a changé pendant la sauvegarde : réessayez lorsque l’atelier est calme.');
  const checkDb=new Database(dbPath,{readonly:true,fileMustExist:true});let references;
  try {const integrity=checkDb.pragma('integrity_check');if(!Array.isArray(integrity)||integrity.length!==1||integrity[0].integrity_check!=='ok')throw new Error('La copie de la base est corrompue : sauvegarde refusée.');references=checkDb.prepare(`SELECT url AS value FROM be_files UNION SELECT photoDebut FROM pieces UNION SELECT photoFin FROM pieces UNION SELECT photoDebut FROM operations UNION SELECT photoFin FROM operations`).all().map(r=>r.value).filter(v=>typeof v==='string'&&v.startsWith('/uploads/'));} finally {checkDb.close()}
  const names=new Set(entries.map(e=>'/'+e.path));const missing=[...new Set(references.filter(url=>!names.has(url)))].sort();
  const manifest={format:'atelier-backup',version:1,createdAt:new Date().toISOString(),files:entries,missingReferencedUploads:missing,warning:'Non chiffrée et non atomique. Contrôle des références BE et photos uniquement ; vérifier les fichiers avant restauration.'};
  zip.file('manifest.json',JSON.stringify(manifest,null,2));
  return {buffer:await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}}),manifest};
 } finally {try{fs.unlinkSync(dbPath)}catch{}}
}
module.exports={createFullBackup};
