const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs}=require('./windows-powershell.cjs');
const spec=require('../shared/presentmon.json');
const defaultGames=require('./fps-games.cjs');
function detectGames(output,games){const found=[];for(const line of output.split(/\r?\n/)){const match=line.match(/^"((?:[^"]|"")*)","(\d+)"/);if(!match)continue;const game=games.find(g=>g.exe.toLowerCase()===match[1].replaceAll('""','"').toLowerCase());if(game)found.push({id:game.id,name:game.name,exe:game.exe,pid:Number(match[2])})}return found}
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
function createFpsController({app,onMemory=()=>{},gameLoad,platform=process.platform,windowsBuild=process.platform==='win32'?Number(os.release().split('.')[2]):undefined,runFile=execFile,spawnProcess=spawn,detectInterval=5000}){
 // PresentMon 2.6.0 imports SetThreadDescription directly from Kernel32.
 // Windows 10 1607 only exposes it via dynamic lookup in KernelBase.
 // A non-Windows test host may explicitly emulate win32 without a build.
 const supported=platform==='win32'&&(windowsBuild===undefined||Number.isInteger(windowsBuild)&&windowsBuild>=15063);
 const unavailable=platform!=='win32'?'Сбор FPS доступен в Windows-версии GTM PC.':
   'Для сбора FPS нужна Windows 10 версии 1703 (сборка 15063) или новее, либо Windows 11.';
 const configFile=()=>path.join(app.getPath('userData'),'fps-settings.json');
 const iconRequests=new Set();
 function rememberIcon(gameId,location){
   if(!app.getFileIcon||!location||store.hasIcon(gameId)||iconRequests.has(gameId)||
      !/^[a-z]:\\/i.test(location)||!games.some(g=>g.id===gameId&&g.exe===path.win32.basename(location).toLowerCase()))return;
   iconRequests.add(gameId);
   void app.getFileIcon(location,{size:'large'}).then(icon=>{
     if(!icon.isEmpty())store.setIcon(gameId,icon.resize({width:40,height:40}).toDataURL());
   }).catch(()=>{});
 }
 let captureSessions=[];
 const store=require('./fps-stats.cjs').createFpsStore(()=>path.join(app.getPath('userData'),'fps-foreground.json'));
 let enabled=true,phase='idle',message='',games=[...defaultGames],directory=null,child=null,timer=null,heartbeat=null,launching=null,stopping=null,lastSave=0,initialization=null,generation=0,elevated=false,lastState='',polling=false,detector=null,detecting=false,runningGames=[],captureStopping=false,shutdown=false,captureStartedAt=0;
 const lifetime=new AbortController();
 let shutdownTask=null;
 const startedAt=new Date(Date.now()-process.uptime()*1000).toISOString();
 function scriptPath(){return app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','fps-worker.ps1'):path.join(__dirname,'fps-worker.ps1')}
 function binaryPath(){return app.isPackaged?path.join(process.resourcesPath,'presentmon','PresentMon.exe'):path.join(__dirname,'../assets/presentmon/PresentMon.exe')}
 function init(){if(initialization)return initialization;initialization=(async()=>{await store.load();try{const saved=JSON.parse(await fs.readFile(configFile(),'utf8'));enabled=saved.enabled!==false;for(const g of saved.custom||[])if(g&&/^custom-[a-f0-9]{32}$/.test(g.id)&&typeof g.exe==='string'&&/^[^<>:"/\\|?*\x00-\x1f]+\.exe$/i.test(g.exe)&&!games.some(x=>x.exe.toLowerCase()===g.exe.toLowerCase()))games.push({id:g.id,name:String(g.name).slice(0,100),exe:g.exe.toLowerCase()})}catch{}})();return initialization}
 async function config(){await fs.mkdir(path.dirname(configFile()),{recursive:true});await fs.writeFile(configFile()+'.tmp',JSON.stringify({enabled,custom:games.filter(g=>g.id.startsWith('custom-'))}));await fs.rename(configFile()+'.tmp',configFile())}
 function status(){
  return {enabled:supported&&enabled,phase:supported?phase:'unavailable',message:supported?message:unavailable,
   supported,version:spec.version,runningGames,
   ...(gameLoad&&supported&&enabled?{measurement:gameLoad.status()}:{}),...(supported&&enabled?{games:store.snapshot().games}:{games:[]})};
 }
 function ingest(data){
   captureSessions=Array.isArray(data.sessions)?data.sessions:[];
   if(enabled&&!shutdown&&gameLoad?.active()){
     if(data.phase==='stopped'||data.phase==='error')gameLoad.stop();
     else gameLoad.observe(data);
   }
   for(const row of captureSessions)rememberIcon(row.gameId,row.location);
   store.ingest(captureSessions.filter(s=>s.foregroundOnly));
   if(data.phase==='watching'&&data.memory&&runningGames.length){
     try{onMemory(data.memory,runningGames)}catch{}
   }

 }
 async function poll(){
   if(polling||!directory)return;
   polling=true;
   const source=directory;
   try{
     const text=await fs.readFile(path.join(source,'state.json'),'utf8');
     if(directory!==source||captureStopping)return;
     const data=JSON.parse(text);
     if(data.phase==='watching'&&Date.now()-Date.parse(data.updatedAt)>12000){
       phase='error';message='Сборщик FPS перестал отвечать. Выключите и снова включите статистику.';
       clearInterval(heartbeat);heartbeat=null;

       return;
     }
     if(text===lastState)return;
     lastState=text;
     ingest(data);
     if(data.phase==='needs-permission'&&!elevated&&enabled&&!shutdown){
       elevated=true;phase='permission';
       try{await launchWorker(true)}
       catch(error){
         phase='error';message=error.message;
         clearInterval(heartbeat);heartbeat=null;
         if(directory)await fs.writeFile(path.join(directory,'state.json'),JSON.stringify({phase:'error',message,sessions:[]})).catch(()=>{});
       }
       return;
     }
     phase=data.phase;message=data.message||'';
     if(Date.now()-lastSave>15000||['error','stopped'].includes(phase)){await store.save();lastSave=Date.now()}
   }catch{
     if(!captureStopping&&phase==='starting'&&Date.now()-captureStartedAt>30000){
       phase='error';message='Компонент сбора FPS не ответил. Повторите включение статистики.';
       clearInterval(heartbeat);heartbeat=null;
     }
   }finally{polling=false}
 }
 async function markChange(paths,effect){
   if(shutdown||!supported)return;
   await init();
   const targets=paths?new Set(paths.filter(Boolean).map(p=>path.win32.basename(p).toLowerCase())):null;
   const ids=targets?[...new Set(games.filter(g=>targets.has(g.exe)).map(g=>g.id))]:['*'];
   if(!ids.length)return;
   store.mark(ids,Date.now(),effect);
   if(directory&&!captureStopping){
     const file=path.join(directory,'split.json');
     try{
       await fs.writeFile(file+'.tmp',JSON.stringify({id:crypto.randomUUID().replaceAll('-',''),games:ids}));
       await fs.rename(file+'.tmp',file);
     }catch{
       // A session must not straddle two sets of settings.
       await stopCapture();
     }
   }
   await store.save();
 }
 async function launchWorker(asAdmin){
  if(!directory||captureStopping||shutdown||!enabled)return;
  const payload={directory,binary:binaryPath(),sessionName:'GTMPC-FPS-'+crypto.randomUUID().replaceAll('-',''),parentPid:process.pid,parentStartedAt:startedAt,games};
  const encoded=Buffer.from(JSON.stringify(payload)).toString('base64'),args=[...workerArgs,'-ExecutionPolicy','Bypass','-File',scriptPath(),'-PayloadBase64',encoded];
  lastState='';captureSessions=[];try{await fs.unlink(path.join(directory,'state.json'))}catch{}
  if(!directory||captureStopping||shutdown||!enabled)return;
  if(asAdmin){const command=`$p=Start-Process -FilePath ${quote(windowsPowerShellExecutable())} -Verb RunAs -PassThru -WindowStyle Hidden -ArgumentList ${quote(args.map(arg=>'"'+arg.replaceAll('"','')+'"').join(' '))}; $p.Id`;
   await new Promise((resolve,reject)=>runFile(windowsPowerShellExecutable(),[...workerArgs,'-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{windowsHide:true,env:windowsPowerShellEnvironment(),timeout:120000,signal:lifetime.signal},error=>error?reject(Error('Запрос прав Windows отменён. Включите сбор FPS снова в настройках.')):resolve()));
  }else{child=spawnProcess(windowsPowerShellExecutable(),args,{windowsHide:true,env:windowsPowerShellEnvironment(),stdio:'ignore'});child.on('error',()=>{phase='error';message='Не удалось запустить компонент сбора FPS.';if(directory)void fs.writeFile(path.join(directory,'state.json'),JSON.stringify({phase:'error',message,sessions:[]})).catch(()=>{})})}
 }
 async function startCapture(){await init();if(!enabled||shutdown||!supported||directory||launching)return;const token=++generation;captureStopping=false;captureStartedAt=Date.now();phase='starting';message='';
  const stale=()=>token!==generation||!enabled||shutdown;
  launching=(async()=>{
   try{
    const bytes=await fs.readFile(binaryPath());
    if(crypto.createHash('sha256').update(bytes).digest('hex')!==spec.sha256)throw Error('Не совпала контрольная сумма PresentMon. Переустановите GTM PC.');
    if(stale())return;
    const pending=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-fps-'));
    if(stale()){await fs.rmdir(pending).catch(()=>{});return}
    child=null;
    elevated=false;
    directory=pending;
    await fs.writeFile(path.join(directory,'heartbeat'),'1');
    if(stale())return;
    await launchWorker(false);
    if(stale())return;
    heartbeat=setInterval(()=>{if(directory)void fs.writeFile(path.join(directory,'heartbeat'),'1').catch(()=>{})},2000);
    heartbeat.unref?.();
    timer=setInterval(()=>void poll(),1000);
    timer.unref?.();
   }catch(error){phase='error';message=error.code==='ENOENT'?'Компонент PresentMon отсутствует. Установите новую сборку GTM PC.':error.message}
  })().finally(()=>{launching=null});
  await launching;
 }
 async function stopCapture(){
  // No worker and no captured frames: do not open, rewrite or wait on the
  // history file when a user closes the intro or an idle dashboard.
  if(!directory&&!launching&&!stopping){phase='idle';message='';return}
  await init();++generation;captureStopping=true;if(stopping)return stopping;stopping=(async()=>{
  clearInterval(timer);clearInterval(heartbeat);timer=heartbeat=null;
  if(directory&&!child&&!elevated){
   // Closing while the heartbeat file was being created: a worker was never
   // launched and cannot possibly acknowledge a stop request.
   const unused=directory;
   directory=null;
   await fs.rm(unused,{recursive:true,force:true}).catch(()=>{});
  }
  if(directory){const old=directory;let confirmed=false;
   await fs.writeFile(path.join(old,'stop'),'1');
   for(let i=0;i<45;i++){try{const data=JSON.parse(await fs.readFile(path.join(old,'state.json'),'utf8'));if(['stopped','error','needs-permission'].includes(data.phase)){ingest(data);confirmed=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}
   captureSessions=[];
   if(!confirmed){phase='error';message='Остановка сбора пока не подтверждена. Компонент завершится после потери связи с GTM PC.';await store.save();return;}
   directory=null;child=null;lastState='';setTimeout(()=>void fs.rm(old,{recursive:true,force:true}).catch(()=>{}),3000).unref?.();
  }
  store.finish();await store.save();phase='idle';message='';
 })().finally(()=>{stopping=null});return stopping}
 async function setEnabled(value){if(shutdown||!supported)return status();if(typeof value!=='boolean')throw Error('Недопустимое значение настройки.');await init();enabled=value;if(!enabled)gameLoad?.stop();await config();if(value){if(phase==='error')await stopCapture();await arm()}else{clearInterval(detector);detector=null;runningGames=[];await stopCapture()}return status()}
 async function addGame(location){if(shutdown||!supported)return status();const basename=path.win32.basename(location).toLowerCase();if(!/^[^<>:"/\\|?*\x00-\x1f]+\.exe$/.test(basename))throw Error('Нужен EXE игры.');if(!games.some(g=>g.exe===basename)){games.push({id:'custom-'+crypto.randomUUID().replaceAll('-',''),name:path.win32.basename(location).replace(/\.exe$/i,''),exe:basename});await config();if(enabled){await stopCapture();await detect()}}rememberIcon(games.find(g=>g.exe===basename).id,location);return status()}
 async function detect(){
  if(detecting||!enabled||shutdown||!supported)return;detecting=true;
  try{const output=await new Promise((resolve,reject)=>runFile(path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','tasklist.exe'),['/fo','CSV','/nh'],{windowsHide:true,signal:lifetime.signal,timeout:10000,maxBuffer:4*1024*1024,encoding:'utf8'},(error,text)=>error?reject(error):resolve(text)));
   if(!enabled||shutdown)return;const found=detectGames(output,games);runningGames=found;
   if(!found.length){try{onMemory(null,[])}catch{}}
   if(found.length&&!directory&&phase!=='error')await startCapture();else if(!found.length&&directory){await stopCapture();if(!directory)phase='waiting-game'}else if(!found.length&&phase!=='error')phase='waiting-game';
  }catch{if(!directory&&!shutdown){phase='error';message='Не удалось определить запущенные игры. Повторите включение сбора.'}}finally{detecting=false}
 }
 async function arm(){if(shutdown)return;await init();if(!enabled||shutdown||!supported)return;if(!detector){phase='waiting-game';detector=setInterval(()=>void serial(detect),detectInterval);detector.unref?.()}await detect()}
 async function stopAll(){clearInterval(detector);detector=null;runningGames=[];await stopCapture()}
 let queue=Promise.resolve();const serial=task=>{const result=queue.catch(()=>{}).then(task);queue=result.catch(()=>{});return result};
 function stop(){
  if(shutdownTask)return shutdownTask;
  shutdown=true;
  ++generation;
  clearInterval(detector);
  clearInterval(timer);
  clearInterval(heartbeat);
  // Interrupt only the detector/consent helper spawned by this controller.
  // An active capture is asked to close its own ETW session via the stop file.
  lifetime.abort();
  shutdownTask=serial(stopAll);
  return shutdownTask;
 }
 return {init,markChange:(paths,effect)=>serial(()=>markChange(paths,effect)),
   observeBoot:iso=>serial(async()=>{await init();if(store.observeBoot(iso))await store.save()}),gameNames:async()=>{await init();return games.map(g=>g.exe)},start:()=>serial(arm),stop,isCapturing:()=>!!(directory||launching||stopping),setEnabled:value=>serial(()=>setEnabled(value)),addGame:location=>serial(()=>addGame(location)),status:async()=>{await init();return status()}};
}
module.exports={createFpsController,detectGames};
