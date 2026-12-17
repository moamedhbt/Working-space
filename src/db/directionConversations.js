// Persistance de l'historique des conversations texte du directeur (PostgreSQL).
// Seul le texte est conservé : les cartes d'action historiques ne sont jamais restaurées,
// pour qu'une ancienne validation ne puisse pas être rejouée.
const { queryAll, queryOne, runSql, transaction } = require('./database');

async function list(userId) {
  const rows = await queryAll('SELECT id, title, updatedatms FROM direction_conversations WHERE userid = ? ORDER BY updatedatms DESC LIMIT 50', [userId]);
  const chats = [];
  for (const { id, title, updatedAtMs } of rows) {
    const messages = await queryAll(
      'SELECT role, text FROM direction_conversation_messages WHERE userid = ? AND conversationid = ? ORDER BY seq DESC LIMIT 200',
      [userId, id]
    );
    chats.push({ id, title, updatedAtMs: Number(updatedAtMs), messages: messages.reverse() });
  }
  return chats;
}

async function save(userId, id, question, answer, now = Date.now()) {
  await transaction(async () => {
    await runSql(
      'INSERT INTO direction_conversations (userid, id, updatedatms) VALUES (?,?,?) ON CONFLICT (userid, id) DO UPDATE SET updatedatms=excluded.updatedatms',
      [userId, id, now]
    );
    for (const [role, text] of [['user', question], ['assistant', answer]]) {
      await runSql(
        'INSERT INTO direction_conversation_messages (userid, conversationid, role, text, createdatms) VALUES (?,?,?,?,?)',
        [userId, id, role, text, now]
      );
    }
  });
}

async function rename(userId, id, title) {
  return !!(await queryOne('UPDATE direction_conversations SET title = ? WHERE userid = ? AND id = ? RETURNING id', [title, userId, id]));
}
async function remove(userId, id) {
  return !!(await queryOne('DELETE FROM direction_conversations WHERE userid = ? AND id = ? RETURNING id', [userId, id]));
}

module.exports = { list, save, rename, remove };
