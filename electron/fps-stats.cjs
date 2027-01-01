const fs=require('node:fs/promises'),path=require('node:path');
const minimumFrameMs=0.5;
const maximumRate=1000/minimumFrameMs;
const validCount=n=>Number.isSafeInteger(n)&&n>0;
const validRate=n=>Number.isFinite(n)&&n>0&&n<=maximumRate;

// v1 kept a shortest frame and 0.1-ms ceiling bins, but no time series.
// If a spurious minimum got into an old file, salvage only reliable bins.
function normalize(raw){
 if(!raw||!validCount(raw.count)||!Number.isFinite(raw.sumMs)||raw.sumMs<=0||
    (raw.minMs!==undefined&&(!Number.isFinite(raw.minMs)||raw.minMs<=0)))return null;
 const histogram={};
 let frames=0,dropped=0;
 for(const [key,n] of Object.entries(raw.histogram||{}).slice(0,40000)){
   const bin=Number(key);
   if(!validCount(bin)||String(bin)!==key||!validCount(n)||bin>864000000)continue;
   if(bin<5||(bin===5&&raw.minMs<minimumFrameMs)){dropped+=n;continue}
   frames+=n;
   histogram[key]=n;
 }
 const rejected=validCount(raw.rejected)?raw.rejected:0;
 const hadSpike=raw.minMs<minimumFrameMs||dropped>0;
 let count=raw.count,sumMs=raw.sumMs;
 if(hadSpike){
   if(!frames||frames+dropped!==raw.count)return null;
   // For one bad frame the exact interval is known. For multiple bad frames
   // use the conservative ceiling of the surviving bins instead of guessing.
   count=frames;
   sumMs=dropped===1 && raw.minMs<minimumFrameMs ? raw.sumMs-raw.minMs :
     Object.entries(histogram).reduce((sum,[bin,n])=>sum+Number(bin)*n/10,0);
 }
 if(!validRate(1000*count/sumMs))return null;
 return {count,sumMs,histogram,rejected:rejected+dropped};
}
function summarize(value){
 const {count,sumMs,histogram}=value;
 const bins=Object.keys(histogram).map(Number).sort((a,b)=>b-a);
 function low(divisor){
   if(count<divisor)return null;
   const wanted=Math.ceil(count/divisor);
   let remaining=wanted,slow=0;
   for(const key of bins){
     const take=Math.min(histogram[key],remaining);
     slow+=key*take/10;
     remaining-=take;
     if(!remaining)return 1000*wanted/slow;
   }
   return null;
 }
 return {
   average:1000*count/sumMs,
   low1:low(100),
   low01:low(1000),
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
 return {foregroundOnly:raw.foregroundOnly===true,focused:raw.focused===true,id:raw.id,gameId:raw.gameId,name:String(raw.name||raw.gameId).slice(0,100),startedAt:new Date(start).toISOString(),captureStartedAt:Number.isFinite(captureStart)?new Date(captureStart).toISOString():null,gameStartedAt:Number.isFinite(gameStart)?new Date(gameStart).toISOString():null,lastAt:new Date(last).toISOString(),endedAt:Number.isFinite(ended)?new Date(ended).toISOString():null,alive:raw.alive===true,partialEnd:raw.partialEnd===true,partialStart,...data};
}
function publicSession(value,now=Date.now()){
 const end=value.alive?now:Date.parse(value.endedAt||value.lastAt),partial=value.partialStart||value.partialEnd;
 const start=Date.parse(value.gameStartedAt||value.startedAt);
 return {...summarize(value),focused:value.alive&&value.focused,foregroundOnly:value.foregroundOnly,rejected:value.rejected,id:value.id,gameId:value.gameId,name:value.name,startedAt:value.startedAt,lastAt:value.lastAt,endedAt:value.endedAt,alive:value.alive,partial,partialEnd:value.partialEnd,durationMs:value.foregroundOnly?value.sumMs:Math.max(0,end-start),recordedMs:value.sumMs};
}
function weekFor(sessions,gameId,now=new Date()){
 const days=Array.from({length:7},(_,i)=>{const day=new Date(now);day.setHours(0,0,0,0);day.setDate(day.getDate()-6+i);return {date:day.getFullYear()+'-'+String(day.getMonth()+1).padStart(2,'0')+'-'+String(day.getDate()).padStart(2,'0'),start:day.getTime(),count:0,sumMs:0,durationMs:0,sessions:0}});
 for(const session of sessions.filter(s=>s.gameId===gameId)){
  const stamp=Date.parse(session.startedAt),day=days.find((d,i)=>stamp>=d.start&&(i===6||stamp<days[i+1].start));if(!day)continue;
  day.count+=session.count;day.sumMs+=session.sumMs;day.sessions++;day.durationMs+=session.foregroundOnly?session.sumMs:Math.max(0,(session.alive?now.getTime():Date.parse(session.endedAt||session.lastAt))-Date.parse(session.gameStartedAt||session.startedAt));
 }
 return days.map(d=>({date:d.date,average:d.count?1000*d.count/d.sumMs:null,durationMs:d.durationMs,sessions:d.sessions}));
}
const requiredMs=60000;
const idPattern=/^[-a-z0-9]{1,70}$/i;
function automaticSample(rows){
 const total={sumMs:0,count:0,histogram:{}};
 let startedAt;
 for(const row of rows){
   if(!row.foregroundOnly)continue;
   if(!startedAt)startedAt=row.startedAt;
   total.sumMs+=row.sumMs;
   total.count+=row.count;
   for(const [bin,count] of Object.entries(row.histogram))total.histogram[bin]=(total.histogram[bin]||0)+count;
   if(total.sumMs>=requiredMs)break;
 }
 return startedAt?{...summarize(total),startedAt,ms:total.sumMs}:null;
}
function createFpsStore(file){
 const sessions=new Map(),baselines=new Map(),afterSamples=new Map(),changes=new Map(),sealed=new Set();
 // Keep only small local PNGs with the history. Never persist an EXE path.
 const icons=new Map();
 function setIcon(id,image){
   if(idPattern.test(id)&&typeof image==='string'&&image.length<16384&&
      /^data:image\/png;base64,iVBORw0KGgo[a-zA-Z0-9+/]*={0,2}$/.test(image))icons.set(id,image);
 }
 let loaded=false,saveTask=Promise.resolve();
 let rebootAt=0,bootAt=0;
 const relaunch=new Map();
 function observeBoot(iso){
   const at=Date.parse(iso);
   if(!Number.isFinite(at)||at>Date.now()+60000)return false;
   bootAt=at;
   if(!rebootAt||at<=rebootAt)return false;
   changes.set('*',Math.max(changes.get('*')||0,at));
   rebootAt=0;
   return true;
 }
 function gate(id){
   const waiting=rebootAt>0&&bootAt<=rebootAt;
   const start=Math.max(relaunch.get('*')||0,relaunch.get(id)||0);
   const cut=boundary(id);
   return {waiting,start,accept:s=>!waiting&&Date.parse(s.startedAt)>=cut&&
     (!start||Date.parse(s.gameStartedAt)>start)};
 }
 function boundary(id){return Math.max(changes.get('*')||0,changes.get(id)||0)}
 async function load(){
   if(loaded)return;
   loaded=true;
   try{
     const data=JSON.parse(await fs.readFile(file(),'utf8'));
     // Old histograms cannot distinguish a real 30 FPS from a minimized window.
     // The controller uses a separate file so legacy data stays untouched.
     if(data.version!==3)return;
     if(Number.isSafeInteger(data.rebootAt)&&data.rebootAt>0)rebootAt=data.rebootAt;
     for(const [id,time] of Object.entries(data.relaunch||{})){
       if((id==='*'||idPattern.test(id))&&Number.isSafeInteger(time)&&time>0)relaunch.set(id,time);
     }
     for(const [id,time] of Object.entries(data.changes||{})){
       if((id==='*'||idPattern.test(id))&&Number.isSafeInteger(time)&&time>0)changes.set(id,time);
     }
     for(const [table,source] of [[baselines,data.baselines],[afterSamples,data.after]])for(const [id,base] of Object.entries(source||{})){
       if(idPattern.test(id)&&validRate(base?.average)&&base.ms>=requiredMs&&
          Number.isFinite(base.ms)&&validCount(base.frames)&&Number.isFinite(Date.parse(base.startedAt))&&
          [base.low1,base.low01].every(n=>n===null||validRate(n)))table.set(id,base);
     }
     for(const raw of data.sessions||[]){
       const value=cleanSession(raw);
       if(value){
         value.alive=false;value.partialEnd=value.partialEnd||!value.endedAt;
         sessions.set(value.id,value);
         setIcon(value.gameId,data.icons?.[value.gameId]);
       }
     }
   }catch{}
 }
 function ingest(rows){
   let changed=false;
   for(const raw of rows||[]){
     if(sealed.has(raw.id))continue;
     const value=cleanSession(raw);
     if(!value)continue;
     sessions.set(value.id,value);changed=true;
     const cut=boundary(value.gameId);
     const table=cut?afterSamples:baselines;
     if(!value.foregroundOnly||table.has(value.gameId))continue;
     const {accept}=gate(value.gameId);
     if(!accept(value))continue;
     const sample=automaticSample([...sessions.values()].filter(s=>s.gameId===value.gameId&&accept(s)));
     if(sample?.ms>=requiredMs)table.set(value.gameId,sample);
   }
   return changed;
 }
 function mark(ids=['*'],at=Date.now(),effect='now'){
   if(effect==='reboot')rebootAt=at;
   for(const id of ids){
     if(id!=='*'&&!idPattern.test(id))continue;
     for(const [gameId,sample] of afterSamples){
       if(id!=='*'&&id!==gameId)continue;
       if(!baselines.has(gameId))baselines.set(gameId,sample);
       afterSamples.delete(gameId);
     }
     changes.set(id,at);
     if(effect==='game')relaunch.set(id,at);
     for(const row of sessions.values()){
       if(!row.alive||id!=='*'&&row.gameId!==id)continue;
       row.alive=false;row.endedAt=row.lastAt;sealed.add(row.id);
     }
   }
 }
 function finish(){
   for(const value of sessions.values())if(value.alive){value.alive=false;value.partialEnd=true;value.endedAt=value.lastAt}
   sealed.clear();
 }
 async function save(){
   const latest=new Map();
   for(const value of sessions.values())if(!latest.has(value.gameId)||value.startedAt>latest.get(value.gameId).startedAt)latest.set(value.gameId,value);
   const cutoff=Date.now()-8*86400000;
   for(const [id,value] of sessions)if(Date.parse(value.lastAt)<cutoff&&latest.get(value.gameId)!==value)sessions.delete(id);
   const data=JSON.stringify({version:3,rebootAt,relaunch:Object.fromEntries(relaunch),icons:Object.fromEntries([...icons].filter(([id])=>latest.has(id))),after:Object.fromEntries(afterSamples),changes:Object.fromEntries(changes),baselines:Object.fromEntries(baselines),sessions:[...sessions.values()].slice(-500)});
   saveTask=saveTask.catch(()=>{}).then(async()=>{
     const target=file();await fs.mkdir(path.dirname(target),{recursive:true});
     await fs.writeFile(target+'.tmp',data);await fs.rename(target+'.tmp',target);
   });
   return saveTask;
 }
 // Reuse summaries between the renderer's two-second polls. Each new worker
 // observation replaces its session object, so corrected captures invalidate it.
 const completed=new WeakMap();
 function summary(session){
   if(session.alive)return publicSession(session);
   if(!completed.has(session))completed.set(session,publicSession(session));
   return completed.get(session);
 }
 function snapshot(){
   const now=new Date(),cutoff=new Date(now);
   cutoff.setHours(0,0,0,0);
   cutoff.setDate(cutoff.getDate()-6);
   const start=cutoff.toISOString(),byGame=new Map();
   for(const session of sessions.values()){
     if(!byGame.has(session.gameId))byGame.set(session.gameId,[]);
     byGame.get(session.gameId).push(session);
   }
   const games=[];
   for(const [gameId,rows] of byGame){
     rows.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
     const history=rows.filter(s=>s.startedAt>=start&&!s.alive&&!s.partialEnd&&s.endedAt&&s.endedAt>=s.startedAt)
       .slice(0,30).map(summary);
     const cut=boundary(gameId);
     const {waiting,start:gameCut,accept}=gate(gameId);
     const current=(cut?afterSamples:baselines).get(gameId)||automaticSample(rows.filter(accept).reverse());
     const pending=waiting?'reboot':gameCut&&!current&&!rows.some(accept)?'game':null;
     const before=baselines.get(gameId)||null;
     const comparison={before,pending,changedAt:cut||null,requiredMs,elapsed:current?.ms||0,
       after:afterSamples.get(gameId)||null};
     games.push({...summary(rows[0]),icon:icons.get(gameId),week:weekFor(rows,gameId,now),history,comparison});
   }
   return {games:games.sort((a,b)=>b.startedAt.localeCompare(a.startedAt))};
 }
 return {load,ingest,finish,save,snapshot,mark,observeBoot,setIcon,hasIcon:id=>icons.has(id)};
}
function changedSettings(result){
 return result?.ok===true&&!result.cancelled&&!result.noChanges&&
   Array.isArray(result.report)&&result.report.some(row=>['applied','restored'].includes(row.status));
}
module.exports={changedSettings,metrics,cleanSession,publicSession,weekFor,createFpsStore};
