const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {metrics}=require('./fps-stats.cjs');
const {profiles}=require('../shared/benchmark.mjs');

const clean=(value,limit=80)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,limit):'';
const token=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const gameId=value=>typeof value==='string'&&/^[-a-z0-9]{1,70}$/i.test(value);
const rate=value=>Number.isFinite(value)&&value>0&&value<=2000?value:null;
function config(input){
 const scene=clean(input?.scene,60),snapshot=input?.context;
 if(!scene||!profiles.includes(input.profile)||![60,120].includes(input.seconds)||!gameId(input.gameId))
   throw Error('Выберите игру, сцену, вариант и длительность теста.');
 const settings=Array.isArray(snapshot?.settings)?[...new Set(snapshot.settings.slice(0,200).filter(gameId))].sort():null;
 const context={driver:clean(snapshot?.driver,160),power:clean(snapshot?.power,50),graphics:clean(snapshot?.graphics,120),settings};
 return {scene,gameId:input.gameId,seconds:input.seconds,profile:input.profile,context};
}
function loadRun(row){
 if(!row||!token(row.id)||!Number.isFinite(Date.parse(row.startedAt)))return null;
 const reason=clean(row.reason,120),average=rate(row.average),frames=Number.isSafeInteger(row.frames)&&row.frames>0?row.frames:0;
 if(!reason&&(!average||!frames))return null;
 try{
   return {...config(row),id:row.id,name:clean(row.name,100),startedAt:new Date(row.startedAt).toISOString(),
     reason,average,frames,low1:frames>=100?rate(row.low1):null,low01:frames>=1000?rate(row.low01):null};
 }catch{return null}
}
function sceneMetrics(row,seconds){
 const result=metrics(row);
 if(!result||!Number.isFinite(row.sumMs)||row.sumMs<seconds*950||row.sumMs>seconds*1001)return null;
 const total=Object.values(row.histogram||{}).reduce((n,count)=>n+count,0);
 return total===result.frames?result:null;
}

function createBenchmark(file,now=Date.now){
 let active=null,runs=[],warning='',sessionId='',saveTask=Promise.resolve();
 let previous='';
 const snapshot=()=>({runs,active,warning});
 async function load(){
   try{
     if((await fs.stat(file())).size>4*1024*1024)throw Error();
     const saved=JSON.parse(await fs.readFile(file(),'utf8'));
     if(!Array.isArray(saved.runs))throw Error();
     runs=saved.runs.slice(0,150).map(loadRun).filter(Boolean);
   }catch(error){if(error.code!=='ENOENT')warning='Не удалось прочитать историю тестов.'}
 }
 function save(){
   const data=JSON.stringify({runs});
   saveTask=saveTask.then(async()=>{
     const target=file(),temp=target+'.tmp';
     await fs.mkdir(path.dirname(target),{recursive:true});
     await fs.writeFile(temp,data,{mode:0o600});
     await fs.rename(temp,target);
     warning='';
   }).catch(()=>{warning='Не удалось сохранить историю тестов на диске.'});
   return saveTask;
 }
 function finish(reason,values=null){
   if(!active)return saveTask;
   const row={...active,reason,...(values||{frames:0,average:null,low1:null,low01:null})};
   active=null;sessionId='';
   // Stop copying the scene histogram into every snapshot once acknowledged.
   // The next start must wait for this unlink before replacing the request.
   const requestPath=path.join(previous,'scene.json');
   saveTask=saveTask.then(()=>fs.unlink(requestPath).catch(()=>{}));
   runs=[row,...runs].slice(0,150);
   return save();
 }
 function observe(data){
   if(!active)return;
   const scene=data?.scene;
   const end=Date.parse(active.startedAt)+active.seconds*1000;
   if(scene?.id===active.id&&scene.done===true){
     const values=sceneMetrics(scene,active.seconds);
     return finish(values?'':'Неполный замер. Проверьте, что игра выдаёт кадры на протяжении всей сцены.',values);
   }
   if(data?.phase!=='watching'||!data.sessions?.some(s=>s.id===sessionId&&s.alive))
     return finish('Игра или сбор FPS остановились до завершения теста.');
   if(now()>end+12000)return finish('Сборщик не подтвердил завершение замера.');
 }
 async function request(input,{directory,sessions,runningGames,watching}){
   if(input?.action==='start'){
     if(active)throw Error('Дождитесь окончания текущего теста.');
     const options=config(input);
     await saveTask;
     const matches=sessions.filter(s=>s.alive===true&&s.gameId===options.gameId&&token(s.id)&&
       runningGames.some(g=>g.id===s.gameId&&g.pid===s.pid));
     if(!watching||!directory||matches.length!==1||runningGames.filter(g=>g.id===options.gameId).length!==1)throw Error('Откройте один экземпляр игры и дождитесь появления FPS.');
     const session=matches[0];
     if(!Number.isFinite(Date.parse(session.lastAt))||now()-Date.parse(session.lastAt)>10000)
       throw Error('Игра не передаёт свежих кадров. Вернитесь в игру и повторите тест.');
     const id=randomUUID().replaceAll('-',''),start=now()+10000;
     const file=path.join(directory,'scene.json');
     const temp=file+'.'+id;
     try{
       await fs.writeFile(temp,JSON.stringify({id,sessionId:session.id,start,seconds:options.seconds}),{flag:'wx'});
       await fs.rename(temp,file);
     }catch{throw Error('Не удалось передать запрос сборщику FPS. Повторите тест.')}
     active={...options,id,name:clean(session.name,100),startedAt:new Date(start).toISOString()};
     sessionId=session.id;
     previous=directory;
   }else if(input?.action==='cancel'&&active){
     await finish('Замер остановлен пользователем.');
   }else if(input?.action==='discard'){
     const reason=clean(input.reason,120);
     if(!reason||!runs.some(r=>r.id===input.id&&!r.reason))throw Error('Укажите причину исключения замера.');
     runs=runs.map(r=>r.id===input.id?{...r,reason}:r);
     await save();
   }else if(input?.action==='clear'&&!active){
     runs=[];await save();
   }else throw Error('Действие с замером недоступно.');
   return snapshot();
 }
 return {load,request,snapshot,observe,interrupt:()=>finish('Сбор FPS прерван. Повторите тест.')};
}
module.exports={createBenchmark,sceneMetrics};
