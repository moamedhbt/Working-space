// Prototype S3 isolated to a loopback test server. Not connected to the application.
const {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const MAX_BYTES=25*1024*1024;
function validateKey(key){
 if(typeof key!=='string'||!key||key.length>512||key.startsWith('/')||key.includes('\\')||/[\x00-\x1f\x7f]/.test(key)||key.split('/').some(s=>!s||s==='.'||s==='..'))throw Error('Chemin de fichier invalide.');
 return key;
}
function createLocalObjectStore({endpoint,bucket}){
 let url;try{url=new URL(endpoint)}catch{throw Error('Serveur de test local invalide.')}
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','::1','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Serveur de test local obligatoire.');
 if(!/^atelier-test-[a-z0-9-]{1,40}$/.test(bucket||''))throw Error('Espace de test isolé obligatoire.');
 const client=new S3Client({endpoint,region:'us-east-1',forcePathStyle:true,credentials:{accessKeyId:'local-only',secretAccessKey:'local-only'},requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED'});
 return {
  async put(key,bytes,contentType='application/octet-stream'){
   validateKey(key);if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw Error('Fichier invalide ou trop volumineux.');
   if(typeof contentType!=='string'||!/^[-\w.+]+\/[-\w.+]+$/.test(contentType))throw Error('Type de fichier invalide.');
   await client.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,ContentType:contentType}));
  },
  async get(key){
   validateKey(key);const result=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}));
   if(result.ContentLength>MAX_BYTES){result.Body?.destroy?.();throw Error('Fichier trop volumineux.');}
   const chunks=[];let size=0;
   for await(const chunk of result.Body){size+=chunk.length;if(size>MAX_BYTES){result.Body?.destroy?.();throw Error('Fichier trop volumineux.');}chunks.push(chunk)}
   return {bytes:Buffer.concat(chunks),contentType:result.ContentType||'application/octet-stream'};
  },
  async remove(key){validateKey(key);await client.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));},
  close(){client.destroy();}
 };
}
module.exports={createLocalObjectStore,validateKey,MAX_BYTES};
