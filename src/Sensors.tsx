import {useEffect,useState} from 'react';
import {Activity,ArrowUpRight,ChevronDown,RefreshCw} from 'lucide-react';
import type {System} from './main';
import {assess,gameAnalysis,loadLimits,type LoadReport,type LoadValue} from '../shared/load-analysis.mjs';
import './sensors.css';

type Cpu={temp:LoadValue;source:string|null;mhz:LoadValue;estimated:boolean;load:LoadValue;peak:LoadValue};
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
type MetricRow={name:string;id:string;result:LoadReport;advice:string};
const format=(n:number,digits=1)=>n.toLocaleString('ru-RU',{maximumFractionDigits:digits});
const degrees=(n?:LoadValue)=>n!=null?format(n)+' °C':'Нет данных';
const clock=(at:number)=>new Date(at).toLocaleTimeString('ru-RU');
const noData='Нет данных';

function analyze(frames:Metric[]){
 const last=frames.at(-1);
 const rows:MetricRow[]=[];
 function add(id:string,name:string,get:(m:Metric)=>LoadValue,threshold:number,advice:string,condition=true){
  const result=assess(frames.map(m=>({at:m.at,value:get(m)})),threshold,condition);
  rows.push({id,name,result,advice});
 }
 add('cpu','Процессор',m=>m.cpu.load,loadLimits.cpu,'Проверьте, какие процессы загружают процессор.');
 add('thread','Самый загруженный поток',m=>m.cpu.peak,loadLimits.thread,'Один или несколько потоков часто заняты. Проверьте фоновые задачи.');
 add('ram','Оперативная память',m=>m.ram,loadLimits.ram,'Закройте ненужные приложения и сравните нагрузку.');
 last?.gpu?.forEach((g,i)=>add('gpu'+i,g.name+' · 3D',m=>m.gpu?.[i]?.name===g.name?m.gpu[i].load:null,loadLimits.gpu,
  'Для проверки снизьте разрешение или качество графики в той же сцене.'));
 last?.disks.forEach(d=>{
  const sample=(m:Metric)=>m.disks.find(v=>v.number===d.number);
  const queued=frames.slice(-5).filter(m=>(sample(m)?.queue??0)>=2).length>=3;
  add('disk'+d.number,'Диск '+d.number+' · активное время',m=>sample(m)?.busy??null,loadLimits.disk,
   'Есть очередь запросов. Приостановите загрузки и повторите замер.',queued);
 });
 return rows;
}

// The fast cards and the expanded analysis share one stream and one clock.
// Slow disk counters are requested separately, once per opening.
export function useSensors(system:System,component:string|undefined,expanded:boolean,measuring:boolean){
 const mode=expanded?'load':component==='cpu'||component==='gpu'?component:null;
 const [frames,setFrames]=useState<Metric[]>([]);
 const [failed,setFailed]=useState(false);
 const [paused,setPaused]=useState(document.hidden);
 useEffect(()=>{
  const visibility=()=>setPaused(document.hidden);
  document.addEventListener('visibilitychange',visibility);
  return ()=>document.removeEventListener('visibilitychange',visibility);
 },[]);
 const read=window.lagophone?.telemetry;
 const enabled=!!mode&&!measuring&&!paused&&!system.demo&&!!read;
 useEffect(()=>{
  setFrames([]);setFailed(false);
  if(!enabled||!read||!mode)return;
  let live=true,timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{
   const started=Date.now();
   try{
    const next=await read(mode);
    if(!live)return;
    setFailed(false);
    setFrames(old=>{
     const at=old.at(-1)?.at;
     return !at||next.at-at>9000||next.at<=at?[next]:[...old.slice(-19),next];
    });
   }catch{if(live){setFailed(true);setFrames([])}}
   if(live)timer=setTimeout(poll,Math.max(1000,3000-(Date.now()-started)));
  };
  timer=setTimeout(poll,70);
  return ()=>{live=false;clearTimeout(timer)};
 },[enabled,mode,read,system]);
 const note=measuring?'Идёт замер в игре. Текущие показания войдут в разбор FPS.':paused?'Замер приостановлен':!enabled?'Датчики недоступны':failed?'Нет связи с датчиками. Повторяем проверку…':!frames.length?'Читаем показания…':'';
 return {frame:frames.at(-1),rows:analyze(frames),note};
}
type Sensors=ReturnType<typeof useSensors>;

