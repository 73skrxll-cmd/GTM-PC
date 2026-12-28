import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, FileArchive, ArrowDownToLine, ArrowRight, ArrowUpRight, Box, Check, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clock3, Cpu, Download, ExternalLink, Gamepad2, HardDrive, Info, Layers3, LayoutGrid, MemoryStick, Monitor, RefreshCw, Search, Settings, Settings2, ShieldCheck, Trash2, X, Zap } from 'lucide-react';
import './style.css';
import '@fontsource-variable/inter';
import './visual-effects.css';
import {Computer} from './Computer';
import {useVisualEffects} from './useVisualEffects';
import {Welcome} from './Welcome';
import {listenToActions,operationCue,playCue} from './sounds';
import {BrandIntro} from './BrandIntro';
import {version as appVersion} from '../package.json';
import {WindowsLogo,WindowsSelection,windowsChoiceTiming,type WindowsChoice} from './WindowsSelection';
import {RestartFlow} from './RestartFlow';
import type {RestartRequest} from './bridge';
import {HardwareLogo} from './HardwareLogo';
import {hardwareBrands,type HardwareBrand} from '../shared/hardware-brands.mjs';
import {BrandMark, BrandArtwork} from './Brand';
import {WindowBar} from './WindowBar';
import {AppDialogHost} from './AppDialog';
import {SystemSecurity} from './SystemSecurity';
import {FpsStatistics,FpsNotice,useFps} from './FpsStatistics';
import {GeneralSettings} from './GeneralSettings';
import {HardwareDetails} from './HardwareDetails';
import {TweakGuide} from './TweakGuide';
import {ActivityMenu} from './Activity';
import type {ActivityTarget} from '../shared/activity-target.mjs';
import { withTimeout } from '../shared/optimization-view.mjs';
import { Drivers } from './Drivers';
import { OptimizationPanel, type OptimizationStatus } from './Optimization';
import { useTheme } from './Theme';
import './interface.css';

