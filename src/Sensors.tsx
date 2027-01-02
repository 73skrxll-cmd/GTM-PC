import {useEffect,useState} from 'react';
import {ArrowUpRight,RefreshCw} from 'lucide-react';
import type {System} from './main';
import {type LoadValue} from '../shared/load-analysis.mjs';
import './sensors.css';

type Cpu={driver?:boolean|null;temp:LoadValue;source:string|null;mhz:LoadValue;estimated:boolean;load:LoadValue;peak:LoadValue};
type Gpu={name:string;temp:LoadValue;load:LoadValue};
type Drive={number:number;busy:LoadValue;queue:LoadValue};
type Metric={at:number;cpu:Cpu;gpu:Gpu[]|null;ram:LoadValue;disks:Drive[]};
const grades={excellent:'Отличное',normal:'Нормальное',poor:'Плохое',critical:'Критическое',unknown:'Нет данных'};
type Health={at:number;disks:{name:string;type:string;number:number|null;grade:keyof typeof grades;reason:string}[]};
export type SampleMode='load'|'cpu'|'gpu';
export type TelemetryApi={
 (mode:'storage'):Promise<Health>;
 (mode:SampleMode):Promise<Metric>;
};
const format=(n:number,digits=1)=>n.toLocaleString('ru-RU',{maximumFractionDigits:digits});
const degrees=(n?:LoadValue)=>n!=null?format(n)+' °C':'Нет данных';
const noData='Нет данных';

export function useSensors(system:System,component:string|undefined){
 const mode=component==='summary'?'cpu':component==='cpu'||component==='gpu'?component:null;
 const [revision,refresh]=useState(0);
 const [result,setResult]=useState<{mode:string;frame?:Metric;error?:boolean}>();
 const read=window.lagophone?.telemetry;
 useEffect(()=>{
  setResult(undefined);
  if(!mode||!read||system.demo)return;
  let live=true,timer:ReturnType<typeof setTimeout>,seq=0;
  async function poll(){
   const request=++seq;
   if(document.hidden||!mode||!read)return;
   let interval=3000;
   try{
    const frame=await read(mode);
    if(component==='summary'&&!frame.cpu.temp)interval=15000;
    if(live&&request===seq)setResult({mode,frame});
   }catch{if(live&&request===seq)setResult({mode,error:true})}
   if(live&&request===seq)timer=setTimeout(poll,interval);
  }
  function resume(){clearTimeout(timer);setResult(undefined);void poll()}
  document.addEventListener('visibilitychange',resume);
  timer=setTimeout(poll,70);
  return ()=>{live=false;clearTimeout(timer);document.removeEventListener('visibilitychange',resume)};
 },[mode,read,system,revision,component]);
 const current=result?.mode===mode?result:undefined;
 return {refresh:()=>refresh(n=>n+1),frame:current?.frame,note:!read||system.demo?'Датчики недоступны':current?.error?'Нет связи с датчиком. Повторяем проверку…':!current?'Читаем показания…':''};
}
type Sensors=ReturnType<typeof useSensors>;

