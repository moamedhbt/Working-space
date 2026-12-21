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
 const {createProposal,parseDate}=require('../src/services/workshopPlanner');const proposal=createProposal({pieces:[{id:'p',validationDirection:true,beValide:true,chefValide:true,chuteDispo:true,operations:[{id:'o',statut:'En attente',machineId:'m1',operateurId:'u4',tempsPrevuMin:360,relaisJson:op.relaisjson}]}],machines:[{id:'m1',nom:'Tour',actif:1,capaciteJourMin:540}],users:[{id:'u4',role:'operateur',actif:1},{id:'u5',role:'operateur',actif:1}],settings:{workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'},now:parseDate('2026-11-22')+480});assert(proposal.publishablePieceIds.includes('p'));assert.deepEqual(proposal.operations[0].segments.map(s=>s.operateurId),['u4','u5']);
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:1440,height:900}});
 await page.goto(base);await page.getByRole('button',{name:'Chef Atelier',exact:true}).click();await page.getByRole('button',{name:/Ordres & Gammes/}).click();await page.getByText('relay-test · Palier relais (100 pcs)',{exact:true}).click();
 await page.getByText('Relais de deux opérateurs',{exact:true}).click();
 let form=page.locator('details').filter({hasText:'Relais de deux opérateurs'});assert.equal(await form.locator('select[name=first]').inputValue(),'u4');assert.equal(await form.locator('select[name=second]').inputValue(),'u5');
 let response=page.waitForResponse(r=>r.url().endsWith('/api/operations/relay-op/relais')&&r.request().method()==='PUT');await form.getByRole('button',{name:'Retirer le relais'}).click();assert.equal((await response).status(),200);
 await page.getByText('Relais de deux opérateurs',{exact:true}).click();form=page.locator('details').filter({hasText:'Relais de deux opérateurs'});await form.locator('select[name=first]').selectOption('u4');await form.locator('select[name=second]').selectOption('u5');
 response=page.waitForResponse(r=>r.url().endsWith('/api/operations/relay-op/relais')&&r.request().method()==='PUT');await form.getByRole('button',{name:'Enregistrer les deux opérateurs'}).click();assert.equal((await response).status(),200);
 console.log('✅ Navigateur : affichage, suppression et configuration du relais');
 await sql.query("UPDATE pieces SET validationdirection=1,bevalide=1,chefvalide=1,chutedispo=1,statut='À planifier' WHERE id='relay-test'");
 await sql.query("UPDATE operations SET tempsprevumin=360,tempsunitairemin=0,tempsreelmin=0 WHERE id='relay-op'");
 const hdr={Authorization:`Bearer ${director}`,'Content-Type':'application/json'};
 let draftResponse=await fetch(base+'/api/planning/drafts',{method:'POST',headers:hdr,body:'{}'});assert.equal(draftResponse.status,201,await draftResponse.clone().text());const draft=await draftResponse.json();const planned=draft.operations.find(x=>x.opId==='relay-op');assert(planned,JSON.stringify(draft.blockers));assert(planned.segments.some(s=>s.operateurId==='u4'));assert(planned.segments.some(s=>s.operateurId==='u5'));
 const publish=await fetch(base+`/api/planning/drafts/${draft.id}/publish`,{method:'POST',headers:hdr,body:'{}'});assert.equal(publish.status,200,await publish.clone().text());
 const calendar=await fetch(base+'/api/planning/calendar',{headers:hdr}).then(r=>r.json());const entries=calendar.segments.filter(s=>s.opId==='relay-op');assert(entries.some(s=>s.operateur==='Karim B.'));assert(entries.some(s=>s.operateur==='Yacine M.'));
 const secondToken=await login('yacine'),thirdToken=await login('sofiane');assert(secondToken&&thirdToken);
 async function action(token,action,body={}){return fetch(base+`/api/operations/relay-op/${action}`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)})}
 assert.equal((await action(thirdToken,'start')).status,403);
 const startBySecond=await action(secondToken,'start');assert.equal(startBySecond.status,200,await startBySecond.clone().text());
 const activeResponse=await fetch(base+'/api/planning/drafts',{method:'POST',headers:hdr,body:'{}'});assert.equal(activeResponse.status,201,await activeResponse.clone().text());const activeDraft=await activeResponse.json();assert.equal(activeDraft.fatal.length,0,JSON.stringify(activeDraft.fatal));const active=activeDraft.operations.find(x=>x.opId==='relay-op');assert(active?.running);assert.equal(active.runningRelayIds.length,2);
 const activePublish=await fetch(base+`/api/planning/drafts/${activeDraft.id}/publish`,{method:'POST',headers:hdr,body:'{}'});assert.equal(activePublish.status,200,await activePublish.clone().text());console.log('✅ Recalcul et publication isolée pendant le relais en cours');
 assert.equal((await action(secondToken,'pause')).status,200);
 assert.equal((await action(secondToken,'progress',{quantiteBonne:1})).status,200);
 assert.equal(Number((await sql.query("SELECT quantitebonne FROM operations WHERE id='relay-op'")).rows[0].quantitebonne),1);
 console.log('✅ Droits réels : deuxième opérateur autorisé, tiers refusé');
  const second=entries.find(s=>s.operateurId==='u5');const absent=await fetch(base+'/api/planning/unavailability',{method:'POST',headers:hdr,body:JSON.stringify({resourceType:'operator',resourceId:'u5',startDate:second.date,startTime:second.start,endDate:second.date,endTime:second.end,reason:'Test isolé'})});assert.equal(absent.status,201,await absent.clone().text());
 const absences=await fetch(base+'/api/planning/unavailability',{headers:hdr}).then(r=>r.json());assert(absences.items.some(a=>a.resourceId==='u5'&&a.conflicts.some(c=>c.opId==='relay-op')));
 
 console.log('✅ Brouillon, publication isolée et affichage des deux opérateurs');

 console.log('✅ Relais API : droits, horaires, deux comptes et planning');
}finally{if(browser)await browser.close();if(sql)await sql.end();if(server){const end=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await end}if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
