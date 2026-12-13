// Offline only: verifies an archive and extracts it into a NEW isolated folder.
// This deliberately does not replace or modify a running application's data.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),JSZip=require('jszip'),Database=require('better-sqlite3');
const MAX=64*1024*1024,MAX_FILES=10000;
async function inspect(archive,destination){
 if(!archive||!destination)throw Error('Usage : node scripts/inspect-backup.js archive.zip nouveau-dossier-isolé');
 const archivePath=path.resolve(archive),dest=path.resolve(destination);
 if(fs.existsSync(dest))throw Error('Le dossier de destination existe déjà : choisissez un nouveau dossier isolé.');
 const bytes=fs.readFileSync(archivePath);if(bytes.length>MAX+10*1024*1024)throw Error('Archive trop volumineuse.');
 const zip=await JSZip.loadAsync(bytes);const manifestFile=zip.file('manifest.json');if(!manifestFile)throw Error('Manifeste manquant.');
 if((manifestFile._data?.uncompressedSize||0)>2*1024*1024)throw Error('Manifeste trop volumineux.');
 const manifest=JSON.parse(await manifestFile.async('string'));
 if(manifest.format!=='atelier-backup'||manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>MAX_FILES+1)throw Error('Format de sauvegarde incompatible.');
 const names=new Set(),content=[];let total=0;
 for(const item of manifest.files){
  if(typeof item.path!=='string'||!(/^(atelier\.db|uploads\/.+)$/.test(item.path))||item.path.includes('\\')||item.path.split('/').some(x=>!x||x==='.'||x==='..')||names.has(item.path))throw Error('Chemin de sauvegarde invalide ou dupliqué.');
  if(!Number.isSafeInteger(item.size)||item.size<0||typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/.test(item.sha256))throw Error('Entrée de manifeste invalide.');
  const entry=zip.file(item.path);if(!entry||entry.dir||(entry.unsafeOriginalName&&entry.unsafeOriginalName!==item.path))throw Error(`Fichier manquant ou chemin modifié : ${item.path}`);
  total+=item.size;if(total>MAX||entry._data?.uncompressedSize!==item.size)throw Error('Tailles invalides ou archive trop volumineuse.');
  const buf=await entry.async('nodebuffer');if(buf.length!==item.size||crypto.createHash('sha256').update(buf).digest('hex')!==item.sha256)throw Error(`Empreinte incorrecte : ${item.path}`);
  names.add(item.path);content.push({name:item.path,buf});
 }
 if(!names.has('atelier.db'))throw Error('Base de données absente.');
 const unknown=Object.values(zip.files).filter(x=>!x.dir&&x.name!=='manifest.json'&&!names.has(x.name));if(unknown.length)throw Error('Archive contenant des fichiers non déclarés.');
 fs.mkdirSync(dest,{recursive:false});
 try{
  for(const file of content){const output=path.resolve(dest,file.name);if(!output.startsWith(dest+path.sep))throw Error('Chemin interdit.');fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,file.buf,{flag:'wx',mode:0o600});}
  const db=new Database(path.join(dest,'atelier.db'),{readonly:true,fileMustExist:true});try{const row=db.prepare('PRAGMA integrity_check').get();if(!row||row.integrity_check!=='ok')throw Error('Base SQLite endommagée.');const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','pieces')").all();if(tables.length!==2)throw Error('Base SQLite incompatible.');}finally{db.close()}
 }catch(e){fs.rmSync(dest,{recursive:true,force:true});throw e}
 return {createdAt:manifest.createdAt,files:content.length,missingReferencedUploads:manifest.missingReferencedUploads||[],destination:dest};
}
if(require.main===module)inspect(process.argv[2],process.argv[3]).then(r=>{console.log(JSON.stringify(r,null,2));if(r.missingReferencedUploads.length)console.warn('ATTENTION : des fichiers référencés manquent déjà dans la sauvegarde.');console.log('Extraction isolée uniquement : la production n’a pas été restaurée.');}).catch(e=>{console.error('Échec :',e.message);process.exitCode=1});
module.exports={inspect};
