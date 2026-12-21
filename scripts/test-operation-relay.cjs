'use strict';
const assert=require('assert');const {chromium}=require('playwright');const {spawn}=require('child_process');const {Client}=require('pg');const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
const {mayOperate,readRelay}=require('../src/services/operationRelay');
(async()=>{let db,server,sql,browser;try{
 db=await createTestDb('atelier_relais_api');const port=3599,base=`http://127.0.0.1:${port}`;
 server=spawn(process.execPath,['src/server.js'],{cwd:__dirname+'/..',env:{...process.env,...envFor(db.url),PORT:String(port)},stdio:'inherit'});
 let ready=false;for(let i=0;i<200;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert(ready,'serveur prêt');
 sql=new Client({connectionString:db.url});await sql.connect();
 await sql.query("INSERT INTO pieces (id,nom,quantiteprevue) VALUES ('relay-test','Palier relais',100)");
 await sql.query("INSERT INTO operations (id,pieceid,ordre,libelle,statut,machineid) VALUES ('relay-op','relay-test',10,'Tournage','En attente','m1')");
 async function login(username){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:'1234'})});return (await r.json()).token}
 const director=await login('directeur'),operator=await login('karim');assert(director&&operator);
 async function req(token,body){const r=await fetch(base+'/api/operations/relay-op/relais',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,data:await r.json()}}
 const shifts=[{operatorId:'u4',start:'08:00',end:'12:00'},{operatorId:'u5',start:'13:00',end:'17:00'}];
 assert.equal((await req(operator,{shifts})).status,403);
 assert.equal((await req(director,{shifts:[shifts[0],{...shifts[1],operatorId:'u4'}]})).status,400);
 assert.equal((await req(director,{shifts:[shifts[0],{...shifts[1],start:'11:00'}]})).status,400);
 assert.equal((await req(director,{shifts})).status,200);
 const op=(await sql.query("SELECT relaisjson,operateurid FROM operations WHERE id='relay-op'")).rows[0];assert.equal(op.operateurid,'u4');assert.equal(readRelay(op.relaisjson)[1].operatorId,'u5');
 const domain={operateurId:op.operateurid,relaisJson:op.relaisjson};assert(mayOperate(domain,{id:'u4',role:'operateur'}));assert(mayOperate(domain,{id:'u5',role:'operateur'}));assert(!mayOperate(domain,{id:'u6',role:'operateur'}));assert(!mayOperate({...domain,relaisJson:'bad'}, {id:'u5',role:'operateur'}));
 const {createProposal,parseDate}=require('../src/services/workshopPlanner');const proposal=createProposal({pieces:[{id:'p',validationDirection:true,beValide:true,chefValide:true,chuteDispo:true,operations:[{id:'o',statut:'En attente',relaisJson:op.relaisjson}]}],machines:[],users:[],settings:{workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'},now:parseDate('2026-11-22')+480});assert(proposal.blockedPieceIds.includes('p'));assert(!proposal.publishablePieceIds.includes('p'));
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:1440,height:900}});
 await page.goto(base);await page.getByRole('button',{name:'Chef Atelier',exact:true}).click();await page.getByRole('button',{name:/Ordres & Gammes/}).click();await page.getByText('relay-test · Palier relais (100 pcs)',{exact:true}).click();
 await page.getByText('Relais de deux opérateurs',{exact:true}).click();
 let form=page.locator('details').filter({hasText:'Relais de deux opérateurs'});assert.equal(await form.locator('select[name=first]').inputValue(),'u4');assert.equal(await form.locator('select[name=second]').inputValue(),'u5');
 let response=page.waitForResponse(r=>r.url().endsWith('/api/operations/relay-op/relais')&&r.request().method()==='PUT');await form.getByRole('button',{name:'Retirer le relais'}).click();assert.equal((await response).status(),200);
 await page.getByText('Relais de deux opérateurs',{exact:true}).click();form=page.locator('details').filter({hasText:'Relais de deux opérateurs'});await form.locator('select[name=first]').selectOption('u4');await form.locator('select[name=second]').selectOption('u5');
 response=page.waitForResponse(r=>r.url().endsWith('/api/operations/relay-op/relais')&&r.request().method()==='PUT');await form.getByRole('button',{name:'Enregistrer les deux opérateurs'}).click();assert.equal((await response).status(),200);
 console.log('✅ Navigateur : affichage, suppression et configuration du relais');
 console.log('✅ Relais API : droits, horaires, deux comptes et blocage de publication tant que le calcul manque');
}finally{if(browser)await browser.close();if(sql)await sql.end();if(server){const end=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await end}if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
