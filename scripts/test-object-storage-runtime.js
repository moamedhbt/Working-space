const http=require('http'),assert=require('assert'),{createObjectStorage,MAX_BYTES}=require('../src/services/objectStorage');
(async()=>{
 const objects=new Map();const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1'),key=decodeURIComponent(url.pathname);if(!key.startsWith('/atelier-test-demo/')){res.writeHead(403);return res.end()}
  if(req.method==='PUT'){if(req.headers['if-none-match']==='*'&&objects.has(key)){res.writeHead(412,{'content-type':'application/xml'});return res.end('<Error><Code>PreconditionFailed</Code></Error>')}const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{objects.set(key,{bytes:Buffer.concat(chunks),type:req.headers['content-type']});res.writeHead(200,{etag:'"local"'});res.end()});return;}
  if(req.method==='GET'){if(key.endsWith('/too-large')){res.writeHead(200,{'content-length':MAX_BYTES+1});return res.end();}const item=objects.get(key);if(!item){res.writeHead(404,{'content-type':'application/xml'});return res.end('<Error><Code>NoSuchKey</Code></Error>')}res.writeHead(200,{'content-type':item.type,'content-length':item.bytes.length});return res.end(item.bytes)}
  if(req.method==='DELETE'){objects.delete(key);res.writeHead(204);return res.end()}res.writeHead(405);res.end();
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${server.address().port}`,base={endpoint,region:'us-east-1',bucket:'atelier-test-demo',accessKeyId:'local-only',secretAccessKey:'local-only',allowLocalHttp:true};let storage;
 try{
  assert.throws(()=>createObjectStorage({...base,endpoint:'http://distant.example'}),/sécurisée|locaux/);
  assert.throws(()=>createObjectStorage({...base,allowLocalHttp:false}),/sécurisée/);
  assert.throws(()=>createObjectStorage({...base,secretAccessKey:''}),/manquants/);
  storage=createObjectStorage(base);const bytes=Buffer.from('Plan fictif');await storage.put('of-test/client/plan.pdf',bytes,'application/pdf');const result=await storage.get('of-test/client/plan.pdf');assert.deepEqual(result.bytes,bytes);assert.equal(result.contentType,'application/pdf');
  await Promise.all(Array.from({length:10},(_,i)=>storage.put(`of-test/client/${i}.txt`,Buffer.from(String(i)),'text/plain')));
  await storage.putIfAbsent('of-test/client/conditional.txt',Buffer.from('original'),'text/plain');await assert.rejects(()=>storage.putIfAbsent('of-test/client/conditional.txt',Buffer.from('remplacé'),'text/plain'));assert.equal((await storage.get('of-test/client/conditional.txt')).bytes.toString(),'original');
  await assert.rejects(()=>storage.put('../secret',bytes),/invalide/);await assert.rejects(()=>storage.put('of//secret',bytes),/invalide/);await assert.rejects(()=>storage.put('of/a',Buffer.alloc(MAX_BYTES+1)),/volumineux/);await assert.rejects(()=>storage.get('of/too-large'),/volumineux/);
  await storage.remove('of-test/client/plan.pdf');await assert.rejects(()=>storage.get('of-test/client/plan.pdf'));storage.close();await assert.rejects(()=>storage.get('of/0'),/fermé/);
  console.log('✅ Stockage objet : lecture, écriture, limites et connexions sécurisées testées localement.');
 }finally{storage?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e.message);process.exitCode=1});
