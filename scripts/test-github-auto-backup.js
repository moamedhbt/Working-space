const assert=require('assert'),{makeManager}=require('../src/services/githubAutoBackup');
const wait=()=>new Promise(r=>setTimeout(r,15));
(async()=>{let copies=0,fail=false,release;const m=makeManager({enabled:true,delay:5,retry:10,snapshot:async()=>({buffer:Buffer.from('archive'),manifest:{missingReferencedUploads:[]}}),publish:async()=>{copies++;if(fail)throw Error('réseau indisponible');if(release)await new Promise(r=>release=r)}});
 m.changed();await wait();assert.equal(copies,1);assert(!m.state().pending);assert(m.state().lastSuccess);
 fail=true;m.changed();await wait();assert(m.state().pending);assert(m.state().lastError);fail=false;await new Promise(r=>setTimeout(r,30));assert(!m.state().pending);assert.equal(m.state().lastError,null);
 let finish;const hold=makeManager({enabled:true,delay:1000,retry:10,snapshot:async()=>({buffer:Buffer.from('a'),manifest:{missingReferencedUploads:[]}}),publish:()=>new Promise(r=>finish=r)});hold.changed();const running=hold.flush();await wait();hold.changed();finish();await running;assert(hold.state().pending,'a later write must remain pending');
 const disabled=makeManager({enabled:false,snapshot:()=>{throw Error('unexpected')},publish:()=>{}});disabled.changed();assert(!disabled.state().pending);await disabled.flush();
 console.log('✅ File de sauvegarde : désactivée par défaut, changement concurrent, erreur et nouvelle tentative.');
})().catch(e=>{console.error(e);process.exitCode=1});
