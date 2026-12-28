const http=require('http'); const assert=require('assert'); const path=require('path'); const os=require('os'); const fs=require('fs'); const {spawn}=require('child_process'); const {createTestDb,dropTestDb,envFor}=require('./test-db-pg'); const {Client}=require('pg');
const uploadDir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-plan-uploads-'));
const port=3467, base=`http://127.0.0.1:${port}`;
let testDb, sql;
// Helpers SQL de test (le serveur tourne sur une base PostgreSQL temporaire isolée)
function pgParams(rest){ return rest.length===1&&Array.isArray(rest[0])?rest[0]:rest; }
// Traduit les placeholders "?" (style SQLite) en "$n" (style PostgreSQL), hors chaînes SQL.
function pgSql(sqlText){ let out='', n=0, q=null; for(let i=0;i<sqlText.length;i++){ const c=sqlText[i]; if(q){ out+=c; if(c===q) q=null; continue; } if(c==="'"){ q=c; out+=c; continue; } if(c==='?'){ out+='$'+(++n); continue; } out+=c; } return out; }
// Les colonnes PostgreSQL sont en minuscules : même remap camelCase que l'application.
const { remapRow } = require('../src/db/pgcore');
async function pgGet(sqlText, ...rest){ const r=await sql.query(pgSql(sqlText), pgParams(rest)); return r.rows[0] ? remapRow(r.rows[0]) : undefined; }
async function pgAll(sqlText, ...rest){ const r=await sql.query(pgSql(sqlText), pgParams(rest)); return r.rows.map(remapRow); }
async function pgRun(sqlText, ...rest){ return sql.query(pgSql(sqlText), pgParams(rest)); }
const req=async(url,method='GET',body=null,token='')=>{const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})}); return {status:r.status,data:await r.json()};};
(async()=>{testDb=await createTestDb('atelier_plan');const proc=spawn(process.execPath,['src/server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,...envFor(testDb.url),PORT:String(port),UPLOADS_DIR:uploadDir},stdio:'ignore'});
try {for(let i=0;i<100;i++){try{if((await fetch(base+'/api/tv')).ok)break;}catch{} await new Promise(r=>setTimeout(r,100));}
 sql=new Client({connectionString:testDb.url}); await sql.connect();
 const d=(await req('/api/login','POST',{username:'directeur',password:'1234'})).data.token;
 const u=(await req('/api/login','POST',{username:'karim',password:'1234'})).data.token;
 assert(d&&u);await pgRun('DELETE FROM operation_stops');await pgRun('DELETE FROM pannes');await pgRun('DELETE FROM pieces');
 const trs={day:'2030-01-02',plannedMinutes:480,stopMinutes:80,idealMinutes:4,good:90,reject:10};
 assert.equal((await req('/api/trs/records/m1','PUT',trs,u)).status,403);
 assert.equal((await req('/api/trs/records/m1','PUT',{...trs,idealMinutes:20},d)).status,400);
 assert.equal((await req('/api/trs/records/m1','PUT',trs,d)).data.result.trs,75);
 assert.equal((await req('/api/trs/records?day=2030-01-02','GET',null,d)).data.records[0].result.trs,75);
 assert.equal((await req('/api/trs/records?day=2030-02-30','GET',null,d)).status,400);

 const mixTrs={day:'2030-01-02',plannedMinutes:100,stopMinutes:20,batches:[{reference:'A',idealMinutes:1,good:30,reject:10},{reference:'B',idealMinutes:2,good:10,reject:10}]};
 assert.equal((await req('/api/trs/records/m1','PUT',mixTrs,d)).data.result.trs,50);
 const mixStored=(await req('/api/trs/records?day=2030-01-02','GET',null,d)).data.records[0];assert.equal(mixStored.batches.length,2);assert.equal(mixStored.result.quality,62.5);
 console.log('✅ TRS API : droits, calcul et saisies incohérentes');

 assert.equal((await req('/api/tv/board')).status,401);
 const emptyBoard=await req('/api/tv/board','GET',null,u);assert.equal(emptyBoard.status,200);assert(emptyBoard.data.machines.every(m=>!m.running.length&&!m.queue.length));
 const tvPiece=await req('/api/pieces','POST',{nom:'TV test',client:'SECRET CLIENT',chuteDispo:true,machineId:'m1',operateurId:'u4',quantitePrevue:10},d);assert.equal(tvPiece.status,201);
 const tvId=tvPiece.data.id, tvOp=(await pgGet('SELECT id FROM operations WHERE pieceId=?', tvId)).id;
 const periodUrl=`/api/planning/periods/${tvId}`;
 const period={debut:'2030-01-02',fin:'2030-01-20',previousDebut:'',previousFin:''};
 assert.equal((await req(periodUrl,'PUT',period,u)).status,403);
 assert.equal((await req(periodUrl,'PUT',{...period,fin:'2030-02-30'},d)).status,400);
 assert.equal((await req(periodUrl,'PUT',{...period,fin:'2029-01-01'},d)).status,400);
 assert.equal((await req(periodUrl,'PUT',period,d)).status,200);
 assert.equal((await req(periodUrl,'PUT',period,d)).status,409);
 const periodView=(await req('/api/planning/calendar','GET',null,d)).data.periods.find(p=>p.pieceId===tvId);
 assert.equal(periodView.debut,period.debut);assert.equal(periodView.fin,period.fin);
 assert(!(await pgGet('SELECT datePlanifiee FROM operations WHERE id=?',tvOp)).datePlanifiee);
 console.log('✅ Période OF : dates, droits, concurrence, persistance et aucune réservation');

 (await pgRun("UPDATE operations SET datePlanifiee='2030-01-02',debutStr='08:00',finStr='09:00' WHERE id=?", tvOp));
 let board=await req('/api/tv/board','GET',null,u);assert(!JSON.stringify(board.data).includes('TV test'));assert(!JSON.stringify(board.data).includes('SECRET CLIENT'));
 (await pgRun('UPDATE pieces SET planningValide=1 WHERE id=?', tvId));
 board=await req('/api/tv/board','GET',null,d);assert.equal(board.status,200);assert(board.data.machines.find(m=>m.id==='m1').queue.some(o=>o.ofId===tvId));assert(!JSON.stringify(board.data).includes('SECRET CLIENT'));
 (await pgRun("UPDATE operations SET statut='En cours', startedAt=0, tempsReelMin=0 WHERE id=?", tvOp));
 await pgRun('INSERT INTO of_suivi_declare (pieceid,quantiteusinee,quantitefinie,quantitelivree,etape,indicationsoperateurs,delaiestime,updatedatms,updatedbyid) VALUES (?,?,?,?,?,?,?,?,?)',tvId,6,4,null,'Sous-traitance','Karim et Ali','',Date.now(),'u1');
 let declaredCalendar=await req('/api/planning/calendar','GET',null,d);const declared=declaredCalendar.data.declarations.find(x=>x.pieceId===tvId);assert(declared);assert.equal(declared.usinees,6);assert.equal(declared.finies,4);assert.equal(declared.livrees,null);assert.equal(declared.resteAFinir,6);assert.equal(declared.resteALivrer,null);assert.equal(declared.operateurs,'Karim et Ali');
 const declaration=declaredCalendar.data.declarations.find(x=>x.pieceId===tvId);
 await pgRun('UPDATE operations SET quantiteBonne=5 WHERE id=?',tvOp);
 assert.equal((await req(`/api/planning/declarations/${tvId}/link`,'POST',{operationId:tvOp,version:declaration.version,quantity:6},d)).status,409);
 await pgRun('UPDATE operations SET quantiteBonne=6 WHERE id=?',tvOp);
 assert.equal((await req(`/api/planning/declarations/${tvId}/link`,'POST',{operationId:tvOp,version:declaration.version,quantity:6},d)).status,200);
 assert.equal(Number((await pgGet('SELECT quantiteBonne FROM operations WHERE id=?',tvOp)).quantiteBonne),6);
 console.log('✅ Rapprochement : divergence refusée, égalité confirmée sans addition');
 let liveCalendar=await req('/api/planning/calendar','GET',null,d);assert(liveCalendar.data.running.some(x=>x.opId===tvOp),'opération en cours visible même sans créneau');assert.equal(liveCalendar.data.running.find(x=>x.opId===tvOp).startedAt,0);
 board=await req('/api/tv/board','GET',null,d);assert(!board.data.machines.find(m=>m.id==='m1').running.length);
 (await pgRun("UPDATE operations SET statut='En cours', startedAt=1, quantiteBonne=3 WHERE id=?", tvOp));(await pgRun('UPDATE pieces SET planningValide=0 WHERE id=?', tvId));(await pgRun('UPDATE machines SET enPanne=1 WHERE id=?', 'm1'));
 board=await req('/api/tv/board','GET',null,d);assert.equal(board.data.machines.find(m=>m.id==='m1').running[0].quantity,3);assert.equal(board.data.machines.find(m=>m.id==='m1').enPanne,1);assert(!board.data.machines.find(m=>m.id==='m1').running[0].published);
 (await pgRun('UPDATE machines SET enPanne=0 WHERE id=?', 'm1'));(await pgRun("UPDATE operations SET statut='Terminée' WHERE id=?",tvOp));liveCalendar=await req('/api/planning/calendar','GET',null,d);assert(!liveCalendar.data.running.some(x=>x.opId===tvOp),'terminée retirée des en cours');(await pgRun('DELETE FROM pieces WHERE id=?', tvId));
 console.log('✅ TV : authentification, données réelles, publication, panne et projection sans client');

 // Saving OF details must not silently rewrite a different operation's assignment.
 const safety=await req('/api/pieces','POST',{nom:'Contrôle gamme',chuteDispo:true,machineId:'m1',operateurId:'u4'},d); assert.equal(safety.status,201);
 const sid=safety.data.id;
 const added=await req(`/api/pieces/${sid}/operations`,'POST',{libelle:'Deuxième étape',machineId:'m2',operateurId:'u4',tempsPrevuMin:60},d); assert.equal(added.status,201);
 const autoStep=await req(`/api/pieces/${sid}/operations`,'POST',{libelle:'Étape automatique',machineTypeRequis:'Fraisage CNC',operateurId:'u4',tempsPrevuMin:30},d);assert.equal(autoStep.status,201);
 assert.equal((await pgGet('SELECT machineTypeRequis FROM operations WHERE id=?', autoStep.data.id)).machineTypeRequis,'Fraisage CNC');
 assert.equal((await pgGet('SELECT m.type FROM operations o JOIN machines m ON m.id=o.machineId WHERE o.id=?', autoStep.data.id)).type,'Fraisage CNC');
 assert.equal((await req(`/api/pieces/${sid}/operations`,'POST',{libelle:'Type erroné',machineTypeRequis:'Inexistant'},d)).status,400);
 const first=(await pgGet('SELECT id FROM operations WHERE pieceId=? ORDER BY ordre LIMIT 1', sid)).id;
 (await pgRun("UPDATE operations SET statut='Terminée' WHERE id=?", first));
 (await pgRun('UPDATE pieces SET machineId=?,planningValide=1,chefValide=1 WHERE id=?', 'm1',sid));
 assert.equal((await req(`/api/pieces/${sid}/chef`,'POST',{matiere:'Acier'},d)).status,200);
 assert.equal((await pgGet('SELECT machineId FROM operations WHERE id=?', added.data.id)).machineId,'m2');
 assert.deepEqual((await pgGet('SELECT planningValide,chefValide FROM pieces WHERE id=?', sid)),{planningValide:0,chefValide:0});
 assert.equal((await req(`/api/pieces/${sid}/chef`,'POST',{quantitePrevue:99},d)).status,409);
 assert.equal((await req(`/api/operations/${first}`,'PUT',{tempsPrevuMin:20},d)).status,409);
 assert.equal((await req(`/api/operations/${first}`,'DELETE',null,d)).status,409);
 (await pgRun("UPDATE operations SET statut='Panne machine' WHERE id=?", added.data.id));
 assert.equal((await req(`/api/operations/${added.data.id}`,'DELETE',null,d)).status,409);
 (await pgRun('DELETE FROM pieces WHERE id=?', sid));
 // Operator and time edits are isolated scenarios until human publication.
 const scenario=await req('/api/pieces','POST',{nom:'Proposition durée',chuteDispo:true,machineId:'m1',operateurId:'u4',quantitePrevue:10,tempsPrevuMin:60},d);assert.equal(scenario.status,201);
 const scenarioId=scenario.data.id;
 for(const action of ['be-validate','chef-validate']) assert.equal((await req(`/api/pieces/${scenarioId}/${action}`,'POST',{},d)).status,200);
 const scenarioOp=(await pgGet('SELECT * FROM operations WHERE pieceId=?', scenarioId));
 const edit={operationId:scenarioOp.id,operateurId:'u5',tempsReglageMin:20,tempsUnitaireMin:3,tempsPrevuMin:60};
 assert.equal((await req('/api/planning/drafts/operation','POST',edit,u)).status,403);
 assert.equal((await req('/api/planning/drafts/operation','POST',{...edit,operateurId:'u1'},d)).status,400);
 assert.equal((await req('/api/planning/drafts/operation','POST',{...edit,tempsUnitaireMin:-1},d)).status,400);
 const scenarioDraft=await req('/api/planning/drafts/operation','POST',edit,d);assert.equal(scenarioDraft.status,201);
 const change=scenarioDraft.data.proposal.changes.find(c=>c.opId===scenarioOp.id);assert(change&&change.detailChanged);assert.equal(change.durationAfter,50);assert.equal(change.operatorAfter,'u5');
 assert.equal((await pgGet('SELECT operateurId FROM operations WHERE id=?', scenarioOp.id)).operateurId,'u4');
 assert.equal((await req(`/api/planning/drafts/${scenarioDraft.data.proposal.id}/publish`,'POST',{},d)).status,200);
 const applied=(await pgGet('SELECT operateurId,tempsPrevuMin,tempsUnitaireMin FROM operations WHERE id=?', scenarioOp.id));
 assert.deepEqual(applied,{operateurId:'u5',tempsPrevuMin:50,tempsUnitaireMin:3});
 (await pgRun("UPDATE operations SET statut='En cours' WHERE id=?", scenarioOp.id));
 assert.equal((await req('/api/planning/drafts/operation','POST',edit,d)).status,400);
 await pgRun('DELETE FROM planning_published_segments WHERE opid=?',scenarioOp.id);
 await pgRun("UPDATE operations SET datePlanifiee='',debutStr='',finStr='',startedAt=? WHERE id=?",Date.now(),scenarioOp.id);
 const runningDraft=await req('/api/planning/drafts','POST',{},d);assert.equal(runningDraft.status,201,JSON.stringify(runningDraft.data));
 const runningItem=runningDraft.data.operations.find(o=>o.opId===scenarioOp.id&&o.running);assert(runningItem&&runningItem.segments.length);
 assert.equal((await req(`/api/planning/drafts/${runningDraft.data.id}/publish`,'POST',{},d)).status,200);
 const runningCalendar=await req('/api/planning/calendar','GET',null,d);
 assert.deepEqual(runningCalendar.data.segments.filter(x=>x.opId===scenarioOp.id).map(({date,start,end})=>({date,start,end})),runningItem.segments.map(({date,start,end})=>({date,start,end})));
 assert.equal((await pgGet('SELECT statut FROM operations WHERE id=?',scenarioOp.id)).statut,'En cours');
 console.log('✅ Créneaux estimés des opérations en cours conservés à la publication sans redémarrage');
 (await pgRun('DELETE FROM pieces WHERE id=?', scenarioId));
 const created=await req('/api/pieces','POST',{nom:'Test planning',chuteDispo:true,machineId:'m1',operateurId:'u4',tempsPrevuMin:1100},d); assert.equal(created.status,201);
 const id=created.data.id; assert.equal((await req(`/api/pieces/${id}/be-validate`,'POST',{},d)).status,200);assert.equal((await req(`/api/pieces/${id}/chef-validate`,'POST',{},d)).status,200);
 const blocked=await req('/api/pieces','POST',{nom:'OF incomplet',chuteDispo:false,machineId:'m2',operateurId:'u4'},d); assert.equal(blocked.status,201);
 assert.equal((await req('/api/planning/drafts','POST',{},u)).status,403);
 const before=await req('/api/state','GET',null,d);const original=before.data.pieces.find(p=>p.id===id); assert.equal(original.planningValide,false);
 const draft=await req('/api/planning/drafts','POST',{},d);assert.equal(draft.status,201); assert(draft.data.blockedPieceIds.includes(blocked.data.id));assert(draft.data.operations[0].segments.length>=2);
 const state=await req('/api/state','GET',null,d);assert.equal(state.data.pieces.find(p=>p.id===id).planningValide,false); // draft is isolated
 const instructionOp=state.data.pieces.find(p=>p.id===id).operations[0].id;
 assert.equal((await req(`/api/operations/${instructionOp}/consigne`,'PUT',{consigne:'Test'},'')).status,401);
 assert.equal((await req(`/api/operations/${instructionOp}/consigne`,'PUT',{consigne:'Test'},u)).status,403);
 assert.equal((await req(`/api/operations/${instructionOp}/consigne`,'PUT',{consigne:'x'.repeat(501)},d)).status,400);
 assert.equal((await req(`/api/operations/${instructionOp}/consigne`,'PUT',{consigne:'Contrôler le bridage'},d)).status,200);
 const operatorState=await req('/api/state','GET',null,u);assert.equal(operatorState.data.pieces.find(p=>p.id===id).operations[0].consigneChef,'Contrôler le bridage');
 assert.equal((await req(`/api/planning/drafts/${draft.data.id}`,'GET',null,d)).data.stale,false);
 // Material estimates are server-calculated, role-gated, and must not mutate stock or planning.
 const material={shape:'rond',materialId:'acier',quantity:10,lengthMm:100,lossMm:3,diameterMm:50};
 assert.equal((await req('/api/material/estimate','POST',material,u)).status,403);
 assert.equal((await req('/api/material/estimate','POST',{...material,quantity:1.5},d)).status,400);
 assert.equal((await req('/api/material/estimate','POST',{...material,lossMm:-1},d)).status,400);
 assert.equal((await req('/api/material/estimate','POST',{...material,shape:'tube',innerDiameterMm:50},d)).status,400);
 const calc=await req('/api/material/estimate','POST',material,d);assert.equal(calc.status,200);assert(Math.abs(calc.data.totalLengthM-1.03)<1e-9);
 const beforeMaterial=await req('/api/state','GET',null,d);
 assert.equal((await req(`/api/pieces/${id}/material-estimate`,'PUT',material,u)).status,403);
 const saveMat=await req(`/api/pieces/${id}/material-estimate`,'PUT',material,d);assert.equal(saveMat.status,200);
 const savedMat=await req(`/api/pieces/${id}/material-estimate`,'GET',null,d);assert.deepEqual(savedMat.data.estimate.inputs,calc.data.inputs);
 const afterMaterial=await req('/api/state','GET',null,d);
 for(const key of ['matiere','chuteDispo','achatFait','planningValide','chefValide','beValide'])assert.deepEqual(afterMaterial.data.pieces.find(p=>p.id===id)[key],beforeMaterial.data.pieces.find(p=>p.id===id)[key]);
 assert.equal((await req(`/api/planning/drafts/${draft.data.id}`,'GET',null,d)).data.stale,false);
 const absence={resourceType:'operator',resourceId:'u4',startDate:'2030-01-01',startTime:'08:00',endDate:'2030-01-01',endTime:'17:00',reason:'Test'};
 assert.equal((await req('/api/planning/unavailability','POST',absence,u)).status,403);
 const addAbsence=await req('/api/planning/unavailability','POST',absence,d);assert.equal(addAbsence.status,201);
 assert.equal((await req(`/api/planning/drafts/${draft.data.id}/publish`,'POST',{},d)).status,409);
 assert.equal((await req(`/api/planning/unavailability/${addAbsence.data.id}`,'DELETE',null,d)).status,200);
 await req('/api/machines/m1','PUT',{nom:'Tour renommé'},d);
 assert.equal((await req(`/api/planning/drafts/${draft.data.id}/publish`,'POST',{},d)).status,409);
 const fresh=await req('/api/planning/drafts','POST',{},d);assert.equal(fresh.status,201);assert(fresh.data.blockedPieceIds.includes(blocked.data.id));
 assert.equal((await req(`/api/planning/drafts/${fresh.data.id}/publish`,'POST',{},u)).status,403);
 const attempts=await Promise.all([req(`/api/planning/drafts/${fresh.data.id}/publish`,'POST',{},d),req(`/api/planning/drafts/${fresh.data.id}/publish`,'POST',{},d)]);assert.equal(attempts.filter(x=>x.status===200).length,1,JSON.stringify(attempts));assert(attempts.some(x=>[404,409].includes(x.status)));const published=attempts.find(x=>x.status===200);assert(published.data.blocked.includes(blocked.data.id));const afterPartial=await req('/api/state','GET',null,d);assert.equal(afterPartial.data.pieces.find(p=>p.id===blocked.data.id).planningValide,false);
 const calendar=await req('/api/planning/calendar','GET',null,d);const actual=calendar.data.segments.filter(x=>x.pieceId===id);assert.deepEqual(actual.map(({date,start,end})=>({date,start,end})),fresh.data.operations[0].segments.map(({date,start,end})=>({date,start,end})));
 const emptyChoice=await req('/api/pieces','POST',{nom:'Choix vides',client:'À préciser',quantitePrevue:4,typeMachine:'Tournage CNC',machineId:'',operateurId:'',delai:'',chuteDispo:true,tempsReglageMin:2,tempsUnitaireMin:3},d);assert.equal(emptyChoice.status,201);
 const emptySaved=await pgGet('SELECT machineId,operateurId,delai FROM pieces WHERE id=?',emptyChoice.data.id);assert(!emptySaved.machineId&&!emptySaved.operateurId&&!emptySaved.delai);
 await pgRun('DELETE FROM pieces WHERE id=?',emptyChoice.data.id);
 console.log('✅ Champs volontairement vides : pas de machine, opérateur ou délai inventé');
 const imposedCreation=await req('/api/pieces','POST',{nom:'Machine expressément choisie',typeMachine:'Tournage CNC',machineId:'m1',operateurId:'',quantitePrevue:4,tempsReglageMin:2,tempsUnitaireMin:3},d);assert.equal(imposedCreation.status,201);
 const imposedOp=await pgGet('SELECT machineId,machineTypeRequis FROM operations WHERE pieceId=?',imposedCreation.data.id);assert.equal(imposedOp.machineId,'m1');assert.equal(imposedOp.machineTypeRequis,'');await pgRun('DELETE FROM pieces WHERE id=?',imposedCreation.data.id);
 console.log('✅ Machine choisie explicitement conservée pour le planning');
 const typedCreation=await req('/api/pieces','POST',{nom:'Type dès création',typeMachine:'Tournage CNC',chuteDispo:true,operateurId:'u4'},d);assert.equal(typedCreation.status,201);
 const typedState=await req('/api/state','GET',null,d);assert.equal(typedState.data.pieces.find(p=>p.id===typedCreation.data.id).operations[0].machineTypeRequis,'Tournage CNC');
 assert.equal((await req('/api/pieces','POST',{nom:'Type inexistant',typeMachine:'Type inconnu'},d)).status,400);
 const moving=actual[0].opId;const dayToMove=new Date(actual.at(-1).date+'T00:00:00Z');dayToMove.setUTCDate(dayToMove.getUTCDate()+14);
 while(!calendar.data.settings.workDays.includes(dayToMove.getUTCDay()))dayToMove.setUTCDate(dayToMove.getUTCDate()+1);
 const moveRequest={operationId:moving,startDate:dayToMove.toISOString().slice(0,10),startTime:calendar.data.settings.shiftStart};
 assert.equal((await req('/api/planning/drafts/move','POST',moveRequest,u)).status,403);
 const manual=await req('/api/planning/drafts/move','POST',moveRequest,d);assert.equal(manual.status,201);
 assert.equal(manual.data.proposal.operations.find(o=>o.opId===moving).segments[0].date,moveRequest.startDate);
 const comparison=manual.data.proposal.changes.find(c=>c.opId===moving);assert(comparison);assert.deepEqual(comparison.beforeSlots,actual.map(({date,start,end})=>({date,start,end})));assert(comparison.before.includes(actual.at(-1).date));assert.equal(comparison.afterSlots[0].date,moveRequest.startDate);
 const stillOld=await req('/api/planning/calendar','GET',null,d);assert.equal(stillOld.data.segments.find(x=>x.opId===moving).date,actual[0].date);
 const nextDay=new Date(dayToMove);nextDay.setUTCDate(nextDay.getUTCDate()+7);
 const movedAgain=await req('/api/planning/drafts/move','POST',{...moveRequest,draftId:manual.data.proposal.id,startDate:nextDay.toISOString().slice(0,10)},d);assert.equal(movedAgain.status,201);
 assert.notEqual(movedAgain.data.proposal.id,manual.data.proposal.id);
 assert.deepEqual(movedAgain.data.proposal.operations.filter(o=>o.opId!==moving),manual.data.proposal.operations.filter(o=>o.opId!==moving));
 const originalDraft=await req(`/api/planning/drafts/${manual.data.proposal.id}`,'GET',null,d);assert.equal(originalDraft.data.operations.find(o=>o.opId===moving).segments[0].date,moveRequest.startDate);
 const firstSlot=actual[0];
 const conflictAdded=await req('/api/planning/unavailability','POST',{resourceType:'machine',resourceId:firstSlot.machineId,startDate:firstSlot.date,startTime:firstSlot.start,endDate:firstSlot.date,endTime:firstSlot.end,reason:'Test conflit'},d);assert.equal(conflictAdded.status,201);
 assert.equal((await req('/api/planning/drafts/move','POST',{...moveRequest,draftId:manual.data.proposal.id},d)).status,409);
 const listed=await req('/api/planning/unavailability','GET',null,d);assert(listed.data.items.find(x=>x.id===conflictAdded.data.id).conflicts.some(x=>x.pieceId===id));
 const stillPublished=await req('/api/state','GET',null,d);assert.equal(stillPublished.data.pieces.find(p=>p.id===id).planningValide,true);
 assert.equal((await req(`/api/planning/unavailability/${conflictAdded.data.id}`,'DELETE',null,d)).status,200);
 assert.equal((await req(`/api/planning/drafts/${fresh.data.id}/publish`,'POST',{},d)).status,404);
 assert.equal((await req('/api/planning/copilot','POST',{question:'État atelier'},d)).status,503);
 assert.equal((await req('/api/chef/briefing','POST',{},u)).status,403);assert.equal((await req('/api/chef/briefing','POST',{},d)).status,503);
 let mockAnswer={answer:'Je prépare une proposition.',action:'prioritize',pieceId:id};
 let mockUsage=null,lastPrompt='',mockDelay=0;
 const fake=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{try{lastPrompt=(JSON.parse(body).messages||[]).map(m=>typeof m.content==='string'?m.content:(m.content||[]).map(x=>x.text||'').join(' ')).join('\n')}catch{}setTimeout(()=>{response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({choices:[{message:{content:typeof mockAnswer==='function'?JSON.stringify(mockAnswer(lastPrompt)):typeof mockAnswer==='string'?mockAnswer:JSON.stringify(mockAnswer)},finish_reason:'stop'}],...(mockUsage?{usage:mockUsage}:{})}));},mockDelay);});});
 await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
 try {
   const settings=await req('/api/admin/ai-settings','PUT',{provider:'custom',baseUrl:`http://127.0.0.1:${fake.address().port}`,model:'mock'},d);assert.equal(settings.status,200);
   assert.equal((await req('/api/planning/copilot','POST',{question:'avance cet OF'},u)).status,403);
   assert.equal((await req('/api/direction/assistant','POST',{question:'test'},u)).status,403);
   assert.equal((await req('/api/direction/assistant','POST',{question:''},d)).status,400);
   const beforeDirection=(await pgAll('SELECT id,planningValide FROM pieces ORDER BY id'));
   mockAnswer={answer:'Vérifiez les pannes enregistrées.'};mockUsage={prompt_tokens:5,completion_tokens:3,total_tokens:8};
   const directionReply=await req('/api/direction/assistant','POST',{question:'Quoi vérifier ?',history:[{role:'user',text:'Bonjour'}]},d);
   assert.equal(directionReply.status,200);assert.equal(directionReply.data.answer,'Vérifiez les pannes enregistrées.');assert(lastPrompt.includes('Bonjour'));assert(!lastPrompt.includes('SECRET CLIENT'));
   assert.deepEqual((await pgAll('SELECT id,planningValide FROM pieces ORDER BY id')),beforeDirection);
   assert((await req('/api/admin/ai-usage','GET',null,d)).data.users.find(x=>x.id==='u1').totalTokens>=8);
   console.log('✅ Assistant Direction : droits, contexte, lecture seule et comptage IA');

   const historic=await req('/api/pieces','POST',{nom:'Archives broche test',client:'CLIENT-SECRET-ARCHIVE',chuteDispo:true,machineId:'m1',operateurId:'u4'},d);assert.equal(historic.status,201);
   (await pgRun("UPDATE pieces SET statut='Clôturé',archived=1 WHERE id=?", historic.data.id));
   mockAnswer=prompt=>prompt.includes('outil de recherche historique, données')?{answer:'Historique trouvé.',action:'prioritize',pieceId:historic.data.id}:{answer:'Recherche en cours.',action:'search_history',searchText:'broche test',page:0};
   const searched=await req('/api/direction/assistant','POST',{question:'Cherche dans les archives'},d);
   assert.equal(searched.status,200);assert.equal(searched.data.answer,'Historique trouvé.');assert.equal(searched.data.toolCoverage.total,1);assert.equal(searched.data.proposal,null);assert(lastPrompt.includes('Archives broche test'));assert(!lastPrompt.includes('CLIENT-SECRET-ARCHIVE'));
   (await pgRun('DELETE FROM pieces WHERE id=?', historic.data.id));
   console.log('✅ Recherche historique IA : données cadrées, sans finance ni action cachée');

   mockAnswer={answer:'Je prépare un brouillon.',action:'prioritize',pieceId:id,pieceIds:[id,'faux'],machineIds:['m1','faux']};
   const aiDraft=await req('/api/direction/assistant','POST',{question:`Prépare un brouillon pour ${id}`},d);
   assert.equal(aiDraft.status,200);assert(aiDraft.data.proposal?.id);assert.deepEqual(aiDraft.data.pieceIds,[id]);assert.deepEqual(aiDraft.data.machineIds,['m1']);
   assert.deepEqual((await pgAll('SELECT id,planningValide FROM pieces ORDER BY id')),beforeDirection);
   mockAnswer={answer:'Une idée',action:'reassign',operationId:'inexistant',machineId:'m1'};
   const invalidAi=await req('/api/direction/assistant','POST',{question:'Prépare une réaffectation'},d);assert.equal(invalidAi.status,200);assert(!invalidAi.data.proposal);assert(invalidAi.data.actionError);
   console.log('✅ Assistant Direction : brouillon contrôlé, IDs vérifiés, aucune publication');

   mockAnswer={answer:'Adaptation proposée.',action:'adapt'};const adaptAi=await req('/api/direction/assistant','POST',{question:'Prépare une adaptation'},d);assert(adaptAi.data.proposal?.id);assert.deepEqual((await pgAll('SELECT id,planningValide FROM pieces ORDER BY id')),beforeDirection);
   mockAnswer={answer:'Proposition.',action:'operation_edit',operationId:moving,operateurId:'u4',tempsReglageMin:null,tempsUnitaireMin:1,tempsPrevuMin:60};const incompleteEdit=await req('/api/direction/assistant','POST',{question:'Modifie le temps'},d);assert(!incompleteEdit.data.proposal);assert(incompleteEdit.data.actionError);
   console.log('✅ Adaptation IA en brouillon et refus des temps manquants');


   mockAnswer={answer:'Voici la consigne.',action:'instruction',operationId:moving,instructionText:'Contrôler le diamètre.'};
   const beforeInstruction=(await pgGet('SELECT consigneChef FROM operations WHERE id=?', moving)).consigneChef;
   const aiInstruction=await req('/api/direction/assistant','POST',{question:'Prépare cette consigne'},d);assert.equal(aiInstruction.status,200);assert(aiInstruction.data.instruction);
   assert.equal((await pgGet('SELECT consigneChef FROM operations WHERE id=?', moving)).consigneChef,beforeInstruction);
   assert.equal((await req('/api/direction/confirm-instruction','POST',aiInstruction.data.instruction,u)).status,403);
   assert.equal((await req('/api/direction/confirm-instruction','POST',{...aiInstruction.data.instruction,text:'texte modifié'},d)).status,409);
   assert.equal((await req('/api/direction/confirm-instruction','POST',aiInstruction.data.instruction,d)).status,200);
   assert.equal((await pgGet('SELECT consigneChef FROM operations WHERE id=?', moving)).consigneChef,'Contrôler le diamètre.');
   assert.equal((await req('/api/direction/confirm-instruction','POST',aiInstruction.data.instruction,d)).status,409);
   console.log('✅ Consigne IA : aperçu, droits, texte exact, confirmation et anti-rejeu');

   const purchasePiece=await req('/api/pieces','POST',{nom:'Matière test',chuteDispo:false,machineId:'m1',operateurId:'u4'},d);assert.equal(purchasePiece.status,201);
   mockAnswer={answer:'Voici la validation matière.',action:'confirm_purchase',pieceId:purchasePiece.data.id};
   const aiPurchase=await req('/api/direction/assistant','POST',{question:'Prépare la validation matière'},d);assert(aiPurchase.data.purchase);
   assert.equal((await pgGet('SELECT achatFait FROM pieces WHERE id=?', purchasePiece.data.id)).achatFait,0);
   assert.equal((await req('/api/direction/confirm-purchase','POST',aiPurchase.data.purchase,u)).status,403);
   assert.equal((await req('/api/direction/confirm-purchase','POST',aiPurchase.data.purchase,d)).status,200);
   assert.equal((await pgGet('SELECT achatFait FROM pieces WHERE id=?', purchasePiece.data.id)).achatFait,1);
   assert.equal((await req('/api/direction/confirm-purchase','POST',aiPurchase.data.purchase,d)).status,409);
   (await pgRun('DELETE FROM pieces WHERE id=?', purchasePiece.data.id));
   console.log('✅ Achat matière IA : aperçu, droits et confirmation unique');

   const priorityPiece=await req('/api/pieces','POST',{nom:'Priorité test',chuteDispo:true,machineId:'m1',operateurId:'u4'},d);assert.equal(priorityPiece.status,201);
   mockAnswer={answer:'Modification prête.',action:'of_priority',pieceId:priorityPiece.data.id,urgence:'Urgent',delai:'2031-01-07'};
   let priorityPreview=await req('/api/direction/assistant','POST',{question:'Prépare priorité et délai'},d);assert(priorityPreview.data.ofPriority);
   assert.notEqual((await pgGet('SELECT urgence FROM pieces WHERE id=?', priorityPiece.data.id)).urgence,'Urgent');
   assert.equal((await req('/api/direction/confirm-of-priority','POST',priorityPreview.data.ofPriority,u)).status,403);
   assert.equal((await req('/api/direction/confirm-of-priority','POST',priorityPreview.data.ofPriority,d)).status,200);
   assert.deepEqual((await pgGet('SELECT urgence,delai,planningValide,chefValide FROM pieces WHERE id=?', priorityPiece.data.id)),{urgence:'Urgent',delai:'2031-01-07',planningValide:0,chefValide:0});
   assert.equal((await req('/api/direction/confirm-of-priority','POST',priorityPreview.data.ofPriority,d)).status,409);
   (await pgRun('DELETE FROM pieces WHERE id=?', priorityPiece.data.id));console.log('✅ Priorité IA : aperçu, confirmation et invalidation du planning');





   const chef=(await req('/api/login','POST',{username:'chef',password:'1234'})).data.token;assert(chef);
   const pending=(await req('/api/pieces','POST',{nom:'OF à confirmer',client:'Client essai',chuteDispo:true,machineId:'m1',operateurId:'u4'},chef));assert.equal(pending.status,201);const pendingId=pending.data.id;
   mockAnswer={answer:'Voici l’aperçu.',action:'approve_of',pieceId:pendingId};
   let preview=await req('/api/direction/assistant','POST',{question:`Prépare validation ${pendingId}`},d);assert.equal(preview.status,200);assert.equal(preview.data.approval.id,pendingId);assert.equal((await pgGet('SELECT validationDirection FROM pieces WHERE id=?', pendingId)).validationDirection,0);
   assert.equal((await req('/api/direction/confirm-approval','POST',preview.data.approval,chef)).status,403);
   (await pgRun('UPDATE pieces SET nom=? WHERE id=?', 'Modifié',pendingId));assert.equal((await req('/api/direction/confirm-approval','POST',preview.data.approval,d)).status,409);
   preview=await req('/api/direction/assistant','POST',{question:`Prépare validation ${pendingId}`},d);
   assert.equal((await req('/api/direction/confirm-approval','POST',preview.data.approval,d)).status,200);
   assert.equal((await pgGet('SELECT validationDirection FROM pieces WHERE id=?', pendingId)).validationDirection,1);
   assert.equal((await req('/api/direction/confirm-approval','POST',preview.data.approval,d)).status,409);
   (await pgRun('DELETE FROM pieces WHERE id=?', pendingId));
   console.log('✅ Validation OF assistant : aperçu, rôle, changement concurrent, confirmation et anti-rejeu');

   assert.equal((await req('/api/admin/ai-usage','GET',null,chef)).status,403);
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:-1},d)).status,400);
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:20},d)).status,200);
   mockUsage={prompt_tokens:10,completion_tokens:5,total_tokens:15};mockAnswer={answer:'Réponse du copilote',action:'none'};
   const firstChat=await req('/api/planning/copilot','POST',{question:'Deuxième question',history:[{role:'user',text:'Première question'},{role:'assistant',text:'Première réponse'}]},chef);
   assert.equal(firstChat.status,200);assert(lastPrompt.includes('Première question'));assert(lastPrompt.includes('Première réponse'));
   const usage1=(await req('/api/admin/ai-usage','GET',null,d)).data.users.find(x=>x.id==='u3');assert.equal(usage1.totalTokens,15);assert.equal(usage1.inputTokens,10);assert.equal(usage1.outputTokens,5);
   assert.equal((await req('/api/planning/copilot','POST',{question:'Encore'},chef)).status,200); // last call may exceed threshold
   assert.equal((await req('/api/planning/copilot','POST',{question:'Bloqué'},chef)).status,429);
   const usage2=(await req('/api/admin/ai-usage','GET',null,d)).data.users.find(x=>x.id==='u3');assert.equal(usage2.totalTokens,30);assert.equal(usage2.calls,2);
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:0},d)).status,200);
   mockUsage=null;mockAnswer={answer:'Test inconnu',action:'none'};
   assert.equal((await req('/api/planning/copilot','POST',{question:'Sans usage'},chef)).status,200);
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:1000},d)).status,200);
   assert.equal((await req('/api/planning/copilot','POST',{question:'Bloqué si inconnu'},chef)).status,429);
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:0},d)).status,200);
   (await pgRun('DELETE FROM ai_daily_usage WHERE userId=?', 'u3'));
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:1000},d)).status,200);
   mockUsage={prompt_tokens:10,completion_tokens:5,total_tokens:15};mockDelay=150;
   const simultaneous=await Promise.all([req('/api/planning/copilot','POST',{question:'Première requête'},chef),req('/api/planning/copilot','POST',{question:'Deuxième requête'},chef)]);
   assert.deepEqual(simultaneous.map(x=>x.status).sort(),[200,429]);mockDelay=0;mockUsage=null;
   assert.equal((await req('/api/admin/ai-usage/u3/limit','PUT',{dailyLimit:0},d)).status,200);
   mockAnswer={answer:'Je prépare une proposition.',action:'prioritize',pieceId:id};
   const brief=await req('/api/chef/briefing','POST',{},d);assert.equal(brief.status,200);assert.equal(brief.data.answer,'Je prépare une proposition.');
   const beforeAi=await req('/api/state','GET',null,d);
   const ai=await req('/api/planning/copilot','POST',{question:`avance ${id}`},d);assert.equal(ai.status,200);assert(ai.data.proposal && ai.data.proposal.id);
   const afterAi=await req('/api/state','GET',null,d);
   assert.deepEqual(afterAi.data.pieces.find(p=>p.id===id).operations.map(o=>[o.datePlanifiee,o.debutStr,o.finStr]),beforeAi.data.pieces.find(p=>p.id===id).operations.map(o=>[o.datePlanifiee,o.debutStr,o.finStr]));
   // Historical AI proposals must be grounded in a real, comparable completed operation.
   const targetRecord=(await pgGet('SELECT o.*,p.quantitePrevue FROM operations o JOIN pieces p ON p.id=o.pieceId WHERE o.pieceId=? LIMIT 1', id));
   const historyOf=await req('/api/pieces','POST',{nom:'Historique comparable',chuteDispo:true,machineId:'m1',operateurId:'u5',quantitePrevue:targetRecord.quantitePrevue},d);assert.equal(historyOf.status,201);
   const historyOp=(await pgGet('SELECT id FROM operations WHERE pieceId=? LIMIT 1', historyOf.data.id)).id;
   (await pgRun("UPDATE operations SET libelle=?,statut='Terminée',tempsReelMin=75,quantiteBonne=?,operateurId='u5' WHERE id=?", targetRecord.libelle,targetRecord.quantitePrevue,historyOp));
   mockAnswer={answer:'Proposition historique',action:'historical_operation',operationId:targetRecord.id,referenceOperationId:historyOp};
   const historical=await req('/api/planning/copilot','POST',{question:`Propose opérateur et durée pour ${id} selon historique`},d);
   assert.equal(historical.status,200);assert(historical.data.proposal);assert(historical.data.answer.includes(historyOf.data.id));
   assert.equal(historical.data.proposal.operationEdit.operateurId,'u5');assert.equal(historical.data.proposal.operationEdit.tempsPrevuMin,75);
   assert.equal((await pgGet('SELECT operateurId FROM operations WHERE id=?', targetRecord.id)).operateurId,targetRecord.operateurId);
   (await pgRun('UPDATE operations SET quantiteBonne=? WHERE id=?', targetRecord.quantitePrevue+1,historyOp));
   const incompatible=await req('/api/planning/copilot','POST',{question:'Propose selon historique'},d);assert.equal(incompatible.status,200);assert.equal(incompatible.data.proposal,null);
   mockAnswer={answer:'Fausse référence',action:'historical_operation',operationId:targetRecord.id,referenceOperationId:'id-inventé'};
   assert.equal((await req('/api/planning/copilot','POST',{question:'Propose selon historique'},d)).data.proposal,null);
   (await pgRun('DELETE FROM pieces WHERE id=?', historyOf.data.id));
   mockAnswer={answer:'Je ne sais pas.',action:'none'};
   assert.equal((await req('/api/planning/copilot','POST',{question:'Question simple'},d)).data.proposal,null);
   mockAnswer={answer:'Essai.',action:'reassign',operationId:'inexistant',machineId:'m1'};
   const hallucination=await req('/api/planning/copilot','POST',{question:'Déplace'},d);assert.equal(hallucination.status,200);assert.equal(hallucination.data.proposal,null);
   mockAnswer='réponse invalide';assert.equal((await req('/api/planning/copilot','POST',{question:'Test erreur'},d)).status,502);
 } finally {await new Promise(resolve=>fake.close(resolve));}
 // Machine reassignment is a preview until confirmed; type mismatch is rejected.
 const newMachine=await req('/api/machines','POST',{nom:'Tour CNC supplémentaire',type:'Tournage CNC'},d);assert.equal(newMachine.status,201);
 const beforeMove=await req('/api/state','GET',null,d);const movingOp=beforeMove.data.pieces.find(p=>p.id===id).operations[0].id;
 (await pgRun("UPDATE operations SET machineTypeRequis='Tournage CNC' WHERE id=?", movingOp));
 assert.equal((await req('/api/planning/drafts/reassign','POST',{operationId:movingOp,machineId:'m2'},d)).status,400);
 assert.equal((await req('/api/planning/drafts/reassign','POST',{operationId:movingOp,machineId:newMachine.data.id},u)).status,403);
 const move=await req('/api/planning/drafts/reassign','POST',{operationId:movingOp,machineId:newMachine.data.id},d);assert.equal(move.status,201);
 assert(move.data.proposal.changes.some(c=>c.opId===movingOp&&c.machineAfter===newMachine.data.id));
 const beforeConfirm=await req('/api/state','GET',null,d);assert.equal(beforeConfirm.data.pieces.find(p=>p.id===id).operations[0].machineId,'m1');
 assert.equal((await req(`/api/planning/drafts/${move.data.proposal.id}/publish`,'POST',{},d)).status,200);
 const afterConfirm=await req('/api/state','GET',null,d);assert.equal(afterConfirm.data.pieces.find(p=>p.id===id).operations[0].machineId,newMachine.data.id);
 assert.equal(afterConfirm.data.pieces.find(p=>p.id===id).operations[0].machineTypeRequis,''); // explicit machine remains imposed in later calculations
 // Les disponibilités sont contrôlées et un opérateur ne démarre pas deux machines à la fois.
 const p2=await req('/api/pieces','POST',{nom:'Autre machine',chuteDispo:true,machineId:'m2',operateurId:'u4',tempsPrevuMin:40},d);assert.equal(p2.status,201);
 assert.equal((await req(`/api/pieces/${p2.data.id}/be-validate`,'POST',{},d)).status,200);
 assert.equal((await req(`/api/pieces/${p2.data.id}/chef-validate`,'POST',{},d)).status,200);
 const parallelDraft=await req('/api/planning/drafts','POST',{},d);assert.equal(parallelDraft.status,201);
 assert.equal((await req(`/api/planning/drafts/${parallelDraft.data.id}/publish`,'POST',{},d)).status,200);
 const newRevision=await req(`/api/pieces/${p2.data.id}/be-files`,'POST',{categorie:'plan',filename:'plan-test.pdf',base64:Buffer.from('%PDF-test').toString('base64')},d);assert.equal(newRevision.status,201);
 let invalidated=await req('/api/state','GET',null,d);const changed=invalidated.data.pieces.find(p=>p.id===p2.data.id);assert.equal(changed.beValide,false);assert.equal(changed.planningValide,false);
 assert.equal((await req(`/api/pieces/${p2.data.id}/be-validate`,'POST',{},d)).status,200);
 const republish=await req('/api/planning/drafts','POST',{},d);assert.equal((await req(`/api/planning/drafts/${republish.data.id}/publish`,'POST',{},d)).status,200);
 const ready=await req('/api/state','GET',null,d);
 const opA=ready.data.pieces.find(p=>p.id===id).operations[0].id, opB=ready.data.pieces.find(p=>p.id===p2.data.id).operations[0].id;
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Algiers',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const nowAbsence=await req('/api/planning/unavailability','POST',{resourceType:'machine',resourceId:newMachine.data.id,startDate:day,startTime:'00:00',endDate:day,endTime:'23:59',reason:'Entretien'},d);assert.equal(nowAbsence.status,201);
 assert.equal((await req(`/api/operations/${opA}/start`,'POST',{},u)).status,400);
 assert.equal((await req(`/api/planning/unavailability/${nowAbsence.data.id}`,'DELETE',null,d)).status,200);
 assert.equal((await req(`/api/operations/${opA}/start`,'POST',{},u)).status,200);
 assert.equal((await req(`/api/operations/${opA}/consigne`,'PUT',{consigne:'Contrôler la pièce en cours'},d)).status,200);
 assert.equal((await req(`/api/operations/${opB}/start`,'POST',{},u)).status,409);
 assert.equal((await req(`/api/operations/${opA}`,'PUT',{machineId:'m2'},d)).status,409);
 // Une ancienne donnée incohérente bloque toujours la publication.
 await pgRun("UPDATE operations SET statut='En cours' WHERE id=?",opB);
 const conflictDraft=await req('/api/planning/drafts','POST',{},d);assert(conflictDraft.data.fatal.length>0);
 assert.equal((await req(`/api/operations/${opB}/pause`,'POST',{},u)).status,200);
 assert.equal((await req(`/api/operations/${opA}/pause`,'POST',{},u)).status,200);
 const concurrent=await Promise.all([req(`/api/operations/${opA}/start`,'POST',{},u),req(`/api/operations/${opB}/start`,'POST',{},u)]);assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,409]);
 const started=concurrent[0].status===200?opA:opB;assert.equal((await req(`/api/operations/${started}/pause`,'POST',{},u)).status,200);
 assert.equal((await req(`/api/operations/${opA}/start`,'POST',{},u)).status,200);
 // A requested machine type is stored and automatically assigned only in the draft.
 const third=await req('/api/machines','POST',{nom:'Tour libre',type:'Tournage CNC'},d);assert.equal(third.status,201);
 const autoPiece=await req('/api/pieces','POST',{nom:'Sélection type',chuteDispo:true,machineId:'m1',operateurId:'u4',tempsPrevuMin:60},d);assert.equal(autoPiece.status,201);
 let st=await req('/api/state','GET',null,d);const autoOp=st.data.pieces.find(p=>p.id===autoPiece.data.id).operations[0].id;
 assert.equal((await req(`/api/operations/${autoOp}`,'PUT',{machineTypeRequis:'Type inconnu'},d)).status,400);
 assert.equal((await req(`/api/operations/${autoOp}`,'PUT',{machineTypeRequis:'Tournage CNC'},u)).status,403);
 assert.equal((await req(`/api/operations/${autoOp}`,'PUT',{machineTypeRequis:'Tournage CNC'},d)).status,200);
 assert.equal((await req(`/api/pieces/${autoPiece.data.id}/be-validate`,'POST',{},d)).status,200);
 assert.equal((await req(`/api/pieces/${autoPiece.data.id}/chef-validate`,'POST',{},d)).status,200);
 assert.equal((await req('/api/machines/m1','PUT',{enPanne:true},d)).status,200);
 const autoDraft=await req('/api/planning/drafts','POST',{},d);assert.equal(autoDraft.status,201);
 const selected=autoDraft.data.operations.find(o=>o.opId===autoOp);assert(selected);assert.notEqual(selected.machineId,'m1');
 st=await req('/api/state','GET',null,d);assert.equal(st.data.pieces.find(p=>p.id===autoPiece.data.id).operations[0].machineId,'m1');
 {const pub=await req(`/api/planning/drafts/${autoDraft.data.id}/publish`,'POST',{},d);assert.equal(pub.status,200,JSON.stringify(pub.data));}
 st=await req('/api/state','GET',null,d);assert.equal(st.data.pieces.find(p=>p.id===autoPiece.data.id).operations[0].machineId,selected.machineId);
 console.log('✅ Test intégration brouillon, droits, concurrence et publication réussi');
} catch(e){console.error(e);process.exitCode=1;} finally{try{if(sql)await sql.end()}catch{}; try{proc.kill()}catch{}; try{await dropTestDb(testDb&&testDb.name)}catch{}; fs.rmSync(uploadDir,{recursive:true,force:true});}})();
