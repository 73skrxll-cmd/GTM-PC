import {useEffect,useRef} from 'react';
import {MemoryLoad,type Overview} from './Diagnostics';
import {Info} from 'lucide-react';
import type {System} from './main';
import {memoryReport} from '../shared/memory.mjs';
import './memory.css';
const descriptions:Record<string,{title:string;text:string}>={
 cpu:{title:'Процессор',text:'Частота кадров зависит от конкретной игры, сцены и загрузки процессора. Название модели и число ядер сами по себе не определяют узкое место.'},
 gpu:{title:'Видеокарта',text:'Разрешение, качество графики и объём видеопамяти влияют на нагрузку. Статистика FPS ниже показывает измерения запущенных игр; по одному FPS нельзя достоверно определить узкое место.'},
 ram:{title:'Оперативная память',text:''},
 board:{title:'Материнская плата',text:'Драйверы чипсета доступны в разделе «Драйверы». Совместимость BIOS, процессора и памяти проверяйте на странице производителя платы.'},
 storage:{title:'Накопители',text:'SSD обычно сокращает загрузку игр. Заполнение диска и подкачка могут вызывать задержки; тип накопителя не позволяет вычислить игровой FPS.'},
 os:{title:'Windows',text:'Версия и сборка определены средствами Windows. Secure Boot и TPM проверяются отдельно в блоке безопасности системы.'}
};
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

export function HardwareDetails({system,selection,overview}:{overview?:Overview|null;system:System;selection:{component:string;request:number}|null}){
 const ref=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(selection){ref.current?.scrollIntoView({block:'center',behavior:'auto'});ref.current?.focus({preventScroll:true})}},[selection]);
 const item=selection&&descriptions[selection.component];
 const values:Record<string,string|undefined>={
  cpu:system.cpu,gpu:system.gpu?.join(', '),board:system.board,
  storage:system.disks?.map(d=>d.name).join(', '),os:system.os
 };
 return <div id="hardware-details" ref={ref} tabIndex={-1} className={item?'hardware-details':''}>{item&&<>
  <h3><Info size={18}/>{item.title}{selection?.component==='ram'&&!!system.ram&&<> · {system.ram} ГБ</>}</h3>
  {selection?.component==='ram'?<><MemoryDetails system={system}/>{overview&&<MemoryLoad overview={overview}/>}</>:<><p>{values[selection.component]}</p><p>{item.text}</p></>}
 </>}</div>;
}
