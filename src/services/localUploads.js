const path=require('path');
// Resolve a stored /uploads URL against the configured root, never the repo root.
function resolveLocalUpload(root,url){
 if(typeof root!=='string'||typeof url!=='string'||!url.startsWith('/uploads/'))return null;
 const rel=url.slice('/uploads/'.length);
 if(!rel||rel.includes('\\')||rel.includes('\0')||rel.split('/').some(p=>!p||p==='.'||p==='..'))return null;
 const base=path.resolve(root),resolved=path.resolve(base,...rel.split('/'));
 return resolved.startsWith(base+path.sep)?resolved:null;
}
module.exports={resolveLocalUpload};
