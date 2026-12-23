// Formats envoyés aux fournisseurs : tests locaux, sans clé ni appel réseau.
const assert=require('assert');
const db=require.resolve('../src/db/database');
const usage=require.resolve('../src/services/aiUsage');
let sent,contentMode='string';
require.cache[db]={id:db,filename:db,loaded:true,exports:{getAiSettings:async()=>({}),getAiProfileById:async()=>null,queryAll:async()=>[]}};
require.cache[usage]={id:usage,filename:usage,loaded:true,exports:{trackedFetch:async(url,options,provider)=>{sent=JSON.parse(options.body);let body;if(provider==='gemini')body={candidates:[{content:{parts:[{text:'{"answer":"ok","action":"none"}'}]}}]};else if(provider==='anthropic')body={content:[{type:'text',text:'{"answer":"ok","action":"none"}'}]};else body={choices:[{message:{content:contentMode==='parts'?[{type:'text',text:'{"answer":"ok","action":"none"}'}]:contentMode==='reasoning'?[{type:'reasoning',text:'secret reasoning'}]:'{"answer":"ok","action":"none"}',reasoning_content:'not a user-facing answer'}}]};return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}})}}};
const {callConfiguredAiRaw}=require('../src/services/planAnalyzer');
(async()=>{
 const history=[{role:'user',text:'Le tour est-il libre ?'},{role:'assistant',text:'Oui, le tour est libre.'}];
 for(const provider of ['openrouter','gemini','anthropic','custom']){
  const overrideConfig={provider,apiKey:'cle-test',model:'modele-test',baseUrl:'http://localhost'};
  const answer=await callConfiguredAiRaw({promptText:'Instructions système',chatTurns:history,currentMessage:'Question actuelle : Et la fraiseuse ?',overrideConfig});
  assert.equal(answer.data.answer,'ok');
  if(provider==='gemini'){assert.equal(sent.systemInstruction.parts[0].text,'Instructions système');assert.deepStrictEqual(sent.contents.map(m=>m.role),['user','model','user']);assert(sent.contents[2].parts[0].text.includes('fraiseuse'));}
  else if(provider==='anthropic'){assert.equal(sent.system,'Instructions système');assert.deepStrictEqual(sent.messages.map(m=>m.role),['user','assistant','user']);assert(sent.messages[2].content.includes('fraiseuse'));}
  else{assert.deepStrictEqual(sent.messages.map(m=>m.role),['system','user','assistant','user']);assert(sent.messages[3].content.includes('fraiseuse'));if(provider==='openrouter')assert.equal(sent.response_format?.type,'json_object');}
  await callConfiguredAiRaw({promptText:'Ancien appel',overrideConfig});
  if(provider==='gemini')assert.equal(sent.contents[0].parts[0].text,'Ancien appel');
  else if(provider==='anthropic')assert.equal(sent.messages[0].content[0].text,'Ancien appel');
  else assert.equal(sent.messages[0].content[0].text,'Ancien appel');
  console.log(provider+': conversation et compatibilité ancienne OK');
 }
 const conf={provider:'openrouter',apiKey:'cle-test',model:'modele-test'};
 contentMode='parts';let parts=await callConfiguredAiRaw({promptText:'test',overrideConfig:conf});assert.equal(parts.data.answer,'ok');
 contentMode='reasoning';let hidden=await callConfiguredAiRaw({promptText:'test',overrideConfig:conf});assert.equal(hidden.text,'');assert.equal(hidden.data,null);
 console.log('Contenus fragmentés et raisonnement interne : OK');
})().catch(e=>{console.error(e);process.exitCode=1});
