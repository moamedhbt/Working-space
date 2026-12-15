// Portable object-file archive. Does not run automatically or access the database.
// Callers must quiesce writes and keep the database snapshot consistent themselves.
const JSZip=require('jszip');
const crypto=require('crypto');
const {validKey}=require('./objectStorage');
const MAX_TOTAL=64*1024*1024, MAX_FILES=10000;
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
async function backupObjects(storage,keys){
 if(!Array.isArray(keys)||keys.length>MAX_FILES)throw Error('Liste de fichiers invalide.');
 const unique=new Set();for(const key of keys){validKey(key);if(unique.has(key))throw Error('Fichier en double.');unique.add(key)}
 const zip=new JSZip(),files=[];let total=0;
 for(const key of keys){const item=await storage.get(key);if(!Buffer.isBuffer(item.bytes))throw Error('Contenu de fichier invalide.');total+=item.bytes.length;if(total>MAX_TOTAL)throw Error('Sauvegarde trop volumineuse.');const file=`objects/${key}`;zip.file(file,item.bytes);files.push({key,size:item.bytes.length,sha256:sha(item.bytes),contentType:item.contentType});}
 zip.file('manifest.json',JSON.stringify({format:'atelier-object-backup',version:1,files}));
 return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
}
// Verify in memory only; never write directly to object storage or overwrite files.
async function inspectObjectBackup(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length>MAX_TOTAL+1024*1024)throw Error('Archive invalide ou trop volumineuse.');
 const zip=await JSZip.loadAsync(buffer,{checkCRC32:false});const all=Object.values(zip.files);if(all.length>MAX_FILES*2+1)throw Error('Trop de fichiers.');
 const manifestFile=zip.file('manifest.json');if(!manifestFile||manifestFile._data?.uncompressedSize>5*1024*1024)throw Error('Manifeste invalide.');
 let manifest;try{manifest=JSON.parse(await manifestFile.async('string'))}catch{throw Error('Manifeste invalide.')}
 if(manifest.format!=='atelier-object-backup'||manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>MAX_FILES)throw Error('Manifeste invalide.');
 const keys=new Set(),expected=new Set(['manifest.json']);let total=0;const objects=[];
 for(const file of manifest.files){
  validKey(file.key);if(keys.has(file.key)||!Number.isSafeInteger(file.size)||file.size<0||typeof file.sha256!=='string'||!/^[a-f0-9]{64}$/.test(file.sha256)||typeof file.contentType!=='string'||!/^[-\w.+]+\/[-\w.+]+$/.test(file.contentType))throw Error('Entrée de sauvegarde invalide.');
  keys.add(file.key);const name=`objects/${file.key}`;expected.add(name);const entry=zip.file(name);if(!entry||entry.unsafeOriginalName!==name||entry._data?.uncompressedSize!==file.size)throw Error('Fichier absent ou taille invalide.');
  total+=file.size;if(total>MAX_TOTAL)throw Error('Sauvegarde trop volumineuse.');
  const bytes=await entry.async('nodebuffer');if(bytes.length!==file.size||sha(bytes)!==file.sha256)throw Error('Fichier altéré.');objects.push({key:file.key,bytes,contentType:file.contentType});
 }
 for(const entry of all){if(!entry.dir&&!expected.has(entry.name))throw Error('Fichier inattendu dans la sauvegarde.');if(entry.unsafeOriginalName&&entry.unsafeOriginalName!==entry.name)throw Error('Chemin dangereux dans la sauvegarde.');}
 return objects;
}
module.exports={backupObjects,inspectObjectBackup};
