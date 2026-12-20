'use strict';
const assert=require('assert'),http=require('http'),path=require('path');const {spawn}=require('child_process');const {Client}=require('pg');const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
(async()=>{let db,sql,server,fake;try{
 db=await createTestDb('atelier_suivi_chat');const port=3578,base=`http://127.0.0.1:${port}`;
 fake=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({answer:'Voici le suivi à vérifier.',action:'suivi_of',pieceId:'of_test',suivi:{usinees:200,finies:null,livrees:null,etape:'Attente sous-traitance',operateurs:'Moussa matin, Nadjib soir',delaiEstime:'2 à 3 semaines'}})},finish_reason:'stop'}]}))})});await new Promise(r=>fake.listen(0,'127.0.0.1',r));
 server=spawn(process.execPath,['src/server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,...envFor(db.url),PORT:String(port)},stdio:'ignore'});
 let ready=false;for(let i=0;i<120;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert(ready);
 sql=new Client({connectionString:db.url});await sql.connect();await sql.query("INSERT INTO pieces (id,nom,client,quantiteprevue,statut) VALUES ('of_test','Palier','TMM',1300,'À planifier')");
 const req=async(url,method,body,token)=>{const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
 const login=async name=>(await req('/api/login','POST',{username:name,password:'1234'})).data.token;
 const dir=await login('directeur'),chef=await login('chef'),operateur=await login('karim');assert(dir&&chef&&operateur);
 assert.equal((await req('/api/admin/ai-settings','PUT',{provider:'custom',baseUrl:`http://127.0.0.1:${fake.address().port}`,model:'mock'},dir)).status,200);
 for(const [role,endpoint,token] of [['directeur','/api/direction/assistant',dir],['chef','/api/planning/copilot',chef]]){
  const response=await req(endpoint,'POST',{question:'Prépare le suivi palier TMM, 200 usinées, sous-traitance, Moussa matin et Nadjib soir.'},token);assert.equal(response.status,200,JSON.stringify(response.data));
  const p=response.data.suivi;assert(p,`${role} : aperçu`);assert.equal(p.total,1300);assert.equal(p.usinees,200);assert.strictEqual(p.finies,null);assert.strictEqual(p.livrees,null);
  const before=await sql.query("SELECT * FROM of_suivi_declare WHERE pieceid='of_test'");if(role==='directeur')assert.equal(before.rowCount,0);
  assert.equal((await req('/api/planning/confirm-suivi','POST',{id:p.id},operateur)).status,403);
  assert.equal((await req('/api/planning/confirm-suivi','POST',{id:p.id},role==='chef'?dir:chef)).status,404);
  const confirm=await req('/api/planning/confirm-suivi','POST',{id:p.id},token);assert.equal(confirm.status,200,JSON.stringify(confirm.data));assert.equal(confirm.data.already,false);
  const again=await req('/api/planning/confirm-suivi','POST',{id:p.id},token);assert.equal(again.status,200);assert.equal(again.data.already,true);
 }
 const state=await fetch(base+'/api/state',{headers:{Authorization:`Bearer ${dir}`}}).then(r=>r.json());
 const item=state.pieces.find(p=>p.id==='of_test');assert(item?.suiviDeclare);assert.equal(Number(item.suiviDeclare.usinees),200);assert.strictEqual(item.suiviDeclare.finies,null);assert.strictEqual(item.suiviDeclare.livrees,null);
 const unchanged=(await sql.query("SELECT quantiterealisee,planningvalide,operateurid,statut FROM pieces WHERE id='of_test'")).rows[0];assert.equal(Number(unchanged.quantiterealisee),0);assert.equal(Number(unchanged.planningvalide),0);assert.strictEqual(unchanged.operateurid,null);assert.equal(unchanged.statut,'À planifier');
 const rows=(await sql.query("SELECT * FROM of_suivi_declare WHERE pieceid='of_test'")).rows;assert.equal(rows.length,1);assert.equal(Number(rows[0].quantiteusinee),200);assert.strictEqual(rows[0].quantitefinie,null);assert.strictEqual(rows[0].quantitelivree,null);
 console.log('Chats Direction et Chef : aperçu, isolation, droits, confirmation unique, quantités OK');
}finally{if(server){const wait=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await wait}if(sql)await sql.end();if(fake)await new Promise(r=>fake.close(r));if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
