const validRate=value=>Number.isFinite(value)&&value>0&&value<=2000;

// Sessions come from the local store. Never compare daily aggregates, running
// captures, an interrupted shutdown or two copies of the same observation.
export function completedSamples(gameId,history=[]){
 const seen=new Set(),samples=[];
 for(const sample of history){
   if(!sample||sample.gameId!==gameId||!sample.id||seen.has(sample.id)||
      sample.alive!==false||sample.partialEnd||!sample.endedAt||
      !(Date.parse(sample.endedAt)>=Date.parse(sample.startedAt))||
      !Number.isSafeInteger(sample.frames)||sample.frames<1||!validRate(sample.average))continue;
   seen.add(sample.id);
   samples.push(sample);
 }
 return samples.sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt));
}

export function comparisonPair(samples,beforeId,afterId){
 const previous=samples.find(row=>row.id===beforeId);
 const latest=samples.at(-1);
 if(!latest)return null;
 let before=previous&&isEarlier(previous,latest)?previous:null;
 for(let index=samples.length-2;index>=0&&!before;index--){
   if(isEarlier(samples[index],latest))before=samples[index];
 }
 if(!before)return null;
 const after=samples.find(row=>row.id===afterId&&isEarlier(before,row))||latest;
 return {before,after};
}

export function isEarlier(before,after){
 return before.gameId===after.gameId&&before.id!==after.id&&
   Date.parse(before.startedAt)<Date.parse(after.startedAt)&&
   Date.parse(before.endedAt)<=Date.parse(after.startedAt);
}

export function compareRates(before,after){
 if(!validRate(before)||!validRate(after))return null;
 const change=after-before;
 const percent=100*change/before;
 if(!Number.isFinite(percent))return null;
 return {change,percent};
}
