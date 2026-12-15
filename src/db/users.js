// User reads shared by sign-in and authorization. PostgreSQL backend is prepared
// and tested locally; selection stays SQLite until the complete migration is ready.
function sqliteUsers({queryOne}){
 return {
  async byUsername(username){return queryOne('SELECT id,nom,username,role,actif,passwordHash FROM users WHERE username=?',[username]);},
  async activeIdentity(id){return queryOne('SELECT id,nom,username,role,actif FROM users WHERE id=?',[id]);}
 };
}
function postgresUsers(db){
 return {
  async byUsername(username){return (await db.query('SELECT id,nom,username,role,actif,passwordhash AS "passwordHash" FROM users WHERE username=$1',[username])).rows[0];},
  async activeIdentity(id){return (await db.query('SELECT id,nom,username,role,actif FROM users WHERE id=$1',[id])).rows[0];}
 };
}
module.exports={sqliteUsers,postgresUsers};
