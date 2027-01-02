'use strict';
const {changedSettings}=require('./fps-stats.cjs');
const {steps}=require('../shared/optimization.json');
const specs=require('./registry-specs.json');
const games=new Set(['game-priority','game-gpu','game-fullscreen','game-mode']);
const reboot=new Set(steps.filter(s=>!games.has(s.id)&&(s.restart||specs[s.id]?.some(r=>r.restart))).map(s=>s.id));

function confirmedChange(mode,payload,result){
  if(!changedSettings(result))return null;
  const ids=[...new Set(result.report.filter(row=>['applied','restored'].includes(row.status)).map(row=>row.id))];
  const kind=payload.scope||'system';
  const effect=kind==='game'?'game':ids.some(id=>reboot.has(id))?'reboot':ids.some(id=>games.has(id))?'game':'now';
  return {kind,mode,effect,ids};
}
async function recoverReport(code,payload,inspect){
  const report=[];
  if(code===31){
    const live=await inspect().catch(()=>null);
    if(live?.ok&&!live.needsRecovery){
      const recorded=new Set(live.tweakRecords?.map(r=>r.id));
      for(const id of payload.ids){
        if(recorded.has(id)&&live.checks?.some(r=>r.id===id&&r.enabled===true))
          report.push({id,status:'applied',message:'Сохранение подтверждено повторной проверкой.'});
      }
    }
  }
  return {ok:true,reportWarning:true,rechecked:true,noChanges:code===32,report};
}
async function saveReport(file,mode,result){
  const fs=require('node:fs/promises');
  const tmp=file+'.tmp';
  try{
    await fs.writeFile(tmp,JSON.stringify({date:new Date().toISOString(),mode,...result},null,2));
    await fs.rename(tmp,file);
  }catch{
    result.reportWarning=true;
    await fs.unlink(tmp).catch(()=>{});
  }
}
module.exports={confirmedChange,saveReport,recoverReport};
