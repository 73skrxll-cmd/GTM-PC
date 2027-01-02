import {useLayoutEffect,useRef} from 'react';
import {MemoryLoad,type Overview} from './Diagnostics';
import {Processor,Graphics,Storage,useSensors} from './Sensors';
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

export function HardwareDetails({system,selection,overview,onClose,sensors,animate}:{animate:boolean;sensors:ReturnType<typeof useSensors>;overview?:Overview|null;system:System;selection:{component:string;request:number}|null;onClose:()=>void}){
 const ref=useRef<HTMLDivElement>(null);
 const component=selection?.component;

 const origin=useRef<{y:number;component:string}|null>(null);
 useLayoutEffect(()=>{
  const panel=ref.current;
  if(!panel)return;
  const previous=origin.current;
  const initial=window.scrollY;
  let target=initial;
  let watched:HTMLElement=panel;
  if(selection){
   origin.current={y:previous?.y??initial,component:selection.component};
   panel.focus({preventScroll:true});
   const box=panel.getBoundingClientRect();
   const top=(document.querySelector('.desktop-titlebar')?.getBoundingClientRect().height||0)+18;
   // Reveal the nearest edge. Switching to a shorter panel must never pull the
   // document back up. Leave room for the rest of the grid whenever it fits.
   if(box.top<top)target+=box.top-top;
   else if(box.bottom>innerHeight-22)target+=Math.min(box.top-top,box.bottom-innerHeight+22);
  }else if(previous){
   origin.current=null;
   const button=document.querySelector<HTMLButtonElement>('[data-component="'+previous.component+'"]');
   if(!button)return;
   watched=button;
   button.focus({preventScroll:true});
   const bounds=button.getBoundingClientRect();
   const visibleAt=initial+bounds.top;
   target=Math.min(visibleAt-54,Math.max(previous.y,initial+bounds.bottom-innerHeight+22));
  }else return;
  target=Math.max(0,Math.min(target,document.documentElement.scrollHeight-innerHeight));
  const delta=target-initial;
  if(Math.abs(delta)<2)return;
  if(!animate){window.scrollTo(0,target);return}
  const controller=new AbortController();
  const start=performance.now(),duration=Math.min(430,220+Math.abs(delta)*.3);
  let frame=0;
  function stop(){
   cancelAnimationFrame(frame);
   controller.abort();
  }
  function tick(now:number){
   if(!watched.isConnected||document.hidden){stop();return}
   const t=Math.max(0,Math.min(1,(now-start)/duration));
   window.scrollTo(0,initial+delta*t*t*(3-2*t));
   if(t<1)frame=requestAnimationFrame(tick);else stop();
  }
  // Manual input always wins, including a new click while moving.
  for(const name of ['wheel','touchstart','pointerdown','keydown','resize','blur']){
   window.addEventListener(name,stop,{capture:true,passive:true,signal:controller.signal});
  }
  frame=requestAnimationFrame(tick);
  return stop;
 },[selection,animate]);
 return <>
  <div id="hardware-details" ref={ref} tabIndex={-1} data-part={component} className={component?'hardware-details':''}>{component&&<>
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
 </>;
}
