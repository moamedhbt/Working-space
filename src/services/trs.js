// Calcul par période et par produit. Pour plusieurs cadences, la qualité est
// pondérée par le temps idéal afin que disponibilité × performance × qualité = TRS.
function calculateTrs(x) {
 const planned=Number(x.plannedMinutes),stop=Number(x.stopMinutes);
 const batches=Array.isArray(x.batches)?x.batches:[{idealMinutes:x.idealMinutes,good:x.good,reject:x.reject}];
 const invalid={available:false,reason:'Saisissez un temps planifié, des arrêts, une cadence et des quantités valides.'};
 if(!Number.isFinite(planned)||planned<=0||planned>1440||!Number.isFinite(stop)||stop<0||stop>=planned||!batches.length||batches.length>100)return invalid;
 let idealTotal=0,idealGood=0,totalGood=0,totalReject=0;
 for(const b of batches){const cycle=Number(b.idealMinutes),good=Number(b.good),reject=Number(b.reject);if(!Number.isFinite(cycle)||cycle<=0||cycle>1440||!Number.isSafeInteger(good)||good<0||!Number.isSafeInteger(reject)||reject<0||good+reject<=0)return invalid;idealTotal+=cycle*(good+reject);idealGood+=cycle*good;totalGood+=good;totalReject+=reject;}
 const runtime=planned-stop;if(idealTotal>runtime+1e-8)return {available:false,reason:'La cadence idéale et les quantités dépassent le temps de marche : vérifiez la saisie.'};
 const round=x=>Math.round(x*1000)/10;
 return {available:true,availability:round(runtime/planned),performance:round(idealTotal/runtime),quality:round(idealGood/idealTotal),trs:round(idealGood/planned),runtimeMinutes:runtime,...(batches.length>1?{good:totalGood,reject:totalReject,qualityBasis:'pondérée par temps idéal'}:{})};
}
module.exports={calculateTrs};
