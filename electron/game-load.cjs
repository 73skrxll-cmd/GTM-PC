'use strict';
// A bounded background measurement for each foreground session. Bracket every sensor observation with two
// foreground PresentMon snapshots from the same uninterrupted game and chain.
function createGameLoad({read,now=Date.now,signal}){
 let phase='idle',samples=[],current=null,base=null,pending=null,token=0,deadline,activeMs=0;
 function stop(){
  ++token;clearTimeout(deadline);base=null;pending=null;
  if(phase==='waiting'||phase==='recording')phase=activeMs>=60000?'complete':'partial';
 }
 signal.addEventListener('abort',stop,{once:true});
 function status(){
  return {phase,name:current?.name,gameId:current?.gameId,session:current?.id,activeMs,samples:samples.slice()};
 }
 function begin(){
  if(signal.aborted||['waiting','recording'].includes(phase))return status();
  phase='waiting';current=null;activeMs=0;samples=[];base=null;pending=null;
  ++token;deadline=setTimeout(stop,10*60000);deadline.unref?.();
  return status();
 }
 function reset(){
  stop();phase='idle';current=null;samples=[];activeMs=0;
 }
 function auto(data){
  if(data.phase!=='watching'||signal.aborted||!Array.isArray(data.sessions))return;
  const row=data.sessions.find(s=>s.alive&&s.foregroundOnly&&s.focused&&s.span&&s.chainKey&&s.count>0);
  if(row&&row.id!==current?.id){
   if(current)stop();
   begin();
  }
  observe(data);
 }
 function observe(data){
  if(!['waiting','recording'].includes(phase))return;
  const at=Date.parse(data.updatedAt);
  const rows=data.phase==='watching'&&Array.isArray(data.sessions)?data.sessions:[];
  const row=rows.find(s=>s.alive&&s.foregroundOnly&&s.focused&&s.span&&s.chainKey&&
    typeof s.id==='string'&&typeof s.gameId==='string'&&Number.isSafeInteger(s.count)&&s.count>0&&
    Number.isFinite(s.sumMs)&&s.sumMs>0&&Math.abs(at-Date.parse(s.lastAt))<3000);
  if(current&&rows.some(r=>r.id===current.id&&!r.alive)){stop();return}
  if(!row||!Number.isFinite(at)||Math.abs(now()-at)>3000||current&&row.id!==current.id){
    if(phase==='recording')++token;
    phase='waiting';base=null;pending=null;return;
  }
  if(!current)current={name:String(row.name||row.gameId).slice(0,100),gameId:row.gameId,id:row.id};
  phase='recording';
  const elapsed=at-base?.at,ms=row.sumMs-base?.sumMs,frames=row.count-base?.count;
  const fps=1000*frames/ms;
  const point=base?.point;
  if(point&&point.observed!==false&&point.at>=base.at&&point.at<=at&&base.span===row.span&&base.chainKey===row.chainKey&&
    elapsed>=1000&&elapsed<=5000&&ms>=elapsed*.7&&ms<=elapsed*1.3&&fps>0&&fps<=2000){
    samples.push({at:point.at,fps:Math.round(fps*10)/10,ms:Math.round(ms),point});
    activeMs+=Math.round(ms);
    if(activeMs>=60000){stop();return}
  }
  const next=base={at,count:row.count,sumMs:row.sumMs,span:row.span,chainKey:row.chainKey};
  if(pending)return;
  const batch=token;
  pending=Promise.resolve().then(()=>batch===token&&base===next?read('load'):null)
    .then(value=>{if(batch===token&&base===next)next.point=value})
    .catch(()=>{}).finally(()=>{if(batch===token)pending=null});
 }
 return {observe,begin,stop,status,auto,reset,active:()=>phase==='waiting'||phase==='recording'};
}
module.exports={createGameLoad};
