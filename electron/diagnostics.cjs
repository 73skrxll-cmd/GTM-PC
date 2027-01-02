'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs}=require('./windows-powershell.cjs');
const catalog=require('../shared/optimization.json');
const plans=require('../shared/power-plans.json');
const finite=n=>Number.isFinite(n)&&n>=0;
const rate=n=>finite(n)&&n>1&&n<=2000?Math.round(n):null;
function displays(screens){
  return (screens||[]).filter(s=>s&&s.width>0&&s.height>0).map(s=>{
    const hz=rate(s.hz);
    const rates=[...new Set((s.rates||[]).map(rate).filter(Boolean))].sort((a,b)=>a-b);
    return {label:s.label,primary:!!s.primary,width:s.width,height:s.height,hz,rates,
      higher:hz&&rates.length&&rates.at(-1)>hz+1?rates.at(-1):null};
  });
}
function sample(row){
  if(!finite(row?.used)||!finite(row.limit)||!row.limit||!finite(row.available))return null;
  return {used:row.used,limit:row.limit,available:row.available,ratio:row.used/row.limit};
}
function createPeakTracker(){
  let key='',peak=null;
  return {
    ingest(memory,running){
      const ids=(running||[]).map(g=>g.pid).sort().join(',');
      const value=sample(memory);
      if(!ids){key='';return}
      if(!value)return;
      if(key!==ids){key=ids;peak=null}
      if(!peak||peak.ratio<value.ratio)peak={...value,at:Date.now(),games:running.map(g=>g.name)};
    },
    read:()=>peak
  };
}
function latency(test){
  if(!test?.times?.length)return null;
  const values=test.times.filter(finite);
  if(!values.length)return {address:test.address,received:0};
  const sorted=[...values].sort((a,b)=>a-b),mid=Math.floor(values.length/2);
  const median=values.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  const jitter=values.length>1?values.slice(1).reduce((sum,v,i)=>sum+Math.abs(v-values[i]),0)/(values.length-1):null;
  return {address:test.address,received:values.length,median,jitter,loss:100*(test.times.length-values.length)/test.times.length};
}
const builtInGames=require('./fps-games.cjs').map(g=>g.exe);
const processName=name=>name.toLowerCase().replace(/\.exe$/,'');
const startupApps=new Set(['discord','spotify','steam','epicgameslauncher','msedge','chrome','firefox','telegram','slack','teams','ms-teams','zoom']);
function rank(data,custom=[]){
  const excluded=new Set([...builtInGames,...custom,'GTM PC','PresentMon','electron','Idle','System','Registry','Memory Compression','_Total'].map(processName));
  const idle=Number.isInteger(data.idle)&&data.idle>=5&&data.idle<=data.samples;
  const valid=(data.apps||[]).filter(x=>x&&finite(x.cpu)&&x.cpu<=100&&finite(x.ram)&&typeof x.name==='string'&&
    x.name.length>0&&x.name.length<=260&&!excluded.has(processName(x.name))&&Number.isInteger(x.pid)&&x.pid>4&&
    /^\d{16,19}$/.test(x.started)&&x.seen>=2);
  const rows=valid.map(x=>({name:x.name,pid:x.pid,instances:x.instances,cpu:x.cpu,ram:x.ram,
    sustained:idle&&x.high>=Math.ceil(data.idle*.6)&&x.high<=data.idle,
    startup:startupApps.has(processName(x.name))}));
  const top=key=>rows.filter(x=>x[key]>0).sort((a,b)=>b[key]-a[key]).slice(0,5);
  const cpu=top('cpu'),ram=top('ram');
  return {cpu,ram,idle,seconds:data.seconds,at:Date.now(),
    indexer:Math.round(10*rows.filter(x=>/^Search(Indexer|ProtocolHost|FilterHost)$/i.test(x.name)).reduce((n,x)=>n+x.cpu,0))/10};
}
function settingsUri(key,build){
  if(!Number.isInteger(build)||build<10240)return null;
  const routes=new Map([
    ['display',build>=17134?'display-advanced':'display'],
    ['quiet',build>=22621?'notifications':build>=17134?'quiethours':null],
    ['hours',build>=14393?'windowsupdate-activehours':null],
    ['limits',build>=16299?'delivery-optimization-advanced':null],
    ['sharing',build>=15063?'crossdevice':null],
    ['rgb',build>=22631?'personalization-lighting':null],
    ['startup',build>=17134?'startupapps':null],
    ['index',build>=18362?'search-windows':null],
    ['updates','windowsupdate'],['game',build>=15063?'gaming-gamemode':null],
    ['clips',build>=15063?'gaming-gamedvr':null]
  ]);
  return routes.get(key)?'ms-settings:'+routes.get(key):null;
}
// Store only comparisons, never device names, network addresses or user paths.
function baseline(data){
  return {at:Date.now(),net:data.link?.kind||null,render:data.render,capture:data.capture,
    steam:data.launchers?.steam,epic:data.launchers?.epic};
}
function check(previous,current){
  if(current==null)return 'Проверить вручную';
  if(previous!=null&&(typeof current==='object'
    ?current.digest!==previous.digest||current.count!==previous.count:current!==previous))return 'Изменилось';
  return current===false||current?.count===0?'Проверить вручную':'Обнаружено';
}
const stamp=ms=>Number.isFinite(ms)&&Number.isFinite(new Date(ms).getTime())?new Date(ms).toLocaleString('ru-RU'):'—';
// Use a closed vocabulary for exported text. Free-form notes, EXE/profile names,
// activity details, IPs, hardware identifiers and paths never enter the export.
function report({previous,now,hardware,opt,fps,manual,history,peak,version}){
  const knownWindows=['10','11'].includes(hardware.version)?hardware.version:'—';
  const lines=['GTM PC '+version+'  ·  '+stamp(Date.now()),'Windows '+knownWindows+'  ·  сборка '+(/^\d{4,6}$/.test(hardware.build)?hardware.build:'—'),'',
    previous?'Состояние до изменений · '+stamp(previous.at):'Нет исходного замера. Показано текущее состояние.',
    'Проверка устройств и подключений'];
  const current=baseline(now);
  for(const [key,name] of Object.entries({net:'Сетевой интерфейс',render:'Вывод звука',capture:'Микрофон',steam:'Steam',epic:'Epic Games'})){
    const value=current[key];
    const label=v=>v==null?'нет данных':typeof v==='boolean'?(v?'найден':'не найден'):key==='net'?
      ({wifi:'Wi-Fi',ethernet:'Ethernet',other:'другое'})[v]||'нет данных':Number.isInteger(v.count)?String(v.count):'—';
    lines.push(name+' — '+check(previous?.[key],value)+' · '+(previous?label(previous[key])+' → ':'')+label(value));
  }
  lines.push('Проверка запуска игры вручную — '+(manual==='ok'?'Работает':manual==='fail'?'Не запустилась':'Проверить вручную'),
    'Обнаружение устройства или лаунчера не подтверждает его работу.','','Последние изменения');
  const labels=new Map(catalog.steps.map(s=>[s.id,s.label||s.name]));
  const states=new Map(Object.entries({applied:'Применено',restored:'Возвращено',skipped:'Пропущено',error:'Ошибка'}));
  const rows=(opt?.last?.report||[]).filter(r=>labels.has(r.id)&&states.has(r.status));
  for(const row of rows)lines.push(states.get(row.status)+' · '+labels.get(row.id));
  if(!rows.length)lines.push('Нет подробного отчёта об операции.');
  if(opt?.ok){
    const active=[...(opt.appliedTargets||[]).filter(x=>x.enabled),
      ...(opt.tweakRecords||[]).filter(x=>!x.conflict&&x.items?.some(item=>!item.original))].filter(x=>labels.has(x.id)).map(x=>labels.get(x.id));
    if(active.length)lines.push('Активные изменения GTM PC — '+[...new Set(active)].join(', '));
    if(opt.needsRecovery)lines.push('Требуется завершить восстановление.');
  }
  const action=new Map(Object.entries({apply:'Применение',restore:'Восстановление',power:'План питания',windows:'Инструменты Windows',driver:'Драйверы',cancel:'Отмена'}));
  const status=new Map(Object.entries({success:'Успешно',warning:'Проверить',error:'Ошибка',cancelled:'Отменено'}));
  for(const item of (history?.items||[]).filter(x=>action.has(x.kind)&&status.has(x.status)).slice(0,8))
    lines.push(stamp(Date.parse(item.at))+' · '+action.get(item.kind)+' · '+status.get(item.status));
  lines.push('','Замеры · средний FPS / 1% Low / 0,1% Low');
  const metrics=[...(fps?.benchmark?.runs||[]).filter(r=>!r.reason).slice(0,5),...(fps?.games||[]).slice(0,3)];
  if(!metrics.length)lines.push('Нет замеров.');
  for(const r of metrics)lines.push((r.seconds?'Сцена':'Сеанс')+' · '+stamp(Date.parse(r.startedAt))+' · '+
    [r.average,r.low1,r.low01].map(x=>finite(x)?x.toFixed(1):'—').join(' / '));
  if(peak)lines.push('Пик системной памяти в игре — '+Math.round(100*peak.ratio)+'% лимита.');
  lines.push('','Как отменить изменения','Твики → Применённые → Вернуть выбранное',
    'Твики → План питания → Вернуть исходный план',
    'Оптимизация игр → Карточка игры → Вернуть настройки NVIDIA или убрать игру из библиотеки');
  return lines.join('\r\n');
}
function createDiagnostics({app,ipcMain,dialog,shell,system,trusted,readSignal,optimizer,fps,activities,peaks,getWindow,platform=process.platform,execute=execFile}){
  const pending=new Map();
  let processRows=new Map();
  let lastLoad=null,cached=null,preview=null,saving=null;
  const stateFile=()=>path.join(app.getPath('userData'),'diagnostic-before.json');
  function handle(channel,callback){
    ipcMain.handle(channel,(event,...args)=>{
      if(!trusted(event)||platform!=='win32'||readSignal.aborted)throw Error('Проверка доступна только в приложении Windows.');
      return callback(...args);
    });
  }
  function run(mode,target='cloudflare',row){
    if(!['overview','network','background','extras','baseline','signature','location'].includes(mode)||!['cloudflare','google'].includes(target))throw Error('Неизвестный режим.');
    const key=row?mode+':'+row.pid+':'+row.started:mode==='network'?mode+':'+target:mode;
    if(pending.has(key))return pending.get(key);
    const script=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','diagnostics.ps1'):path.join(__dirname,'diagnostics.ps1');
    const task=new Promise((resolve,reject)=>execute(windowsPowerShellExecutable(),
      [...workerArgs,'-ExecutionPolicy','Bypass','-File',script,'-Mode',mode,'-Target',target,...(row?['-ProcessId',String(row.pid),'-StartTicks',row.started]:[])],
      {env:windowsPowerShellEnvironment(),windowsHide:true,signal:readSignal,timeout:mode==='background'?55000:mode==='baseline'?6000:35000,maxBuffer:2**20},
      (err,out)=>{
        if(err)return reject(Error('Windows не завершила проверку. Повторите попытку.'));
        try{resolve(JSON.parse(out.replace(/^\uFEFF/,'')))}catch{reject(Error('Неполный ответ Windows.'))}
      })).finally(()=>pending.delete(key));
    pending.set(key,task);
    return task;
  }
  async function overview(refresh){
    if(!refresh&&cached&&Date.now()-cached.at<60000)return cached;
    const value=await run('overview');
    cached={...value,at:Date.now()};
    return cached;
  }
  async function beforeChange(force=false){
    try{
      const data=(!force&&cached&&Date.now()-cached.at<20000)?cached:await run('baseline');
      await fs.mkdir(app.getPath('userData'),{recursive:true});
      const tmp=stateFile()+'.'+randomUUID()+'.tmp';
      await fs.writeFile(tmp,JSON.stringify(baseline(data)),{mode:0o600,flag:'wx'});
      await fs.rename(tmp,stateFile());
      cached=null;
      return true;
    }catch{
      // Do not compare the next change with an unrelated older snapshot.
      if(!force)await fs.unlink(stateFile()).catch(()=>{});
      return false;
    }
  }
  handle('diagnostics:read',async(mode,option)=>{
    if(mode==='peak')return peaks.read();
    if(mode==='lastLoad')return lastLoad;
    if(mode==='overview'){
      const d=await overview(option==='refresh');
      return {at:d.at,link:d.link,memory:d.memory,peak:peaks.read(),displays:displays(d.displays),restart:d.restart,
        power:plans.find(x=>x.guid&&x.guid===d.power?.toLowerCase())?.name||null};
    }
    if(mode==='network'){
      const data=await run(mode,option);
      return {router:latency(data.router),remote:latency(data.remote),link:data.link};
    }
    if(mode==='background'){
      const [data,names]=await Promise.all([run(mode),fps.gameNames?.()||[]]);
      lastLoad=rank(data,names);
      const shown=new Set([...lastLoad.cpu,...lastLoad.ram].map(x=>x.pid));
      processRows=new Map(data.apps.filter(x=>shown.has(x.pid)).map(x=>[x.pid,x]));
      return lastLoad;
    }
    if(mode==='extras')return {...await run(mode),lastLoad};
    throw Error('Неизвестная проверка.');
  });
  handle('diagnostics:process',async(action,pid,at)=>{
    const row=processRows.get(pid);
    if(!row||!lastLoad||at!==lastLoad.at||Date.now()-at>600000||!['location','signature','startup'].includes(action))
      throw Error('Повторите проверку фоновых приложений.');
    const details=await run(action==='signature'?'signature':'location','cloudflare',row);
    const file=details.file;
    if(typeof file!=='string'||!/^[a-z]:\\/i.test(file)||/[\x00-\x1f"<>|*?:]/.test(file.slice(2))||
      path.win32.basename(file).toLowerCase()!==row.name.toLowerCase()+'.exe'||
      path.win32.normalize(file)!==file)throw Error('Программа уже закрыта или недоступна.');
    if(action==='location'){shell.showItemInFolder(file);return {}}
    if(action==='startup'){
      const uri=settingsUri('startup',Number((await system()).build));
      if(!uri||!startupApps.has(processName(row.name)))throw Error('Раздел автозагрузки недоступен.');
      await shell.openExternal(uri);return {};
    }
    return {status:String(details.status||'Unknown'),publisher:String(details.publisher||'').slice(0,150)};
  });
  handle('diagnostics:settings',async(key,version)=>{
    const hardware=await system(),build=Number(hardware.build);
    if(!['10','11'].includes(version)||hardware.version!==version)throw Error('Выберите установленную версию Windows.');
    if(key==='indexPanel'){
      const control=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','control.exe');
      return new Promise((resolve,reject)=>execute(control,['/name','Microsoft.IndexingOptions'],{windowsHide:false,signal:readSignal,timeout:15000},
        e=>e?reject(Error('Откройте «Параметры индексирования» через меню «Пуск».')):resolve()));
    }
    const uri=settingsUri(key,build);
    if(!uri)throw Error('Этот пункт недоступен в вашей сборке Windows.');
    return shell.openExternal(uri);
  });
  handle('diagnostics:report',async(action,option)=>{
    if(optimizer.isRunning())throw Error('Дождитесь завершения операции.');
    if(action==='baseline')return {saved:await beforeChange(true)};
    if(action==='preview'){
      const [previous,now,hardware,opt,stats,history]=await Promise.all([
        fs.readFile(stateFile(),'utf8').then(JSON.parse).catch(()=>null),run('baseline'),system(),
        optimizer.status().catch(()=>null),fps.status().catch(()=>null),activities.list().catch(()=>null)]);
      preview={id:randomUUID(),text:report({previous,now,hardware,opt,fps:stats,manual:option,history,peak:peaks.read(),version:app.getVersion()})};
      return preview;
    }
    if(action!=='save'||!preview||preview.id!==option||saving)throw Error('Откройте предварительный просмотр ещё раз.');
    const content=preview.text;
    saving=(async()=>{
      const answer=await dialog.showSaveDialog(getWindow(),{title:'Сохранить отчёт GTM PC',defaultPath:'GTM-PC-report.txt',filters:[{name:'Текст',extensions:['txt']}]});
      if(answer.canceled||!answer.filePath)return {saved:false};
      if(!/\.txt$/i.test(answer.filePath)||answer.filePath.slice(2).includes(':'))throw Error('Выберите файл TXT.');
      await fs.writeFile(answer.filePath,'\uFEFF'+content,'utf8');
      return {saved:true};
    })().finally(()=>{saving=null});
    return saving;
  });
  return {beforeChange:()=>beforeChange(),pendingSave:()=>saving};
}
module.exports={createDiagnostics,createPeakTracker,latency,rank,report,settingsUri,displays,baseline};
