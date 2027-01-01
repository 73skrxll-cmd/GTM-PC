const path=require('node:path');
const os=require('node:os');
const {execFile}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs,elevatedWorker}=require('./windows-powershell.cjs');

const ttl=5*60*1000;
const rowKey=row=>row.id+'.'+row.revision;
const quote=text=>"'"+text.replaceAll("'","''")+"'";
const failure={
  20:'Предложение изменилось или больше недоступно. Повторите поиск.',
  21:'Для этой установки откройте Центр обновления Windows.',
  22:'Сначала перезагрузите компьютер и повторите поиск.',
  23:'Windows не удалось скачать драйвер. Проверьте подключение и повторите поиск.',
  24:'Windows не завершила установку. Проверьте журнал Центра обновления.',
  25:'Windows уже устанавливает обновление. Дождитесь завершения.',
  26:'Не удалось проверить результат установки. Откройте Центр обновления Windows.'
};
function validOffer(item){
  return item&&typeof item.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)
    &&Number.isInteger(item.revision)&&item.revision>0&&item.revision<=2147483647
    &&typeof item.title==='string'&&item.title.length>0&&item.title.length<=1000
    &&['display','net','bluetooth','media','usb','system'].includes(String(item.class).toLowerCase())
    &&['','license','interactive'].includes(item.blocked);
}
function createDriverUpdates({worker,optimizer,confirm,activities,readSignal,execute=execFile,now=Date.now,
  platform=process.platform,release=os.release}){
  let pending=null,cache=null,installing=false;
  function verifyWindows(version){
    const build=Number(release().split('.')[2]);
    if(platform!=='win32'||!Number.isInteger(build)||build<10240||version!==(build>=22000?'11':'10')){
      throw new Error('Для обновления выберите установленную версию Windows.');
    }
  }
  function search(version,refresh=false){
    readSignal?.throwIfAborted();
    verifyWindows(version);
    if(installing)throw new Error('Дождитесь завершения установки.');
    if(pending)return pending;
    if(!refresh&&cache&&now()-cache.checkedAt<ttl)return Promise.resolve(cache);
    cache=null;
    pending=new Promise((resolve,reject)=>execute(windowsPowerShellExecutable(),
      [...workerArgs,'-ExecutionPolicy','Bypass','-File',worker,'-Mode','scan'],
      {env:windowsPowerShellEnvironment(),windowsHide:true,signal:readSignal,timeout:180000,maxBuffer:2*1024*1024},
      (error,out)=>error?reject(error):resolve(out)
    )).then(out=>{
      const result=JSON.parse(out.replace(/^\uFEFF/,'').trim());
      if(result?.ok!==true||!Array.isArray(result.updates)||!result.updates.every(validOffer))throw Error();
      const unique=new Map(result.updates.map(item=>[rowKey(item),item]));
      const updates=Array.from(unique.values()).sort((a,b)=>Number(b.missing)-Number(a.missing));
      cache={ok:true,updates,checkedAt:now()};
      return cache;
    }).catch(()=>({ok:false,updates:[]})).finally(()=>{pending=null});
    return pending;
  }
  async function install(version,id,revision){
    verifyWindows(version);
    if(pending||installing)throw Error('Дождитесь завершения текущей операции.');
    const approved=cache?.updates.find(item=>item.id===id&&item.revision===revision);
    if(!approved||now()-cache.checkedAt>=ttl)return {ok:false,code:20,message:failure[20]};
    if(approved.blocked)return {ok:false,code:21,message:failure[21]};
    return optimizer.exclusive('drivers',async phase=>{
      installing=true;
      try{
        phase('confirmation');
        const prompt=await confirm({
          type:'question',title:'Обновление драйвера',message:'Установить драйвер через Windows Update?',
          detail:[approved.device,approved.title,'Windows проверит совместимость ещё раз и запросит права администратора. Устройство может ненадолго отключиться. Перезагрузка возможна только вручную.'].filter(Boolean).join('\n\n'),
          buttons:['Отмена','Установить'],defaultId:0,cancelId:0
        });
        if(prompt.response!==1)return {ok:true,cancelled:true,message:'Установка отменена.'};
        phase('windows');
        // Only the identity from our own WUA response is passed to the fixed
        // script. No package path, installer, URL, title or flags from the UI.
        const script=`& ${quote(worker)} -Mode install -UpdateId ${quote(approved.id)} -Revision ${approved.revision}; exit $LASTEXITCODE`;
        const code=await elevatedWorker(script,execute).catch(()=>26);
        // A denied UAC prompt never starts the worker. The same row can be
        // retried with fresh consent until the original scan actually expires.
        if(code===27)return {ok:true,cancelled:true,message:'Установка отменена в Windows.'};
        cache=null;
        const ok=code===0||code===10;
        const message=ok?(code===10?'Драйвер установлен. Перезагрузите компьютер, когда будет удобно.':'Драйвер установлен.'):(failure[code]||failure[26]);
        await activities.add([{target:{page:'drivers'},kind:'driver',status:ok?'success':'error',title:message,detail:approved.title}]).catch(()=>{});
        return {ok,code,message,restart:code===10};
      }finally{installing=false}
    });
  }
  return {search,install};
}
function registerDriverUpdates({app,ipcMain,shell,trusted,optimizer,confirm,activities,readSignal,recordChange}){
  const worker=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','driver-updates.ps1'):path.join(__dirname,'driver-updates.ps1');
  const service=createDriverUpdates({worker,optimizer,confirm,activities,readSignal});
  const handle=(key,action)=>ipcMain.handle(key,(event,...args)=>{
    if(!trusted(event))throw Error('Недоступное окно.');
    return action(...args);
  });
  handle('drivers:updates',(version,refresh)=>service.search(version,refresh===true));
  handle('drivers:install',async(...args)=>{
    const result=await service.install(...args);
    if(result.ok&&!result.cancelled)await recordChange?.({kind:'driver',mode:'install',effect:result.restart?'reboot':'now'});
    return result;
  });
  handle('drivers:settings',()=>shell.openExternal(Number(os.release().split('.')[2])>=19041?'ms-settings:windowsupdate-optionalupdates':'ms-settings:windowsupdate'));
}
module.exports={createDriverUpdates,registerDriverUpdates};
