// A single recorded machine period with one reference cycle and consistent boundaries.
function calculateTrs(x) {
 const planned=Number(x.plannedMinutes),stop=Number(x.stopMinutes),cycle=Number(x.idealMinutes),good=Number(x.good),reject=Number(x.reject);
 if(!Number.isFinite(planned)||planned<=0||!Number.isFinite(stop)||stop<0||stop>=planned||!Number.isFinite(cycle)||cycle<=0||!Number.isSafeInteger(good)||good<0||!Number.isSafeInteger(reject)||reject<0||good+reject<=0)return {available:false,reason:'Saisissez un temps planifié, des arrêts, une cadence et des quantités valides.'};
 const runtime=planned-stop,total=good+reject,idealTotal=cycle*total;
 if(idealTotal>runtime+1e-8)return {available:false,reason:'La cadence idéale et les quantités dépassent le temps de marche : vérifiez la saisie.'};
 const round=x=>Math.round(x*1000)/10;
 return {available:true,availability:round(runtime/planned),performance:round(idealTotal/runtime),quality:round(good/total),trs:round((cycle*good)/planned),runtimeMinutes:runtime};
}
module.exports={calculateTrs};
