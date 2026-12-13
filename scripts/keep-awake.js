// Optional convenience only. Run on a separate trusted host; never a data backup.
function config(env=process.env){
 if(!env.KEEPALIVE_URL)throw Error('Définir KEEPALIVE_URL avec l’URL HTTPS publique de l’application.');
 const url=new URL(env.KEEPALIVE_URL);
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('Utilisez une URL HTTPS sans identifiants, paramètres ou fragment.');
 const interval=env.KEEPALIVE_INTERVAL_MS===undefined?600000:Number(env.KEEPALIVE_INTERVAL_MS);
 if(!Number.isInteger(interval)||interval<300000||interval>1800000)throw Error('Intervalle autorisé : 300000 à 1800000 ms.');
 return {url:url.href,interval};
}
async function ping(url){try{const res=await fetch(url,{signal:AbortSignal.timeout(20000),redirect:'error'});console.log(`${new Date().toISOString()} · HTTP ${res.status}`)}catch(e){console.error(`${new Date().toISOString()} · requête impossible : ${e.name}`)}}
if(require.main===module){try{const {url,interval}=config();console.log('Maintien actif facultatif : ce script ne protège ni ne sauvegarde les données.');ping(url);setInterval(()=>ping(url),interval)}catch(e){console.error(e.message);process.exitCode=1}}
module.exports={config};
