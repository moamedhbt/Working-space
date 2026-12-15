const assert=require('assert');const {convertPlaceholders}=require('./postgres-placeholders');
const params=['texte',9];const source=`SELECT '?', "?", $$?$$, $tag$?$tag$, col FROM x WHERE a=? AND b=? -- ?\n/* ? /* ? */ ? */`;
assert.deepEqual(convertPlaceholders(source,params),{text:`SELECT '?', "?", $$?$$, $tag$?$tag$, col FROM x WHERE a=$1 AND b=$2 -- ?\n/* ? /* ? */ ? */`,values:params});
assert.equal(convertPlaceholders("SELECT 'it''s ?' WHERE x=?",[1]).text,"SELECT 'it''s ?' WHERE x=$1");
for(const sql of ["SELECT '", 'SELECT /*', 'SELECT $tag$incomplet', 'SELECT ?1', 'SELECT $1, ?'])assert.throws(()=>convertPlaceholders(sql,[1]));
assert.throws(()=>convertPlaceholders('SELECT ?, ?', [1]),/paramètres/);
for(const sql of ["SELECT E'escaped'", "SELECT data ?| array['x']", "SELECT data ?& array['x']"])assert.throws(()=>convertPlaceholders(sql,[]),/non pris/);
console.log('✅ Conversion expérimentale des paramètres : textes, commentaires, erreurs et nombre de valeurs vérifiés.');
