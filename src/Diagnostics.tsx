import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,CheckCircle2,ChevronDown,Lightbulb,LoaderCircle,Monitor,Network,RefreshCw} from 'lucide-react';
import type {System} from './main';
import type {OptimizationStatus} from './Optimization';
import type {ActivityTarget} from '../shared/activity-target.mjs';
import {memoryReport} from '../shared/memory.mjs';
import {SettingsLink} from './WindowsExtras';
import './diagnostics.css';

type Link={kind:'wifi'|'ethernet'|'other'|'unknown';mbps?:number};
type Reading={used:number;limit:number;available:number};
type Peak=Reading&{at:number;ratio:number;games:string[]};
type Memory=Partial<Reading>&{mode:'auto'|'manual'|'off'|'unknown';volumes:{drive:string;free?:number}[]};
type Display={width:number;height:number;label:string;primary:boolean;hz:number|null;rates:number[];higher:number|null};
export type Overview={at:number;displays:Display[];memory:Memory;peak:Peak|null;link:Link|null;restart:boolean|null;power:string|null};
type Latency={address:string;received:number;median?:number;jitter?:number;loss?:number};
type NetworkTest={link:Link|null;remote:Latency|null;router:Latency|null};
export type ProcessUse={name:string;pid:number;cpu:number;ram:number;instances:number;sustained:boolean;startup:boolean};
export type Load={cpu:ProcessUse[];ram:ProcessUse[];indexer:number;seconds:number;at:number;idle:boolean};
export type Extras={downloads:number|null;restart:boolean|null;rgb:string[];lastLoad:Load|null};
type Results={overview:Overview;peak:Peak|null;network:NetworkTest;extras:Extras;lastLoad:Load|null;background:Load};
export type ReadDiagnostics=<K extends keyof Results>(mode:K,option?:string)=>Promise<Results[K]>;
const gb=(n?:number)=>typeof n==='number'&&Number.isFinite(n)?(n/2**30).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ГБ':'—';
const localTime=(at:number)=>new Date(at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
const pagefile={auto:'Автоматически',manual:'Вручную',off:'Отключён',unknown:'Нет данных'};
const linkText=(link:Link|null)=>!link?'Нет данных':({wifi:'Wi-Fi',ethernet:'Ethernet',other:'Другое подключение',unknown:'Сетевой интерфейс'}[link.kind])+(link.mbps?' · '+link.mbps+' Мбит/с':'');
export function useOverview(active:boolean,revision:number){
 const [data,setData]=useState<Overview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const counter=useRef(0),last=useRef(-1);
 async function load(force=true){
  if(!active||!window.lagophone?.diagnostics)return;
  const token=++counter.current;
  setBusy(true);setError(false);
  try{
   const next=await window.lagophone.diagnostics('overview',force?'refresh':undefined);
   if(token===counter.current){setData(next);last.current=revision}
  }catch{if(token===counter.current)setError(true)}
  finally{if(token===counter.current)setBusy(false)}
 }
 useEffect(()=>{
  if(!active)return;
  void load(last.current!==revision);
  return ()=>{++counter.current};
 },[active,revision]);
 return {data,busy,error,load};
}
export function MemoryLoad({overview}:{overview:Overview}){
 const {memory:m}=overview;
 const [peak,setPeak]=useState(overview.peak);
 useEffect(()=>{
   setPeak(overview.peak);
   let closed=false;
   const update=()=>{if(!document.hidden)void window.lagophone?.diagnostics?.('peak').then(p=>{if(!closed)setPeak(p)}).catch(()=>{})};
   update();const timer=setInterval(update,5000);window.addEventListener('focus',update);
   return ()=>{closed=true;clearInterval(timer);window.removeEventListener('focus',update)};
 },[overview]);
 if(!m)return null;
 return <section className="pc-memory">
  <h4>Нагрузка в игре</h4>
  <div className="pc-facts">
   <span>Файл подкачки<b>{pagefile[m.mode]}</b>{m.volumes.map(v=><small key={v.drive}>{v.drive} свободно {gb(v.free)}</small>)}</span>
   <span>Доступно физически<b>{gb(m.available)}</b><small>На {localTime(overview.at)}</small></span>
   <span>Выделено в системе<b>{gb(m.used)} из {gb(m.limit)}</b><small>На {localTime(overview.at)}</small></span>
  </div>
  {peak?<><p>Пик за игру · {peak.games.join(', ')} · {localTime(peak.at)}<br/><strong>{gb(peak.used)} из {gb(peak.limit)} ({Math.round(100*peak.ratio)}%)</strong>. Свободно физически в этот момент — {gb(peak.available)}.</p>
   {peak.ratio>=.9&&<p className="pc-warn">Осталось мало запаса. Проверьте свободное место и автоматическое управление файлом подкачки.</p>}</>:
   <p>Пик появится после запуска игры со сбором FPS. GTM PC измеряет нагрузку всей системы примерно раз в две секунды и хранит последний результат до закрытия приложения.</p>}
 </section>;
}
function Connection({link,disabled}:{link:Link|null;disabled:boolean}){
 const [target,setTarget]=useState('cloudflare'),[state,setState]=useState<NetworkTest|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 async function run(){
  if(!window.lagophone?.diagnostics||busy)return;
  setBusy(true);setFailed(false);setState(null);
  try{setState(await window.lagophone.diagnostics('network',target))}
  catch{setFailed(true)}finally{setBusy(false)}
 }
 const ms=(n?:number)=>typeof n==='number'?n.toLocaleString('ru-RU',{maximumFractionDigits:1})+' мс':'—';
 return <div className="pc-network">
  <h3>{linkText(state?.link||link)}</h3>
  <p>Скорость подключения не определяет задержку. Отправим по 10 запросов до шлюза и выбранного узла. Это не пинг игрового сервера.</p>
  <div className="pc-bar">
   <select aria-label="Узел для проверки" disabled={busy} value={target} onChange={e=>{setTarget(e.target.value);setState(null);setFailed(false)}}>
    <option value="cloudflare">Cloudflare · 1.1.1.1</option><option value="google">Google · 8.8.8.8</option>
   </select>
   <button className="button primary" disabled={disabled||busy} onClick={()=>void run()}>{busy?<><LoaderCircle className="spin" size={14}/>Проверяем связь…</>:'Проверить соединение'}</button>
  </div>
  {failed&&<p role="alert">Проверка недоступна. Проверьте соединение и повторите попытку.</p>}
  {state&&<div aria-live="polite">
    {[state.router,state.remote].map((row,i)=><div className="pc-line" key={i}>
     <b>{i?'Внешний узел':'Шлюз'} {row?.address}</b>
     <p>{!row?.received?'Нет данных. Узел может не отвечать на ICMP.':'Медиана '+ms(row.median)+' · колебания '+ms(row.jitter)+' · без ответа '+row.loss+'%'}</p>
    </div>)}
    {state.router?.received&&((state.router.jitter||0)>5||(state.router.loss||0)>0)?<p className="pc-warn">Колебания или пропуски есть уже до шлюза. Если используете Wi-Fi, повторите тест по кабелю.</p>:null}
  </div>}
 </div>;
}
type Props={system:System;opt:OptimizationStatus|null;overview:ReturnType<typeof useOverview>;selectRam:()=>void;navigate:(target:ActivityTarget)=>void;disabled:boolean};
export function Diagnostics({system,opt,overview,selectRam,navigate,disabled}:Props){
 const {busy,error,load}=overview;
 const data=error?null:overview.data;
 const [tab,setTab]=useState<'tips'|'screens'|'net'|null>(null);
 const screens=data?.displays||[],faster=screens.filter(s=>s.higher);
 const version=system.version;
 if(!window.lagophone?.diagnostics||!version)return null;
 const check=(id:string)=>opt?.ok?opt.checks?.find(c=>c.id===id)?.enabled:undefined;
 const tips:{name:string;detail:string;button?:string;action?:()=>void;route?:string}[]=[];
 if(opt?.needsRecovery)tips.push({name:'Прерванное применение',detail:'Верните сохранённые значения до следующего изменения.',button:'Восстановление',action:()=>navigate({page:'tweaks'})});
 if(faster.length)tips.push({name:'Частота монитора',detail:faster.map(s=>s.hz+' Гц, доступно '+s.higher+' Гц').join(' · '),button:'Мониторы',action:()=>setTab('screens')});
 if(!system.deviceConflict&&!system.unavailable?.includes('memory')&&memoryReport(system).slower)tips.push({name:'Скорость памяти',detail:'Один из модулей работает ниже указанной скорости. Сверьте данные прошивки.',button:'Проверить память',action:selectRam});
 if(data?.memory?.mode==='off'||(data?.peak?.ratio||0)>=.9)tips.push({name:'Виртуальная память',detail:data?.memory.mode==='off'?'Файл подкачки отключён. Проверьте запас памяти в игре.':'Во время игры занято не менее 90% лимита.',button:'Нагрузка в игре',action:selectRam});
 if(data?.restart)tips.push({name:'Обновление Windows',detail:'Система ожидает перезагрузки. Сохраните работу перед перезапуском.',route:'updates',button:'Обновления'});
 if(!system.unavailable?.includes('gpu')&&system.gpu?.some(g=>/Basic Display|базовый видеоадаптер/i.test(g)))tips.push({name:'Видеодрайвер',detail:'Обнаружен базовый видеоадаптер Windows. Проверьте доступные драйверы.',button:'К драйверам',action:()=>navigate({page:'drivers'})});
 if(check('game-mode')===false)tips.push({name:'Игровой режим',detail:'Проверьте, включён ли игровой режим Windows.',button:'Игровой режим',route:'game'});
 if(check('capture')===false)tips.push({name:'Запись клипов',detail:'Если не записываете клипы, проверьте фоновую запись Windows.',button:'Запись',route:'clips'});
 const tabs=[['tips','Рекомендации',Lightbulb],['screens','Мониторы',Monitor],['net','Сеть',Network]] as const;
 return <section className="pc-check" aria-label="Диагностика ПК">
   <div className="pc-check-tabs">{tabs.map(([id,text,Icon])=><button key={id} aria-expanded={tab===id} className={id===tab?'chosen':''} onClick={()=>setTab(tab===id?null:id)}>
    <Icon size={16}/>{text}{id==='tips'&&tips.length>0&&<em>{tips.length}</em>}{id==='screens'&&faster.length>0&&<i/>}<ChevronDown size={14}/>
   </button>)}</div>
   {tab&&<div className="pc-body">
    <div className="pc-between"><p>{busy?'Проверяем параметры Windows…':error?'Не удалось обновить сведения.'+(overview.data?' Последняя проверка · '+localTime(overview.data.at):''):data?'Последняя проверка · '+localTime(data.at):'Данные недоступны'}</p>
     <button className="button secondary" disabled={busy} onClick={()=>void load()}><RefreshCw size={13} className={busy?'spin':''}/>Проверить снова</button></div>
    {tab==='tips'&&<>
     {tips.map(t=><div className="pc-line" key={t.name}><div><b>{t.name}</b><p>{t.detail}</p></div>
       {t.route?<SettingsLink version={version} route={t.route} disabled={disabled}>{t.button}</SettingsLink>:
       <button className="button secondary" onClick={t.action}>{t.button}<ArrowUpRight size={14}/></button>}</div>)}
     {!tips.length&&data&&!error&&<p><CheckCircle2 size={14}/> Проверенные настройки Windows не требуют срочных изменений.</p>}
     <div className="pc-facts"><span>Видеодрайвер<b>{system.gpuDrivers?.map(d=>d.version).join(' · ')||'—'}</b></span><span>Питание<b>{data?.power||'Другой план или нет данных'}</b></span><span>Файл подкачки<b>{data?.memory?pagefile[data.memory.mode]:'—'}</b></span></div>
    </>}
    {tab==='screens'&&<>
      {screens.map((s,i)=><div key={i} className="pc-line"><div><b>{s.label||'Монитор '+(i+1)}{s.primary&&' · основной'}</b>
       <p>{s.width} × {s.height} · {s.hz?s.hz+' Гц':'частота неизвестна'}</p>
       <p>{s.rates.length?'Доступно при этом разрешении · '+s.rates.join(', ')+' Гц':'Windows не передала список частот.'}</p>
       {s.higher?<p className="pc-warn">Можно выбрать {s.higher} Гц в параметрах дисплея.</p>:s.hz&&s.rates.length>0&&<p>Выбрана максимальная частота из доступных.</p>}</div></div>)}
      {!screens.length&&!busy&&<p>Windows не передала режимы экрана. Проверьте их вручную.</p>}
      <SettingsLink version={version} route="display" disabled={disabled}>Открыть параметры дисплея</SettingsLink>
    </>}
    {tab==='net'&&<Connection link={data?.link||null} disabled={disabled}/>}
   </div>}
 </section>;
}
