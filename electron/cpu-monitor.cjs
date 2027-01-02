'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net');
const {randomUUID,createHash}=require('node:crypto');
const {elevatedWorker,windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs}=require('./windows-powershell.cjs');
const {githubFetch}=require('./github-transport.cjs');
const {execFile}=require('node:child_process');
const libs=require('../shared/cpu-monitor.json');
const setupSha='1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032';
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const labels=new Set(['CPU Package','Core (Tdie)','Core (Tctl/Tdie)','CPU (Tctl/Tdie)','CPU Die (average)','Core Max','CPU Core Max','CCDs Max (Tdie)','CCDs Average (Tdie)','Core Average','CPU Cores']);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function reading(line){
 try{
  const {value,sensor}=JSON.parse(line);
  if(Number.isFinite(value)&&value>=1&&value<=135&&labels.has(sensor))return {temp:value,source:'GTM PC · '+sensor};
 }catch{}
 return null;
}
async function installDriver(app,signal){
 // Official interactive setup only. No driver is installed by packaging or startup.
 const response=await githubFetch('https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe',
   {signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]),credentials:'omit'});
 if(!response.ok||!['github.com','release-assets.githubusercontent.com'].includes(new URL(response.url).hostname)||!response.url.startsWith('https://'))throw Error();
 const parts=[];let size=0;
 for await(const part of response.body){size+=part.length;if(size>3410960)throw Error();parts.push(part)}
 const bytes=Buffer.concat(parts);
 if(digest(bytes)!==setupSha)throw Error();
 const dir=await fs.mkdtemp(path.join(app.getPath('temp'),'gtm-cpu-')),exe=path.join(dir,'PawnIO_setup.exe');
 try{
  await fs.writeFile(exe,bytes,{flag:'wx'});
  const body=`$ErrorActionPreference='Stop'
  $exe=${quote(exe)}
  $handle=[IO.File]::OpenRead($exe)
  try {
    if((Get-FileHash -LiteralPath $exe).Hash -ne '${setupSha}' -or (Get-AuthenticodeSignature -LiteralPath $exe).Status -ne 'Valid'){exit 3}
    $setup=Start-Process -FilePath $exe -Verb RunAs -PassThru -Wait
    exit $setup.ExitCode
  }finally{$handle.Dispose()}`;
  await new Promise((ok,fail)=>execFile(windowsPowerShellExecutable(),[...workerArgs,'-EncodedCommand',Buffer.from(body,'utf16le').toString('base64')],
   {env:windowsPowerShellEnvironment(),windowsHide:true},err=>err?fail(err):ok()));
 }finally{await fs.rm(dir,{recursive:true,force:true}).catch(()=>{})}
}
function createCpuMonitor({app,signal}){
 let connection,request,boot,idle,session,issue;
 function close(){
  clearTimeout(idle);
  const old=connection;connection=null;session=null;
  old?.destroy();
  request?.(null);
 }
 signal.addEventListener('abort',close,{once:true});
 function sample(){
  if(!connection||signal.aborted)return Promise.resolve(null);
  if(request)return request.job;
  const job=new Promise(resolve=>{
   clearTimeout(idle);
   const timer=setTimeout(()=>close(),25000);
   request=value=>{
    clearTimeout(timer);request=null;
    if(connection)idle=setTimeout(close,45000);
    resolve(value);
   };
   connection.write(Buffer.from([1]));
  });
  request.job=job;return job;
 }
 async function start(){
  if(connection)return sample();
  if(boot)return boot;
  issue=null;
  const root=app.isPackaged?path.join(process.resourcesPath,'cpu-monitor'):path.resolve(__dirname,'../assets/cpu-monitor');
  const code=await fs.readFile(path.join(__dirname,'cpu-reader.ps1'),'utf8');
  signal.throwIfAborted();
  const id=randomUUID(),pipe='gtm-temperature-'+id;
  session=id;
  const script=code+'\nSend-CpuReading '+quote(pipe)+' '+process.pid+' '+quote(root)+' ('+quote(JSON.stringify(libs))+'|ConvertFrom-Json)';
  boot=new Promise((resolve,reject)=>{
   let connected=false;
   const server=net.createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    if(connected||signal.aborted||session!==id){socket.destroy();return}
    connected=true;connection=socket;
    let buffer='';
    socket.setEncoding('utf8');
    socket.on('data',data=>{
     if(connection!==socket)return;
     buffer+=data;
     if(buffer.length>256||!request)return close();
     if(buffer.includes('\n')){const line=buffer;buffer='';try{
      const data=JSON.parse(line);
      if(['library','package'].includes(data?.error))issue=data.error;
     }catch{}
     request(reading(line))}
    });
    socket.once('close',()=>{if(connection===socket)close()});
    void sample().then(resolve,reject);
    server.close();
   });
   const finish=err=>{
     if(session!==id)return;
     if(!connected)server.close();
     close();if(err)reject(err);else resolve(null);
   };
   const cancel=()=>finish();
   const timeout=setTimeout(()=>{if(!connected)finish()},65000);
   signal.addEventListener('abort',cancel,{once:true});
   const clear=()=>{clearTimeout(timeout);signal.removeEventListener('abort',cancel)};
   server.once('error',err=>{clear();finish(err)});
   server.listen('\\\\.\\pipe\\'+pipe,()=>{
    if(session!==id||signal.aborted){server.close();return}
    elevatedWorker(script).then(code=>finish(code===27?Error('cancelled'):null),finish).finally(clear);
   });
  }).finally(()=>{boot=null});
  return boot;
 }
 return {start,sample,close,issue:()=>issue,active:()=>!!connection};
}
module.exports={reading,createCpuMonitor,installDriver};
