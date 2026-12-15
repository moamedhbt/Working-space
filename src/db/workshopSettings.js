// Storage-independent workshop hours. SQLite remains the active backend until
// the rest of the application supports asynchronous PostgreSQL queries.
const defaults=()=>({workDays:[0,1,2,3,4],shiftStart:'08:00',shiftEnd:'17:00'});
function parseSettings(rows){
 const map=Object.create(null);for(const row of rows)map[row.key]=row.value;
 const result=defaults();try{if(map.workDays)result.workDays=JSON.parse(map.workDays)}catch{}
 result.shiftStart=map.shiftStart||result.shiftStart;result.shiftEnd=map.shiftEnd||result.shiftEnd;return result;
}
function entries(settings){const list=[];if(Array.isArray(settings.workDays))list.push(['workDays',JSON.stringify(settings.workDays)]);if(settings.shiftStart)list.push(['shiftStart',settings.shiftStart]);if(settings.shiftEnd)list.push(['shiftEnd',settings.shiftEnd]);return list;}
function sqliteWorkshopSettings({queryAll,runSql,transaction}){return {
 get(){return parseSettings(queryAll('SELECT key, value FROM atelier_settings'));},
 save(settings){transaction(()=>{for(const entry of entries(settings))runSql('INSERT INTO atelier_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',entry)});}
};}
function postgresWorkshopSettings(db){return {
 async get(){return parseSettings((await db.query('SELECT key,value FROM atelier_settings')).rows)},
 async save(settings){await db.transaction(async tx=>{for(const entry of entries(settings))await tx.query('INSERT INTO atelier_settings (key,value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',entry)});}
};}
module.exports={sqliteWorkshopSettings,postgresWorkshopSettings};
