// The same points feed the sparkline, the component label and the conclusion.
// A persistent load is a reason to check a workload, not evidence of failure.
export function assess(points,threshold=90,condition=true){
 const values=points.map(p=>Number.isFinite(p.value)&&p.value>=0&&p.value<=100?p.value:null);
 const tail=values.slice(-5),value=values.at(-1)??null;
 const complete=tail.length===5&&tail.every(x=>x!==null)&&
  points.at(-1).at-points.at(-5).at>=10000&&
  points.slice(-4).every((p,i)=>p.at>points.at(i-5).at&&p.at-points.at(i-5).at<=9000);
 const high=complete&&value>=threshold&&tail.filter(x=>x>=threshold).length>=4;
 const status=value===null?'missing':!complete?'sampling':high&&condition?'pressure':high?'busy':'observed';
 return {value,values,status};
}

export const loadLimits={cpu:90,thread:95,ram:90,gpu:95,disk:95};
export function gameAnalysis(samples){
 const sorted=samples.map(s=>s.fps).sort((a,b)=>a-b);
 const middle=Math.floor(sorted.length/2);
 const median=sorted.length?(sorted[middle]+sorted[sorted.length-1-middle])/2:0;
 const dips=samples.filter(s=>s.fps<median*.8);
 const other=samples.filter(s=>s.fps>=median*.8);
 const matches=[];
 // Comparing against the same game's other intervals avoids blaming a GPU
 // which stayed fully utilized even during the smoothest part of the trace.
 function compare(name,get,limit,check){
  if(samples.length<8||dips.length<3||other.length<5)return;
  const high=group=>group.map(s=>get(s.point)).map(n=>Number.isFinite(n)?n>=limit:null);
  const a=high(dips),b=high(other);
  const hits=a.filter(Boolean).length;
  if(a.includes(null)||b.includes(null)||hits<3||hits/a.length<.75||b.filter(Boolean).length/b.length>.4)return;
  matches.push({name,hits,check});
 }
 compare('Процессор',m=>m.cpu.load,loadLimits.cpu,'Сравните ту же сцену после закрытия фоновых задач.');
 if(!matches.length)compare('Поток процессора',m=>m.cpu.peak,loadLimits.thread,'Проверьте фоновые задачи и нагрузку по ядрам.');
 compare('Оперативная память',m=>m.ram,loadLimits.ram,'Проверьте подкачку и повторите без лишних приложений.');
 samples[0]?.point.gpu?.forEach((gpu,i)=>{
  if(samples[0].point.gpu.filter(g=>g.name===gpu.name).length!==1)return;
  compare(gpu.name+' · 3D',m=>m.gpu?.[i]?.name===gpu.name?m.gpu[i].load:null,loadLimits.gpu,'Снизьте разрешение и повторите ту же сцену.');
 });
 samples[0]?.point.disks.forEach(({number})=>compare('Диск '+number,m=>{
  const d=m.disks.find(d=>d.number===number);
  if(d?.busy==null||d.queue==null)return null;
  return d.queue>=2?d.busy:0;
 },loadLimits.disk,'Сравните с замером без фоновых загрузок.'));
 return {median,minimum:sorted[0],dips:dips.length,matches:matches.slice(0,3)};
}
