const fs=require('node:fs/promises'),path=require('node:path');
const minimumFrameMs=0.5;
const maximumRate=1000/minimumFrameMs;
const validCount=n=>Number.isSafeInteger(n)&&n>0;
const validRate=n=>Number.isFinite(n)&&n>0&&n<=maximumRate;

// v1 kept a shortest frame and 0.1-ms ceiling bins, but no time series.
// If a spurious minimum got into an old file, salvage only reliable bins.
// Never invent a one-second peak from a distribution without timestamps.
function normalize(raw){
 if(!raw||!validCount(raw.count)||!Number.isFinite(raw.sumMs)||raw.sumMs<=0||
    !Number.isFinite(raw.minMs)||raw.minMs<=0)return null;
 const histogram={};
 let frames=0,dropped=0,first=Infinity;
 for(const [key,n] of Object.entries(raw.histogram||{}).slice(0,40000)){
   const bin=Number(key);
   if(!validCount(bin)||String(bin)!==key||!validCount(n)||bin>864000000)continue;
   if(bin<5||(bin===5&&raw.minMs<minimumFrameMs)){dropped+=n;continue}
   frames+=n;
   first=Math.min(first,bin);
   histogram[key]=n;
 }
 const rejected=validCount(raw.rejected)?raw.rejected:0;
 const hadSpike=raw.minMs<minimumFrameMs||dropped>0;
 let count=raw.count,sumMs=raw.sumMs,minMs=raw.minMs;
 let peakKind=raw.peakKind==='estimate'?'estimate':'interval';
 if(hadSpike){
   if(!frames||frames+dropped!==raw.count)return null;
   // For one bad frame the exact interval is known. For multiple bad frames
   // use the conservative ceiling of the surviving bins instead of guessing.
   count=frames;
   sumMs=dropped===1 && raw.minMs<minimumFrameMs ? raw.sumMs-raw.minMs :
     Object.entries(histogram).reduce((sum,[bin,n])=>sum+Number(bin)*n/10,0);
   minMs=first/10;
   peakKind='estimate';
 }
 if(!validRate(1000*count/sumMs))return null;
 const result={count,sumMs,minMs,histogram,rejected:rejected+dropped,peakKind};
 if(Object.hasOwn(raw,'peakFps')){
   result.peakKind='second';
   result.peakFps=sumMs>=1000&&validRate(raw.peakFps)?raw.peakFps:null;
 }
 return result;
}
function summarize(value){
 const {count,sumMs,minMs,histogram}=value;
 const bins=Object.keys(histogram).map(Number).sort((a,b)=>b-a);
 const wanted=Math.ceil(count*.01);
 let remaining=wanted,slow=0;
 for(const key of bins){
   const take=Math.min(histogram[key],remaining);
   slow+=key*take/10;
   remaining-=take;
   if(!remaining)break;
 }
 return {
   average:1000*count/sumMs,
   low1:count>=100&&remaining===0?1000*wanted/slow:null,
   maximum:Object.hasOwn(value,'peakFps')?value.peakFps:1000/minMs,
   frames:count
 };
}
function metrics(raw){
 const value=normalize(raw);
 return value?summarize(value):null;
}
function cleanSession(raw,now=new Date()){
 const data=normalize(raw);
 if(!raw||!/^[-a-z0-9]{1,70}$/i.test(raw.id||'')||!/^[-a-z0-9]{1,70}$/i.test(raw.gameId||'')||!data)return null;
 const start=Date.parse(raw.startedAt),last=Date.parse(raw.lastAt),gameStart=Date.parse(raw.gameStartedAt),ended=Date.parse(raw.endedAt);
 if(!Number.isFinite(start)||!Number.isFinite(last)||last<start||last>now.getTime()+60000)return null;
 const captureStart=Date.parse(raw.captureStartedAt);
 const partialStart=raw.partialStart===true||!Number.isFinite(gameStart)||Number.isFinite(captureStart)&&captureStart-gameStart>10000;
 return {id:raw.id,gameId:raw.gameId,name:String(raw.name||raw.gameId).slice(0,100),startedAt:new Date(start).toISOString(),captureStartedAt:Number.isFinite(captureStart)?new Date(captureStart).toISOString():null,gameStartedAt:Number.isFinite(gameStart)?new Date(gameStart).toISOString():null,lastAt:new Date(last).toISOString(),endedAt:Number.isFinite(ended)?new Date(ended).toISOString():null,alive:raw.alive===true,partialEnd:raw.partialEnd===true,partialStart,...data};
}
function publicSession(value,now=Date.now()){
 const end=value.alive?now:Date.parse(value.endedAt||value.lastAt),partial=value.partialStart||value.partialEnd;
 const start=Date.parse(value.gameStartedAt||value.startedAt);
 return {...summarize(value),peakKind:value.peakKind,rejected:value.rejected,id:value.id,gameId:value.gameId,name:value.name,startedAt:value.startedAt,lastAt:value.lastAt,endedAt:value.endedAt,alive:value.alive,partial,partialEnd:value.partialEnd,durationMs:Math.max(0,end-start),recordedMs:Math.max(0,Date.parse(value.lastAt)-Date.parse(value.startedAt))};
}
function weekFor(sessions,gameId,now=new Date()){
 const days=Array.from({length:7},(_,i)=>{const day=new Date(now);day.setHours(0,0,0,0);day.setDate(day.getDate()-6+i);return {date:day.getFullYear()+'-'+String(day.getMonth()+1).padStart(2,'0')+'-'+String(day.getDate()).padStart(2,'0'),start:day.getTime(),count:0,sumMs:0,minMs:Infinity,histogram:{},durationMs:0,sessions:0}});
 for(const session of sessions.filter(s=>s.gameId===gameId)){
  const stamp=Date.parse(session.startedAt),day=days.find((d,i)=>stamp>=d.start&&(i===6||stamp<days[i+1].start));if(!day)continue;
  day.count+=session.count;day.sumMs+=session.sumMs;day.minMs=Math.min(day.minMs,session.minMs);day.sessions++;day.durationMs+=publicSession(session,now.getTime()).durationMs;
  for(const [key,count] of Object.entries(session.histogram))day.histogram[key]=(day.histogram[key]||0)+count;
 }
 return days.map(d=>({date:d.date,average:d.count?1000*d.count/d.sumMs:null,durationMs:d.durationMs,sessions:d.sessions}));
}
function createFpsStore(file){
 let sessions=new Map(),loaded=false,saveTask=Promise.resolve();
 async function load(){if(loaded)return;loaded=true;try{const data=JSON.parse(await fs.readFile(file(),'utf8'));for(const raw of data.sessions||[]){const value=cleanSession(raw);if(value){value.alive=false;value.partialEnd=value.partialEnd||!value.endedAt;sessions.set(value.id,value)}}}catch{}}
 function ingest(rows){let changed=false;for(const raw of rows||[]){const value=cleanSession(raw);if(value){sessions.set(value.id,value);changed=true}}return changed}
 function finish(){for(const value of sessions.values())if(value.alive){value.alive=false;value.partialEnd=true;value.endedAt=value.lastAt}}
 async function save(){const latest=new Map();for(const value of sessions.values())if(!latest.has(value.gameId)||value.startedAt>latest.get(value.gameId).startedAt)latest.set(value.gameId,value);const cutoff=Date.now()-8*86400000;for(const [id,value] of sessions)if(Date.parse(value.lastAt)<cutoff&&latest.get(value.gameId)!==value)sessions.delete(id);const data=JSON.stringify({version:2,sessions:[...sessions.values()].slice(-500)});saveTask=saveTask.catch(()=>{}).then(async()=>{const target=file();await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target+'.tmp',data);await fs.rename(target+'.tmp',target)});await saveTask}
 function snapshot(){const all=[...sessions.values()],latest=new Map();for(const s of all)if(!latest.has(s.gameId)||s.startedAt>latest.get(s.gameId).startedAt)latest.set(s.gameId,s);return {games:[...latest.values()].sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).map(s=>({...publicSession(s),week:weekFor(all,s.gameId)}))}}
 return {load,ingest,finish,save,snapshot};
}
module.exports={metrics,cleanSession,publicSession,weekFor,createFpsStore};
