const http=require('http'),assert=require('assert'),{createLocalObjectStore,MAX_BYTES}=require('./object-store-local-test');
(async()=>{
 const objects=new Map();const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1'),key=decodeURIComponent(url.pathname);if(!key.startsWith('/atelier-test-demo/')){res.writeHead(403);res.end();return}
  if(req.method==='PUT'){const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{objects.set(key,{bytes:Buffer.concat(chunks),type:req.headers['content-type']});res.writeHead(200,{etag:'"fictive"'});res.end()});return;}
  if(req.method==='GET'){const obj=objects.get(key);if(!obj){res.writeHead(404,{'content-type':'application/xml'});res.end('<Error><Code>NoSuchKey</Code></Error>');return}res.writeHead(200,{'content-type':obj.type,'content-length':obj.bytes.length});res.end(obj.bytes);return;}
  if(req.method==='DELETE'){objects.delete(key);res.writeHead(204);res.end();return;}res.writeHead(405);res.end();
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${server.address().port}`;let store;
 try{
  assert.throws(()=>createLocalObjectStore({endpoint:'https://outside.example',bucket:'atelier-test-demo'}),/local/);
  assert.throws(()=>createLocalObjectStore({endpoint,bucket:'production'}),/isolé/);
  store=createLocalObjectStore({endpoint,bucket:'atelier-test-demo'});
  const bytes=Buffer.from('Dessin factice 123');await store.put('of-test/client/plan.pdf',bytes,'application/pdf');const file=await store.get('of-test/client/plan.pdf');assert.deepEqual(file.bytes,bytes);assert.equal(file.contentType,'application/pdf');
  await assert.rejects(()=>store.put('../interdit',bytes),/invalide/);await assert.rejects(()=>store.put('/absolute',bytes),/invalide/);await assert.rejects(()=>store.put('x/../secret',bytes),/invalide/);await assert.rejects(()=>store.put('large',Buffer.alloc(MAX_BYTES+1)),/volumineux/);
  await store.remove('of-test/client/plan.pdf');await assert.rejects(()=>store.get('of-test/client/plan.pdf'));
  console.log('✅ Stockage objet simulé : écriture, lecture, suppression, taille et chemins vérifiés.');
 }finally{store?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e.message);process.exitCode=1});
