'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net');
const {randomUUID,createHash}=require('node:crypto');
const {elevatedWorker}=require('./windows-powershell.cjs');
const libs=require('../shared/cpu-monitor.json');
const {sha256:setupSha}=require('../shared/pawn-setup.json');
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
function createCpuMonitor({app,signal}){
 let connection,request,boot,session,issue,installing=false;
 function close(){
  installing=false;
  const old=connection;connection=null;session=null;
  old?.destroy();
  request?.(null);
 }
 signal.addEventListener('abort',close,{once:true});
 function sample(){
  if(!connection||signal.aborted)return Promise.resolve(null);
  if(request)return request.job;
  const job=new Promise(resolve=>{
   const timer=setTimeout(()=>close(),installing?180000:25000);
   request=value=>{
    clearTimeout(timer);request=null;
    resolve(value);
   };
   connection.write(Buffer.from([1]));
  });
  request.job=job;return job;
 }
 async function start(install=false){
  if(boot)return boot;
  if(connection)return sample();
  issue=null;
  const root=app.isPackaged?path.join(process.resourcesPath,'cpu-monitor'):path.resolve(__dirname,'../assets/cpu-monitor');
  if(install&&digest(await fs.readFile(path.join(root,'PawnIO_setup.exe')))!==setupSha)throw Error('signature');
  const code=await fs.readFile(path.join(__dirname,'cpu-reader.ps1'),'utf8');
  signal.throwIfAborted();
  const id=randomUUID(),pipe='gtm-temperature-'+id;
  session=id;installing=install;
  const script=code+'\nSend-CpuReading '+quote(pipe)+' '+process.pid+' '+quote(root)+' ('+quote(JSON.stringify(libs))+'|ConvertFrom-Json) '+quote(install?setupSha:'');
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
     while(buffer.includes('\n')){
      const index=buffer.indexOf('\n');
      const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
      let data;
      try{data=JSON.parse(line)}catch{return close()}
      if(data?.installed===true&&installing){installing=false;continue}
      if(['library','package','signature','setup','reboot'].includes(data?.error))issue=data.error;
      if(!request)return close();
      request(reading(line));
      if(issue){close();return}
     }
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
   const cancel=()=>{if(!connected){server.close();resolve(null)}clear()};
   const timeout=setTimeout(()=>{if(!connected){finish();clear()}},65000);
   signal.addEventListener('abort',cancel,{once:true});
   const clear=()=>{clearTimeout(timeout);signal.removeEventListener('abort',cancel)};
   server.once('error',err=>{clear();finish(err)});
   server.listen('\\\\.\\pipe\\'+pipe,()=>{
    if(session!==id||signal.aborted){if(server.listening)server.close();resolve(null);return}
    Promise.resolve().then(()=>elevatedWorker(script)).then(code=>finish(code===27?Error('cancelled'):null),finish).finally(clear);
   });
  }).finally(()=>{boot=null});
  return boot;
 }
 return {start,sample,close,issue:()=>issue,active:()=>!!connection};
}
module.exports={reading,createCpuMonitor};