const GameLibrary=React.lazy(()=>import('./GameLibrary').then(module=>({default:module.GameLibrary})));
type Version = '10'|'11';
export type System = { demo: boolean; architecture?:string; gpuVendors?:string[]; boardVersion?:string; network?:{name:string;vendor?:string;hardwareId?:string}[]; audio?:{name:string}[]; bluetooth?:{name:string;hardwareId?:string}[]; version?: Version; os?:string; build?:string; cpu?:string; cores?:number; threads?:number; gpu?:string[];gpuDrivers?:{name:string;version:string}[]; board?:string; vendor?:string; manufacturer?:string; model?:string; ram?:number; memory?:{manufacturer?:string;partNumber?:string}[]; ramSpeed?:number; slots?:number; disks?:{name:string;manufacturer?:string;type:string;size:number}[]; uptime?:number };
type Progress = {id:string;percent:number|null;bytes:number};
const sample:System={demo:true,architecture:'x64',version:'11',os:'Windows 11 Pro',build:'26100',cpu:'AMD Ryzen 5 5600X',cores:6,threads:12,gpu:['NVIDIA GeForce RTX 3060'],board:'B550 AORUS ELITE V2',vendor:'Gigabyte Technology',ram:32,ramSpeed:3200,slots:2,disks:[{name:'Samsung SSD 970 EVO Plus',type:'SSD',size:1000}],uptime:3};
const navigation=[
 {id:'system',title:'Система',icon:LayoutGrid},
 {id:'tweaks',title:'Твики',icon:Settings2},
 {id:'drivers',title:'Драйверы',icon:Download},
 {id:'gaming',title:'Оптимизация игр',icon:Gamepad2},
 {id:'apps',title:'Полезные приложения',icon:Box}
];
const headings:Record<string,[string,string?]>={
 system:['Обзор системы'],
 tweaks:['Твики системы'],
 drivers:['Драйверы'],
 gaming:['Оптимизация игр'],
 apps:['Полезные приложения','Установщики и официальные страницы разработчиков.']
};
const tweaks=[
 {id:'temp',name:'Временные файлы',desc:'Удалите временные файлы старше 7 дней. Занятые файлы будут пропущены.',icon:Trash2,tag:'Очистка',button:'Очистить',risk:'Удалённые файлы нельзя восстановить.'},
 {id:'startup',name:'Автозагрузка',desc:'Выберите, какие приложения должны запускаться вместе с Windows.',icon:Zap,tag:'Быстрый запуск',button:'Настроить'},
 {id:'optimize',name:'Оптимизация дисков',desc:'Штатный инструмент Windows: TRIM для SSD и дефрагментация для HDD.',icon:HardDrive,tag:'Обслуживание',button:'Открыть'},
 {id:'transparency',name:'Эффекты прозрачности',desc:'Отключите прозрачность окон, чтобы немного снизить нагрузку на графику.',icon:Layers3,tag:'Интерфейс',button:'Отключить',undo:true},
 {id:'apps',name:'Удаление приложений',desc:'Просмотрите установленные программы и удалите те, которыми не пользуетесь.',icon:Box,tag:'Приложения',button:'Выбрать'},
 {id:'game',name:'Игровой режим',desc:'Настройте встроенный игровой режим Windows под свои задачи.',icon:Gamepad2,tag:'Игры',button:'Настроить'},
 {id:'storage',name:'Контроль памяти',desc:'Настройте автоматическую очистку диска средствами Windows.',icon:HardDrive,tag:'Очистка',button:'Настроить'},
 {id:'services',name:'Службы Windows',desc:'Откройте список служб. Перед отключением изучите назначение и зависимости.',icon:Settings2,tag:'Для опытных',button:'Открыть',risk:'Отключение служб может нарушить работу системы.'},
];
const appMarks=import.meta.glob<string>('../assets/apps/*.svg',{eager:true,query:'?url',import:'default'});
function AppMark({id}:{id:string}){
 const mark=appMarks[`../assets/apps/${id}.svg`];
 return <span className="app-logo" aria-hidden="true">
   {mark?<i style={{maskImage:`url("${mark}")`}}/>:id==='nanazip'?<FileArchive/>:<MemoryStick/>}
 </span>
}
const applications=[
 {id:'discord',name:'Discord',category:'Общение',desc:'Голосовые каналы, видеосвязь и чаты.',direct:true},
 {id:'nanazip',name:'NanaZip',category:'Инструменты',desc:'Создание и распаковка архивов в Проводнике.',direct:false},
 {id:'qbittorrent',name:'qBittorrent',category:'Загрузки',desc:'Открытый торрент-клиент без рекламы.',direct:false},
 {id:'steam',name:'Steam',category:'Игры',desc:'Установка и обновление игр из библиотеки Steam.',direct:true},
 {id:'memreduct',name:'Mem Reduct',category:'Инструменты',desc:'Мониторинг использования оперативной памяти.',direct:false},
 {id:'vscode',name:'Visual Studio Code',category:'Разработка',desc:'Редактор кода с расширениями и терминалом.',direct:true},
 {id:'firefox',name:'Firefox',category:'Интернет',desc:'Браузер с акцентом на приватность.',direct:true},
 {id:'vlc',name:'VLC media player',category:'Мультимедиа',desc:'Открытый плеер для видео и музыки.',direct:false},
];

