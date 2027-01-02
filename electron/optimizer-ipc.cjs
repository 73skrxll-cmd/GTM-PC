const {acceptsGame,selectGame}=require('./game-selection.cjs');
const { windowsPowerShellEnvironment, windowsPowerShellExecutable,workerArgs,elevatedWorker} = require('./windows-powershell.cjs');
const {app,ipcMain,dialog,shell,clipboard}=require('electron');
const {createGameTools,driverNotice}=require('./game-tools.cjs');
const powerPlans=require('../shared/power-plans.json');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {catalog,buildPlan}=require('./optimization.cjs');
const {withTweakProgress}=require('./optimizer-progress.cjs');
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
function readOnlyPowerShell(script,timeout,signal){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>execFile(windowsPowerShellExecutable(),[...workerArgs,'-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "+script,'utf16le').toString('base64')],{env:windowsPowerShellEnvironment(),windowsHide:true,timeout,signal,maxBuffer:4*1024*1024},(e,out)=>e?reject(new Error(e.killed||e.code==='ETIMEDOUT'?`Windows не ответила за ${Math.round(timeout/1000)} секунд. Повторите проверку состояния.`:'Windows не выполнила запрос. Если появлялся запрос прав администратора, он мог быть отменён. Повторите проверку состояния.')):resolve(out.trim())));
}
function registerOptimizer(getWindow,activities,restart,dialogs,readSignal,{trusted,system,fps,recordChange,beforeChange}){
  const ps=(script,timeout=600000)=>readOnlyPowerShell(script,timeout,readSignal);
  const record=paths=>recordChange({kind:'nvidia',mode:'profile',effect:'game'},paths);
  const {confirmedChange,saveReport,recoverReport}=require('./change-effects.cjs');
  const {optimizationEvents}=require('./activity.cjs');
  const session=require('./optimizer-session.cjs').createOptimizerSession();
  let cachedStatus=null,cachedGameStatus=null,cachedPowerStatus=null,cachedLast=null,sidRequest=null;
  let pendingGame=null,pickerOpen=false;
  const worker=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','optimizer.ps1'):path.join(__dirname,'optimizer.ps1');
  const assertWindows=()=>{if(process.platform!=='win32')throw new Error('Оптимизация выполняется только в настольном приложении Windows.');};
  async function identity(){if(!sidRequest)sidRequest=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',15000).catch(error=>{sidRequest=null;throw error});return sidRequest;}
  async function run(mode,payload,elevate){
    assertWindows();
    const sid=await identity();
    const encoded=Buffer.from(JSON.stringify({...payload,sid}),'utf8').toString('base64');
    if(!elevate)return JSON.parse(await ps(`& ${quote(worker)} -Mode ${quote(mode)} -PayloadBase64 ${quote(encoded)}`,20000));
    if(mode==='apply'&&!payload.scope)await beforeChange?.();
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'lagophone-'));
    const output=path.join(directory,'result.json');
    try{
      const script=`& ${quote(worker)} -Mode ${quote(mode)} -PayloadBase64 ${quote(encoded)} -ResultPath ${quote(output)}`;
      const launch=()=>elevatedWorker(script);
      const code=mode==='apply'&&!payload.scope
        ?await withTweakProgress(output,payload.ids,progress=>{
          const win=getWindow();
          if(win&&!win.isDestroyed())win.webContents.send('optimization:progress',progress);
        },launch)
        :await launch();
      if(code===27)return {ok:true,cancelled:true,report:[]};
      const missingReport=mode==='apply'&&!payload.scope&&[31,32].includes(code);
      if(code!==0&&!missingReport)throw new Error('Операция Windows не завершилась. Обновите состояние и проверьте журнал.');
      const result=missingReport?await recoverReport(code,payload,()=>run('inspect',{},false)):JSON.parse(await fs.readFile(output,'utf8'));
      if(code===31&&!result.report.length){
        // No per-setting claims without evidence. Hold comparison until a fresh boot.
        result.effect='reboot';
        await recordChange({kind:'system',mode,effect:'reboot'});
      }
      if(mode!=='checkpoint'&&mode!=='provisioned'&&result.ok&&!result.cancelled){
        const paths=payload.scope==='game'&&payload.gamePath?[payload.gamePath]:undefined;
        if(paths&&mode==='apply'&&fps){
          try{await fps.init();await fps.addGame(payload.gamePath)}
          catch{result.watchWarning='Игра сохранена. Не удалось добавить EXE в статистику FPS.'}
        }
        const change=confirmedChange(mode,payload,result);
        if(change){
          result.effect=change.effect;
          await recordChange(change,paths);
        }
      }
      if(mode!=='checkpoint'&&mode!=='provisioned'){
        const reportName=payload.scope==='power'?'last-power-optimization.json':payload.scope==='game'?'last-game-optimization.json':'last-optimization.json';
        await saveReport(path.join(app.getPath('userData'),reportName),mode,result);
      }
      return result;
    }finally{await fs.rm(directory,{recursive:true,force:true}).catch(()=>{});}
  }
  async function inspectStatus(){
    assertWindows();
    const current=()=>({...((cachedStatus)||{ok:true,active:false,remaining:0,checks:[]}),last:cachedLast,running:session.isRunning(),operation:session.current()});
    // Poll the in-memory operation while Windows works; do not spawn another full audit every two seconds.
    if(session.isRunning())return current();
    const inspected=await session.inspect(async()=>{
      const state=await run('inspect',{},false);
      if(state.ok)cachedStatus=state;
      try{cachedLast=JSON.parse(await fs.readFile(path.join(app.getPath('userData'),'last-optimization.json'),'utf8'));}catch{}
      return {...cachedStatus,...state,last:cachedLast};
    });
    return {...inspected,running:session.isRunning(),operation:session.current()};
  }
  ipcMain.handle('optimization:status',inspectStatus);
  const firstWorker=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','first-run.ps1'):path.join(__dirname,'first-run.ps1');
  const first=require('./first-run.cjs').createFirstRun({
    session,activities,run,
    inspect:()=>session.isRunning()?run('inspect',{},false):inspectStatus(),
    scan:async()=>JSON.parse(await ps(`& ${quote(firstWorker)} -Mode scan`,30000)),
    remove:async(build,row)=>{
      // Only a reviewed, allow-listed ID and an opaque native identity travel
      // to the current-user worker. Never pass a renderer command or EXE path.
      const data=Buffer.from(JSON.stringify({build,apps:[row]})).toString('base64');
      const [outcome]=JSON.parse(await ps(`& ${quote(firstWorker)} -Mode remove -PayloadBase64 ${quote(data)}`,120000));
      return outcome;
    },
    progress:value=>{
      const win=getWindow();
      if(win&&!win.isDestroyed())win.webContents.send('first-run:progress',value);
    }
  });
  for(const action of ['review','apply']){
    ipcMain.handle('first-run:'+action,async(event,...args)=>{
      assertWindows();
      if(!trusted(event))throw Error('Недоступное окно.');
      const result=await first[action](...args);
      if(action==='apply'&&result.removed?.length)await recordChange({kind:'apps',mode:'remove',effect:'none'});
      return result;
    });
  }
  ipcMain.handle('optimization:checkpoint',(event,profile,version)=>{
    assertWindows();
    if(!trusted(event)||!['10','11'].includes(version)||!(profile==='custom'||catalog.profiles.some(row=>row.id===profile)))
      throw Error('Проверьте выбранный профиль.');
    return session.exclusive('checkpoint',async phase=>{
      if((await system()).version!==version)throw Error('Выберите установленную версию Windows.');
      // The action is a separate, explicit button within a native review dialog.
      // Windows requests elevation independently. It never applies a tweak.
      phase('windows');
      const result=await run('checkpoint',{profile,version},true);
      await activities.add([{target:{page:'tweaks'},kind:'checkpoint',
        title:result.cancelled?'Создание точки отменено':result.ok?'Точка восстановления проверена':'Точка восстановления не подтверждена',
        detail:result.checkpoint||result.error||'Изменений нет.',status:result.cancelled?'cancelled':result.ok?'success':'error'}]);
      return result;
    });
  });
  ipcMain.handle('optimization:restore-tweak',(event,id,version)=>{
    assertWindows();
    const step=catalog.steps.find(row=>!row.special&&row.id===id);
    if(!trusted(event)||!['10','11'].includes(version)||!step)throw Error('Недоступная настройка.');
    return session.exclusive('restore',async phase=>{
      const state=await run('inspect',{},false);
      const record=state.tweakRecords?.find(item=>item.id===id);
      if(!state.ok||state.needsRecovery||!record||state.windows?.version!==version)
        throw Error('Проверьте версию Windows и сохранённые значения.');
      if(record.related.length||record.conflict)throw Error('Параметр изменился или связан с другим твиком. Обновите список.');
      const label=step.variants?.[version]?.label||step.label||step.name;
      phase('confirmation');
      const choice=await dialogs.showMessageBox(getWindow(),{
        type:'question',title:'Вернуть «'+label+'»?',message:'Остальные твики сохранятся.',
        items:record.items.map(item=>({title:item.name,detail:'Сейчас — '+item.current+'\nВернётся — '+item.before})),
        detail:step.restart||'GTM PC проверит каждое восстановленное значение.',
        buttons:['Отмена','Вернуть выбранное'],defaultId:0,cancelId:0
      });
      if(choice.response!==1)return {ok:true,cancelled:true,report:[]};
      phase('windows');
      const result=await run('restore-tweak',{id,stamp:record.stamp,version},true);
      if(result.ok&&!result.cancelled&&restart)await restart.removeTweak(id).catch(()=>{});
      await activities.add([{target:{page:'tweaks'},kind:'restore',title:result.cancelled?'Отмена твика прервана':result.ok?'Твик возвращён':'Не удалось вернуть твик',
        detail:label+(result.error?' · '+result.error:''),status:result.cancelled?'cancelled':result.ok?'success':'error'}]);
      return result;
    });
  });
  ipcMain.handle('optimization:power-status',async()=>{
    assertWindows();
    if(!session.isRunning())cachedPowerStatus=await run('inspect',{scope:'power'},false);
    return {...(cachedPowerStatus||{ok:true,active:false,remaining:0,checks:[]}),running:session.isRunning(),operation:session.current()};
  });
  ipcMain.handle('optimization:power-restore',()=>{assertWindows();return session.exclusive('power',async setPhase=>{
    if(gamePower.active())throw Error('Сначала завершите игру или восстановите временный план.');
    const current=await run('inspect',{scope:'power'},false);
    if(!current.ok||!current.power)throw Error('Не удалось определить действующий план.');
    setPhase('confirmation');
    const choice=await dialogs.showMessageBox(getWindow(),{type:'question',message:'Вернуть исходный план питания?',detail:'Включится план, который действовал до первого изменения. Созданные GTM PC копии планов будут удалены. Системные твики сохранятся.',buttons:['Отмена','Восстановить питание'],defaultId:0,cancelId:0});
    if(choice.response!==1)return {ok:true,cancelled:true,report:[]};
    setPhase('windows');const result=await run('restore',{scope:'power',expectedPower:current.power},true);await activities.add(optimizationEvents('restore',{scope:'power'},result));return result;
  })});

  async function gameState(){
    const state=await run('inspect',{scope:'game'},false);
    if(!state.ok)throw Error(state.error||'Не удалось проверить библиотеку.');
    return state;
  }
  const gamePower=require('./game-power.cjs').createGamePower({
    directory:app.getPath('userData'),session,gameState,ps,readSignal,
    confirm:options=>dialogs.showMessageBox(getWindow(),options)
  });
  ipcMain.handle('game-tools:power',(event,...args)=>{
    assertWindows();
    if(!trusted(event))throw Error('Недоступное окно.');
    return gamePower.action(...args);
  });
  const nvidia=require('./nvidia-profile.cjs').createNvidia(app.getPath('userData'));
  const tools=createGameTools({
    session,gameState,system,activities,readSignal,driver:nvidia,clipboard,shell,onProfileChanged:record,
    confirm:options=>dialogs.showMessageBox(getWindow(),options),
    exists:location=>fs.stat(location).then(file=>file.isFile(),()=>false),
    programFiles:process.env.ProgramFiles||'C:\\Program Files'
  });
  for(const name of ['profile','open']){
    ipcMain.handle('game-tools:'+name,(event,action,id,version)=>{
      assertWindows();
      if(!trusted(event))throw Error('Недоступное окно.');
      return tools[name](action,id,version);
    });
  }
  ipcMain.handle('optimization:game-status',async()=>{
    assertWindows();
    if(session.isRunning())return {...(cachedGameStatus||{ok:true,active:false,remaining:0,checks:[]}),running:true,operation:session.current()};
    const state=await gameState();
    await Promise.all((state.savedGames||[]).map(async saved=>{
      saved.driverManaged=await nvidia.managed(saved).catch(()=>true);
      saved.available=acceptsGame(saved.id,saved.gamePath)&&await fs.stat(saved.gamePath).then(file=>file.isFile(),()=>false);
    }));
    cachedGameStatus=state;
    return {...state,running:session.isRunning(),operation:session.current()};
  });

  async function restoreGames(id,recover=false){
    assertWindows();
    return session.exclusive('restore',async setPhase=>{
      // Show the dialog immediately. The privileged worker checks the exact id
      // and path again under the journal mutex before it changes anything.
      const state=(!recover&&cachedGameStatus?.ok)?cachedGameStatus:await gameState();
      if(!recover&&state.needsRecovery)throw Error('Сначала завершите восстановление библиотеки.');
      if(recover&&!state.needsRecovery)throw Error('Незавершённых операций нет.');
      if(recover)id=state.removingGame;
      const selected=state.savedGames?.find(row=>row.id===id);
      if((!recover||id)&&(!selected||!id||state.removingGame&&id!==state.removingGame)){
        throw Error('Игра не найдена. Обновите библиотеку.');
      }
      const payload=selected?{scope:'game',game:id,gamePath:selected.gamePath}:{scope:'game'};
      const affected=selected?[selected]:state.pendingGame?[]:(state.savedGames||[]);
      const drivers=[],notices=[];
      for(const row of affected)if(await nvidia.managed(row)){
        drivers.push(row);
        notices.push(driverNotice(await nvidia.recovery(row)));
      }
      const detail=selected
        ?selected.gamePath+'\nВернутся настройки Windows для этой игры. Файлы игры останутся на диске. Общий приоритет для других копий сохранится.'
        :state.pendingGame?'Будут отменены изменения последней незавершённой операции. Остальные профили сохранятся.'
        :'В старой резервной копии нет границы последней операции. Восстановятся игровые настройки всех игр. Системные твики не изменятся.';
      setPhase('confirmation');
      const answer=await dialogs.showMessageBox(getWindow(),{
        type:'question',message:recover?'Завершить восстановление библиотеки?':'Убрать игру из библиотеки?',
        detail:detail+(drivers.length?'\nСначала GTM PC отменит своё изменение питания NVIDIA. Если затем отменить запрос Windows, игра останется в библиотеке.\n'+notices.join(''):''),buttons:['Отмена',recover?'Восстановить':'Убрать игру'],defaultId:0,cancelId:0
      });
      if(answer.response!==1)return {ok:true,cancelled:true,report:[]};
      setPhase('windows');
      for(const row of drivers){
        const outcome=await nvidia.restore(row);
        if(outcome.state==='available')await record([row.gamePath,...(outcome.applications||[])]);
        cachedGameStatus=null;
        await activities.add([{target:{page:'gaming'},kind:'restore',status:outcome.state==='external'?'warning':'success',title:'Профиль NVIDIA',detail:outcome.message}]);
      }
      const result=await run('restore',payload,true);
      if(result.ok&&!result.cancelled)for(const game of affected)await gamePower.remove(game);
      if(drivers.length&&result.cancelled)result.driverRestored=true;
      if(result.ok&&!result.cancelled&&selected&&!recover){
        const savedGames=state.savedGames.filter(game=>game.id!==selected.id);
        cachedGameStatus={...state,savedGames,active:savedGames.length>0,
          appliedTargets:(state.appliedTargets||[]).filter(rule=>rule.gamePath!==selected.gamePath)};
      }else cachedGameStatus=null;
      await activities.add(optimizationEvents('restore',payload,result));
      return result;
    });
  }
  ipcMain.handle('optimization:game-restore',()=>restoreGames(null,true));
  ipcMain.handle('optimization:game-remove',(_,id)=>restoreGames(id));
  ipcMain.handle('optimization:custom-game',async()=>{
    assertWindows();
    if(session.isRunning()||pickerOpen)throw Error('Дождитесь завершения операции.');
    pickerOpen=true;
    pendingGame=null;
    try{
      const choice=await dialog.showOpenDialog(getWindow(),{title:'Добавить игру в библиотеку',properties:['openFile'],filters:[{name:'Исполняемый файл игры',extensions:['exe']}]});
      if(choice.canceled)return null;
      const state=cachedGameStatus||await gameState();
      if(state.needsRecovery||session.isRunning())throw Error('Завершите текущую операцию и повторите выбор.');
      const selected=selectGame(choice.filePaths[0],state.savedGames);
      if(!(await fs.stat(selected.gamePath)).isFile())throw Error('Файл игры недоступен.');
      if(!selected.existing)pendingGame=selected;
      return selected;
    }finally{pickerOpen=false}
  });
  ipcMain.handle('optimization:apply',(_,input,version)=>{assertWindows();return session.exclusive(input?.scope==='power'?'power':'apply',async setPhase=>{
    try {
    if(input?.scope==='power'&&gamePower.active())throw Error('Сначала завершите игру или восстановите временный план.');
    let status=input?.scope==='game'&&cachedGameStatus?cachedGameStatus:['game','power'].includes(input?.scope)?await run('inspect',{scope:input.scope},false):null;
    if(status&&!status.ok)throw new Error(status.error||(input?.scope==='power'?'Не удалось проверить питание.':'Не удалось проверить игры.'));
    const actual=status?.windows||JSON.parse(await ps("$build=[int](Get-CimInstance Win32_OperatingSystem).BuildNumber; @{version=$(if($build -ge 22000){'11'}else{'10'});build=$build} | ConvertTo-Json -Compress",30000));
    let gamePath=null;
    if(input?.scope==='game'){
      if(!Array.isArray(input.selected)||input.selected.some(id=>!['game-gpu','game-fullscreen','game-priority'].includes(id)))throw Error('Недопустимый игровой профиль.');
      const saved=status.savedGames?.find(row=>row.id===input.game);
      const picked=pendingGame;
      pendingGame=null;
      if(picked?.id===input.game&&saved)throw Error('Библиотека изменилась. Обновите список игр.');
      gamePath=saved?.gamePath||(picked?.id===input.game?picked.gamePath:null);
      if(!acceptsGame(input.game,gamePath)||!(await fs.stat(gamePath).then(file=>file.isFile(),()=>false)))throw Error('Файл игры недоступен. Проверьте путь.');
    }else if(!input?.scope&&(input?.game!=='none'||input?.power!=='keep')){
      throw Error('Игры и питание настраиваются отдельно от системных твиков.');
    }
    const plan=buildPlan(input,version,actual.version,gamePath,actual.build);
    status=status||await run('inspect',plan.scope==='game'?{scope:'game'}:{},false);
    if(!status.ok)throw new Error(status.error||'Не удалось прочитать состояние.');
    if(status.needsRecovery)throw new Error(plan.scope==='power'?'Прервана отдельная операция питания. Системные твики восстанавливать не нужно.':'Сначала завершите восстановление прерванной операции.');
    const unavailable=plan.ids.filter(id=>status.availability?.[id]?.available===false);
    if(unavailable.length)throw new Error('Выбранные пункты недоступны на этом ПК. Обновите список настроек: '+unavailable.map(id=>catalog.steps.find(step=>step.id===id)?.name||id).join(', '));
    plan.ratingPlan.ids=plan.ratingPlan.ids.filter(id=>status.availability?.[id]?.available!==false);
    if(plan.scope){
    setPhase('confirmation');
    const power=plan.scope==='power'?powerPlans.find(p=>p.id===plan.power):null;
    if(power){
      if(!status.power)throw Error('Не удалось определить действующий план питания.');
      plan.expectedPower=status.power;
      plan.renameLegacy=power.id==='lagophone'&&status.legacyPerformance===true;
    }
    const choice=await dialogs.showMessageBox(getWindow(),{type:'warning',title:power?'Изменить план питания?':'Применить профиль?',
      message:power?(plan.renameLegacy?'Схема LAGOPHONE Performance получит имя GTM PC Performance. Её параметры сохранятся.':'Включить выбранную схему в Windows?'):gamePath?'Применить игровой профиль?':'Изменений: '+plan.ids.length,items:power?[{title:power.name,detail:power.detail}]:plan.ids.map(id=>{const step=catalog.steps.find(s=>s.id===id);const description={...step,...step.variants?.[actual.version]};return {title:description.name,detail:description.attention?.consequence||''}}),
      detail:gamePath?gamePath+'\n'+
        (plan.ids.includes('game-priority')?'Приоритет Windows действует на все процессы с именем '+path.win32.basename(gamePath)+'. ':'')+
        (plan.ids.includes('game-gpu')?'Видеокарта выбирается только для указанного пути. ':'')+
        (!plan.ids.length?'Только наблюдение. Добавим EXE в статистику FPS без включения сбора, если он выключен. ':'')+
        (status.savedGames?.some(game=>game.id===plan.game)?'Снятые настройки вернутся к прежним значениям, если они не изменялись вручную. Общий приоритет сохранится, пока его использует другая игра. ':'')+
        'Для сохранения профиля потребуется подтверждение Windows.':'Исходные значения будут сохранены до изменений. Windows запросит права администратора. При ошибке программа попытается выполнить откат; результат будет показан в отчёте.',buttons:['Отмена','Применить'],defaultId:0,cancelId:0});
    if(choice.response!==1){const result={ok:true,cancelled:true,report:[]};await activities.add(optimizationEvents('apply',input,result));return result;}
    }
    setPhase('windows');
    const result=await run('apply',plan,true);
    if(plan.scope==='game'){
      cachedGameStatus=null;
    }
    if(restart&&!plan.scope&&result.effect==='reboot')result.restart=await restart.afterApply({...plan,profile:result.profile||plan.profile},result,actual.version);
    await activities.add(optimizationEvents('apply',plan,result));return result;
    } catch(error){await activities.add([{target:input?.scope==='game'?{page:'gaming',game:input.game}:input?.scope==='power'?{page:'tweaks',section:'power'}:{page:'tweaks'},kind:'apply',status:'error',title:'Ошибка применения настроек',detail:error.message}]);throw error}
  });});
  ipcMain.handle('optimization:restore',()=>{assertWindows();return session.exclusive('restore',async setPhase=>{
    try {
    setPhase('confirmation');
    const choice=await dialogs.showMessageBox(getWindow(),{type:'question',message:'Восстановить исходные настройки?',detail:'Восстановятся сохранённые параметры реестра, состояния служб и план питания. Настройки, изменённые сторонними программами, могут потребовать ручной проверки.',buttons:['Отмена','Восстановить'],defaultId:0,cancelId:0});
    if(choice.response!==1){const result={ok:true,cancelled:true,report:[]};await activities.add(optimizationEvents('restore',null,result));return result;}
    setPhase('windows');
    const result=await run('restore',{},true);
    if(restart&&result.ok&&!result.cancelled)await restart.clear().catch(()=>{});
    await activities.add(optimizationEvents('restore',null,result));return result;
    } catch(error){await activities.add([{kind:'restore',status:'error',title:'Ошибка восстановления настроек',detail:error.message}]);throw error}
  });});
  return {startGamePower:gamePower.start,gamePowerActive:gamePower.active,stopGamePower:gamePower.stop,
    isRunning:()=>session.isRunning(),isMutating:()=>session.isRunning()&&session.current().mode!=='restart',status:inspectStatus,exclusive:(mode,task)=>session.exclusive(mode,task)};
}
module.exports={registerOptimizer};
