'use strict';
// Keep previous observations strictly outside the snapshot used by rules, IPC
// writes and driver selection. Only the renderer may display them, with a date.
const fields={
  cpu: h=>h.cpu,
  gpu: h=>h.gpu?.filter(Boolean).join(', '),
  board: h=>h.board,
  ram: h=>h.ram>0 ? h.ram+' ГБ' : null,
  memory: h=>h.memory?.map(m=>Number(m.configuredSpeed)).filter(n=>n>0&&n<65535).join(' / ')||null,
  disks: h=>h.disks?.map(d=>d.name).filter(Boolean).join(', '),
  os: h=>h.os||h.build
};
function createHardwareReader({read,now=Date.now}){
  let current,pending;
  const last={};
  function snapshot(input){
    const checkedAt=now();
    const h=input?.demo===false?input:{demo:false,deviceType:'unknown'};
    const unavailable=new Set(h.unavailable||[]);
    if(h.memory?.some(m=>!Number(m.configuredSpeed)||Number(m.configuredSpeed)>=65535))unavailable.add('memory');
    const previous={};
    let count=0;
    for(const [id,value] of Object.entries(fields)){
      const text=value(h);
      if(!unavailable.has(id)&&text){
        last[id]={text:String(text).slice(0,320),at:checkedAt};
        count++;
      }else if(last[id]) previous[id]=last[id];
    }
    const failed=!count;
    if(failed)return {demo:false,deviceType:'unknown',architecture:'unknown',readState:'error',checkedAt,previous,unavailable:Object.keys(fields)};
    return {...h,unavailable:[...unavailable],readState:unavailable.size?'partial':'ready',checkedAt,previous};
  }
  return function system(refresh=false){
    if(pending)return pending;
    if(!refresh&&current&&current.readState!=='error'&&now()-current.checkedAt<120000)return Promise.resolve(current);
    pending=Promise.resolve().then(read).then(snapshot).catch(()=>snapshot(null))
      .then(data=>current=data).finally(()=>{pending=null});
    return pending;
  };
}
module.exports={createHardwareReader};
