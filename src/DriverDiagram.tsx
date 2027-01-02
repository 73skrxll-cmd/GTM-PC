import {Bluetooth,HardDrive,Headphones,Network,Usb,Wifi} from 'lucide-react';

function Fan({x}:{x:number}){
 return <g transform={'translate('+x+' 33)'}>
   <circle r="13"/><circle r="3" fill="currentColor"/>
   {Array.from({length:7},(_,i)=><path key={i} transform={'rotate('+i*360/7+')'} d="M1-4Q8-11 0-11Q-4-10-2-4" strokeWidth="1.25"/>)}
 </g>;
}
function Graphics(){
 return <><path d="M5 10h6v47m0-41h66l7 7v25l-4 3H11M6 22v8m0 7v8M21 51v5h12v-5m5 0v5h25v-5M55 16v-4h14v4"/>
  <Fan x={30}/><Fan x={64}/><path d="M42 20h10l-5 5m-6 21h11l-5-5" opacity=".56"/></>;
}
function Board(){
 return <><rect x="20" y="4" width="50" height="57" rx="3"/>
  <path d="M20 9h-3v11h3m0 4h-3v14h3M26 10h7v19h-7zM38 13h14v14H38zM38 31h14M58 10v23m4-23v23m4-23v23M26 37h26v3H26zM26 47h22v3H26zM26 55h32M54 46v-6h10v10H54z"/>
  <path d="M36 8h18m-12 6v7l4 4m0 4v5h5m5 9h6m-6 3h6M29 12v15" opacity=".5"/></>;
}
function Chip(){
 return <><rect x="24" y="12" width="40" height="40" rx="5"/><rect x="32" y="20" width="24" height="24" rx="3"/>
   {Array.from({length:7},(_,i)=><path key={i} d={'M'+(29+5*i)+' 5v7m0 40v7M17 '+(17+5*i)+'h7m40 0h7'}/>)}
   <path opacity=".6" d="M37 34V25h14M51 34v5H41"/><circle cx="28" cy="48" r="1" fill="currentColor"/></>;
}
const icons:Record<string,typeof Wifi>={network:Wifi,net:Network,bluetooth:Bluetooth,media:Headphones,audio:Headphones,usb:Usb,storage:HardDrive};
export function DriverDiagram({kind}:{kind:string}){
 const type=kind.endsWith(':category-oem')?'board':kind.split(':')[0].toLowerCase();
 const Icon=icons[type];
 const label=type==='gpu'||type==='display'?'Видеокарта':type==='board'?'Материнская плата':type==='chipset'?'Чипсет':type==='cpu'?'Процессор':'Компонент устройства';
 return <span className="driver-diagram" data-component-kind={type} title={label} aria-hidden="true">
   {Icon?<Icon size={34} strokeWidth={1.3}/>:<svg viewBox="0 0 88 64" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {type==='gpu'||type==='display'?<Graphics/>:type==='board'||type==='system'?<Board/>:<Chip/>}
   </svg>}
 </span>;
}
