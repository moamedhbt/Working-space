'use strict';
const assert=require('assert'),http=require('http'),path=require('path');const {spawn}=require('child_process');const {Client}=require('pg');const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
(async()=>{let db,sql,server,fake;try{
 db=await createTestDb('atelier_suivi_chat');const port=3578,base=`http://127.0.0.1:${port}`;
 let mock={answer:'Voici le suivi à vérifier.',action:'suivi_of',pieceId:'of_test',suivi:{usinees:200,finies:null,livrees:null,etape:'Attente sous-traitance',operateurs:'Moussa matin, Nadjib soir',delaiEstime:'2 à 3 semaines'}};
 fake=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(mock)},finish_reason:'stop'}]}))})});await new Promise(r=>fake.listen(0,'127.0.0.1',r));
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
 mock={answer:'Voici une nouvelle commande à vérifier.',action:'create_of',travailDejaCommence:true,nom:'Bague neuve',client:'Client test',quantite:20,operations:[{libelle:'Tournage',machine:'Tour CNC 1'}]};
 let creation=await req('/api/direction/assistant','POST',{question:'Cette commande a déjà commencé'},dir);assert.equal(creation.status,200);assert(!creation.data.newOf);assert(/avancement/i.test(creation.data.actionError));
 mock.travailDejaCommence=false;
 const countBefore=Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c);
 creation=await req('/api/direction/assistant','POST',{question:'Prépare cette nouvelle commande, pas encore commencée'},dir);assert.equal(creation.status,200,JSON.stringify(creation.data));
 const n=creation.data.newOf;assert(n);assert.equal(n.quantitePrevue,20);assert.equal(Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c),countBefore);
 const payload={requestKey:'direction-test-creation-0001',snapshot:n.snapshot,nom:n.nom,client:n.client,quantite:n.quantitePrevue,urgence:n.urgence,matiere:n.matiere==='À définir'?'':n.matiere,delai:n.delai||'',operations:n.operations.map(o=>({libelle:o.libelle,machine:o.machineNom}))};
 assert.equal((await req('/api/direction/confirm-new-of','POST',payload,operateur)).status,403);
 const created=await req('/api/direction/confirm-new-of','POST',payload,dir);assert.equal(created.status,200,JSON.stringify(created.data));assert(created.data.id);
 const again=await req('/api/direction/confirm-new-of','POST',payload,dir);assert.equal(again.status,200);assert(again.data.already);assert.equal(again.data.id,created.data.id);
 const piece=(await sql.query('SELECT * FROM pieces WHERE id=$1',[created.data.id])).rows[0];assert.strictEqual(piece.operateurid,null);assert.strictEqual(piece.delai,null);assert.equal(Number(piece.quantiteprevue),20);
 mock={answer:'Aperçu de la commande déjà commencée.',action:'create_of',travailDejaCommence:true,nom:'Palier TMM',client:'TMM',quantite:1300,delai:'2027-02-28',operations:[{libelle:'Tournage',machine:'Tour CNC 1',estSousTraitance:false},{libelle:'Sous-traitance',machine:'',estSousTraitance:true}],suiviInitial:{usinees:200,finies:null,livrees:null,etape:'En attente de sous-traitance',operateurs:'Khireddine',delaiEstime:''}};
 const validDate=mock.delai;mock.delai='2027-02-30';
 const invalidDate=await req('/api/direction/assistant','POST',{question:'Prépare la commande TMM'},dir);assert.equal(invalidDate.status,200);assert(!invalidDate.data.newOf);assert(/date.*invalide/i.test(invalidDate.data.actionError));mock.delai=validDate;
 for(const [who,endpoint,token] of [['direction','/api/direction/assistant',dir],['chef','/api/planning/copilot',chef]]){
  const before=Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c);
  const r=await req(endpoint,'POST',{question:'TMM palier 1300, 200 déjà usinées en attente de sous-traitance, Khireddine, Tour CNC 1, délai 28 février 2027.'},token);assert.equal(r.status,200,JSON.stringify(r.data));const v=r.data.newOf;assert(v,JSON.stringify(r.data));assert.equal(v.suiviInitial.usinees,200);assert.strictEqual(v.suiviInitial.finies,null);assert.equal(v.operations[1].estSousTraitance,true);assert.equal(Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c),before);
  const body={requestKey:`reprise-test-${who}-0001`,snapshot:v.snapshot,nom:v.nom,client:v.client,quantite:v.quantitePrevue,urgence:v.urgence,matiere:v.matiere==='À définir'?'':v.matiere,delai:v.delai,operations:v.operations.map(o=>({libelle:o.libelle,machine:o.machineNom||'',estSousTraitance:o.estSousTraitance})),suiviInitial:v.suiviInitial};
  assert.equal((await req('/api/direction/confirm-new-of','POST',{...body,suiviInitial:{...body.suiviInitial,usinees:999}},token)).status,409);
  if(who==='direction'){
   await sql.query(`CREATE FUNCTION fail_test_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'panne test'; END $$`);
   await sql.query('CREATE TRIGGER fail_test BEFORE INSERT ON operations FOR EACH ROW EXECUTE FUNCTION fail_test_insert()');
   const failure=await req('/api/direction/confirm-new-of','POST',body,token);assert.equal(failure.status,500);
   assert.equal(Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c),before,'aucun OF après échec');
   assert.equal((await sql.query('SELECT * FROM ai_new_of_requests WHERE requestkey=$1',[body.requestKey])).rowCount,0,'clé annulée avec la transaction');
   await sql.query('DROP TRIGGER fail_test ON operations');await sql.query('DROP FUNCTION fail_test_insert()');
  }
  const [one,two]=await Promise.all([req('/api/direction/confirm-new-of','POST',body,token),req('/api/direction/confirm-new-of','POST',body,token)]);assert.equal(one.status,200,JSON.stringify(one.data));assert.equal(two.status,200,JSON.stringify(two.data));assert.equal(one.data.id,two.data.id);assert.equal(Number((await sql.query('SELECT count(*) AS c FROM pieces')).rows[0].c),before+1);
  assert.equal((await req('/api/direction/confirm-new-of','POST',body,who==='direction'?chef:dir)).status,403,'clé privée à son utilisateur');
  const actual=(await sql.query('SELECT * FROM of_suivi_declare WHERE pieceid=$1',[one.data.id])).rows[0];assert(actual);assert.equal(Number(actual.quantiteusinee),200);assert.strictEqual(actual.quantitefinie,null);assert.strictEqual(actual.quantitelivree,null);assert.equal(actual.indicationsoperateurs,'Khireddine');
  const ops=(await sql.query('SELECT * FROM operations WHERE pieceid=$1 ORDER BY ordre',[one.data.id])).rows;assert.equal(ops.length,2);assert.equal(Number(ops[1].estsoustraitance),1);assert.strictEqual(ops[1].machineid,null);assert.equal(Number(ops[1].tempsprevumin),0,'durée externe inconnue, pas inventée');const piece=(await sql.query('SELECT * FROM pieces WHERE id=$1',[one.data.id])).rows[0];assert.equal(Number(piece.tempsprevumin),v.estimate.tempsTotalMin,'estimation interne cohérente avec l’aperçu');
 }
 console.log('Chats Direction et Chef : suivi, droits, confirmation unique et reprise avec sous-traitance OK');
}finally{if(server){const wait=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await wait}if(sql)await sql.end();if(fake)await new Promise(r=>fake.close(r));if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
