'use strict';
const assert=require('assert'),http=require('http'),{spawn}=require('child_process'),{Client}=require('pg');
const {createTestDb,dropTestDb,envFor}=require('./test-db-pg');
(async()=>{let db,server,sql,fake;try{
 db=await createTestDb('atelier_direction_relay');const port=3601,base=`http://127.0.0.1:${port}`;let captured='',mode='normal';
 fake=http.createServer((req,res)=>{let b='';req.on('data',v=>b+=v);req.on('end',()=>{captured=b;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:mode==='normal'?JSON.stringify({answer:'Deux relais sont planifiés ; leur présence réelle reste à vérifier.',action:'none'}):mode==='plain'?'Les deux opérateurs sont prévus selon leurs horaires.':mode==='broken'?'{\"answer\":\"incomplet':mode==='think'?'<think>raisonnement interne</think>':null},finish_reason:'stop'}],usage:{prompt_tokens:50,completion_tokens:20,total_tokens:70}}))})});await new Promise(r=>fake.listen(0,'127.0.0.1',r));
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

 console.log('✅ Chat Direction : contexte du relais, réponses texte sans outil et rejet des formats vides ou tronqués (IA simulée)');
}finally{if(sql)await sql.end();if(server){const end=new Promise(r=>server.once('exit',r));server.kill('SIGTERM');await end}if(fake)await new Promise(r=>fake.close(r));if(db)await dropTestDb(db.name)}})().catch(e=>{console.error(e);process.exitCode=1});