function App(){
 useEffect(listenToActions,[]);
 const [theme,setTheme]=useTheme();
 const effects=useVisualEffects();
 const [introActive,setIntroPending]=useState(true);
 const finishIntro=useCallback(()=>setIntroPending(false),[]);
 const fps=useFps(introActive);
 const [settingsOpen,setSettingsOpen]=useState(false);
 const closeSettings=useCallback(()=>setSettingsOpen(false),[]);
 const tweaksButton=useRef<HTMLButtonElement>(null);
 const [hardwareSelection,setHardwareSelection]=useState<{component:string;request:number}|null>(null);
 function selectHardware(component:string){setHardwareSelection(previous=>({component,request:(previous?.request||0)+1}))}
 const [securityRefresh,setSecurityRefresh]=useState(0);
 const [activityRoute,setActivityRoute]=useState<(ActivityTarget&{request:number})|null>(null);
 const routeSequence=useRef(0);
 function visitActivity(target:ActivityTarget){setQuery('');setPage(target.page);setActivityRoute({...target,request:++routeSequence.current})}

 const [installed,setInstalled]=useState<Record<string,{name:string;version:string;source:string}>>({}),[installedError,setInstalledError]=useState('');
 const [activityRevision,setActivityRevision]=useState(0);
 const [restartRequest,setRestartRequest]=useState<RestartRequest|null>(null);
 const optimizationRequest=useRef<Promise<void>|null>(null);
 const [checkingOptimization,setCheckingOptimization]=useState(false);
 const [optState,setOptState]=useState<OptimizationStatus|null>(null),[optError,setOptError]=useState('');
 const [version,setVersion]=useState<Version|null>(()=>{try{const saved=localStorage.getItem('lagophone-windows-version');return saved==='10'||saved==='11'?saved:null}catch{return null}}),[page,setPage]=useState('system'),[system,setSystem]=useState<System>(sample),[loading,setLoading]=useState(true),[query,setQuery]=useState(''),[category,setCategory]=useState('Все приложения'),[toast,setToast]=useState(''),[busy,setBusy]=useState(''),[progress,setProgress]=useState<Progress|null>(null),[help,setHelp]=useState(false),[confirm,setConfirm]=useState<string|null>(null);
 useEffect(()=>{
  if(!activityRoute)return;
  if(page!==activityRoute.page){setActivityRoute(null);return}
  // The library owns focus for an individual game after its asynchronous inspection.
  if(page==='gaming'&&activityRoute.game)return;
  const frame=requestAnimationFrame(()=>{
  let target:HTMLElement|null=null;
  if(activityRoute.section==='tools'){const tools=document.querySelector<HTMLDetailsElement>('.manual-tools');if(tools)tools.open=true;target=tools}
  else if(activityRoute.section==='power')target=document.querySelector('.power-first');
  else target=document.querySelector('.page-title h1');
  if(target){target.setAttribute('tabindex','-1');target.scrollIntoView({block:activityRoute.section?'center':'start',behavior:'auto'});target.focus({preventScroll:true})}
 });return()=>cancelAnimationFrame(frame)},[activityRoute,page]);
 const screenTimers=useRef<ReturnType<typeof setTimeout>[]>([]),screenTransition=useRef(false),screenStage=useRef<WindowsChoice['stage']|null>(null);
 const [leavingScreen,setLeavingScreen]=useState(false),[osSelection,setOsSelection]=useState<WindowsChoice|null>(null),[osEntrance,setOsEntrance]=useState<number|null>(null);
 useEffect(()=>()=>{screenTimers.current.forEach(clearTimeout)},[]);
 function clearScreenTransition(){screenTimers.current.forEach(clearTimeout);screenTimers.current=[];screenTransition.current=false;screenStage.current=null}
 function persistVersion(next:Version){try{localStorage.setItem('lagophone-windows-version',next)}catch{}}
 function showVersion(next:Version|null){
  clearScreenTransition();setLeavingScreen(false);setOsSelection(null);setOsEntrance(null);setVersion(next);if(next)persistVersion(next);
 }
 function chooseVersion(next:Version|null,source?:HTMLElement){
  if(screenTransition.current||next===version)return;
  // The wind swells over the one-second flight and peaks with the green wave.
  if(next)playCue('wind');
  if(!effects.enabled){if(next){setPage('system');setQuery('')}showVersion(next);return}
  screenTransition.current=true;
  if(!next){setLeavingScreen(true);screenTimers.current.push(setTimeout(()=>showVersion(null),effects.reduced?80:140));return}
  const logo=source?.querySelector<HTMLElement>('.windows-logo')||(version?document.querySelector<HTMLElement>('.os-selector .windows-logo'):null),rect=logo?.getBoundingClientRect();
  const origin={x:rect?rect.left+rect.width/2:innerWidth/2,y:rect?rect.top+rect.height/2:innerHeight/2,width:logo?.offsetWidth||48,height:logo?.offsetHeight||45,color:logo?getComputedStyle(logo).color:'currentColor'};
  screenStage.current='travel';setOsSelection({version:next,stage:'travel',origin});
 }
 function advanceChoice(expected:WindowsChoice['stage'],next:WindowsChoice['stage']){
  if(!screenTransition.current||screenStage.current!==expected)return false;
  screenStage.current=next;setOsSelection(choice=>choice?{...choice,stage:next}:null);return true;
 }
 function titleShown(){
  if(!osSelection||!advanceChoice('title','hold'))return;
  const next=osSelection.version,time=windowsChoiceTiming();
  screenTimers.current.push(setTimeout(()=>{
   if(!advanceChoice('hold','reveal'))return;
   setPage('system');setQuery('');setOsEntrance(time.reveal);setVersion(next);persistVersion(next);window.scrollTo(0,0);
  },time.hold));
 }
 function choiceDismissed(){if(screenStage.current!=='dismiss')return;setOsSelection(null);clearScreenTransition()}
 // Recover if Windows, a hidden tab or a renderer interruption suppresses
 // animationend. Identity checks in advanceChoice ignore late duplicate events.
 useEffect(()=>{
  const stage=osSelection?.stage;
  if(!stage||stage==='hold')return;
  const timeout=setTimeout(()=>{
   if(stage==='travel')advanceChoice('travel','title');
   if(stage==='title')titleShown();
   if(stage==='reveal')advanceChoice('reveal','dismiss');
   if(stage==='dismiss')choiceDismissed();
  },windowsChoiceTiming()[stage]+180);
  return ()=>clearTimeout(timeout);
 },[osSelection?.stage]);
 useEffect(()=>{const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'){setHelp(false);setConfirm(null)}};document.addEventListener('keydown',onKey);return()=>document.removeEventListener('keydown',onKey)},[]);
 const native=!!window.lagophone&&!system.demo;
 // The game library and driver UI remain mounted while switching sections.
 // Replaying the short reveal here avoids reloading their native data just to animate.
 React.useLayoutEffect(()=>{
   if(!version||!effects.enabled||introActive)return;
   const node=document.querySelector<HTMLElement>('main.section-stage');
   if(!node?.animate)return;
   const reveal=node.animate([{opacity:.55,transform:effects.reduced?'none':'translateY(5px)'},{opacity:1,transform:'none'}],
     {duration:effects.reduced?140:210,easing:'ease-out'});
   return ()=>reveal.cancel();
 },[page,version,effects.enabled,effects.reduced,introActive]);
 const refreshOptimization=()=>{
   if(!native)return Promise.resolve();
   if(optimizationRequest.current)return optimizationRequest.current;
   setCheckingOptimization(true);
   const request:Promise<void>=withTimeout(Promise.resolve().then(()=>window.lagophone!.optimizationStatus()),40000,'Проверка состояния не ответила за 40 секунд. Повторите проверку; новые настройки этой проверкой не применялись.')
     .then(state=>{setOptState(state);setOptError('')})
     .catch(e=>{setOptError((e as Error).message)})
     .finally(()=>{setCheckingOptimization(false);if(optimizationRequest.current===request)optimizationRequest.current=null;});
   optimizationRequest.current=request;return request;
 };
 useEffect(()=>{if(!['tweaks','system'].includes(page))return;void refreshOptimization();const check=()=>{if(!document.hidden)void refreshOptimization()};window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);return()=>{window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check)}},[native,page]);
 useEffect(()=>{if(optState?.running&&!optError){const timer=setTimeout(()=>void refreshOptimization(),2000);return()=>clearTimeout(timer)}},[optState,optError]);
 useEffect(()=>{
  if(!native||!['apps','drivers'].includes(page))return;
  let disposed=false;
  const check=async()=>{if(document.hidden)return;try{const result=await window.lagophone!.installedApps();if(!disposed){if(result.ok)setInstalled(result.apps);setInstalledError(result.ok?'':result.error||'Проверка программ недоступна.')}}catch{if(!disposed)setInstalledError('Не удалось проверить установленные программы.')}};
  void check();const timer=setInterval(()=>void check(),15000);window.addEventListener('focus',check);
  return()=>{disposed=true;clearInterval(timer);window.removeEventListener('focus',check)};
 },[native,page]);
 const refresh=async()=>{setLoading(true);try {const s=await window.lagophone?.system();setSystem(s&&!s.demo?s:sample);}catch{setToast('Не удалось прочитать оборудование. Показаны демонстрационные данные.');setSystem(sample);}finally{setLoading(false);setSecurityRefresh(value=>value+1)}};
 useEffect(()=>{void refresh();return window.lagophone?.onProgress(p=>setProgress(p));},[]);
 useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),8000);return()=>clearTimeout(t)}},[toast]);
 async function act(id:string){
   if(!native){setConfirm(null);setToast('Демонстрационный режим. Для выполнения действий запустите настольное приложение в Windows.');return;}
   if(!version)return;
   setBusy(id);try{setToast(await window.lagophone!.action(id,version));playCue('confirm');}catch(e){playCue('error');setToast((e as Error).message)}finally{setBusy('');setConfirm(null);setActivityRevision(value=>value+1)}
 }
 async function open(id:string){if(!window.lagophone){setToast('Официальные ссылки и загрузки доступны в настольной версии.');return;}try{await window.lagophone.open(id)}catch(e){playCue('error');setToast((e as Error).message)}}
 async function download(id:string){if(!native){setToast('Загрузка установщиков доступна в настольном приложении Windows.');return;}setBusy(id);setProgress(null);try{const note=await window.lagophone!.download(id);setToast(note);if(!note.includes('отменено'))playCue('confirm')}catch(e){playCue('error');setToast((e as Error).message)}finally{setBusy('');setProgress(null);setActivityRevision(value=>value+1)}}
 const gpu=system.gpu?.join(', ')||'Не определена',disk=system.disks?.[0],componentBrands=hardwareBrands(system);
 const brandsFor=(category:string)=>componentBrands.filter(brand=>brand.category===category);
 const mismatch=native&&version!==system.version;
 const visibleApps=applications.filter(a=>(category==='Все приложения'||a.category===category)&&(a.name+' '+a.desc).toLowerCase().includes(query.toLowerCase()));
 const selectionOverlay=osSelection&&<WindowsSelection choice={osSelection} onArrived={()=>advanceChoice('travel','title')} onTitleShown={titleShown} onDismissed={choiceDismissed}/>;
 const settingsButton=<button className="general-settings-button" aria-label="Общие настройки" title="Общие настройки" onClick={()=>setSettingsOpen(true)}><Settings size={18}/></button>;
 const intro=introActive&&<BrandIntro onFinish={finishIntro}/>;
 const settings=<><GeneralSettings open={settingsOpen} onClose={closeSettings} theme={theme} onTheme={setTheme} effects={effects.enabled} onEffects={effects.setEnabled} fps={fps.state} busy={fps.busy} error={fps.error} onFps={value=>void fps.enable(value)}/>{fps.notice&&!introActive&&<FpsNotice onSettings={()=>setSettingsOpen(true)} onClose={fps.dismissNotice}/>}</>;
 const restartFlow=<RestartFlow native={native&&!introActive} revision={activityRevision} request={restartRequest} onVersion={showVersion}/>;
 if(!version)return <><WindowBar/>{intro}{selectionOverlay}{restartFlow}{settings}<div ref={node=>{if(node)node.inert=introActive||leavingScreen||!!osSelection}} className="welcome screen-stage" data-screen-phase={osSelection?'selecting':leavingScreen?'leaving':'idle'} data-transitions={effects.enabled} data-reduced-motion={effects.reduced} aria-busy={leavingScreen||!!osSelection}>
   <Welcome settings={settingsButton} detected={native?system.version:undefined} demo={system.demo}
     disabled={leavingScreen||!!osSelection} selecting={osSelection?.version} onChoose={chooseVersion}/>
  </div></>;
 return <><WindowBar/>{intro}{selectionOverlay}{restartFlow}{settings}<div ref={node=>{if(node)node.inert=introActive||leavingScreen||!!osSelection}} className="app-shell screen-stage" data-os-reveal={osEntrance!==null} data-selection-active={!!osSelection} onAnimationEnd={e=>{if(e.target===e.currentTarget&&e.animationName==='os-workspace-reveal')advanceChoice('reveal','dismiss')}} style={{'--os-reveal-duration':`${osEntrance??240}ms`} as React.CSSProperties} data-screen-phase={osSelection&&['travel','title','hold'].includes(osSelection.stage)?'selecting':leavingScreen?'leaving':'idle'} data-transitions={effects.enabled} data-reduced-motion={effects.reduced} aria-busy={leavingScreen||!!osSelection}>
 <aside>
  <a className="brand" aria-label="GTM PC" href="#" onClick={e=>{e.preventDefault();setPage('system');window.scrollTo(0,0)}}>
   <BrandMark/><span>GTM PC<small>Get The Most of PC</small></span>
  </a>
  <nav aria-label="Разделы GTM PC">
   {navigation.map(n=><React.Fragment key={n.id}>
    {n.id==='system'&&<div className="side-label">Обзор</div>}
    {n.id==='tweaks'&&<div className="side-label">Настройка</div>}
    {n.id==='gaming'&&<div className="side-label">Игры и приложения</div>}
    <button ref={n.id==='tweaks'?tweaksButton:undefined} title={n.title}
     onClick={()=>{setPage(n.id);setQuery('');window.scrollTo(0,0)}}
     className={(page===n.id?'active':'')+(n.id==='tweaks'?' tweaks-featured':'')}
     aria-current={page===n.id?'page':undefined}><n.icon size={18}/>{n.title}</button>
   </React.Fragment>)}
  </nav>
  <div className="sidebar-bottom">
   <div className="safe-card">
    <div><ShieldCheck size={17}/><b>Контроль изменений</b></div>
    <p>Профиль применяется после вашего подтверждения.</p>
    <button onClick={()=>setHelp(true)}>Как это работает <CircleHelp size={14}/></button>
   </div>
   <div className="side-version"><small>Версия {appVersion}</small></div>
  </div>
 </aside>
 <TweakGuide target={tweaksButton} running={effects.running} blocked={introActive||settingsOpen||!!osSelection||leavingScreen||!!busy||!!optState?.running} visited={page==='tweaks'}/>
 <div className="workspace"><header><div className="breadcrumb">GTM PC <ChevronRight size={14}/><span>{navigation.find(n=>n.id===page)?.title}</span></div><div className="header-actions">{settingsButton}<button className="os-selector" onClick={()=>chooseVersion(null)} disabled={leavingScreen||!!osSelection}><WindowsLogo eleven={version==='11'}/> Windows {version}<ChevronDown className="os-chevron" size={13}/></button><i/><ActivityMenu revision={activityRevision} native={native} onNavigate={visitActivity}/></div></header>
 <main className="section-stage" data-page={page} data-transitions={effects.enabled} data-reduced-motion={effects.reduced}>
 <div className="page-title">
   <div><h1>{headings[page][0]}</h1>{headings[page][1]&&<p>{headings[page][1]}</p>}</div>
   {page==='tweaks'&&<button className="button secondary" onClick={()=>{const target=document.querySelector<HTMLElement>('.power-first');target?.scrollIntoView({block:'center'});target?.querySelector('select')?.focus({preventScroll:true})}}><Zap size={15}/>План питания</button>}
   {(page==='system'||page==='drivers')&&<button className="button secondary" onClick={()=>{void refresh();if(page==='system')void refreshOptimization()}} disabled={loading} aria-label="Обновить данные">
    <RefreshCw size={15} className={loading?'spin':''}/>{loading?'Обновление…':'Обновить данные'}</button>}
 </div>
 {system.demo&&<div className="demo-bar"><Info size={15}/><span>Демонстрационный режим. Характеристики приведены для примера.</span></div>}
 {mismatch&&<div className="warning"><Info size={17}/> Обнаружена Windows {system.version}. Для изменений выберите установленную систему.<button data-quiet onClick={()=>chooseVersion(system.version!)}>Выбрать Windows {system.version}</button></div>}
 {page==='system'&&<>
 <section className={'system-start'+(optState?.needsRecovery?' needs-recovery':'')} aria-label="Быстрая настройка">
   <div className="setup-actions">
    <div className="eyebrow">Windows {version} · {system.build?'Сборка '+system.build:'Настройка ПК'}</div>
    <h2>{optState?.needsRecovery?'Завершите восстановление':'Настройка Windows'}</h2>
    <p>{optState?.needsRecovery?'Предыдущее применение твиков было прервано. Восстановите сохранённые значения.':'Выберите системные твики или подберите драйверы для своего оборудования.'}</p>
    <div className="setup-links">
     <button className="button primary" onClick={()=>{setPage('tweaks');window.scrollTo(0,0)}}><Settings2 size={16}/>{optState?.needsRecovery?'Перейти к восстановлению':'Настроить твики'}</button>
     <button className="button secondary" onClick={()=>{setPage('drivers');window.scrollTo(0,0)}}><Download size={16}/>Подобрать драйверы</button>
    </div>
   </div>
   <BrandArtwork/>
 </section>
  <div className="section-heading"><h2><Cpu size={18}/> Комплектующие</h2><span className="muted">Выберите компонент для просмотра</span></div>
  <div className="hardware-grid">
   <Hardware component="cpu" onSelect={selectHardware} selected={hardwareSelection?.component==='cpu'} icon={Cpu} label="ПРОЦЕССОР" name={system.cpu||'Не определён'} detail={`${system.cores||'—'} ядер / ${system.threads||'—'} потоков`} brands={brandsFor('Процессор')}/>
   <Hardware component="gpu" onSelect={selectHardware} selected={hardwareSelection?.component==='gpu'} icon={Monitor} label="ВИДЕОКАРТА" name={gpu} detail="Графический адаптер" brands={brandsFor('Видеокарта')}/>
   <Hardware component="ram" onSelect={selectHardware} selected={hardwareSelection?.component==='ram'} icon={MemoryStick} label="ОПЕРАТИВНАЯ ПАМЯТЬ" name={`${system.ram||'—'} ГБ RAM`} detail={`${system.ramSpeed||'—'} МГц · установлено модулей: ${system.slots||'—'}`} brands={brandsFor('Память')}/>
   <Hardware component="board" onSelect={selectHardware} selected={hardwareSelection?.component==='board'} icon={Layers3} label="МАТЕРИНСКАЯ ПЛАТА" name={system.board||'Не определена'} detail={system.vendor||'Производитель не определён'} brands={brandsFor('Материнская плата')}/>
   <Hardware component="storage" onSelect={selectHardware} selected={hardwareSelection?.component==='storage'} icon={HardDrive} label="НАКОПИТЕЛИ" name={disk?.name||'Не определены'} detail={system.disks?.map(d=>`${d.size} ГБ · ${d.type}`).join(' / ')||'Нет данных'} brands={brandsFor('Накопитель')}/>
   <Hardware component="os" onSelect={selectHardware} selected={hardwareSelection?.component==='os'} icon={Monitor} label="ОПЕРАЦИОННАЯ СИСТЕМА" name={system.os||'Windows'} detail={`Сборка ${system.build||'—'} · ${system.architecture==='unknown'?'Архитектура не определена':system.architecture||'x64'}`} platform={system.version}/>
  </div>
  <HardwareDetails system={system} selection={hardwareSelection}/>
  {fps.state?.enabled&&<FpsStatistics state={fps.state} busy={fps.busy} error={fps.error} onAddGame={()=>void fps.addGame()} onSettings={()=>setSettingsOpen(true)}/>}
  <SystemSecurity refreshKey={securityRefresh}/>
  <Computer animated={effects.running&&!introActive} onResume={()=>effects.setEnabled(true)} system={system} onTweaks={()=>{setPage('tweaks');window.scrollTo(0,0)}}/>
  <div className="bottom-cards"><div className="quick-card"><span className="quick-icon"><Settings2 size={21}/></span><div><h3>Инструменты Windows</h3><p>Очистка, автозагрузка и настройки Windows.</p></div><button className="round-button" aria-label="Открыть твики" onClick={()=>{setPage('tweaks');window.scrollTo(0,0)}}><ArrowUpRight size={20}/></button></div><div className="uptime-card"><Clock3 size={21}/><div><span>ВРЕМЯ РАБОТЫ</span><b>{system.uptime??'—'} ч <small>с последнего запуска</small></b></div><Activity size={38} className="uptime-graph"/></div></div>
 </>}
 {<div hidden={page!=='tweaks'}><OptimizationPanel active={page==='tweaks'} native={native} version={version} actualVersion={system.version} build={system.build} mismatch={mismatch} status={optState} error={optError} checking={checkingOptimization} onRefresh={refreshOptimization} onOperationFinished={(response,mode)=>{operationCue(response);setRestartRequest(mode==='apply'?response.restart||null:null);setOptState(previous=>previous?{...previous,running:false,operation:null}:previous);setActivityRevision(value=>value+1)}}/><details hidden={page!=='tweaks'} className="manual-tools"><summary>Дополнительные инструменты Windows и очистка</summary><p>Эти действия выполняются отдельно от обратимого профиля. Очистка файлов необратима.</p><div className="tool-grid">{tweaks.filter(t=>['temp','apps','optimize','startup'].includes(t.id)).map(t=><article className="tool-card" data-action-id={t.id} key={t.id}><div className="tool-top"><span className="tile-icon"><t.icon size={22}/></span><span className="tag">{t.tag}</span></div><h3>{t.name}</h3><p>{t.desc}</p><button disabled={!!busy||mismatch} className="button secondary" onClick={()=>setConfirm(t.id)}>{busy===t.id?'Выполнение…':t.button}<ArrowUpRight size={14}/></button></article>)}</div></details></div>}
 {page==='apps'&&<>{installedError&&<p role="status" className="installed-error">{installedError}</p>}<div className="catalog-toolbar"><div className="search"><Search size={18}/><input aria-label="Поиск приложений" placeholder="Найти приложение…" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button aria-label="Очистить поиск" onClick={()=>setQuery('')}><X size={15}/></button>}</div><span className="muted">Только официальные источники <ShieldCheck size={15}/></span></div><div className="tabs">{['Все приложения','Инструменты','Игры','Общение','Интернет'].map(c=><button key={c} className={c===category?'selected':''} onClick={()=>setCategory(c)}>{c}</button>)}</div><div className="apps-grid">{visibleApps.map(a=><article className="application-card" key={a.id}><div className="app-card-head"><AppMark id={a.id}/><span className="tag">{a.category}</span></div><h3>{a.name}</h3>{installed[a.id]&&<span className="installed-badge"><CheckCircle2 size={13}/>Установлено{installed[a.id].version?` · ${installed[a.id].version}`:''}</span>}<p>{a.desc}</p><div className="app-meta"><CheckCircle2 size={12}/> Windows 10 / 11 <span>Бесплатно</span></div><button className={'button '+(a.direct?'primary-subtle':'secondary')} disabled={!!busy} onClick={()=>a.direct&&!installed[a.id]?void download(a.id):void open(a.id)}>{busy===a.id?(progress?.id===a.id?`Загрузка ${progress.percent===null?Math.round(progress.bytes/1024/1024)+' МБ':progress.percent+'%'}`:'Подготовка…'):installed[a.id]?'Официальный сайт':a.direct?'Скачать установщик':'Официальная страница'}{a.direct?<ArrowDownToLine size={15}/>:<ExternalLink size={14}/>}</button></article>)}</div>{!visibleApps.length&&<div className="empty"><Search size={30}/><h3>Ничего не найдено</h3><p>Попробуйте другое название или категорию.</p><button className="button secondary" onClick={()=>{setQuery('');setCategory('Все приложения')}}>Сбросить фильтры</button></div>}<div className="footnote"><Info size={15}/> Установщики сохраняются на ваш ПК. Установка запускается вами отдельно. Для приложений без стабильной прямой ссылки открывается сайт разработчика.</div></>}
 <div key="game-workspace" hidden={page!=='gaming'}><React.Suspense fallback={<p>Загрузка библиотеки игр…</p>}><GameLibrary activityRequest={activityRoute?.page==='gaming'?{game:activityRoute.game,request:activityRoute.request}:undefined} native={native} active={page==='gaming'} version={version} mismatch={mismatch} onCompleted={()=>setActivityRevision(value=>value+1)}/></React.Suspense></div>
 <div key="driver-workspace" hidden={page!=='drivers'}><Drivers active={page==='drivers'} system={system} version={version} installed={installed} onCompleted={ok=>{setActivityRevision(value=>value+1);if(ok)void refresh()}}/></div>
 <div className="workspace-end" aria-hidden="true"/>

 </main></div>
 {toast&&<div className="toast" role="status"><Info size={21}/><span>{toast}</span><button aria-label="Закрыть сообщение" onClick={()=>setToast('')}><X size={17}/></button></div>}
 {help&&<div className="modal-backdrop" onClick={()=>setHelp(false)}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={e=>e.stopPropagation()}><button className="modal-close" aria-label="Закрыть" onClick={()=>setHelp(false)}><X/></button><ShieldCheck size={32} className="green-text"/><h2 id="help-title">Как работает GTM PC</h2><p>GTM PC подбирает драйверы по оборудованию, применяет системные твики и сохраняет профили игр для следующих запусков.</p><p>Профиль применяется после просмотра списка изменений и подтверждения Windows. Исходные параметры сохраняются для отката, а выполненные действия проверяются. Очистка временных файлов вне профиля необратима.</p><p>Приложение не обещает прирост FPS и не отключает защиту Windows. В браузере доступен только демонстрационный интерфейс.</p><button className="button primary" onClick={()=>setHelp(false)}>Понятно <Check size={16}/></button></div></div>}
 {confirm&&<div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="action-title"><Settings2 size={30} className="green-text"/><h2 id="action-title">{tweaks.find(t=>t.id===confirm)?.name}</h2><p>{tweaks.find(t=>t.id===confirm)?.desc}</p><p>{tweaks.find(t=>t.id===confirm)?.risk||'Откроется инструмент Windows или будет применена выбранная настройка.'} Рекомендуем предварительно создать точку восстановления.</p><div className="modal-actions"><button className="button secondary" onClick={()=>setConfirm(null)}>Отмена</button><button className="button primary" disabled={!!busy} onClick={()=>void act(confirm)}>Продолжить <ArrowRight size={15}/></button></div></div></div>}
 </div></>;
}
function Hardware({icon:Icon,label,name,detail,brands=[],platform,component,onSelect,selected}:{icon:typeof Cpu;label:string;name:string;detail:string;brands?:HardwareBrand[];platform?:Version;component:string;onSelect:(component:string)=>void;selected:boolean}){return <button type="button" className="hardware-card" data-component={component} aria-controls="hardware-details" aria-pressed={selected} onClick={()=>onSelect(component)}><div className="hardware-top"><span className="tile-icon"><Icon size={23}/></span><span className="hardware-label">{label}</span><ArrowUpRight className="hardware-link" size={16}/></div><h3>{name}</h3><div className="hardware-detail"><span>{detail}</span><div className="hardware-brand-marks">{brands.map(brand=><HardwareLogo key={brand.key} brand={brand} compact/>)}{platform&&<span className="hardware-windows-mark" role="img" aria-label={'Windows '+platform} title={'Windows '+platform}><WindowsLogo eleven={platform==='11'}/></span>}</div></div></button>}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/><AppDialogHost/></React.StrictMode>);
