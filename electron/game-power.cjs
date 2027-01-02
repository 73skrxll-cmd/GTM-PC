'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {acceptsGame,fileKey}=require('./game-selection.cjs');
const plans=require('../shared/power-plans.json');
const GUID=/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;
const validGuid=value=>typeof value==='string'&&value.length===36&&GUID.test(value);
const system32=name=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32',name);
const EPP='36687f9e-e3a5-4dbf-b1dc-15eb381c6863',BOOST='45bcc044-d885-43e2-8605-ee0ec6e96b59';

function decode(bytes){
  if(bytes[1]===0)return bytes.toString('utf16le');
  const text=bytes.toString('utf8');
  return text.includes('\uFFFD')?new TextDecoder('ibm866').decode(bytes):text;
}
function listPlans(output){
  const found=new Map();
  for(const line of output.split(/\r?\n/)){
    const guid=line.match(GUID)?.[0].toLowerCase();
    if(!guid)continue;
    const label=line.match(/\((.+)\)\s*\*?\s*$/)?.[1].trim().slice(0,120);
    const name=label||plans.find(row=>row.guid===guid)?.name||guid;
    found.set(guid,{guid,name});
  }
  return [...found.values()];
}
function windowsPower(ps,readSignal){
  const invoke=async (name,args,signal)=>decode((await exec(system32(name),args,{
    windowsHide:true,encoding:'buffer',timeout:1700,maxBuffer:2*1024*1024,signal
  })).stdout);
  const cfg=(...args)=>invoke('powercfg.exe',args);
  let cache=new Map();
  return {
    list:async()=>listPlans(await cfg('/list')),
    current:async()=>{
      const guid=(await cfg('/getactivescheme')).match(GUID)?.[0];
      if(!guid)throw Error('Windows не сообщила активный план.');
      return guid.toLowerCase();
    },
    activate:async guid=>{
      if(!validGuid(guid))throw Error('Некорректный план.');
      await cfg('/setactive',guid);
    },
    advanced:async()=>{
      const output=(await cfg('/qh','SCHEME_CURRENT','SUB_PROCESSOR')).toLowerCase();
      return {epp:output.includes(EPP),boost:output.includes(BOOST)};
    },
    ac:()=>!require('electron').powerMonitor.isOnBatteryPower(),
    async running(bindings){
      const names=new Set(bindings.map(row=>path.win32.basename(row.gamePath).toLowerCase()));
      const listing=await invoke('tasklist.exe',['/fo','csv','/nh'],readSignal);
      const next=new Map(),verify=[];
      for(const line of listing.split(/\r?\n/)){
        const fields=line.match(/^"([^"]+)","(\d{1,10})"/);
        if(!fields||!names.has(fields[1].toLowerCase()))continue;
        const pid=fields[2],known=cache.get(pid);
        if(known&&known.expires>Date.now()&&path.win32.basename(known.file)===fields[1].toLowerCase())next.set(pid,known);
        else verify.push(pid);
      }
      if(verify.length){
        // Only decimal PIDs from tasklist reach this read-only query. No paths
        // or arguments from the renderer. Protected processes may hide Path.
        if(verify.length>128)throw Error('Слишком много совпадений процессов.');
        const rows=JSON.parse(await ps('ConvertTo-Json -Compress -InputObject @(Get-Process -Id '+verify.join(',')+' -ErrorAction SilentlyContinue | Select-Object Id,Path)',3500));
        for(const row of rows)if(row.Path)next.set(String(row.Id),{file:fileKey(row.Path),expires:Date.now()+60000});
      }
      cache=next;
      const files=new Set([...cache.values()].map(item=>item.file));
      return bindings.filter(row=>files.has(fileKey(row.gamePath)));
    }
  };
}

