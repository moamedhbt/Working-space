const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
(async () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-chat-ui-')),port=3523,base=`http://127.0.0.1:${port}`;
 const proc=spawn(process.execPath,['src/server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,DATA_DIR:dir,PORT:String(port),APP_SECRET:'test-session-chat',BACKUP_GITHUB_AUTO:'0',BACKUP_GITHUB_RESTORE:'0'},stdio:'ignore'}); let browser;
 try {
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert(ready);
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   const histories=[], stored=new Map();
   await page.route('**/api/direction/conversations',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({chats:[...stored].map(([id,messages])=>({id,messages}))})}));
   await page.route('**/api/direction/assistant',async route=>{const body=route.request().postDataJSON();histories.push(body.history);const answer=`Réponse fictive : ${body.question}`;stored.set(body.conversationId,[...(stored.get(body.conversationId)||[]),{role:'user',text:body.question},{role:'assistant',text:answer}]);await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({answer,model:'Test',conversationSaved:true})})});
   await page.goto(base);await page.getByRole('button',{name:'Directeur',exact:true}).click();
   await page.getByRole('button',{name:/Assistant Direction/}).first().click();
   await page.locator('#direction-question').fill('Premier sujet');await page.getByRole('button',{name:'Envoyer la question'}).click();await page.getByText('Réponse fictive : Premier sujet').waitFor();
   await page.getByRole('button',{name:'Nouvelle discussion'}).click();await page.locator('#direction-question').fill('Deuxième sujet');await page.getByRole('button',{name:'Envoyer la question'}).click();await page.getByText('Réponse fictive : Deuxième sujet').waitFor();
   await page.getByRole('button',{name:'Premier sujet',exact:true}).click();await page.getByText('Réponse fictive : Premier sujet').waitFor();
   assert.equal(histories.length,2);assert.deepEqual(histories[0],[]);assert.deepEqual(histories[1],[]);await page.reload();await page.getByRole('button',{name:/Assistant Direction/}).first().click();await page.getByText('Réponse fictive : Premier sujet').waitFor();assert.deepEqual(errors,[]);await page.close();console.log(`✅ Discussions Direction ${viewport.width} : nouvelle discussion, retour et contexte séparé (IA simulée).`);
  }
 } finally {if(browser)await browser.close();const done=new Promise(r=>proc.once('exit',r));proc.kill('SIGTERM');await done;fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
