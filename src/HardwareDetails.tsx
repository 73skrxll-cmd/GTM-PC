import {useEffect,useRef,useState} from 'react';
import {MemoryLoad,type Overview} from './Diagnostics';
import {Processor,Graphics,Storage,Bottlenecks,useSensors} from './Sensors';
import {Info,X} from 'lucide-react';
import type {System} from './main';
import {memoryReport} from '../shared/memory.mjs';
import './memory.css';
const titles:Record<string,string>={cpu:'Процессор',gpu:'Видеокарта',ram:'Оперативная память',board:'Материнская плата',storage:'Здоровье накопителей',os:'Windows'};
function MemoryDetails({system}:{system:System}){
 const {modules,slower:detected}=memoryReport(system);
 const slower=detected&&!system.deviceConflict&&!system.unavailable?.includes('memory');
 if(!modules.length)return <p>Windows не передала сведения о модулях. Скорость памяти можно проверить в диспетчере задач в разделе «Производительность» → «Память».</p>;
 const incomplete=modules.some(module=>!module.configured||!module.speed);
 return <>
  <table className="memory-speeds" aria-label="Скорость модулей памяти в МТ/с">
   <thead><tr><th scope="col">Модуль</th><th scope="col">Настроено</th><th scope="col">По данным модуля</th></tr></thead>
   <tbody>{modules.map((module,index)=><tr key={index}>
    <th scope="row">Модуль {index+1}{module.capacity&&<> · {module.capacity} ГБ</>}{module.model&&<small>{module.model}</small>}</th>
    <td>{module.configured?<>{module.configured} <span>МТ/с</span></>:'—'}{module.slower&&<small>Ниже указанной</small>}</td>
    <td>{module.speed?<>{module.speed} <span>МТ/с</span></>:'—'}</td>
   </tr>)}</tbody>
  </table>
  {slower&&<div className="memory-advice">
   <strong>Что проверить в настройках памяти</strong>
   <p>На скорость влияют процессор, плата и другие модули. Сверьте их характеристики и проверьте профиль памяти в UEFI, если он доступен. GTM PC не меняет настройки UEFI.</p>
  </div>}
  <p>{incomplete?'Прочерк означает, что Windows не сообщила скорость. ':''}Windows читает эти данные из прошивки. Они не показывают, включён ли профиль XMP или EXPO.</p>
 </>;
}

export function HardwareDetails({system,selection,overview,onClose,fps}:{fps:import('./bridge').FpsState|null;overview?:Overview|null;system:System;selection:{component:string;request:number}|null;onClose:()=>void}){
 const ref=useRef<HTMLDivElement>(null);
 const [expanded,setExpanded]=useState(false);
 const component=selection?.component;
 const measuring=fps?.measurement?.phase==='recording';
 const sensors=useSensors(system,component,expanded,measuring);
 useEffect(()=>{if(selection){ref.current?.scrollIntoView({block:'center',behavior:'auto'});ref.current?.focus({preventScroll:true})}},[selection]);
 return <>
  <div id="hardware-details" ref={ref} tabIndex={-1} className={component?'hardware-details':''}>{component&&<>
   <div className="sensor-heading">
    <h3><Info size={18}/>{titles[component]}{component==='ram'&&!!system.ram&&<> · {system.ram} ГБ</>}</h3>
    <button aria-label="Закрыть сведения о компоненте" onClick={onClose}><X size={18}/></button>
   </div>
   {component==='cpu'&&<Processor system={system} sensors={sensors}/>}
   {component==='gpu'&&<Graphics system={system} sensors={sensors}/>}
   {component==='storage'&&<Storage system={system}/>}
   {component==='ram'&&<><MemoryDetails system={system}/>{overview&&<MemoryLoad overview={overview}/>}</>}
   {component==='board'&&<p>{[system.vendor,system.board,system.boardVersion,system.bios&&'BIOS '+system.bios].filter(Boolean).join(' · ')||'Нет данных'}</p>}
   {component==='os'&&<p>{[system.os,system.build&&'Сборка '+system.build,system.architecture!=='unknown'&&system.architecture,system.uptime!=null&&'Время работы — '+system.uptime+' ч'].filter(Boolean).join(' · ')||'Нет данных'}</p>}
  </>}</div>
  {window.lagophone?.telemetry&&!system.demo&&<Bottlenecks fps={fps} expanded={expanded} toggle={()=>setExpanded(v=>!v)} sensors={sensors}/>}
 </>;
}
