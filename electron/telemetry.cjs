'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable,workerArgs}=require('./windows-powershell.cjs');

const valid=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max?value:null;
const label=value=>typeof value==='string'?value.trim().slice(0,120):'';
const percentage=v=>valid(v,0,100);

// Wear is endurance already used. Never turn a missing counter into 100% life.
// A safety warning always takes priority over an endurance estimate.
function diskCondition(d){
 const wear=d.type==='SSD'?valid(d.wear,0,255):null;
 if(d.predict===true||d.health==='Unhealthy'||d.failed===true)
  return {grade:'critical',reason:'Есть сигнал отказа. Сразу скопируйте важные данные.'};
 if(wear!==null&&wear>=95)return {grade:'critical',reason:'Расчётный ресурс SSD почти исчерпан. Сделайте резервную копию.'};
 if(d.health==='Warning'||d.warning===true||d.uncorrected===true)
  return {grade:'poor',reason:'Есть предупреждение или неисправленные ошибки. Сохраните данные и проверьте SMART.'};
 if(wear!==null&&wear>=80)return {grade:'poor',reason:'Ресурс SSD близок к пределу. Проверьте резервные копии.'};
 if(d.health==='Healthy'||d.predict===false){
  if(wear!==null&&wear<10&&d.health==='Healthy')return {grade:'excellent',reason:'Большой запас ресурса. Windows не сообщает о проблемах.'};
  return {grade:'normal',reason:d.health==='Healthy'?'Windows не сообщает о проблемах.':'SMART не прогнозирует отказ.'};
 }
 return {grade:'unknown',reason:'Контроллер не передал состояние диска.'};
}
function snapshot(input,mode){
 const at=Date.now();
 if(mode==='storage'){
  const disks=Array.isArray(input?.disks)?input.disks.slice(0,64):[];
  return {at,disks:disks.map(d=>({name:label(d.name),number:valid(d.number,0,65535),
    type:['SSD','HDD'].includes(d.type)?d.type:'',...diskCondition(d)}))};
 }
 const gpu=Array.isArray(input?.gpu)?input.gpu.slice(0,16).map(g=>({
  name:label(g.name),temp:valid(g.temp,1,135),load:percentage(g.load)
 })):null;
 const cpu=input?.cpu;
 const data={at,cpu:{mhz:valid(cpu?.mhz,50,12000),temp:valid(cpu?.temp,1,135),
  source:['LibreHardwareMonitor','OpenHardwareMonitor','HWiNFO'].includes(cpu?.source)?cpu.source:null,
  driver:typeof cpu?.driver==='boolean'?cpu.driver:null,estimated:cpu?.estimated===true,load:percentage(cpu?.load),peak:percentage(cpu?.peak)},
  gpu,ram:percentage(input?.ram),disks:[]};
 if(Array.isArray(input?.disks))data.disks=input.disks.slice(0,64).map(d=>({
  number:valid(d.number,0,65535),busy:percentage(d.busy),queue:valid(d.queue,0,100000)
 })).filter(d=>d.number!==null);
 data.observed=data.cpu.load!==null||data.cpu.peak!==null||data.ram!==null||
  !!data.gpu?.some(g=>g.load!==null)||data.disks.some(d=>d.busy!==null);
 return data;
}

// One hidden, read-only worker per window. It sleeps on stdin without a sample
// request. Closing stdin on exit, timeout or inactivity releases it.
function createTelemetry({app,signal,launch=spawn,idleMs=8000,timeoutMs=18000}){
 let child,pending,idle,latest;
 function stop(){
  clearTimeout(idle);latest=null;
  const old=child;child=null;
  if(old){old.stdin.end();old.kill()}
  if(pending){clearTimeout(pending.timer);pending.reject(Error('Датчики не ответили.'));pending=null}
 }
 signal.addEventListener('abort',stop,{once:true});
 function start(){
  const worker=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','electron','telemetry.ps1'):path.join(__dirname,'telemetry.ps1');
  const ps=launch(windowsPowerShellExecutable(),[...workerArgs,'-ExecutionPolicy','Bypass','-File',worker],
   {env:windowsPowerShellEnvironment(),windowsHide:true,stdio:['pipe','pipe','ignore']});
  child=ps;
  const fail=()=>{if(child===ps)stop()};
  ps.once('error',fail);ps.once('exit',fail);ps.stdin.on('error',fail);ps.stdout.on('error',fail);
  let buffer='';
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data',chunk=>{
   if(child!==ps)return;
   buffer+=chunk;
   if(buffer.length>128*1024)return fail();
   if(!buffer.includes('\n'))return;
   const line=buffer.trim();buffer='';
   if(!pending)return fail();
   try{
    const reply=JSON.parse(line.replace(/^\uFEFF/,''));
    if(reply.mode!==pending.mode)return fail();
    const result=snapshot(reply,pending.mode);
    if(pending.mode==='load')latest=result;
    clearTimeout(pending.timer);pending.resolve(result);pending=null;
    idle=setTimeout(stop,idleMs);
   }catch{fail()}
  });
 }
 function read(mode){
  if(signal.aborted||!['cpu','gpu','load','storage'].includes(mode))return Promise.reject(Error('Недоступная проверка.'));
  if(pending)return pending.mode===mode||pending.mode==='load'&&mode!=='storage'?pending.job:pending.job.then(()=>read(mode));
  if(mode!=='storage'&&latest&&Date.now()>=latest.at&&Date.now()-latest.at<800)return Promise.resolve(latest);
  clearTimeout(idle);
  if(!child)start();
  const task={mode};
  task.job=new Promise((resolve,reject)=>{task.resolve=resolve;task.reject=reject});
  task.timer=setTimeout(stop,timeoutMs);
  pending=task;
  child.stdin.write(mode+'\n');
  return task.job;
 }
 return {read,stop};
}
module.exports={diskCondition,snapshot,createTelemetry};