function Fact({label,value,detail}:{label:string;value:string;detail?:string}){
 return <div className="sensor-fact"><span>{label}</span><b>{value}</b>{detail&&<small>{detail}</small>}</div>;
}
export function Processor({system,sensors}:{system:System;sensors:Sensors}){
 const cpu=sensors.frame?.cpu;
 const [opening,setOpening]=useState(false),[feedback,setFeedback]=useState('');
 async function enable(){
  if(opening||!window.lagophone?.enableTemperature)return;
  setOpening(true);setFeedback('');
  try{setFeedback(await window.lagophone.enableTemperature())}
  catch{setFeedback('Не удалось получить доступ к датчику.')}
  finally{setOpening(false);sensors.refresh()}
 }
 return <>
  <div className="sensor-model">{system.cpu||'Модель неизвестна'}</div>
  <div className="sensor-facts">
   <Fact label="Частота" value={cpu?.mhz?(cpu.estimated?'≈ ':'')+format(cpu.mhz/1000,2)+' ГГц':noData} detail={cpu?.mhz?(cpu.estimated?'Оценка Windows':'По данным Windows'):undefined}/>
   <Fact label="Температура CPU" value={degrees(cpu?.temp)} detail={cpu?.source||undefined}/>
   <Fact label="Ядра / потоки" value={(system.cores||'—')+' / '+(system.threads||'—')}/>
  </div>
  {sensors.note&&<p>{sensors.note}</p>}
   {!cpu?.temp&&!system.demo&&<div className="cpu-connect">
    <p>{cpu?.driver===false?'Для встроенного датчика нужен драйвер PawnIO. Установка один раз с подтверждением Windows.':'Подтвердите доступ к датчику процессора в Windows. Также поддерживается HWiNFO с включённым Shared Memory Support.'}</p>
    {window.lagophone?.enableTemperature&&<button className="button secondary" onClick={()=>void enable()} disabled={opening}>{opening?'Подключаем…':cpu?.driver===false?'Установить PawnIO':'Подключить датчик CPU'}</button>}
    {feedback&&<p role="status">{feedback}</p>}
   </div>}
 </>;
}
function External({id,children}:{id:string;children:string}){
 const [failed,setFailed]=useState(false);
 return <><button className="sensor-link" onClick={()=>void window.lagophone?.open(id).catch(()=>setFailed(true))}>{children} <ArrowUpRight size={13}/></button>{failed&&' · Не удалось открыть сайт'}</>;
}
export function Graphics({system,sensors}:{system:System;sensors:Sensors}){
 const reported=sensors.frame?.gpu;
 const adapters=reported?.length?reported:(system.gpu||[]).map(name=>({name,temp:null,load:null}));
 return <>
  {adapters.map((gpu,i)=>{
   return <div key={i}>
    <div className="sensor-device"><strong>{gpu.name}</strong><Fact label="Температура GPU" value={degrees(gpu.temp)}/></div>
   </div>
  })}
  {sensors.note?<p>{sensors.note}</p>:!adapters.length||adapters.some(g=>g.temp===null)?<p>Не все адаптеры передали температуру.</p>:null}
 </>;
}
export function Storage({system}:{system:System}){
 const [health,setHealth]=useState<Health>();
 const [failed,setFailed]=useState(false);
 const [attempt,setAttempt]=useState(0);
 const read=window.lagophone?.telemetry;
 useEffect(()=>{
  setFailed(false);setHealth(undefined);
  if(!read||system.demo)return;
  let live=true;
  const timer=setTimeout(()=>void read('storage').then(data=>{if(live)setHealth(data)}).catch(()=>{if(live)setFailed(true)}),70);
  return ()=>{live=false;clearTimeout(timer)};
 },[system,attempt,read]);
 const loading=!!read&&!system.demo&&!health&&!failed;
 const rows=health?.disks.length?health.disks:system.disks?.map(({name,type})=>({name,type,number:null,grade:'unknown' as const,reason:'Состояние недоступно.'}))||[];
 return <>
  {loading?<p role="status">Проверяем состояние накопителей…</p>:rows.length?rows.map((d,i)=>
   <div key={i} className="sensor-disk" data-grade={d.grade}>
    <div><strong>{d.name||'Накопитель '+(i+1)}</strong><small>{[d.number!==null?'Диск '+d.number:null,d.type==='HDD'||d.type==='SSD'?d.type:null,d.reason].filter(Boolean).join(' · ')}</small></div>
    <b>{grades[d.grade]}</b>
   </div>):<p>Windows не передала список дисков.</p>}
  {!system.demo&&read&&<div className="sensor-tools">
   <button className="sensor-link" disabled={loading} onClick={()=>setAttempt(a=>a+1)}><RefreshCw size={13}/>Проверить снова</button>
   <External id="crystaldisk">Сайт CrystalDiskInfo</External>
  </div>}
 </>;
}
export type Measurement={
 phase:'idle'|'waiting'|'recording'|'partial'|'complete';
 name?:string;gameId?:string;session?:string;activeMs:number;
 samples:{at:number;fps:number;ms:number;point:Metric}[];
};
