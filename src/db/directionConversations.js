// Persistence boundary for the Director's text-only conversation history.
// PostgreSQL implementation is tested independently and is not enabled in the app yet.
function sqliteConversations({queryAll,runSql,transaction}) {
 return {
  async list(userId){const rows=queryAll('SELECT id FROM direction_conversations WHERE userId=? ORDER BY updatedAtMs DESC LIMIT 50',[userId]);return rows.map(({id})=>({id,messages:queryAll('SELECT role,text FROM direction_conversation_messages WHERE userId=? AND conversationId=? ORDER BY seq DESC LIMIT 200',[userId,id]).reverse()}));},
  async save(userId,id,question,answer,now=Date.now()) {transaction(()=>{runSql('INSERT INTO direction_conversations (userId,id,updatedAtMs) VALUES (?,?,?) ON CONFLICT(userId,id) DO UPDATE SET updatedAtMs=excluded.updatedAtMs',[userId,id,now]);for(const [role,text] of [['user',question],['assistant',answer]])runSql('INSERT INTO direction_conversation_messages (userId,conversationId,role,text,createdAtMs) VALUES (?,?,?,?,?)',[userId,id,role,text,now]);});}
 };
}
function postgresConversations(db){
 return {
  async list(userId){const rows=(await db.query('SELECT id FROM direction_conversations WHERE userid=$1 ORDER BY updatedatms DESC LIMIT 50',[userId])).rows;const chats=[];for(const {id} of rows){const messages=(await db.query('SELECT role,text FROM direction_conversation_messages WHERE userid=$1 AND conversationid=$2 ORDER BY seq DESC LIMIT 200',[userId,id])).rows.reverse();chats.push({id,messages});}return chats;},
  async save(userId,id,question,answer,now=Date.now()){await db.transaction(async tx=>{await tx.query('INSERT INTO direction_conversations (userid,id,updatedatms) VALUES ($1,$2,$3) ON CONFLICT(userid,id) DO UPDATE SET updatedatms=excluded.updatedatms',[userId,id,now]);for(const [role,text] of [['user',question],['assistant',answer]])await tx.query('INSERT INTO direction_conversation_messages (userid,conversationid,role,text,createdatms) VALUES ($1,$2,$3,$4,$5)',[userId,id,role,text,now]);});}
 };
}
module.exports={sqliteConversations,postgresConversations};