// The binding file contains user preferences. The separate journal is durable
// before /setactive, and removed only after a verified restore or manual choice.
function createGamePower({directory,gameState,session,confirm,platform=process.platform,
  ps,readSignal,device=windowsPower(ps,readSignal),interval=8000}){
  const location=path.join(directory,'game-power.json');
  const journal=path.join(directory,'game-power-pending.json');
  let bindings=[],pending=null,recovery=false,suppressed=false,warning='';
  let started,stopTask,stopping=false,queue=Promise.resolve(),timer,promptTimer,checking=false;
  async function load(file){
    try{return JSON.parse(await fs.readFile(file,'utf8'))}
    catch(error){if(error.code!=='ENOENT')throw error}
  }
  async function save(file,value){
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(file+'.tmp',JSON.stringify(value),{flush:true});
    await fs.rename(file+'.tmp',file);
  }
  function serialized(task){
    const result=queue.then(task);
    queue=result.catch(()=>{});
    return result;
  }
  async function discard(){
    await fs.rm(journal,{force:true});
    pending=null;recovery=false;
  }
  async function restore(){
    if(!pending)return;
    const {before,after}=pending;
    if(await device.current()===after){
      await device.activate(before);
      if(await device.current()!==before)throw Error('Исходный план недоступен. Проверьте схемы питания Windows.');
    }
    await discard();
  }
  async function tick(){
    if(stopping||checking||recovery||session.isRunning()||!bindings.length&&!pending)return;
    checking=true;
    try{
      const currentBindings=bindings;
      const ac=device.ac();
      const running=currentBindings.length?await device.running(currentBindings):[];
      if(stopping||session.isRunning()||currentBindings!==bindings||recovery)return;
      if(!running.length)suppressed=false;
      if(pending){
        if(!ac||!running.length){
          await session.exclusive('game-power',restore);
        }else if(await device.current()!==pending.after){
          suppressed=true;
          await discard();
          warning='Оставлен план, выбранный вручную.';
        }
        return;
      }
      if(!ac||!running.length||suppressed)return;
      await session.exclusive('game-power',async()=>{
        const after=running[0].guid;
        const available=await device.list(),before=await device.current();
        if(after===before){suppressed=true;warning='Этот план уже действует.';return}
        if(!available.some(p=>p.guid===after)){
          suppressed=true;warning='План удалён. Выберите другой план.';return;
        }
        if(!available.some(p=>p.guid===before)||stopping||!device.ac())return;
        await save(journal,{before,after});
        pending={before,after};
        if(stopping||!device.ac()||await device.current()!==before){
          suppressed=true;await discard();return;
        }
        await device.activate(after);
        if(await device.current()!==after){suppressed=true;await discard();return}
        warning='';
      });
    }catch{
      if(pending)recovery=true;
      warning='Не удалось проверить питание или процессы. Проверьте выбранный план в Windows.';
    }finally{checking=false}
  }
  async function resolveRecovery(choice){
    if(!recovery||!pending)return;
    if(choice==='recover')await restore();
    else await discard();
    suppressed=true;warning='';
  }
  async function offer(){
    if(stopping||!recovery)return;
    const {response}=await confirm({type:'question',title:'Питание после игры',
      message:'Остался временный план питания. Вернуть предыдущий?',
      detail:'Если вы уже сменили план вручную, GTM PC сохранит ваш выбор. Восстановление также доступно в разделе «Оптимизация игр».',
      buttons:['Позже','Вернуть','Оставить текущий'],defaultId:0,cancelId:0});
    if(!stopping&&(response===1||response===2))await serialized(()=>session.exclusive('game-power',()=>resolveRecovery(response===1?'recover':'keep')));
  }
  function start(){
    if(platform!=='win32'||stopping)return Promise.resolve();
    if(!started)started=(async()=>{
      const saved=await load(journal);
      if(saved){
        if(!validGuid(saved.before)||!validGuid(saved.after))throw Error('Повреждён журнал игрового питания.');
        pending=saved;recovery=true;
        if(await device.current().catch(()=>saved.after)!==saved.after)await discard();
        else if(!stopping&&interval){
          promptTimer=setTimeout(()=>void offer().catch(()=>{}),5000);
          promptTimer.unref();
        }
      }
      const rows=await load(location);
      if(Array.isArray(rows)&&rows.length&&!stopping){
        const state=await gameState();
        if(!state.needsRecovery)bindings=rows.filter(row=>row&&validGuid(row.guid)&&acceptsGame(row.id,row.gamePath)
          &&state.savedGames?.some(game=>game.id===row.id&&fileKey(game.gamePath)===fileKey(row.gamePath)));
        else warning='Сначала восстановите библиотеку игр и перезапустите GTM PC.';
      }
      if(!stopping&&interval){
        timer=setInterval(()=>{if(!checking&&(bindings.length||pending)&&!recovery)void serialized(tick)},interval);
        timer.unref();
      }
    })();
    return started;
  }
  async function status(id){
    if(!id)return {plans:[],recovery,warning};
    const [plans,advanced]=await Promise.all([device.list(),device.advanced().catch(()=>undefined)]);
    return {plans,advanced,selected:bindings.find(row=>row.id===id)?.guid,active:!!pending&&!recovery,recovery,warning};
  }
  async function replace(id,row){
    const updated=bindings.filter(binding=>binding.id!==id);
    if(row)updated.push(row);
    await save(location,updated);
    bindings=updated;
    warning='';
    if(!bindings.length&&pending&&!recovery)await restore();
  }
  async function action(kind,id,version,guid){
    await start();
    if(stopping||!['status','bind','recover','keep'].includes(kind)||!['10','11'].includes(version))throw Error('Недоступная операция.');
    if(kind==='status')return status(id);
    return session.exclusive('game-power',async phase=>{
      if(kind==='bind'){
        if(recovery)throw Error('Сперва проверьте восстановление питания.');
        if(guid!==''&&!validGuid(guid))throw Error('Некорректный план.');
        const state=await gameState();
        const game=state.savedGames?.find(row=>row.id===id);
        if(state.needsRecovery||state.windows?.version!==version||!game||!acceptsGame(id,game.gamePath))throw Error('Проверьте Windows и библиотеку игр.');
        const plan=guid&&(await device.list()).find(row=>row.guid===guid);
        if(guid&&!plan)throw Error('Плана нет в системе.');
        phase('confirmation');
        const {response}=await confirm({type:'question',message:plan?'Привязать план «'+plan.name+'»?':'Отключить переключение плана?',
          detail:game.gamePath+'\nТолько при питании от сети и открытом GTM PC. После выхода из последней игры вернётся исходный план. Производительный план может повысить нагрев.',
          buttons:['Отмена','Сохранить'],cancelId:0,defaultId:0});
        if(response===1&&!stopping)await serialized(()=>replace(id,plan?{id,guid,gamePath:game.gamePath}:null));
      }else await serialized(()=>resolveRecovery(kind));
      return status(id);
    });
  }
  return {start,action,
    active:()=>!!pending,
    tick:()=>serialized(tick),
    async remove(game){
      await start();
      if(bindings.some(row=>row.id===game.id))await serialized(()=>replace(game.id,null));
    },
    stop(){
      stopping=true;
      clearInterval(timer);clearTimeout(promptTimer);
      if(!stopTask)stopTask=serialized(async()=>{if(pending&&!recovery)await restore()});
      return stopTask;
    }
  };
}
module.exports={createGamePower,listPlans,windowsPower};
