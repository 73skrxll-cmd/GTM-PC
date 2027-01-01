import {useEffect,useId,useState} from 'react';
import {ArrowUpRight,Pause,Play,Settings2} from 'lucide-react';
import {gpuBadge} from '../shared/gpu-badge.mjs';
import {hardwareBrands} from '../shared/hardware-brands.mjs';
import {HardwareLogo} from './HardwareLogo';
import type {System} from './main';
import {DriverDiagram} from './DriverDiagram';
import './computer.css';
function Rotor({cx,cy}:{cx:number;cy:number}){
 return <g transform={`translate(${cx} ${cy})`} className="case-fan">
  <rect x="-37" y="-37" width="74" height="74" rx="7" className="case-fan-frame"/>
  <circle r="29" className="case-fan-ring studio-led"/>
  <g className="studio-fan-blades"><circle r="25" fill="transparent"/>{[0,60,120,180,240,300].map(angle=><path key={angle} transform={`rotate(${angle})`} d="M-4-7C-3-25 13-27 20-17C24-12 24-5 21 0C16-8 7-5 4 1Z" className="case-fan-blade"/>)}</g>
  <circle r="7" className="case-fan-hub"/>
 </g>;
}
function Tower({badge}:{badge:string}){
 const id=useId().replace(/:/g,'');
 return (
 <svg className="desktop-tower" viewBox="26 12 340 336" aria-hidden="true"><defs>
 <linearGradient id={`${id}-glass`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="var(--page)"/><stop offset="1" stopColor="var(--accent-panel)"/></linearGradient>
 </defs>
 <rect x="58" y="329" width="25" height="10" rx="3" className="case-feet"/><rect x="309" y="329" width="25" height="10" rx="3" className="case-feet"/>
 <rect x="35" y="20" width="322" height="310" rx="10" className="case-frame"/>
 <path d="M49 39H343" className="case-seam"/><circle cx="328" cy="30" r="2" className="case-indicator studio-led"/>
 <rect x="50" y="48" width="292" height="232" rx="6" fill={`url(#${id}-glass)`} className="case-window"/>
 <rect x="69" y="67" width="186" height="185" rx="5" className="case-board"/>
 <g className="case-circuits"><path d="M85 84H115V101H131M85 91H108V111H130M85 176H120V164H137M85 184H128V173H143M182 161V183H228M190 153V176H239M87 201H111M87 206H120"/><path d="M87 114V153M93 114V146M99 114V153"/></g>
 <rect x="118" y="59" width="126" height="10" rx="3" className="case-radiator"/><path d="M156 130V103Q156 87 172 87H197Q215 87 215 69M170 130V110Q170 101 180 101H207Q229 101 229 69" className="case-tubes"/>
 <rect x="130" y="112" width="57" height="57" rx="8" className="case-cpu-socket"/>
 <circle cx="158.5" cy="140.5" r="22" className="case-cooler"/><circle cx="158.5" cy="140.5" r="17" className="case-cooler-ring studio-led"/>
 <path d="M153 136H164M153 141H164M153 146H160" className="case-cooler-mark"/>
 <rect x="207" y="116" width="10" height="67" rx="3" className="case-memory"/><rect x="224" y="116" width="10" height="67" rx="3" className="case-memory"/>
 <path d="M212 121V177M229 121V177" className="case-memory-light studio-led"/>
 <Rotor cx={297} cy={105}/><Rotor cx={297} cy={190}/>
 <path d="M243 235H254Q268 235 268 251V267" className="case-power-cable"/>
 <rect x="80" y="215" width="181" height="38" rx="5" className="case-gpu"/>
 <path d="M91 218H250" className="case-gpu-light studio-led"/>
 <g className="case-gpu-vents">{[0,1,2,3,4,5].map(i=><path key={i} d={`M${94+i*5} 231v12`}/>)}</g>
 <text x="192" y="241" textAnchor="middle" className="studio-gpu-label">{badge}</text>
 <path d="M51 282H341" className="case-seam"/>
 <g className="case-psu-vents">{[0,1,2,3,4,5,6,7].map(i=><path key={i} d={`M${71+i*11} 298v10`}/>)}</g>
 <path d="M291 300H321" className="case-psu-mark"/>
 <g className="case-screws">{[[59,57],[333,57],[59,270],[333,270]].map(([cx,cy])=><circle key={cx+'-'+cy} cx={cx} cy={cy} r="2"/>)}</g>
 </svg>
 );
}

function Keyboard(){
 return <svg className="notebook-base" viewBox="0 0 448 64" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
  <path d="M37 1H411L447 54V57L438 63H10L1 57V54Z" fill="var(--accent-panel)"/>
  <path d="M1 54H447M183 54l5 4h72l5-4M181 36h86l4 14h-94z"/>
  <g strokeWidth="1.5" opacity=".8">
   {Array.from({length:5},(_,r)=><g key={r} transform={`translate(${55-3*r} ${6+6*r}) scale(${1+r*.018} 1)`}>
    {Array.from({length:15},(_,k)=>r===4&&k>4&&k<10?null:<rect key={k} x={k*22.6} width={r===4&&k===4?133:19} height="2.8" rx=".8"/>)}
   </g>)}
  </g>
 </svg>;
}

function DeviceScreen({system}:{system:System}){
 const type=system.deviceType||'unknown';
 const format=(name:string)=>name.replace(/\((?:R|TM)\)/gi,'').replace(/\s+/g,' ').trim();
 const adapters=Array.from(new Set((system.gpu||[]).filter(Boolean).map(format).filter(Boolean)));
 const gpu=gpuBadge(adapters);
 const models=adapters.length?[gpu.name,...adapters.filter(name=>name!==gpu.name)]:[];
 return <div className="device-assembly">
  <div className="device-display">
   <div className="device-panel">
    <div className="device-row"><DriverDiagram kind="cpu"/><div><small>Процессор</small><strong>{format(system.cpu||'')||'Не определён'}</strong></div></div>
    <div className="device-row"><DriverDiagram kind="gpu"/><div><small>{models.length>1?'Видеокарты':'Видеокарта'}</small>
     <strong>{models[0]||'Не определена'}</strong>
     {models.slice(1).map(name=><span key={name}>{name}</span>)}
    </div></div>
   </div>
   <i className="device-indicator studio-led" aria-hidden="true"/>
  </div>
  {type==='laptop'&&<Keyboard/>}
  {['desktop','mini-pc','all-in-one'].includes(type)&&<svg className="monitor-stand" viewBox="0 0 160 49" stroke="currentColor" fill="var(--accent-panel)" aria-hidden="true">
   <path d="M66 0h28l5 40H61z"/><path d="M8 40h144l7 6v2H1v-2z"/><path d="M66 7h28" fill="none"/>
  </svg>}
 </div>;
}

export function Computer({system,onTweaks,animated,onResume}:{system:System;onTweaks:()=>void;animated:boolean;onResume:()=>void}){
 const {demo,deviceType='unknown'}=system,brands=hardwareBrands(system).slice(0,8);
 const title={'all-in-one':'Моноблок','mini-pc':'Мини-ПК',laptop:'Ноутбук',desktop:'Настольный ПК',unknown:'Тип устройства не определён'}[deviceType];
 const [paused,setPaused]=useState(()=>{try{return localStorage.getItem('lagophone-pc-animation')==='off'}catch{return false}});
 useEffect(()=>{try{localStorage.setItem('lagophone-pc-animation',paused?'off':'on')}catch{}},[paused]);
 const stopped=paused||!animated;
 return <section className="pc-studio" data-device={deviceType} data-animate={!stopped} aria-label="Визуализация компьютера">
 <div className="studio-heading"><div><span className="eyebrow">{demo?'ДЕМОНСТРАЦИЯ':'КОНФИГУРАЦИЯ'}</span><h2>{title}</h2></div><button type="button" className="button secondary" aria-label={stopped?'Включить анимацию компьютера':'Остановить анимацию компьютера'} onClick={()=>{if(stopped)onResume();setPaused(!stopped)}}>{stopped?<Play size={13}/>:<Pause size={13}/>}<span>{stopped?'Включить анимацию':'Остановить анимацию'}</span></button></div>
 <div className="studio-layout">
 <div className="hardware-logos hardware-logos-left" aria-label="Производители комплектующих">{brands.filter((_,i)=>i%2===0).map(brand=><HardwareLogo key={brand.key} brand={brand}/>)}</div>
 <div className="studio-scene">
  <DeviceScreen system={system}/>
  {deviceType==='desktop'&&<Tower badge={gpuBadge(system.gpu).badge}/>}
 </div>
 <div className="hardware-logos hardware-logos-right" aria-label="Производители комплектующих">{brands.filter((_,i)=>i%2===1).map(brand=><HardwareLogo key={brand.key} brand={brand}/>)}</div>
 </div>
 <div className="studio-actions"><button className="button secondary" onClick={onTweaks}><Settings2 size={15}/> Настроить Windows <ArrowUpRight size={15}/></button></div>
 </section>;
}