const labels={missing:noData,sampling:'Идёт замер',pressure:'Возможное ограничение',busy:'Высокая активность',observed:'Без устойчивого пика'};
function Chart({row}:{row:MetricRow}){
 const {values,status,value}=row.result;
 return <div className="sensor-chart" data-level={status}>
  <span>{row.name}<small>{labels[status]}</small></span>
  <svg viewBox="0 0 160 36" role="img" aria-label={row.name+' · последние замеры нагрузки'}>
   <path d="M0 1H160 M0 18H160 M0 35H160" stroke="var(--line)"/>
   {values.map((v,i)=>v===null?null:<rect key={i} x={160-(values.length-i)*8} y={35-v*.34} width="6" height={Math.max(1,v*.34)} rx="1" fill="currentColor"/>)}
  </svg>
  <b>{value===null?'—':format(value)+' %'}</b>
 </div>;
}
function Fact({label,value,detail}:{label:string;value:string;detail?:string}){
 return <div className="sensor-fact"><span>{label}</span><b>{value}</b>{detail&&<small>{detail}</small>}</div>;
}
export function Processor({system,sensors}:{system:System;sensors:Sensors}){
 const cpu=sensors.frame?.cpu;
 return <>
  <div className="sensor-model">{system.cpu||'Модель неизвестна'}</div>
  <div className="sensor-facts">
   <Fact label="Частота" value={cpu?.mhz?(cpu.estimated?'≈ ':'')+format(cpu.mhz/1000,2)+' ГГц':noData} detail={cpu?.mhz?(cpu.estimated?'Оценка Windows':'По данным Windows'):undefined}/>
   <Fact label="Температура CPU" value={degrees(cpu?.temp)} detail={cpu?.source||undefined}/>
   <Fact label="Ядра / потоки" value={(system.cores||'—')+' / '+(system.threads||'—')}/>
  </div>
  {sensors.note?<p>{sensors.note}</p>:<>
   {sensors.rows.slice(0,2).map(row=><Chart key={row.id} row={row}/>)}
   {!cpu?.temp&&<p>Для температуры CPU запустите <External id="lhm">Libre Hardware Monitor</External> с датчиками процессора.</p>}
  </>}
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
   const row=sensors.rows.find(r=>r.id==='gpu'+i);
   return <div key={i}>
    <div className="sensor-device"><strong>{gpu.name}</strong><Fact label="Температура GPU" value={degrees(gpu.temp)}/></div>
    {!sensors.note&&row&&<Chart row={row}/>}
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
type Fps=import('./bridge').FpsState;
function GameMeasurement({fps}:{fps:Fps|null}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const api=window.lagophone?.measureLoad;
 const measurement=fps?.measurement;
 if(!api)return null;
 if(fps?.enabled===false&&fps.supported)return <p>Для замера в игре включите статистику FPS в общих настройках.</p>;
 if(!measurement)return null;
 const {phase,samples,activeMs,name}=measurement;
 const running=phase==='waiting'||phase==='recording';
 const action=async()=>{
  setBusy(true);setError('');
  try{await api(running?'stop':'begin')}
  catch{setError('Не удалось изменить режим замера. Проверьте сбор FPS.')}
  finally{setBusy(false)}
 };
 const {median,minimum,dips,matches}=gameAnalysis(samples);
 const finished=phase==='complete'||phase==='partial';
 const ready=finished&&samples.length>=8;
 const summary=phase==='idle'?'Перейдите в игру после нажатия кнопки. Нужна минута активной игры. Результат хранится до выхода из GTM PC.':
  phase==='waiting'?'Ожидаем игру на переднем плане. Тайм-аут — 10 минут.':
  phase==='recording'?'Сопоставляем FPS с показаниями датчиков.':
  phase==='partial'?'Замер завершён досрочно.':'Минута активной игры записана.';
 return <div className="game-measure">
  <div className="sensor-heading">
   <strong>{name||'Разбор FPS в игре'}</strong>
   <button className="button secondary" disabled={busy} onClick={action}>
    {running?'Остановить':finished?'Повторить замер':'Замерить в игре'}
   </button>
  </div>
  <p>{summary} {phase!=='idle'&&Math.min(60,Math.floor(activeMs/1000))+' / 60 с'}</p>
  {running&&<progress value={Math.min(60000,activeMs)} max={60000} aria-label="Замер в игре"/>}
  {finished&&!ready&&<p>Для сравнения не хватает интервалов с показаниями датчиков.</p>}
  {ready&&<div className="game-result">
   <b>Медиана {format(median)} FPS · самый медленный интервал {format(minimum)} FPS</b>
   <p>{dips?'Интервалов с FPS ниже 80 % медианы — '+dips+'.':'Устойчивого снижения относительно медианы в этих интервалах не видно.'}</p>
   {matches.map(m=><p key={m.name}><b>{m.name} · высокая нагрузка в {m.hits} из {dips} медленных интервалов</b>{m.check}</p>)}
   {dips>0&&!matches.length&&<p>Повторяющейся связи с нагрузкой по доступным данным не видно.</p>}
   <details>
    <summary>Показания за время игры · {samples.length} замеров</summary>
    <p>Учитываем высокую нагрузку как минимум в трёх медленных интервалах и в 75 % таких интервалов или чаще. В остальных она должна встречаться не чаще чем в 40 % случаев. Показания относятся ко всему ПК. Совпадение по времени не доказывает причину просадки.</p>
    <div className="sample-log">
     <table><thead><tr><th>Время</th><th>FPS</th><th>CPU</th><th>Видеокарта · 3D</th><th>ОЗУ</th><th>Диск</th></tr></thead>
      <tbody>{samples.map(({point,fps,at})=><tr data-dip={fps<median*.8} key={at}>
       <td>{clock(at)}</td><td>{format(fps)}</td>
       <td>{percent(point.cpu.load)}<small>{[point.cpu.mhz?format(point.cpu.mhz/1000,2)+' ГГц':null,point.cpu.temp?degrees(point.cpu.temp):null].filter(Boolean).join(' · ')}</small></td>
       <td>{point.gpu?.length?point.gpu.map((g,i)=><div key={i}>{g.name} · {percent(g.load)}{g.temp?' · '+degrees(g.temp):''}</div>):'—'}</td>
       <td>{percent(point.ram)}</td><td>{point.disks.map(d=>'№ '+d.number+' · '+percent(d.busy)).join(' / ')||'—'}</td>
      </tr>)}</tbody>
     </table>
    </div>
   </details>
  </div>}
  {error&&<p role="alert">{error}</p>}
 </div>;
}
function percent(n:LoadValue){return n===null?'—':format(n)+' %'}

export function Bottlenecks({fps,sensors,expanded,toggle}:{fps:Fps|null;sensors:Sensors;expanded:boolean;toggle:()=>void}){
 const {frame,rows,note}=sensors;
 const warnings=rows.filter(r=>r.result.status==='pressure');
 const complete=rows.filter(r=>!['missing','sampling'].includes(r.result.status));
 const partial=!frame?.gpu?.length||!frame?.disks.length||complete.length!==rows.length;
 return <section className="load-panel">
  <button className="load-toggle" aria-expanded={expanded} aria-controls="load-analysis" onClick={toggle}>
   <Activity size={18}/><strong>Узкие места</strong><span>{expanded?'Свернуть':fps?.measurement?.phase==='recording'?'Идёт замер в игре':fps?.measurement?.phase==='waiting'?'Ожидаем игру':'Проверить нагрузку'}</span><ChevronDown size={17}/>
  </button>
  {expanded&&<div id="load-analysis">
   <GameMeasurement fps={fps}/>
   <p>{note||('Нагрузка всего ПК · '+clock(frame!.at)+' · последние 20 замеров с шагом около 3 с')}</p>
   {!note&&<>
    {warnings.length?warnings.map(r=><p className="pressure-tip" key={r.id}><b>{r.name}.</b> {r.advice}</p>):
     <p>{complete.length?'На доступных графиках устойчивых ограничений не выявлено.':'Для вывода нужно пять замеров. Оставьте привычную задачу запущенной.'}</p>}
    {partial&&<p>По части компонентов пока недостаточно данных.</p>}
    {rows.map(row=><Chart key={row.id} row={row}/>)}
    <details><summary>Как определяем нагрузку</summary>
     <p>Проверяем последние пять точек, включая текущую. Высокая нагрузка должна повториться хотя бы четыре раза. Пороги для CPU и памяти — 90 %, для потока, графики и активности диска — 95 %. Для диска дополнительно нужна очередь от двух запросов хотя бы в трёх точках.</p>
     <p>Замер отражает текущую работу всего компьютера. Здоровье накопителя проверяется отдельно в карточке. При сворачивании замер приостанавливается.</p>
    </details>
   </>}
  </div>}
 </section>;
}
