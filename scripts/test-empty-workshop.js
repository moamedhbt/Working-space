const assert = require('assert');
const {spawn} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-empty-'));
  const env = {...process.env, DATA_DIR: dir, PORT: '3521', APP_SECRET: 'isolated-test-secret', BACKUP_GITHUB_AUTO: '0', BACKUP_GITHUB_RESTORE: '0'};
  delete env.SEED_DEMO_DATA; delete env.DB_FILE; delete env.UPLOADS_DIR;
  async function run() {
    const proc = spawn(process.execPath, ['src/server.js'], {cwd:path.join(__dirname,'..'),env,stdio:'ignore'});
    try {
      let ready=false;
      for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:3521/api/tv')).ok){ready=true;break;}}catch{} await new Promise(r=>setTimeout(r,100));}
      assert(ready,'serveur indisponible');
      const db=new Database(path.join(dir,'atelier.db'));
      try {
        return {pieces:db.prepare('SELECT count(*) AS n FROM pieces').get().n, ops:db.prepare('SELECT count(*) AS n FROM operations').get().n, users:db.prepare('SELECT count(*) AS n FROM users').get().n};
      } finally {db.close();}
    } finally {const done=new Promise(r=>proc.once('exit',r));proc.kill('SIGTERM');await done;}
  }
  try {
    const first=await run();assert.equal(first.pieces,0);assert.equal(first.ops,0);assert(first.users>0);
    const db = new Database(path.join(dir,'atelier.db'));
    try { db.prepare("INSERT INTO pieces (id, nom) VALUES (?, ?)").run('USER-TEST', 'Donnée de test à conserver'); } finally { db.close(); }
    const second=await run();assert.equal(second.pieces,1);
    console.log('✅ Nouvelle base sans OF de démonstration ; donnée existante conservée au redémarrage.');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
