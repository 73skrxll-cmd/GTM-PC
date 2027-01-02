import {useEffect,useState} from 'react';
import {ArrowUpRight,Info,Cpu,Fan,Gamepad2,HardDrive,MemoryStick,Monitor,ShieldAlert,Video} from 'lucide-react';
import type {System} from './main';
import type {FpsState} from './bridge';
import {recommendations} from '../shared/upgrade.mjs';
import './upgrade.css';

const icons:Record<string,typeof Cpu>={backup:ShieldAlert,space:HardDrive,ram:MemoryStick,cooling:Fan,graphics:Video,'gpu-model':Video,board:Cpu,processor:Cpu,settings:Gamepad2};
export function Upgrade({system,fps,onStorage,onSettings}:{system:System;fps:FpsState|null;onStorage:()=>void;onSettings:()=>void}){
 const [result,setResult]=useState<{system:System;disks:{name:string;grade:string}[]}>();
 const read=window.lagophone?.telemetry;
 const ready=!!result&&result.system===system;
 const waiting=!!read&&!system.demo&&!ready;
 useEffect(()=>{
  if(!read||system.demo)return;
  let live=true;
  void read('storage').then(data=>{if(live)setResult({system,disks:data.disks})},()=>{if(live)setResult({system,disks:[]})});
  return ()=>{live=false};
 },[read,system]);
 const {label,cards}=recommendations(system,fps?.enabled?fps.measurement:undefined,ready?result:undefined);
 const completed=fps?.measurement?.phase==='complete';
 const unknown=system.demo||system.readState==='error'||system.readState==='loading';
 const note=unknown?'Для рекомендаций нужны свежие данные Windows.':waiting?'Проверяем состояние накопителей…':
  !fps?.enabled?'Для рекомендаций по играм включите статистику FPS.':
  completed?'Учтена минута активной игры в '+fps.measurement?.name+'.':
  'После минуты активной игры уточним рекомендации по её результатам.';
 return <section className="upgrade">
  <header><Monitor size={18}/><strong>{label}</strong><span>{note}</span>
   {!unknown&&fps?.supported&&!fps.enabled&&<button className="sensor-link" onClick={onSettings}>Настройки FPS</button>}
  </header>
  {!unknown&&!waiting&&(cards.length?cards.map((item,i)=>{
   const Icon=icons[item.id]||Cpu;
   return <article key={item.id} data-tip={item.id}>
    <div className="upgrade-icon"><Icon size={22} strokeWidth={1.6}/></div>
    <div><small>{item.category}</small><h2>{item.title}</h2><p>{item.reason}</p>
     <p className="upgrade-check">{item.check}</p>
     {item.action==='storage'&&<button className="button secondary" onClick={onStorage}>Параметры хранилища <ArrowUpRight size={15}/></button>}
    </div>
    <span className="upgrade-order">{String(i+1).padStart(2,'0')}</span>
   </article>;
  }):<article><div className="upgrade-icon"><Info size={21}/></div>
   <div><h2>{completed?'Устойчивое ограничение пока не найдено':'Данных для вывода пока мало'}</h2><p>{completed?'Проверим показатели в следующей игре.':'Оценка игровых ограничений появится после минуты активной игры с включённой статистикой FPS.'}</p></div></article>)}
 </section>;
}
