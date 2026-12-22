'use strict';
const assert=require('assert'),http=require('http'),{spawn}=require('child_process'),{Client}=require('pg');
const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
(async()=>{let db,server,sql,fake;try{
 db=await createTestDb('atelier_direction_relay');const port=3601,base=`http://127.0.0.1:${port}`;let captured='',mode='normal';
 fake=http.createServer((req,res)=>{let b='';req.on('data',v=>b+=v);req.on('end',()=>{captured=b;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:typeof mode==='object'?JSON.stringify(mode):mode==='normal'?JSON.stringify({answer:'Deux relais sont planifiés ; leur présence réelle reste à vérifier.',action:'none'}):mode==='plain'?'Les deux opérateurs sont prévus selon leurs horaires.':mode==='broken'?'{\"answer\":\"incomplet':mode==='think'?'<think>raisonnement interne</think>':null},finish_reason:'stop'}],usage:{prompt_tokens:50,completion_tokens:20,total_tokens:70}}))})});await new Promise(r=>fake.listen(0,'127.0.0.1',r));
 server=spawn(process.execPath,['src/server.js'],{cwd:__dirname+'/..',env:{...process.env,...envFor(db.url),PORT:String(port)},stdio:'ignore'});
 let ready=false;for(let i=0;i<200;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert(ready);
 sql=new Client({connectionString:db.url});await sql.connect();await sql.query("INSERT INTO pieces (id,nom,quantiteprevue,planningvalide) VALUES ('p-relay','Palier relais',100,1)");
 const shifts=[{operatorId:'u4',start:'08:00',end:'12:00'},{operatorId:'u5',start:'13:00',end:'17:00'}];
 await sql.query("INSERT INTO operations (id,pieceid,ordre,libelle,statut,machineid,operateurid,relaisjson) VALUES ('o-relay','p-relay',10,'Tournage','En attente','m1','u4',$1)",[JSON.stringify(shifts)]);
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'directeur',password:'1234'})}).then(r=>r.json());assert(login.token);
 const headers={'Content-Type':'application/json',Authorization:`Bearer ${login.token}`};
 const config=await fetch(base+'/api/admin/ai-settings',{method:'PUT',headers,body:JSON.stringify({provider:'custom',baseUrl:`http://127.0.0.1:${fake.address().port}`,model:'mock'})});assert.equal(config.status,200);
 const response=await fetch(base+'/api/direction/assistant',{method:'POST',headers,body:JSON.stringify({question:'Qui est prévu sur le relais ?',history:[]})});assert.equal(response.status,200,await response.clone().text());
 const data=await response.json();assert(data.answer);const payload=JSON.parse(captured),txt=JSON.stringify(payload);assert(txt.includes('o-relay'));assert(txt.includes('operatorId'));assert(txt.includes('u4'));assert(txt.includes('u5'));assert(txt.includes('08:00'));assert(txt.includes('13:00'));assert(txt.includes('présence réelle'));
 const row=(await sql.query("SELECT relaisjson FROM operations WHERE id='o-relay'")).rows[0];assert.equal(JSON.parse(row.relaisjson).length,2);
 for(const next of ['plain','empty','broken','think']){
  mode=next;const r=await fetch(base+'/api/direction/assistant',{method:'POST',headers,body:JSON.stringify({question:'Résume le relais sans modification.',history:[]})});
  if(next==='plain'){assert.equal(r.status,200);const value=await r.json();assert(value.unstructured);assert(value.answer.includes('aucune action'));assert(!value.proposal&&!value.approval&&!value.newOf&&!value.suivi&&!value.purchase&&!value.instruction&&!value.ofPriority);}
  else assert.equal(r.status,502,`format ${next} doit être refusé`);
 }
 mode='empty';const health=await fetch(base+'/api/admin/ai-settings/test',{method:'POST',headers,body:'{}'}).then(r=>r.json());assert.equal(health.ok,false,'un texte vide ne doit pas apparaître comme une connexion opérationnelle');


 const operLogin=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'karim',password:'1234'})}).then(r=>r.json());
 const opHeaders={'Content-Type':'application/json',Authorization:`Bearer ${operLogin.token}`};
 async function askAction(value){mode=value;const r=await fetch(base+'/api/direction/assistant',{method:'POST',headers,body:JSON.stringify({question:'Prépare cette action demandée explicitement.'})});assert.equal(r.status,200,await r.clone().text());return r.json()}
 async function confirm(id,h=headers){return fetch(base+'/api/direction/confirm-action',{method:'POST',headers:h,body:JSON.stringify({id})})}
 let a=await askAction({answer:'aperçu',action:'operator_status',operatorId:'u4',active:false});assert(a.directionAction,JSON.stringify(a));
 assert.equal(Number((await sql.query("SELECT actif FROM users WHERE id='u4'")).rows[0].actif),1);
 assert.equal((await confirm(a.directionAction.id,opHeaders)).status,403);assert.equal((await confirm(a.directionAction.id)).status,200);assert.equal((await confirm(a.directionAction.id)).status,409);assert.equal(Number((await sql.query("SELECT actif FROM users WHERE id='u4'")).rows[0].actif),0);
 await sql.query("UPDATE users SET actif=1 WHERE id='u4'");
 a=await askAction({answer:'aperçu',action:'unavailability',resourceType:'operator',resourceId:'u4',startDate:'2030-02-03',startTime:'08:00',endDate:'2030-02-03',endTime:'12:00',reason:'Absence'});assert(a.directionAction,JSON.stringify(a));
 assert.equal(Number((await sql.query("SELECT count(*) FROM planning_unavailability WHERE resourceid='u4'")).rows[0].count),0);assert.equal((await confirm(a.directionAction.id)).status,200);assert.equal((await confirm(a.directionAction.id)).status,409);assert.equal(Number((await sql.query("SELECT count(*) FROM planning_unavailability WHERE resourceid='u4'")).rows[0].count),1);
 a=await askAction({answer:'aperçu',action:'maintenance_done',machineId:'m1',description:'Graissage effectué'});assert(a.directionAction,JSON.stringify(a));
 assert.equal(Number((await sql.query("SELECT count(*) FROM maintenance_logs WHERE machineid='m1'")).rows[0].count),0);await sql.query("UPDATE machines SET heurescompteur=heurescompteur+1 WHERE id='m1'");assert.equal((await confirm(a.directionAction.id)).status,409);
 a=await askAction({answer:'aperçu',action:'maintenance_done',machineId:'m1',description:'Graissage effectué'});assert(a.directionAction);assert.equal((await confirm(a.directionAction.id)).status,200);assert.equal((await confirm(a.directionAction.id)).status,409);assert.equal(Number((await sql.query("SELECT count(*) FROM maintenance_logs WHERE machineid='m1'")).rows[0].count),1);
 a=await askAction({answer:'aperçu',action:'operator_rename',operatorId:'u4',name:'Karim Test'});assert(a.directionAction,JSON.stringify(a));const oldName=(await sql.query("SELECT nom FROM users WHERE id='u4'")).rows[0].nom;assert.notEqual(oldName,'Karim Test');assert.equal((await confirm(a.directionAction.id)).status,200);assert.equal((await confirm(a.directionAction.id)).status,409);assert.equal((await sql.query("SELECT nom FROM users WHERE id='u4'")).rows[0].nom,'Karim Test');await sql.query("UPDATE users SET nom=$1 WHERE id='u4'",[oldName]);
 a=await askAction({answer:'aperçu',action:'relay_setup',operationId:'o-relay',shifts:[{operatorId:'u5',start:'08:00',end:'12:00'},{operatorId:'u4',start:'13:00',end:'17:00'}]});assert(a.directionAction,JSON.stringify(a));assert.equal((await sql.query("SELECT operateurid FROM operations WHERE id='o-relay'")).rows[0].operateurid,'u4');assert.equal((await confirm(a.directionAction.id)).status,200);assert.equal((await confirm(a.directionAction.id)).status,409);assert.equal((await sql.query("SELECT operateurid FROM operations WHERE id='o-relay'")).rows[0].operateurid,'u5');assert.equal(Number((await sql.query("SELECT planningvalide FROM pieces WHERE id='p-relay'")).rows[0].planningvalide),0);
 mode={answer:'aperçu',action:'operator_status',operatorId:'u4',active:false};
 const {chromium}=require('playwright');const browser=await chromium.launch({headless:true,args:['--no-sandbox']});try{
  const page=await browser.newPage({viewport:{width:390,height:844}});await page.goto(base);await page.getByRole('button',{name:'Directeur',exact:true}).click();await page.getByRole('button',{name:/Assistant Direction/}).first().click();
  const dialog=page.getByRole('dialog',{name:'Assistant Direction'});await dialog.getByLabel('Votre question Direction').fill('Désactive le compte de Karim');await dialog.getByRole('button',{name:'Envoyer la question'}).click();
  const button=dialog.getByRole('button',{name:'Confirmer cette action'});await button.waitFor();assert.equal(Number((await sql.query("SELECT actif FROM users WHERE id='u4'")).rows[0].actif),1);
  const confirmation=page.waitForResponse(r=>r.url().endsWith('/api/direction/confirm-action')&&r.request().method()==='POST');await button.click();assert.equal((await confirmation).status(),200);await dialog.getByText('Action enregistrée',{exact:true}).waitFor();assert.equal(Number((await sql.query("SELECT actif FROM users WHERE id='u4'")).rows[0].actif),0);
  console.log('✅ Navigateur mobile : demande, aperçu et confirmation Directeur');
 }finally{await browser.close()}
 console.log('✅ Actions Direction : aperçus sans mutation, droits, confirmation unique, péremption concurrente, absence et entretien');
 console.log('✅ Chat Direction : contexte du relais, réponses texte sans outil et rejet des formats vides ou tronqués (IA simulée)');
}finally{if(sql)await sql.end();if(server){const end=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await end}if(fake)await new Promise(r=>fake.close(r));if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
