// Experimental migration helper. Translates positional placeholders only; it is
// not a general SQLite-to-PostgreSQL translator and is not wired into production.
function convertPlaceholders(sql, params = []) {
 if(typeof sql!=='string'||!Array.isArray(params))throw new TypeError('Requête ou paramètres invalides.');
 let out='',i=0,count=0;
 while(i<sql.length){
  const ch=sql[i],next=sql[i+1];
  if((ch==='E'||ch==='e')&&next==="'"&&(i===0||!/[-a-zA-Z0-9_$]/.test(sql[i-1])))throw new Error('Chaînes SQL échappées non prises en charge.');
  if(ch==="'"||ch==='"'){
   const quote=ch;out+=ch;i++;let closed=false;
   while(i<sql.length){const c=sql[i++];out+=c;if(c===quote){if(sql[i]===quote){out+=sql[i++];continue}closed=true;break}}
   if(!closed)throw new Error('Chaîne SQL non terminée.');continue;
  }
  if(ch==='-'&&next==='-'){
   const end=sql.indexOf('\n',i);if(end<0){out+=sql.slice(i);i=sql.length}else{out+=sql.slice(i,end+1);i=end+1}continue;
  }
  if(ch==='/'&&next==='*'){
   let depth=1;out+='/*';i+=2;
   while(i<sql.length&&depth){if(sql[i]==='/'&&sql[i+1]==='*'){out+='/*';i+=2;depth++}else if(sql[i]==='*'&&sql[i+1]==='/'){out+='*/';i+=2;depth--}else out+=sql[i++]}
   if(depth)throw new Error('Commentaire SQL non terminé.');continue;
  }
  if(ch==='$'){
   const tag=sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
   if(tag){const end=sql.indexOf(tag,i+tag.length);if(end<0)throw new Error('Chaîne SQL dollar non terminée.');out+=sql.slice(i,end+tag.length);i=end+tag.length;continue}
   if(/\d/.test(next||''))throw new Error('Ne pas mélanger les paramètres SQLite et PostgreSQL.');
  }
  if(ch==='?'){
   if(/[|&]/.test(next||''))throw new Error('Opérateur PostgreSQL non pris en charge.');
   if(/\d/.test(next||''))throw new Error('Paramètres SQLite numérotés non pris en charge.');
   count++;out+='$'+count;i++;continue;
  }
  out+=ch;i++;
 }
 if(count!==params.length)throw new Error(`Nombre de paramètres incorrect : ${count} attendu(s), ${params.length} reçu(s).`);
 return {text:out,values:params};
}
module.exports={convertPlaceholders};
