'use strict';
const {randomUUID}=require('node:crypto');
const {catalog,buildPlan}=require('./optimization.cjs');
const {systemInput}=require('../shared/tweak-selection.mjs');
const {forWindows}=require('../shared/windows-compatibility.mjs');

const groups={
  widgets:['widgets'],
  ads:['explorer-promos','windows-tips','welcome-promos','lockscreen-facts','start-promos','settings-promos','suggested-installs','search-highlights','advertising-id','tailored-ads','finish-setup','suggested-toasts','share-promos','start-tips'],
  startup:['edge-startup','restart-apps'],
  clips:['game-background'],
  effects:['transparency','animations','taskbar-animation']
};
const labels={
  'Microsoft.Copilot':'Microsoft Copilot','Microsoft.BingNews':'Новости Microsoft',
  'Microsoft.BingWeather':'Погода MSN','Microsoft.Getstarted':'Советы Microsoft',
  'Microsoft.WindowsFeedbackHub':'Центр отзывов',OneDrive:'Microsoft OneDrive'
};
const names={'Microsoft.Copilot':'widgets',OneDrive:'drive'};
const invalid=()=>Error('Список изменений устарел. Проверьте компьютер ещё раз.');
function prepare(status,inventory,version){
  const build=status?.windows?.build;
  if(!status?.ok||status.needsRecovery||status.running)throw Error('Сначала завершите текущую операцию или восстановление в разделе «Твики».');
  if(!Number.isInteger(build)||build<10240||version!==(build>=22000?'11':'10')||status.windows.version!==version||
    (inventory.build!=null&&inventory.build!==build))throw Error('Выберите установленную версию Windows.');
  const available=new Map(forWindows(catalog.steps,version,build).map(row=>[row.id,row]));
  const done=new Set((status.checks||[]).filter(row=>row.enabled).map(row=>row.id));
  const saved=new Set((status.tweakRecords||[]).map(row=>row.id));
  const options=[];
  for(const [group,ids] of Object.entries(groups)){
    for(const id of ids){
      const step=available.get(id);
      if(!step||step.special||step.service||done.has(id)||saved.has(id)||status.availability?.[id]?.available!==true)continue;
      if(id==='edge-startup'&&!inventory.edge)continue;
      options.push({id,group,label:step.label||step.name,remove:false});
    }
  }
  const stamps=new Map();
  for(const row of inventory.apps||[]){
    if(!row||!Object.hasOwn(labels,row.id)||typeof row.stamp!=='string'||!row.stamp||row.stamp.length>320||stamps.has(row.id))continue;
    if(row.id==='OneDrive'&&inventory.cloud!=='unused')continue;
    stamps.set(row.id,row.stamp);
    options.push({id:row.id,group:names[row.id]||'apps',label:labels[row.id],remove:true});
  }
  return {version,build,options,stamps,cloud:inventory.cloud||'protected',unavailable:!!inventory.unavailable};
}

function createFirstRun({inspect,scan,run,remove,progress,activities,session,clock=Date.now}){
  let pending=null,preview=null;
  async function read(version){
    const [state,inventory]=await Promise.all([inspect(),scan().catch(()=>({apps:[],unavailable:true}))]);
    return prepare(state,inventory,version);
  }
  function review(version){
    if(session.isRunning())throw Error('Дождитесь завершения операции Windows.');
    if(pending?.version===version)return pending.task;
    const token=randomUUID();
    preview=null;
    const task=read(version).then(plan=>{
      if(pending?.token!==token)throw invalid();
      preview={...plan,token,at:clock()};
      return {token,options:plan.options,cloud:plan.cloud,unavailable:plan.unavailable};
    }).finally(()=>{if(pending?.token===token)pending=null});
    pending={version,token,task};
    return task;
  }
  function notify(percent,label){
    try{progress({percent,label})}catch{}
  }
  async function apply(token,ids){
    const old=preview;
    if(!old||token!==old.token||clock()-old.at>15*60000||!Array.isArray(ids)||!ids.length||
      ids.length>old.options.length||ids.length!==new Set(ids).size||ids.some(id=>!old.options.some(o=>o.id===id)))throw invalid();
    preview=null;
    return session.exclusive('first-run',async phase=>{
      notify(5,'Сверяем настройки и приложения');
      const current=await read(old.version);
      if(current.build!==old.build)throw invalid();
      const selected=old.options.filter(o=>ids.includes(o.id));
      const eligible=selected.filter(o=>current.options.some(c=>c.id===o.id)&&current.stamps.get(o.id)===old.stamps.get(o.id));
      const tweaks=eligible.filter(o=>!o.remove).map(o=>o.id);
      const apps=eligible.filter(o=>o.remove);
      const skipped=selected.filter(o=>!eligible.includes(o)).map(o=>o.label+' — состояние изменилось');
      const removed=[],applied=[];
      const packages=apps.filter(o=>o.group==='apps').map(o=>o.id);
      let result={ok:true,report:[]};
      if(tweaks.length||packages.length){
        const plan=tweaks.length?buildPlan(systemInput(catalog,tweaks),old.version,old.version,null,old.build):{};
        if(plan.ids)plan.ratingPlan.ids=plan.ids;
        if(packages.length)plan.checkProvisioned=packages;
        phase('windows');
        notify(15,'Ожидаем разрешение Windows');
        result=await run(tweaks.length?'apply':'provisioned',plan,true);
        if(result.cancelled)return {cancelled:true};
        if(!result.ok)throw Error(result.restored?'Применение прервано. Настройки возвращены, приложения сохранены.':'Операция прервана. Проверьте состояние в разделе «Твики». Приложения сохранены.');
        for(const id of tweaks){
          const item=eligible.find(o=>o.id===id);
          if(result.report.some(row=>row.id===id&&row.status==='applied'))applied.push(item.label);
          else skipped.push(item.label+' — уже настроено или недоступно');
        }
      }
      notify(72,'Проверяем предустановленные приложения');
      // Keep user-installed Store apps. Copilot and the unused sync client
      // are explicit, separately selectable targets in the first-run review.
      const allowed=apps.filter(item=>{
        if(item.group!=='apps'||Array.isArray(result.provisioned)&&result.provisioned.includes(item.id))return true;
        skipped.push(item.label+' — предустановка не подтверждена');
        return false;
      });
      phase('windows');
      for(const [i,item] of allowed.entries()){
        notify(74+Math.floor(23*i/allowed.length),'Удаляем '+item.label);
        const row=await remove(old.build,{id:item.id,stamp:old.stamps.get(item.id)}).catch(()=>null);
        if(row?.id===item.id&&row.status==='removed')removed.push(item.label);
        else skipped.push(item.label+(row?.status==='changed'?' — состояние изменилось':' — удаление не подтверждено'));
      }
      notify(98,'Сохраняем результат');
      const notes=[];
      if(old.unavailable)notes.push('Windows не передала список приложений.');
      if(old.cloud==='protected')notes.push('OneDrive сохранён. Не удалось исключить использование синхронизации.');
      if(result.reportWarning)notes.push('Настройки применены. Дополнительный отчёт не сохранился.');
      const detail=['Настроено '+applied.length+'.',removed.length?'Удалены приложения — '+removed.join(', ')+'.':'',...skipped,...notes].filter(Boolean).join(' ');
      await activities.add([{target:{page:'system'},kind:'first-run',status:skipped.length?'warning':'success',title:'Первый запуск',detail}]).catch(()=>{});
      return {cancelled:false,applied,removed,skipped,notes};
    });
  }
  return {review,apply};
}
module.exports={prepare,createFirstRun};
