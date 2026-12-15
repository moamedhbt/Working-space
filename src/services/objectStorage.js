// S3-compatible object storage primitives. Not connected to live application routes yet.
const {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const MAX_BYTES=25*1024*1024;
function validKey(key){
 if(typeof key!=='string'||!key||Buffer.byteLength(key,'utf8')>1024||key.startsWith('/')||key.includes('\\')||/[\x00-\x1f\x7f]/.test(key)||key.split('/').some(s=>!s||s==='.'||s==='..'))throw new Error('Chemin de fichier invalide.');
 return key;
}
function createObjectStorage({endpoint,region,bucket,accessKeyId,secretAccessKey,allowLocalHttp=false}={}){
 let url;try{url=new URL(endpoint)}catch{throw new Error('Configuration du stockage invalide.')}
 const local=['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
 if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||!(url.protocol==='https:'||(allowLocalHttp&&local&&url.protocol==='http:')))throw new Error('Adresse de stockage non sécurisée ou invalide.');
 if(allowLocalHttp&&!local)throw new Error('Le stockage non chiffré est réservé aux tests locaux.');
 if(typeof region!=='string'||!/^[a-z0-9-]{1,60}$/.test(region)||typeof bucket!=='string'||!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket))throw new Error('Région ou espace de stockage invalide.');
 if(typeof accessKeyId!=='string'||!accessKeyId||typeof secretAccessKey!=='string'||!secretAccessKey)throw new Error('Identifiants de stockage manquants.');
 const client=new S3Client({endpoint:url.toString(),region,forcePathStyle:true,credentials:{accessKeyId,secretAccessKey},requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',maxAttempts:3});
 let closed=false;
 const ready=()=>{if(closed)throw new Error('Stockage fermé.');};
 return {
  async put(key,bytes,contentType='application/octet-stream'){
   ready();validKey(key);if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw new Error('Fichier invalide ou trop volumineux.');
   if(typeof contentType!=='string'||!/^[-\w.+]+\/[-\w.+]+$/.test(contentType))throw new Error('Type de fichier invalide.');
   await client.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,ContentType:contentType}));
  },
  // Conditional create avoids overwriting a file if another writer races us.
  // Must be verified against the target provider before any live migration.
  async putIfAbsent(key,bytes,contentType='application/octet-stream'){
   ready();validKey(key);if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw new Error('Fichier invalide ou trop volumineux.');
   if(typeof contentType!=='string'||!/^[-\w.+]+\/[-\w.+]+$/.test(contentType))throw new Error('Type de fichier invalide.');
   await client.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,ContentType:contentType,IfNoneMatch:'*'}));
  },
  async get(key){
   ready();validKey(key);const result=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}));
   if(!result.Body)throw new Error('Fichier distant vide ou indisponible.');
   if(result.ContentLength>MAX_BYTES){result.Body.destroy?.();throw new Error('Fichier trop volumineux.');}
   const chunks=[];let size=0;
   for await(const chunk of result.Body){size+=chunk.length;if(size>MAX_BYTES){result.Body.destroy?.();throw new Error('Fichier trop volumineux.');}chunks.push(chunk)}
   return {bytes:Buffer.concat(chunks),contentType:result.ContentType||'application/octet-stream'};
  },
  async remove(key){ready();validKey(key);await client.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));},
  close(){if(!closed){closed=true;client.destroy();}}
 };
}
module.exports={createObjectStorage,validKey,MAX_BYTES};
