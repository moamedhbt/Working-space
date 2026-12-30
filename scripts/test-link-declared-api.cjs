'use strict';
const assert=require('assert');const {chromium}=require('playwright');const {spawn}=require('child_process');const {Client}=require('pg');const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
(async()=>{let db,server,sql,browser;try{
 db=await createTestDb('atelier_link_api'); const port=3596,base=`http://127.0.0.1:${port}`;
 server=spawn(process.execPath,['src/server.js'],{cwd:__dirname+'/..',env:{...process.env,...envFor(db.url),PORT:String(port)},stdio:'ignore'});
 let ready=false;for(let i=0;i<120;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{} await new Promise(r=>setTimeout(r,100))}assert(ready,'serveur prêt');
 sql=new Client({connectionString:db.url});await sql.connect();
 await sql.query("INSERT INTO pieces (id,nom,quantiteprevue) VALUES ('link-test','Palier API',100)");
 await sql.query("INSERT INTO operations (id,pieceid,ordre,libelle,statut,tempsprevumin,tempsreglagemin,tempsunitairemin) VALUES ('link-op','link-test',10,'Tournage','En attente',210,10,2)");
 await sql.query("INSERT INTO of_suivi_declare (pieceid,quantiteusinee,etape,updatedatms,updatedbyid) VALUES ('link-test',40,'Tournage',123,'u1')");
 async function login(username){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:'1234'})});return (await r.json()).token}
 const director=await login('directeur'),operator=await login('karim');assert(director&&operator);
 async function request(path,token,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()}}
 const cal=await request('/api/planning/calendar',director);assert.equal(cal.status,200);const declaration=cal.data.declarations.find(x=>x.pieceId==='link-test');assert.equal(declaration.operations[0].id,'link-op');assert.equal(declaration.version,123);
 const body={operationId:'link-op',version:123,quantity:40},path='/api/planning/declarations/link-test/link';
 assert.equal((await request(path,operator,body)).status,403);
 assert.equal((await request(path,director,{...body,version:124})).status,409);
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.getByRole('button',{name:'Directeur',exact:true}).click();await page.getByRole('button',{name:'Planning atelier',exact:true}).click();
 await page.getByText(/Avancement déclaré ·/).click();
 await page.getByLabel('Étape pour Palier API').selectOption('link-op');
 page.once('dialog',dialog=>dialog.accept());
 const linked=page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Lier les 40 pièces à cette étape'}).click();assert.equal((await linked).status(),200);
 await page.getByText('40 pièce(s) liées à Tournage.').waitFor();
 let nativeDialogs=0,startRequests=0;page.on('dialog',dialog=>{nativeDialogs++;dialog.dismiss()});page.on('request',r=>{if(r.url().endsWith('/api/operations/link-op/start')&&r.method()==='POST')startRequests++});
 await page.getByRole('button',{name:'Démarrer cette étape'}).click();
 const confirmation=page.getByRole('group',{name:'Confirmation du démarrage'});await confirmation.getByText('Démarrer « Tournage » ?').waitFor();
 await confirmation.getByRole('button',{name:'Annuler'}).click();assert.equal(startRequests,0);assert.equal((await sql.query("SELECT statut FROM operations WHERE id='link-op'")).rows[0].statut,'En attente');
 await page.getByRole('button',{name:'Démarrer cette étape'}).click();
 const started=page.waitForResponse(r=>r.url().endsWith('/api/operations/link-op/start')&&r.request().method()==='POST');
 await confirmation.getByRole('button',{name:'Confirmer le démarrage'}).click();const startResponse=await started;assert.equal(nativeDialogs,0);assert.equal(startRequests,1);assert.equal(startResponse.status(),400);const startBody=await startResponse.json();assert(startBody.error);await page.getByText(startBody.error,{exact:true}).first().waitFor();
 assert.deepEqual(errors,[]);console.log('✅ Navigateur : sélection, confirmation et refus de démarrage non validé');

 assert((await request(path,director,body)).data.already);
 const op=(await sql.query("SELECT quantitebonne,statut FROM operations WHERE id='link-op'")).rows[0];assert.equal(Number(op.quantitebonne),40);assert.equal(op.statut,'En attente');
 console.log('✅ API liaison : droits, état périmé, confirmation, rejeu et absence de démarrage');
}finally {if(browser)await browser.close();if(sql)await sql.end();if(server){const end=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await end}if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
