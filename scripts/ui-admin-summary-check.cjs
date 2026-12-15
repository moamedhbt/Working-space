const {chromium}=require('playwright');
const {spawn}=require('child_process');
const fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert');
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-admin-ui-')),port=3524,base=`http://127.0.0.1:${port}`;
 const child=spawn(process.execPath,['src/server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,DATA_DIR:tmp,PORT:String(port),APP_SECRET:'local-admin-test',SEED_DEMO_DATA:'1',BACKUP_GITHUB_AUTO:'0',BACKUP_GITHUB_RESTORE:'0'},stdio:'ignore'});let browser;
 try{
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/tv')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert(ready);
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:850}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base);await page.getByRole('button',{name:'Directeur',exact:true}).click();
   const summary=page.getByRole('region',{name:'Bilan quotidien Direction'});await summary.waitFor();await summary.getByText('Achats en attente',{exact:true}).waitFor();await summary.getByText(/OF-2026-0102/).waitFor();
   if(width<700)await page.locator('nav').getByRole('button',{name:'Admin',exact:true}).click();else await page.getByRole('button',{name:'Comptes & Audit',exact:true}).click();
   const nav=page.getByRole('region',{name:'Navigation administration'});await nav.waitFor();
   for(const [label,id] of [['Tokens et limites','admin-tokens'],['Fournisseurs IA','admin-ai'],['Comptes','admin-comptes'],['Sauvegardes et audit','admin-audit']]){await nav.getByRole('button',{name:label,exact:true}).click();assert(await page.locator('#'+id).isVisible());}
   assert.deepEqual(errors,[]);await page.close();console.log(`✅ Administration et bilan ${width} : accès, résumé et navigation.`);
  }
 }finally{if(browser)await browser.close();const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
