'use strict';
const {githubFetch}=require('./github-transport.cjs');
const fs=require('node:fs/promises');
const {readFileSync}=require('node:fs');
const {join,dirname,win32}=require('node:path');
const {createHash,verify,randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs}=require('./windows-powershell.cjs');
const project='73skrxll-cmd/GTM-PC';
const publicKey=readFileSync(join(__dirname,'update-public.pem.txt'));
const feed='https://api.github.com/repos/'+project+'/releases?per_page=50';
const minSize=1024*1024,maxSize=350*1024*1024;

function versionParts(value){
  const match=/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})(?:-beta\.(0|[1-9]\d{0,6}))?$/.exec(value);
  return match?[+match[1],+match[2],+match[3],match[4]===undefined?Infinity:+match[4]]:null;
}
function newer(a,b){
  const x=versionParts(a),y=versionParts(b);
  if(!x||!y)return false;
  const i=x.findIndex((n,i)=>n!==y[i]);
  return i>=0&&x[i]>y[i];
}
function statement(version,size,sha){
  return ['GTM-UPDATE-V1',project,'portable-x64',version,size,sha].join(' ');
}
function selectRelease(rows,current,key=publicKey){
  if(!Array.isArray(rows)||!versionParts(current))throw Error('Не удалось прочитать список версий.');
  let latest=null;
  for(const row of rows){
    if(row?.draft!==false||typeof row.tag_name!=='string'||!row.tag_name.startsWith('v'))continue;
    const version=row.tag_name.slice(1);
    if(!current.includes('-beta.')&&(row.prerelease||version.includes('-beta.')))continue;
    if(newer(version,latest?.version||current))latest={version,body:row.body};
  }
  if(!latest)return null;
  const {version,body}=latest;
  const invalid=Error('Подпись новой версии не подтверждена. Установка заблокирована.');
  const lines=String(body).split(/\r?\n/).filter(s=>s.startsWith('GTM-UPDATE-V1 '));
  if(lines.length!==1)throw invalid;
  const parts=lines[0].split(' ');
  const size=Number(parts[4]),sha=parts[5],signature=parts[6];
  const message=statement(version,size,sha);
  if(!Number.isSafeInteger(size)||size<minSize||size>maxSize||!/^[a-f0-9]{64}$/.test(sha)||
     !/^[a-zA-Z0-9+/]{86}==$/.test(signature)||lines[0]!==message+' '+signature||
     !verify(null,Buffer.from(message),key,Buffer.from(signature,'base64')))throw invalid;
  // Never follow a download URL supplied by the renderer or release notes.
  const url='https://media.githubusercontent.com/media/'+project+'/v'+version+'/GTM-PC-'+version+'-x64.exe';
  return {version,size,sha,url};
}
async function fetchRelease(current,signal,request=githubFetch){
  const response=await request(feed,{redirect:'error',headers:{Accept:'application/vnd.github+json','User-Agent':'GTM-PC-Updater/'+current},signal});
  if(!response.ok)throw Error(response.status===403||response.status===429?'GitHub временно ограничил запросы. Повторите позже.':'Сервис обновлений недоступен.');
  const chunks=[];
  let bytes=0;
  for await(const chunk of response.body){
    bytes+=chunk.length;
    if(bytes>4*1024*1024)throw Error('Список версий слишком большой.');
    chunks.push(chunk);
  }
  return selectRelease(JSON.parse(Buffer.concat(chunks).toString('utf8')),current);
}
async function download(release,target,signal,onProgress,request=githubFetch){
  const response=await request(release.url,{redirect:'error',signal,headers:{'Accept-Encoding':'identity'}});
  if(response.status!==200||!response.body)throw Error('Сборка недоступна на GitHub.');
  const hash=createHash('sha256');
  let bytes=0,last=-1;
  const file=await fs.open(target,'wx',0o600);
  try{
    for await(const chunk of response.body){
      signal.throwIfAborted();
      bytes+=chunk.length;
      if(bytes>release.size)throw Error('Размер файла отличается от ожидаемого.');
      hash.update(chunk);
      await file.writeFile(chunk);
      const percent=Math.floor(100*bytes/release.size);
      if(percent!==last)onProgress(last=percent);
    }
    if(bytes!==release.size||hash.digest('hex')!==release.sha)throw Error('Проверка SHA-256 не пройдена. Текущая версия сохранена.');
    await file.sync();
  }finally{await file.close()}
}
function portablePath(app){
  const file=process.env.PORTABLE_EXECUTABLE_FILE;
  if(process.platform!=='win32'||process.arch!=='x64'||!app.isPackaged||!file||
     !/^[a-z]:\\[^\r\n"<>|?*:]+\.exe$/i.test(file)||
     win32.dirname(file).toLowerCase()!==process.env.PORTABLE_EXECUTABLE_DIR?.toLowerCase())return null;
  return file;
}
function startInstaller(exe,folder,release,signal){
  const body=readFileSync(join(__dirname,'replace-portable.ps1'),'utf8').replace(/^\uFEFF/,'');
  const token=randomUUID();
  const env={...windowsPowerShellEnvironment(),GTM_UPDATE_EXE:exe,GTM_UPDATE_DIR:folder,
    GTM_UPDATE_PARENT:String(process.ppid),GTM_UPDATE_PID:String(process.pid),GTM_UPDATE_HASH:release.sha,
    GTM_UPDATE_VERSION:release.version,GTM_UPDATE_TOKEN:token};
  // libuv kills direct, non-detached children when Electron exits on Windows.
  // Use one short-lived host and start the actual worker with ProcessStartInfo.
  // No console, elevation, shell interpolation of file paths or persistent tasks.
  const worker=Buffer.from(body,'utf16le').toString('base64');
  const launch=`$ErrorActionPreference='Stop'
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=[IO.Path]::Combine($PSHOME,'powershell.exe')
$start.WorkingDirectory=[IO.Path]::GetDirectoryName($env:GTM_UPDATE_EXE)
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.Arguments='${workerArgs.join(' ')} -EncodedCommand ${worker}'
$p=[Diagnostics.Process]::Start($start)
$p.WaitForExit()
exit $p.ExitCode`;
  const marker=join(folder,'preflight-'+token);
  return new Promise((resolve,reject)=>{
    const child=spawn(windowsPowerShellExecutable(),[...workerArgs,'-Command',launch],{
      env,cwd:dirname(exe),windowsHide:true,stdio:'ignore'
    });
    let timer,done=false;
    const finish=(reason,discard=false)=>{
      if(done)return;
      done=true;clearTimeout(timer);clearTimeout(timeout);
      signal.removeEventListener('abort',cancel);
      if(reason){
        if(child.exitCode===null)child.kill();
        reject(Object.assign(Error(reason),{discard}));
      }else{child.unref();resolve()}
    };
    const cancel=()=>finish('Установка отменена.');
    const timeout=setTimeout(()=>finish('Проверка заняла больше минуты. Повторите установку.'),60000);
    async function poll(exited=false){
      if(done)return;
      const result=await fs.readFile(marker,'utf8').catch(()=>null);
      if(done)return;
      if(result==='ready'&&!exited&&child.exitCode===null&&!signal.aborted){
        // The helper waits for our explicit commit. A failed/timed out
        // preflight must not replace the file on a later normal close.
        try{await fs.writeFile(join(folder,'commit-'+token),'ok',{flag:'wx'})}
        catch{return finish('Нет доступа к папке обновления. Переместите EXE в личную папку.')}
        return finish();
      }
      if(result==='launcher')return finish('Не удалось определить запущенный EXE. Запустите GTM PC из локальной папки.');
      if(result==='invalid')return finish('Файл изменён или удалён. Скачайте обновление заново.',true);
      if(result==='locked')return finish('Нет доступа к EXE. Закройте другие копии GTM PC и повторите установку.');
      if(exited)return finish('Windows остановила подготовку обновления. Повторите попытку или откройте выпуск на GitHub.');
      timer=setTimeout(()=>void poll(),120);
    }
    child.once('error',()=>finish('Windows не запустила помощник обновления. Откройте выпуск на GitHub.'));
    child.once('exit',()=>void poll(true));
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted)cancel();else void poll();
  });
}
function registerUpdater({app,ipcMain,trusted,readSignal,optimizer,busy,quit}){
  let selected,folder,job,controller,handedOff=false;
  const exe=portablePath(app);
  let state={phase:exe?'idle':'unsupported'};
  function emit(event,next){
    state=next;
    if(!event.sender.isDestroyed())event.sender.send('update:state',state);
    return state;
  }
  function available(phase='available',extra={}){
    return {phase,version:selected.version,size:selected.size,...extra};
  }
  async function cleanup(){
    if(!folder||handedOff)return;
    const old=folder;folder=null;
    await fs.rm(old,{recursive:true,force:true}).catch(()=>{});
  }
  async function perform(event,action){
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,readSignal,AbortSignal.timeout(action==='check'?20000:600000)]);
    try{
      if(action==='check'){
        // Keep a verified announcement visible while refreshing in the background.
        const refresh=state.phase==='available';
        if(!refresh)emit(event,{phase:'checking'});
        const next=await fetchRelease(app.getVersion(),signal);
        selected=next;
        return emit(event,selected?available():{phase:'current'});
      }
      if(action==='download'){
        emit(event,available('downloading',{percent:0}));
        folder=await fs.mkdtemp(join(dirname(exe),'.gtm-update-'));
        await download(selected,join(folder,'new.exe'),signal,percent=>emit(event,available('downloading',{percent})));
        signal.throwIfAborted();
        return emit(event,available('ready'));
      }
      if(busy()||optimizer.isRunning()||optimizer.gamePowerActive())return emit(event,available('ready',{message:'Завершите текущую операцию или игру с временным планом питания.'}));
      emit(event,available('installing'));
      await optimizer.exclusive('update',async()=>{
        await startInstaller(exe,folder,selected,signal);
        handedOff=true;
      });
      quit();
      return state;
    }catch(error){
      if(action==='install'&&!handedOff&&!signal.aborted&&!error.discard){
        const message=/^[А-ЯЁ]/.test(error.message)?error.message:'Не удалось запустить установку. Повторите попытку.';
        return emit(event,available('ready',{message,retry:true}));
      }
      await cleanup();
      if(action==='check'&&state.phase==='available'&&selected&&!String(error.message).includes('Подпись'))
        return emit(event,available());
      if(controller.signal.aborted)return emit(event,selected?available():{phase:'idle'});
      const message=error.code==='ENOSPC'?'На диске недостаточно места.':
        ['EPERM','EACCES','EROFS'].includes(error.code)?'Нет доступа на запись. Переместите EXE в личную папку.':
        error.name==='TimeoutError'?'Сервер не ответил вовремя. Повторите попытку.':
        /^[А-ЯЁ]/.test(error.message)?error.message:action==='check'?'Нет ответа от GitHub. Проверьте подключение.':'Не удалось скачать обновление. Проверьте подключение к GitHub.';
      return emit(event,{phase:'error',action,message});
    }
  }
  ipcMain.handle('update:request',(event,action)=>{
    if(!trusted(event))throw Error('Недоступное окно.');
    if(action==='cancel'&&['checking','downloading'].includes(state.phase))controller?.abort();
    if(job||!exe||readSignal.aborted||handedOff)return state;
    const allowed={check:['idle','current','error','available'],download:['available'],install:['ready']};
    if(!Object.hasOwn(allowed,action)||!allowed[action].includes(state.phase))return state;
    job=perform(event,action).finally(()=>{job=null});
    return job;
  });
  return {closing:()=>handedOff,stop:async()=>{await job;await cleanup()}};
}


// Acknowledge only from the expected portable build, once its UI can be shown.
async function acknowledgeUpdate(app,env=process.env){
  const exe=portablePath(app);
  if(!exe)return;
  const {GTM_UPDATE_TOKEN:token,GTM_UPDATE_DIR:folder,GTM_UPDATE_VERSION:version}=env;
  if(version!==app.getVersion()||!folder||win32.dirname(folder)!==win32.dirname(exe)||
    !/^\.gtm-update-[a-zA-Z0-9]{6}$/.test(win32.basename(folder))||
    !/^[a-f0-9-]{36}$/.test(token)||env.GTM_UPDATE_EXE!==exe)return;
  await fs.writeFile(join(folder,'ready-'+token),'ok',{flag:'wx'});
}
module.exports={selectRelease,statement,newer,fetchRelease,download,registerUpdater,portablePath,acknowledgeUpdate};
