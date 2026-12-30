export const profiles=['До','После','Вариант 2','Вариант 3','Вариант 4'];
export const measures=['average','low1','low01'];

function sample(values){
 const sorted=values.filter(x=>Number.isFinite(x)&&x>0&&x<=2000).sort((a,b)=>a-b);
 if(!sorted.length)return null;
 const n=sorted.length,lo=sorted[0],hi=sorted[n-1];
 const median=(sorted[(n-1)>>1]+sorted[n>>1])/2;
 return {median,lo,hi,n};
}

function conditions(context){
 return [context.driver,context.power,context.graphics,context.settings?.slice().sort().join(',')];
}

// A named profile is only a label. Do not silently pool runs with different
// settings, even if a player reused the same label after changing hardware.
export function compareScene(runs,gameId,scene,seconds,sort='profile'){
 const rows=runs.filter(r=>r.gameId===gameId&&r.scene===scene&&r.seconds===seconds&&!r.reason&&r.average>0);
 const groups=[];
 for(const profile of profiles){
   const all=rows.filter(r=>r.profile===profile);
   if(!all.length)continue;
   const context=all[0].context,key=JSON.stringify(conditions(context));
   const included=all.filter(r=>JSON.stringify(conditions(r.context))===key);
   const group={profile,context,count:included.length,excluded:all.length-included.length,changes:[]};
   for(const field of measures)group[field]=sample(included.map(r=>r[field]));
   groups.push(group);
 }
 const baseline=groups.find(g=>g.profile===profiles[0]);
 for(const group of groups){
   if(!baseline||group===baseline)continue;
   const before=conditions(baseline.context),after=conditions(group.context);
   group.changes=['видеодрайвер','питание','графика','настройки GTM PC'].filter((_,i)=>before[i]!==after[i]);
   for(const field of measures){
     const current=group[field],first=baseline[field];
     if(!current||!first)continue;
     const change=current.median-first.median;
     current.percent=change/first.median*100;
     if(current.n>=3&&first.n>=3){
       current.result=Math.abs(change)<=Math.max(current.hi-current.lo,first.hi-first.lo)
         ? 'unclear' : change>0?'higher':'lower';
     }
   }
 }
 if(measures.includes(sort))groups.sort((a,b)=>(b[sort]?.median||0)-(a[sort]?.median||0));
 return groups;
}
