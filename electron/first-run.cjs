'use strict';
const {randomUUID}=require('node:crypto');
const {catalog,buildPlan}=require('./optimization.cjs');
const {systemInput}=require('../shared/tweak-selection.mjs');
const {forWindows}=require('../shared/windows-compatibility.mjs');

const groups={
  widgets:['widgets','legacy-copilot'],
  ads:['explorer-promos','windows-tips','welcome-promos','lockscreen-facts','start-promos','settings-promos','suggested-installs','search-highlights','advertising-id','tailored-ads','finish-setup','suggested-toasts','share-promos','start-tips'],
  startup:['edge-startup','restart-apps','startup-steam','startup-epic','startup-discord','startup-spotify'],
  clips:['game-background'],
  effects:['transparency','animations','taskbar-animation','selection-effects','icon-shadows']
};
const labels={
  'Microsoft.Copilot':'Microsoft Copilot','Microsoft.BingNews':'Новости Microsoft',
  'Microsoft.BingWeather':'Погода MSN','Microsoft.Getstarted':'Советы Microsoft',
  'Microsoft.WindowsFeedbackHub':'Центр отзывов',
  'Microsoft.MicrosoftSolitaireCollection':'Microsoft Solitaire Collection','Microsoft.BingSports':'Спорт MSN',
  'Microsoft.BingFinance':'Финансы MSN','Microsoft.BingTravel':'Путешествия MSN',
  'Microsoft.BingFoodAndDrink':'Еда и напитки MSN','Microsoft.BingHealthAndFitness':'Здоровье MSN',
  OneDrive:'Microsoft OneDrive'
};
const names={'Microsoft.Copilot':'widgets',OneDrive:'drive'};
const cloudReasons={
  running:'OneDrive запущен',sync:'Есть признаки синхронизации',shared:'Нет отдельного клиента для этого пользователя',
  folder:'Изменено расположение личных папок',unknown:'Не удалось исключить синхронизацию'
};
const invalid=()=>Error('Список изменений устарел. Проверьте компьютер ещё раз.');
function prepare(status,inventory,version){
  const build=status?.windows?.build;
  if(!status?.ok||status.needsRecovery||status.running)throw Error('Сначала завершите текущую операцию или восстановление в разделе «Твики».');
  if(!Number.isInteger(build)||build<10240||version!==(build>=22000?'11':'10')||status.windows.version!==version||
    (inventory.build!=null&&inventory.build!==build))throw Error('Выберите установленную версию Windows.');
  const available=new Map(forWindows(catalog.steps,version,build).map(row=>[row.id,row]));
  const done=new Set((status.checks||[]).filter(row=>row.enabled===true).map(row=>row.id));
  const saved=new Map((status.tweakRecords||[]).map(row=>[row.id,row]));
  const rows=[],stamps=new Map();
  function add(id,group,label,state,reason='',remove=false){
    rows.push({id,group,label,state,reason,remove});
  }
  for(const [group,ids] of Object.entries(groups)){
    for(const id of ids){
      const step=available.get(id);
      if(!step||step.special||step.service)continue;
      const label=step.label||step.name,check=status.availability?.[id];
      const record=saved.get(id);
      if(id.startsWith('startup-')&&check?.startup==='missing'&&!record)continue;
      if(id==='legacy-copilot'&&!check?.available&&!record)continue;
      if(id==='edge-startup'&&inventory.edge===false&&!record)continue;
      if(record?.conflict||record?.related?.length){
        add(id,group,label,'protected','Изменено вручную или связано с другим твиком. Проверьте в «Твиках»');
      }else if(done.has(id)){
        add(id,group,label,'done','Уже настроено');
      }else if(record){
        add(id,group,label,'protected','Сохранена предыдущая настройка. Проверьте в «Твиках»');
      }else if(check?.available!==true||id==='edge-startup'&&inventory.edge!==true){
        add(id,group,label,check?.startup==='unknown'?'protected':'unknown',check?.startup==='unknown'?'Нестандартная запись, оставлена без изменений':'Проверка недоступна');
      }else add(id,group,label,'ready');
    }
  }
  const packages=Array.isArray(inventory.apps)?inventory.apps:[];
  const unavailable=!!inventory.unavailable||!Array.isArray(inventory.apps);
  const cloud=inventory.cloud||'protected';
  for(const [id,label] of Object.entries(labels)){
    const group=names[id]||'apps';
    const matches=packages.filter(row=>row?.id===id);
    const stamp=matches[0]?.stamp;
    let state='ready',reason='';
    if(id==='OneDrive'){
      if(cloud==='absent'){state='absent';reason='Не установлен'}
      else if(cloud!=='unused'){state='protected';reason=cloudReasons[inventory.cloudReason]||cloudReasons.unknown}
    }else if(unavailable){state='unknown';reason='Не удалось получить список приложений'}
    else if(inventory.protectedApps?.includes(id)){state='protected';reason='Windows защищает приложение'}
    else if(!matches.length){state='absent';reason='Не установлено'}
    if(state==='ready'){
      if(matches.length!==1||typeof stamp!=='string'||!stamp||stamp.length>320){
        state='unknown';reason='Не удалось подтвердить версию приложения';
      }else stamps.set(id,stamp);
    }
    add(id,group,label,state,reason,true);
  }
  const options=rows.filter(row=>row.state==='ready');
  return {version,build,options,rows,stamps,cloud,unavailable};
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
      return {token,build:plan.build,rows:plan.rows,options:plan.options,cloud:plan.cloud,unavailable:plan.unavailable};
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
      const skipped=[],removed=[],applied=[],outcomes=new Map();
      function finish(item,state,reason){
        outcomes.set(item.id,{...item,state,reason});
        if(state==='changed')applied.push(item.label);
        if(state==='removed')removed.push(item.label);
        if(state==='skipped'||state==='unknown')skipped.push(item.label+' — '+reason);
      }
      for(const row of old.options){
        if(!selected.includes(row))finish(row,'excluded','Исключено из списка');
        else if(!eligible.includes(row)){
          const now=current.rows.find(r=>r.id===row.id);
          finish(row,'skipped',now?.reason||'Состояние изменилось');
        }
      }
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
        if(tweaks.length){
          notify(70,'Сверяем изменения с текущими настройками Windows');
          // Check every target again after the elevated process has exited.
          // A successful write of one value may not cover a multi-value tweak.
          let verified;
          try{
            const live=await inspect();
            if(live.ok&&!live.needsRecovery&&live.windows?.build===old.build){
              verified=new Set(live.checks.filter(row=>row.enabled===true).map(row=>row.id));
            }
          }catch{}
          for(const id of tweaks){
            const item=eligible.find(o=>o.id===id);
            if(!verified?.has(id))finish(item,'unknown','Windows не подтвердила настройку. Проверьте в «Твиках»');
            else if(result.report?.some(row=>row.id===id&&row.status==='applied'))finish(item,'changed','Применено и проверено');
            else finish(item,'done','Уже настроено');
          }
          if(!verified){
            for(const item of apps)finish(item,'skipped','Проверка настроек не завершена');
            apps.length=0;
          }
        }
      }
      notify(72,'Проверяем предустановленные приложения');
      // Keep user-installed Store apps. Copilot and the unused sync client
      // are explicit, separately selectable targets in the first-run review.
      const allowed=apps.filter(item=>{
        if(item.group!=='apps'||Array.isArray(result.provisioned)&&result.provisioned.includes(item.id))return true;
        finish(item,'skipped','Windows не подтвердила предустановку');
        return false;
      });
      phase('windows');
      for(const [i,item] of allowed.entries()){
        notify(74+Math.floor(23*i/allowed.length),'Удаляем '+item.label);
        const row=await remove(old.build,{id:item.id,stamp:old.stamps.get(item.id)}).catch(()=>null);
        if(row?.id===item.id&&row.status==='removed')finish(item,'removed','Удалено для текущего пользователя');
        else finish(item,'skipped',row?.status==='changed'?'Состояние изменилось':'Удаление не подтверждено');
      }
      notify(98,'Сохраняем результат');
      const notes=[];
      const rows=old.rows.map(row=>outcomes.get(row.id)||row);
      const incomplete=rows.some(row=>['unknown','skipped'].includes(row.state));
      if(result.reportWarning)notes.push('Настройки применены. Дополнительный отчёт не сохранился.');
      const detail=['Настроено '+applied.length+'.',removed.length?'Удалены приложения — '+removed.join(', ')+'.':'',...skipped,...notes].filter(Boolean).join(' ');
      await activities.add([{target:{page:'system'},kind:'first-run',status:incomplete?'warning':'success',title:'Первый запуск',detail}]).catch(()=>{});
      return {cancelled:false,applied,removed,skipped,notes,rows,incomplete};
    });
  }
  return {review,apply};
}
module.exports={prepare,createFirstRun};
