import {useEffect,useMemo,useRef,useState} from 'react';
import {CheckCircle2,ChevronDown,Download,ExternalLink,Info,Layers3,RefreshCw,ShieldCheck} from 'lucide-react';
import {buildDriverCatalog,buildDriverRecommendations,type DriverLink,type DriverRecommendation} from '../shared/drivers.mjs';
import type {DriverInstall,DriverOffer,DriverSearch} from './bridge';
import type {System} from './main';
import {operationCue,playCue} from './sounds';
import {DriverDiagram} from './DriverDiagram';
import './drivers.css';

type Props={
 active:boolean;system:System;version:'10'|'11';onCompleted:(ok:boolean)=>void;
 installed?:Record<string,{name:string;version:string;source:string}>;
};

export function Drivers({active,system,version,installed={},onCompleted}:Props){
 const [message,setMessage]=useState('');
 const [search,setSearch]=useState<DriverSearch|null>(null);
 const [scanning,setScanning]=useState(false);
 const [applying,setApplying]=useState('');
 const [result,setResult]=useState<DriverInstall|null>(null);
 const revision=useRef(0),working=useRef(false);
 const previousSystem=useRef(system);
 const native=!!window.lagophone&&!system.demo;
 const compatible=native&&system.version===version;
 const categories=useMemo(()=>buildDriverCatalog(system,version),[system,version]);
 const all=buildDriverRecommendations(categories);
 const libraries=all.filter(r=>r.link.id.startsWith('components:'));
 const recommendations=all.filter(r=>!r.link.id.startsWith('components:'));
 const boardRevision=categories.find(c=>c.boardRevision)?.boardRevision;

 async function scan(force:boolean){
  if(!compatible||working.current)return;
  const token=++revision.current;
  setScanning(true);
  setSearch(null);
  try{
   const info=await window.lagophone!.driverUpdates(version,force);
   if(token===revision.current)setSearch(info);
  }catch{
   if(token===revision.current)setSearch({ok:false,updates:[]});
  }finally{if(token===revision.current)setScanning(false)}
 }
 useEffect(()=>{
  if(!active||!compatible)return;
  const changed=system!==previousSystem.current;
  previousSystem.current=system;
  void scan(changed);
  return ()=>{revision.current++};
 },[active,system,version,compatible]);

 async function install(row:DriverOffer){
  if(!compatible||working.current||scanning||row.blocked)return;
  working.current=true;
  setApplying(row.id);setResult(null);
  try{
   const reply=await window.lagophone!.installDriver(version,row.id,row.revision);
   setResult(reply);
   operationCue(reply);
   if(!reply.cancelled){
    // Windows will re-evaluate applicability after any install. Never reuse
    // the other rows from a previous hardware snapshot as install candidates.
    setSearch(null);
    onCompleted(reply.ok);
   }
  }catch{
   setResult({ok:false,message:'Не удалось запустить установку. Проверьте состояние Центра обновления Windows.'});
   playCue('error');
  }finally{working.current=false;setApplying('')}
 }
 async function settings(){
  try{await window.lagophone!.driverSettings()}catch{
   setResult({ok:false,message:'Откройте «Параметры Windows» → «Центр обновления Windows».'});
  }
 }
 function installedFor(link:DriverLink){
  const id=link.id.split(':').at(-1)||'';
  const key=id==='nvidia-app'?'nvidia-app':id.includes('dsa')?'intel-dsa':id==='amd-gpu'?'amd-software':id==='samsung-storage'?'samsung-magician':id;
  return installed[key];
 }
 async function open(link:DriverLink){
  try{
   setMessage('');
   if(native)await window.lagophone!.openDriver(link.id,version);
   else window.open(link.url,'_blank','noopener,noreferrer');
  }catch{setMessage('Ссылка недоступна. Обновите данные об устройствах и повторите попытку.');playCue('error')}
 }
 function renderLinks(rows:DriverRecommendation[],extras=false){
  return <ol className={extras?'driver-download-list driver-libraries':'driver-download-list'}>{rows.map(({link,categories:covered,optional},index)=>{
   const app=installedFor(link),download=link.kind==='installer';
   return <li key={link.url} data-url={link.url}>
    {extras?<span className="driver-step" aria-hidden="true"><Layers3 size={16}/></span>:<div className="driver-illustration">
     <DriverDiagram kind={link.id}/><span className="driver-step" aria-hidden="true">{index+1}</span>
    </div>}
    <div className="driver-download-body">
     {!extras&&<span className="driver-scope">{covered.join(' · ')}{optional?' · По необходимости':''}</span>}
     <h3>{link.title}</h3>
     {app&&<p className="installed-badge"><CheckCircle2 size={13}/>Установлено{app.version?` · ${app.version}`:''}</p>}
     {link.note&&<p>{link.note}</p>}
     <span className="driver-domain">{new URL(link.url).hostname}</span>
    </div>
    <button className="button primary-subtle" onClick={()=>void open(link)} aria-label={`${download?'Скачать':'Открыть'}: ${link.title}`}>
     {download?'Скачать':'Открыть сайт'}{download?<Download size={15}/>:<ExternalLink size={15}/>}
    </button>
   </li>;
  })}</ol>;
 }
 const status=scanning?'Ищем совместимые драйверы…':!search?'Проверить наличие драйверов':!search.ok?'Поиск недоступен. Можно воспользоваться сайтами ниже.':
  !search.updates.length?'Подходящих обновлений не найдено.':`Подходящих драйверов — ${search.updates.length}`;
 if(window.lagophone&&(system.demo||!system.version))return <div className="driver-browser">
  <p className="driver-guide" role="status">Для подбора нужны сведения об устройствах. Дождитесь окончания проверки или нажмите «Обновить данные».</p>
 </div>;
 return <div className="driver-browser">
  <details className="driver-devices">
   <summary><ShieldCheck size={23}/><b>{system.demo?'Пример подбора драйверов':system.deviceConflict?'Устройства с подтверждёнными данными':'Драйверы подобраны конкретно для вашего ПК'}</b><span>Устройства</span><ChevronDown size={16}/></summary>
   <div className="driver-hardware" aria-label="Обнаруженное оборудование">
    {system.cpu&&<div><DriverDiagram kind="cpu"/><div><h3>Процессор</h3><p>{system.cpu}</p></div></div>}
    {system.board&&<div><DriverDiagram kind="board"/><div><h3>Материнская плата</h3><p>{system.board}</p></div></div>}
    {categories.filter(c=>c.id!=='components').map(c=>{
     return <div key={c.id}><DriverDiagram kind={c.id}/><div><h3>{c.name}</h3><p>{c.device}</p>
      {c.installedDrivers?.map((driver,index)=><small key={index}>Установлен драйвер {driver.version}</small>)}
     </div></div>;
    })}
   </div>
   {boardRevision&&<p className="driver-revision">Ревизия платы по данным Windows — {boardRevision}. Сверьте её с маркировкой на плате.</p>}
  </details>
  {compatible&&<section className="driver-windows" aria-label="Центр обновления Windows">
   <div className="driver-scan-row">
    <div><h2>Windows Update</h2><p role="status">{applying?'Устанавливаем выбранный драйвер…':status}</p></div>
    <button className="driver-settings" onClick={()=>void settings()} disabled={!!applying}>Открыть в Windows <ExternalLink size={14}/></button>
    <button className="round-button" aria-label="Повторить поиск драйверов" title="Повторить поиск драйверов" onClick={()=>{setResult(null);void scan(true)}} disabled={!!applying||scanning}>
     <RefreshCw size={16} className={scanning?'spin':''}/>
    </button>
   </div>
   {result&&<div role="status" className="driver-result" data-ok={result.ok}>{result.ok?<CheckCircle2 size={17}/>:<Info size={17}/>}{result.message}</div>}
   {search?.updates.map(row=><div className="driver-offer" key={row.id+'.'+row.revision}>
    {row.class&&<DriverDiagram kind={row.class}/>}
    <div><h3>{row.device||row.provider||'Устройство'}</h3><p>{row.title}</p>
     {row.missing?<small>Драйвер отсутствует</small>:row.current&&<small>Текущая версия {row.current}</small>}
     {row.blocked&&<p>{row.blocked==='license'?'Ознакомьтесь с условиями лицензии в Windows.':'Для установки потребуется ваше участие.'}</p>}
    </div>
    {row.blocked?<button className="button secondary" onClick={()=>void settings()} disabled={!!applying}>В Windows <ExternalLink size={15}/></button>:
     <button className="button primary" onClick={()=>void install(row)} disabled={!!applying||scanning}>{applying===row.id?'Установка…':'Установить'}<Download size={15}/></button>}
   </div>)}
  </section>}
  {message&&<div className="optimization-message" role="status"><Info size={18}/>{message}</div>}
  <section className="driver-recommendations" aria-labelledby="driver-recommendations-title">
   <h2 id="driver-recommendations-title">Сайты производителей</h2>
   <p className="driver-guide">Если нужен драйвер вручную, начните с чипсета. Исправно работающие драйверы можно оставить.</p>
   {renderLinks(recommendations)}
   {!recommendations.length&&<p className="footnote">Не удалось определить производителя. Проверьте модель платы или ноутбука.</p>}
  </section>
  <details className="driver-extras">
   <summary><Layers3 size={18}/><b>Библиотеки для игр</b><ChevronDown size={16}/></summary>
   <p className="driver-guide">Устанавливайте эти компоненты, только если их запрашивает игра или приложение.</p>
   {renderLinks(libraries,true)}
  </details>
 </div>;
}
