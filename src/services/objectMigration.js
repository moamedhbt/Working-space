// Copy a prepared, verified object archive into an explicitly supplied store.
// Does not delete source objects or overwrite destination files. Not wired to the app.
const crypto=require('crypto');
const {inspectObjectBackup}=require('./objectBackup');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function notFound(error){return error?.$metadata?.httpStatusCode===404 || error?.name==='NoSuchKey' || error?.name==='NotFound';}
async function inspectDestination(store,archive){
 const objects=await inspectObjectBackup(archive),report=[];
 for(const item of objects){
  try{const dest=await store.get(item.key);const same=Buffer.isBuffer(dest.bytes)&&hash(dest.bytes)===hash(item.bytes)&&dest.contentType===item.contentType;report.push({key:item.key,status:same?'identical':'conflict'});}
  catch(error){if(!notFound(error))throw error;report.push({key:item.key,status:'missing'});}
 }
 return {objects,report};
}
// A destination must provide an atomic conditional create; never emulate it with
// a check followed by an overwrite. Provider availability must be verified later.
async function copyMissingObjects(store,archive){
 if(typeof store.putIfAbsent!=='function')throw Error('Copie sécurisée indisponible : création conditionnelle requise.');
 const {objects,report}=await inspectDestination(store,archive);
 if(report.some(item=>item.status==='conflict'))throw Error('Copie refusée : un fichier différent existe déjà.');
 const copied=[];
 for(let i=0;i<objects.length;i++){
  if(report[i].status==='identical')continue;
  const item=objects[i];await store.putIfAbsent(item.key,item.bytes,item.contentType);const check=await store.get(item.key);
  if(!Buffer.isBuffer(check.bytes)||hash(check.bytes)!==hash(item.bytes)||check.contentType!==item.contentType)throw Error('Vérification du fichier copié échouée.');
  copied.push(item.key);
 }
 return {copied,identical:report.filter(x=>x.status==='identical').map(x=>x.key)};
}
module.exports={inspectDestination,copyMissingObjects};
