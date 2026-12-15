const assert=require('assert'),JSZip=require('jszip'),{backupObjects,inspectObjectBackup}=require('../src/services/objectBackup');
(async()=>{
 const map=new Map([['of-1/plan.pdf',{bytes:Buffer.from('plan fictif'),contentType:'application/pdf'}],['of-1/programme.nc',{bytes:Buffer.from('G21'),contentType:'text/plain'}]]);
 const store={get:async key=>{const item=map.get(key);if(!item)throw Error('absent');return item}};
 const data=await backupObjects(store,[...map.keys()]);const files=await inspectObjectBackup(data);assert.equal(files.length,2);for(const f of files){assert.deepEqual(f.bytes,map.get(f.key).bytes);assert.equal(f.contentType,map.get(f.key).contentType)}
 await assert.rejects(()=>backupObjects(store,['../secret']),/invalide/);await assert.rejects(()=>backupObjects(store,['of-1/plan.pdf','of-1/plan.pdf']),/double/);await assert.rejects(()=>backupObjects(store,['absent']),/absent/);
 let z=await JSZip.loadAsync(data);z.file('objects/of-1/plan.pdf','autre');await assert.rejects(async()=>inspectObjectBackup(await z.generateAsync({type:'nodebuffer'})),/taille|altéré/);
 z=await JSZip.loadAsync(data);z.file('intrus.txt','x');await assert.rejects(async()=>inspectObjectBackup(await z.generateAsync({type:'nodebuffer'})),/inattendu/);
 z=await JSZip.loadAsync(data);const manifest=JSON.parse(await z.file('manifest.json').async('string'));manifest.files[0].key='../secret';z.file('manifest.json',JSON.stringify(manifest));await assert.rejects(async()=>inspectObjectBackup(await z.generateAsync({type:'nodebuffer'})),/invalide/);
 console.log('✅ Archive fichiers objet : relecture, empreintes, altérations et chemins dangereux vérifiés.');
})().catch(e=>{console.error(e.message);process.exitCode=1});
