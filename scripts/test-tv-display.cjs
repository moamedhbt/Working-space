const { chromium } = require('playwright');
const { spawn } = require('child_process');
const { createTestDb, dropTestDb, envFor } = require('./test-db-pg');
const assert = require('assert');
(async () => {
  const db = await createTestDb('atelier_tvdisplay'), port = 3497;
  const server = spawn(process.execPath, ['src/server.js'], { cwd: __dirname + '/..', env: { ...process.env, ...envFor(db.url), PORT: String(port) }, stdio: 'ignore' });
  let browser;
  try {
    for (let i=0;i<100;i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/tv`)).ok) break; } catch {} await new Promise(r=>setTimeout(r,100)); }
    browser = await chromium.launch({ headless:true, args:['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport:{width:1920,height:1080}, reducedMotion:'reduce' });
    const login = await ctx.request.post(`http://127.0.0.1:${port}/api/login`,{data:{username:'directeur',password:'1234'}});
    const {token} = await login.json(); assert(token);
    await ctx.addInitScript(token=>localStorage.setItem('atelier_tv_token',token), token);
    const page=await ctx.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    const operation={ofId:'OF-2026-0123',piece:'Bride hydraulique série A',operation:'Fraisage et contrôle dimensionnel',operator:'Karim',status:'En cours',quantity:12,totalQuantity:40,published:true};
    const next={ofId:'OF-2026-0124',operation:'Usinage de finition et perçage',plannedStart:'14:30',plannedDate:'2026-12-18',plannedPast:false};
    const machines=n=>Array.from({length:n},(_,i)=>({id:'m'+i,nom:'Fraiseuse CNC machine de production numéro '+(i+1),type:'Fraisage CNC',enPanne:i===1?1:0,running:[{...operation,status:i===2?'En pause':'En cours'}],queue:[next],queueTotal:1}));
    let data=machines(5); data[0].running[0].published=false; data[0].running.push({...operation}); await page.route('**/api/tv/board',route=>route.fulfill({json:{machines:data}}));
    await page.goto(`http://127.0.0.1:${port}/tv`); await page.locator('.tv-machine').first().waitFor();
    const card=page.locator('.tv-machine').first();
    for (const text of ['En production','Bride hydraulique série A','OF-2026-0123','Opérateur','Pièces bonnes','12 / 40','ENSUITE','OF-2026-0124','14:30']) assert(await card.getByText(text,{exact:false}).count(),text);
    assert(await page.getByText('En panne',{exact:true}).count()); assert(await page.getByText('En pause',{exact:true}).count());
    const clipping=await page.locator('.tv-machine').evaluateAll(els=>els.map(e=>({card:e.scrollHeight-e.clientHeight,current:e.querySelector('.tv-current').scrollHeight-e.querySelector('.tv-current').clientHeight})));
    console.log('5 machines débordement (px)',clipping); assert(clipping.every(v=>v.card<=1&&v.current<=1),'contenu coupé');
    await page.screenshot({path:'/home/user/tv-proposition.png'});
    data=machines(12); await page.reload(); await page.locator('.tv-machine').first().waitFor(); assert.equal(await page.locator('.tv-machine').count(),6); assert((await page.locator('.tv-footer').innerText()).includes('Page 1/2'));
    const fullClipping=await page.locator('.tv-machine').evaluateAll(els=>els.map(e=>({card:e.scrollHeight-e.clientHeight,current:e.querySelector('.tv-current').scrollHeight-e.querySelector('.tv-current').clientHeight}))); assert(fullClipping.every(v=>v.card<=1&&v.current<=1),'contenu coupé à six machines');
    await page.waitForTimeout(12500); assert((await page.locator('.tv-footer').innerText()).includes('Page 2/2'),'défilement automatique même sans animations');
    assert.equal(errors.length,0,errors.join('\n')); console.log('TV OK : cartes, états, quantités, aucune coupe, pages automatiques sans souris');
  } finally { if(browser) await browser.close(); server.kill('SIGTERM'); await dropTestDb(db.name); }
})().catch(e=>{console.error(e);process.exitCode=1});
