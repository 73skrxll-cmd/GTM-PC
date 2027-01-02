import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowRight, ArrowUpRight, Box, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, Cpu, Download, Gamepad2, HardDrive, Info, Layers3, LayoutGrid, MemoryStick, Monitor, RefreshCw, Settings, Settings2, ShieldCheck, Trash2, X, Zap } from 'lucide-react';
import './style.css';
import '@fontsource-variable/inter';
import './visual-effects.css';
import {LocalHistory,ReadingNotice} from './SystemReadings';
import {Computer} from './Computer';
import {useVisualEffects} from './useVisualEffects';
import {Welcome} from './Welcome';
import {FirstRun,shouldOfferFirstRun} from './FirstRun';
import {ApplicationCatalog} from './ApplicationCatalog';
import {listenToActions,operationCue,playCue,prepareBurst} from './sounds';
import {BrandIntro} from './BrandIntro';
import {version as appVersion} from '../package.json';
import {WindowsLogo,WindowsSelection,windowsChoiceTiming,type WindowsChoice} from './WindowsSelection';
import {RestartFlow} from './RestartFlow';
import {HardwareLogo} from './HardwareLogo';
import {hardwareBrands,type HardwareBrand} from '../shared/hardware-brands.mjs';
import {ShiningMark, BrandArtwork} from './Brand';
import {WindowBar} from './WindowBar';
import {AppDialogHost} from './AppDialog';
import {SystemSecurity} from './SystemSecurity';
import {FpsStatistics,FpsNotice,useFps} from './FpsStatistics';
import {useAppUpdate,UpdateNotice,UpdateTrigger} from './AppUpdate';
import {GeneralSettings} from './GeneralSettings';
import {Upgrade} from './Upgrade';
import {usePressMotion} from './usePressMotion';
import {useSensors} from './Sensors';
import {HardwareDetails} from './HardwareDetails';
import {memoryReport,type MemoryModule} from '../shared/memory.mjs';
import {TweakGuide} from './TweakGuide';
import {Diagnostics,useOverview} from './Diagnostics';
import {ActivityMenu} from './Activity';
import type {ActivityTarget} from '../shared/activity-target.mjs';
import { withTimeout } from '../shared/optimization-view.mjs';
import { Drivers } from './Drivers';
import { OptimizationPanel, type OptimizationStatus } from './Optimization';
import { useTheme } from './Theme';
import './interface.css';
import './press.css';

const GameLibrary=React.lazy(()=>import('./GameLibrary').then(module=>({default:module.GameLibrary})));
type Version = '10'|'11';
export type System = { demo: boolean; deviceType?:'desktop'|'laptop'|'unknown'|'all-in-one'|'mini-pc';
 memorySlots?:number;memoryLimitGB?:number;volumes?:{drive:string;size:number;free:number;system?:boolean}[];deviceConflict?:boolean;unavailable?:string[];checkedAt?:number;readState?:'preview'|'loading'|'ready'|'partial'|'error';
 previous?:Record<string,{at:number;text:string}>; architecture?:string; gpuVendors?:string[]; boardVersion?:string;bios?:string; network?:{name:string;vendor?:string;hardwareId?:string}[]; audio?:{name:string}[]; bluetooth?:{name:string;hardwareId?:string}[]; version?: Version; os?:string; build?:string; cpu?:string; cores?:number; threads?:number; gpu?:string[];gpuDrivers?:{name:string;version:string}[]; board?:string; vendor?:string; manufacturer?:string; model?:string; ram?:number; memory?:MemoryModule[]; slots?:number; disks?:{name:string;manufacturer?:string;type:string;size:number}[]; uptime?:number };
type Progress = {id:string;percent:number|null;bytes:number};
const sample:System={demo:true,deviceType:'desktop',architecture:'x64',version:'11',os:'Windows 11 Pro',build:'26100',cpu:'AMD Ryzen 5 5600X',cores:6,threads:12,gpu:['NVIDIA GeForce RTX 3060'],board:'B550 AORUS ELITE V2',vendor:'Gigabyte Technology',ram:32,memory:[{capacityGiB:16,configuredSpeed:3200,speed:3200},{capacityGiB:16,configuredSpeed:3200,speed:3200}],slots:2,disks:[{name:'Samsung SSD 970 EVO Plus',type:'SSD',size:1000}],uptime:3};
const navigation=[
 {id:'system',title:'Система',icon:LayoutGrid},
 {id:'upgrade',title:'Апгрейд системы',icon:Layers3},
 {id:'tweaks',title:'Твики',icon:Settings2},
 {id:'drivers',title:'Драйверы',icon:Download},
 {id:'gaming',title:'Оптимизация игр',icon:Gamepad2},
 {id:'apps',title:'Полезные приложения',icon:Box}
];
const headings:Record<string,[string,string?]>={
 system:['Обзор системы'],
 upgrade:['Апгрейд системы'],
 tweaks:['Твики системы'],
 drivers:['Драйверы'],
 gaming:['Оптимизация игр'],
 apps:['Полезные приложения','Бесплатные программы для Windows 10 и 11 x64.']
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
function App(){
 useEffect(listenToActions,[]);
 const [theme,setTheme]=useTheme();
 const effects=useVisualEffects();
 usePressMotion(effects.enabled);
 const [introActive,setIntroPending]=useState(true);
 const finishIntro=useCallback(()=>setIntroPending(false),[]);
 const fps=useFps(introActive);
 const [settingsOpen,setSettingsOpen]=useState(false);
 const closeSettings=useCallback(()=>setSettingsOpen(false),[]);
 const tweaksButton=useRef<HTMLButtonElement>(null);
 const [hardwareSelection,setHardwareSelection]=useState<{component:string;request:number}|null>(null);
 function selectHardware(component:string){
  setHardwareSelection(previous=>({component,request:(previous?.request||0)+1}));
 }

 const [securityRefresh,setSecurityRefresh]=useState(0);
 const [activityRoute,setActivityRoute]=useState<(ActivityTarget&{request:number})|null>(null);
 const routeSequence=useRef(0);
 function visitActivity(target:ActivityTarget){setQuery('');setPage(target.page);setActivityRoute({...target,request:++routeSequence.current})}

 const [installed,setInstalled]=useState<Record<string,{name:string;version:string;source:string}>>({}),[installedError,setInstalledError]=useState('');
 const [activityRevision,setActivityRevision]=useState(0);
 const [tweakProgressOpen,setTweakProgressOpen]=useState(false);
 const optimizationRequest=useRef<Promise<void>|null>(null);
 const [checkingOptimization,setCheckingOptimization]=useState(false);
 const [optState,setOptState]=useState<OptimizationStatus|null>(null),[optError,setOptError]=useState('');
 const [firstRun,setFirstRun]=useState(shouldOfferFirstRun);
 const [wrongChoice,setWrongChoice]=useState(false);
 const [version,setVersion]=useState<Version|null>(()=>{if(firstRun)return null;try{const saved=localStorage.getItem('lagophone-windows-version');return saved==='10'||saved==='11'?saved:null}catch{return null}}),[page,setPage]=useState('system'),[system,setSystem]=useState<System>({demo:false,readState:window.lagophone?'loading':'preview'}),[loading,setLoading]=useState(true),[query,setQuery]=useState(''),[category,setCategory]=useState('Все приложения'),[toast,setToast]=useState(''),[busy,setBusy]=useState(''),[progress,setProgress]=useState<Progress|null>(null),[help,setHelp]=useState(false),[confirm,setConfirm]=useState<string|null>(null);
 const native=!!window.lagophone&&!system.demo&&system.readState!=='loading'&&system.readState!=='error'&&!!system.version;
 useEffect(()=>{if(page!=='system'||!version||firstRun)setHardwareSelection(null)},[page,version,firstRun]);
 const overview=useOverview(!firstRun&&!introActive&&!!version&&page==='system'&&native,securityRefresh);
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
 const sensors=useSensors(system,!firstRun&&!introActive&&!leavingScreen&&!osSelection&&version&&page==='system'&&native?(hardwareSelection?.component||'summary'):undefined);
 useEffect(()=>()=>{screenTimers.current.forEach(clearTimeout)},[]);
 function clearScreenTransition(){screenTimers.current.forEach(clearTimeout);screenTimers.current=[];screenTransition.current=false;screenStage.current=null}
 function persistVersion(next:Version){try{localStorage.setItem('lagophone-windows-version',next)}catch{}}
 function showVersion(next:Version|null){
  clearScreenTransition();setLeavingScreen(false);setOsSelection(null);setOsEntrance(null);setVersion(next);if(next)persistVersion(next);
 }
 function chooseVersion(next:Version|null,source?:HTMLElement){
  if(screenTransition.current||next===version)return;
  setWrongChoice(false);
  if(firstRun&&next&&native&&system.version&&next!==system.version&&!effects.enabled){
    setWrongChoice(true);return;
  }
  if(!effects.enabled){if(next){setPage('system');setQuery('')}showVersion(next);return}
  screenTransition.current=true;
  if(!next){setLeavingScreen(true);screenTimers.current.push(setTimeout(()=>showVersion(null),effects.reduced?80:140));return}
  const installed=native?system.version:undefined;
  prepareBurst(!!installed&&installed!==next);
  const logo=source?.querySelector<HTMLElement>('.windows-logo')||(version?document.querySelector<HTMLElement>('.os-selector .windows-logo'):null),rect=logo?.getBoundingClientRect();
  const origin={x:rect?rect.left+rect.width/2:innerWidth/2,y:rect?rect.top+rect.height/2:innerHeight/2,width:logo?.offsetWidth||48,height:logo?.offsetHeight||45,color:logo?getComputedStyle(logo).color:'currentColor'};
  screenStage.current='travel';setOsSelection({version:next,stage:'travel',origin,installed});
 }
 function advanceChoice(expected:WindowsChoice['stage'],next:WindowsChoice['stage']){
  if(!screenTransition.current||screenStage.current!==expected)return false;
  screenStage.current=next;setOsSelection(choice=>choice?{...choice,stage:next}:null);return true;
 }
 function titleShown(){
  if(!osSelection||!advanceChoice('title','hold'))return;
  const next=osSelection.version,time=windowsChoiceTiming(!!osSelection.installed&&osSelection.installed!==next);
  screenTimers.current.push(setTimeout(()=>{
   if(firstRun&&osSelection.installed&&osSelection.installed!==next){
    setWrongChoice(true);advanceChoice('hold','dismiss');return;
   }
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
   if(!native||firstRun)return Promise.resolve();
   if(optimizationRequest.current)return optimizationRequest.current;
   setCheckingOptimization(true);
   const request:Promise<void>=withTimeout(Promise.resolve().then(()=>window.lagophone!.optimizationStatus()),40000,'Проверка состояния не ответила за 40 секунд. Повторите проверку; новые настройки этой проверкой не применялись.')
     .then(state=>{setOptState(state);setOptError('')})
     .catch(e=>{setOptError((e as Error).message)})
     .finally(()=>{setCheckingOptimization(false);if(optimizationRequest.current===request)optimizationRequest.current=null;});
   optimizationRequest.current=request;return request;
 };
 useEffect(()=>{if(!['tweaks','system'].includes(page))return;void refreshOptimization();const check=()=>{if(!document.hidden)void refreshOptimization()};window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);return()=>{window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check)}},[native,page,firstRun]);
 useEffect(()=>{if(optState?.running&&!optError){const timer=setTimeout(()=>void refreshOptimization(),2000);return()=>clearTimeout(timer)}},[optState,optError]);
 useEffect(()=>{
  if(!native||!['apps','drivers'].includes(page))return;
  let disposed=false;
  const check=async()=>{if(document.hidden)return;try{const result=await window.lagophone!.installedApps();if(!disposed){if(result.ok)setInstalled(result.apps);setInstalledError(result.ok?'':result.error||'Проверка программ недоступна.')}}catch{if(!disposed)setInstalledError('Не удалось проверить установленные программы.')}};
  void check();const timer=setInterval(()=>void check(),15000);window.addEventListener('focus',check);
  return()=>{disposed=true;clearInterval(timer);window.removeEventListener('focus',check)};
 },[native,page]);
 const refresh=async()=>{
   setLoading(true);
   try {
     if(!window.lagophone)return;
     const data=await window.lagophone.system();
     if(!data||data.demo)throw Error();
     setSystem(data);
   }catch{
     setSystem({demo:false,readState:'error',deviceType:'unknown'});
   }finally{setLoading(false);setSecurityRefresh(value=>value+1)}
 };
 useEffect(()=>{void refresh();return window.lagophone?.onProgress(p=>setProgress(p));},[]);
 useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),8000);return()=>clearTimeout(t)}},[toast]);
 async function act(id:string){
   if(!native){setConfirm(null);setToast('Демонстрационный режим. Для выполнения действий запустите настольное приложение в Windows.');return;}
   if(!version)return;
   setBusy(id);try{setToast(await window.lagophone!.action(id,version));playCue('confirm');}catch(e){playCue('error');setToast((e as Error).message)}finally{setBusy('');setConfirm(null);setActivityRevision(value=>value+1)}
 }
 async function open(id:string){if(!window.lagophone){setToast('Официальные ссылки и загрузки доступны в настольной версии.');return;}try{await window.lagophone.open(id)}catch(e){playCue('error');setToast((e as Error).message)}}
 async function download(id:string){if(!native){setToast('Загрузка установщиков доступна в настольном приложении Windows.');return;}setBusy(id);setProgress(null);try{const note=await window.lagophone!.download(id);setToast(note);if(!note.includes('отменено'))playCue('confirm')}catch(e){playCue('error');setToast((e as Error).message.replace(/^Error invoking remote method 'download': (?:Error: )?/,''))}finally{setBusy('');setProgress(null);setActivityRevision(value=>value+1)}}
 const gpu=system.gpu?.join(', ')||'Не определена',disk=system.disks?.[0],componentBrands=hardwareBrands(system);
 const brandsFor=(category:string)=>componentBrands.filter(brand=>brand.category===category);
 const mismatch=!!window.lagophone&&(!native||version!==system.version);
 const selectionOverlay=osSelection&&<WindowsSelection choice={osSelection} onArrived={()=>advanceChoice('travel','title')} onTitleShown={titleShown} onDismissed={choiceDismissed}/>;
 const update=useAppUpdate(!!version&&!introActive&&!firstRun&&!leavingScreen&&!osSelection);
 const settingsButton=<button className="general-settings-button" aria-label="Общие настройки" title="Общие настройки" onClick={()=>setSettingsOpen(true)}><Settings size={18}/></button>;
 const intro=introActive&&<BrandIntro onFinish={finishIntro}/>;
 const settings=<><GeneralSettings update={update} open={settingsOpen} onClose={closeSettings} theme={theme} onTheme={setTheme} effects={effects.enabled} onEffects={effects.setEnabled} fps={fps.state} busy={fps.busy} error={fps.error} onFps={value=>void fps.enable(value)}/>{fps.notice&&!firstRun&&!introActive&&<FpsNotice onSettings={()=>setSettingsOpen(true)} onClose={fps.dismissNotice}/>}</>;
 const restartFlow=!firstRun&&!tweakProgressOpen&&<RestartFlow native={native&&!introActive} revision={activityRevision} onVersion={showVersion}/>;
 if(system.readState==='preview')return <>{intro}<main className="preview-choice">
   <h1>GTM PC</h1><p>Для чтения данных компьютера запустите GTM PC в Windows.</p>
   <button className="button primary" disabled={introActive} onClick={()=>setSystem(sample)}>Открыть демоверсию</button>
 </main></>;
 if(!version)return <><WindowBar/>{intro}{selectionOverlay}{restartFlow}{settings}<div ref={node=>{if(node)node.inert=introActive||leavingScreen||!!osSelection}} className="welcome screen-stage" data-screen-phase={osSelection?'selecting':leavingScreen?'leaving':'idle'} data-transitions={effects.enabled} data-reduced-motion={effects.reduced} aria-busy={leavingScreen||!!osSelection}>
   <Welcome wrongChoice={wrongChoice} settings={settingsButton} detected={native?system.version:undefined} demo={system.demo} readError={!!window.lagophone&&!loading&&!native} onRetry={()=>void refresh()}
     disabled={leavingScreen||!!osSelection||!!window.lagophone&&!native} selecting={osSelection?.version} onChoose={chooseVersion}/>
  </div></>;
 return <><WindowBar/>{intro}{selectionOverlay}{restartFlow}{settings}<div ref={node=>{if(node)node.inert=introActive||leavingScreen||!!osSelection}} className={'app-shell screen-stage'+(firstRun?' fr-shell':'')} data-os-reveal={osEntrance!==null} data-selection-active={!!osSelection} onAnimationEnd={e=>{if(e.target===e.currentTarget&&e.animationName==='os-workspace-reveal')advanceChoice('reveal','dismiss')}} style={{'--os-reveal-duration':`${osEntrance??240}ms`} as React.CSSProperties} data-screen-phase={osSelection&&['travel','title','hold'].includes(osSelection.stage)?'selecting':leavingScreen?'leaving':'idle'} data-transitions={effects.enabled} data-reduced-motion={effects.reduced} aria-busy={leavingScreen||!!osSelection}>
 {firstRun?<FirstRun version={version} visible={!introActive&&!osSelection&&!leavingScreen}
    onChoose={()=>chooseVersion(null)}
    onClose={changed=>{
      setFirstRun(false);window.scrollTo(0,0);
      if(changed){setActivityRevision(value=>value+1);setSecurityRefresh(value=>value+1)}
      requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('.fr-reopen')?.focus({preventScroll:true}));
    }}/>:<>
 <aside>
  <a className="brand" aria-label="GTM PC" href="#" onClick={e=>{e.preventDefault();setPage('system');window.scrollTo(0,0)}}>
   <ShiningMark/><span>GTM PC<small>Get The Most of PC</small></span>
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
 <div className="workspace"><header><div className="breadcrumb">GTM PC <ChevronRight size={14}/><span>{navigation.find(n=>n.id===page)?.title}</span></div><div className="header-actions"><UpdateTrigger update={update}/>{settingsButton}<button className="os-selector" onClick={()=>chooseVersion(null)} disabled={leavingScreen||!!osSelection}><WindowsLogo eleven={version==='11'}/> Windows {version}<ChevronDown className="os-chevron" size={13}/></button><i/><ActivityMenu revision={activityRevision} native={native} onNavigate={visitActivity}/></div></header>
 <UpdateNotice update={update}/>
 <main className="section-stage" data-page={page} data-transitions={effects.enabled} data-reduced-motion={effects.reduced}>
 <div className="page-title">
   <div><h1>{headings[page][0]}</h1>{headings[page][1]&&<p>{headings[page][1]}</p>}</div>
   {page==='tweaks'&&<button className="button secondary" onClick={()=>{const target=document.querySelector<HTMLElement>('.power-first');target?.scrollIntoView({block:'center'});target?.querySelector('select')?.focus({preventScroll:true})}}><Zap size={15}/>План питания</button>}
   {(page==='system'||page==='drivers'||page==='upgrade')&&<div className="fr-actions">
    {page==='system'&&window.lagophone?.firstRunReview&&<button className="fr-reopen" disabled={!!optState?.running||!!busy}
      onClick={()=>{window.scrollTo(0,0);setFirstRun(true);if(mismatch)showVersion(null)}}><Zap size={14}/>Первый запуск</button>}
    <button className="button secondary" onClick={()=>{void refresh();if(page==='system')void refreshOptimization()}} disabled={loading} aria-label="Обновить данные">
    <RefreshCw size={15} className={loading?'spin':''}/>{loading?'Обновление…':'Обновить данные'}</button></div>}
 </div>
 {!native&&window.lagophone&&system.readState!=='loading'&&<div className="demo-bar" role="status">Не удалось подтвердить версию Windows. Изменения недоступны.<button className="button secondary" onClick={()=>void refresh()} disabled={loading}>Проверить снова</button></div>}
 {system.demo&&<div className="demo-bar"><Info size={15}/><span>Демонстрационный режим. Характеристики приведены для примера.</span></div>}
 {(page==='system'||page==='drivers'||page==='upgrade')&&<ReadingNotice system={system}/>}
 {mismatch&&native&&<div className="warning"><Info size={17}/> Обнаружена Windows {system.version}. Для изменений выберите установленную систему.<button data-quiet onClick={()=>chooseVersion(system.version!)}>Выбрать Windows {system.version}</button></div>}
 {page==='upgrade'&&<Upgrade system={system} fps={fps.state} onStorage={()=>void act('storage')} onSettings={()=>setSettingsOpen(true)}/>}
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
  {native&&<LocalHistory revision={securityRefresh+activityRevision}/>}
  {native&&<Diagnostics system={system} opt={optState} overview={overview} selectRam={()=>selectHardware('ram')} navigate={visitActivity} disabled={mismatch}/>}
  <div className="section-heading"><h2><Cpu size={18}/> Комплектующие</h2><span className="muted">Выберите компонент для просмотра</span></div>
  <div className="hardware-grid">
   <Hardware component="cpu" onSelect={selectHardware} selected={hardwareSelection?.component==='cpu'} icon={Cpu} label="ПРОЦЕССОР" name={system.cpu||'Не определён'} detail={sensors.frame?.cpu.temp?String(sensors.frame.cpu.temp).replace('.',',')+' °C'+(system.cores?' · '+system.cores+' ядер':''):`${system.cores||'—'} ядер / ${system.threads||'—'} потоков`} brands={brandsFor('Процессор')}/>
   <Hardware component="gpu" onSelect={selectHardware} selected={hardwareSelection?.component==='gpu'} icon={Monitor} label="ВИДЕОКАРТА" name={gpu} detail="Графический адаптер" brands={brandsFor('Видеокарта')}/>
   <Hardware component="ram" onSelect={selectHardware} selected={hardwareSelection?.component==='ram'} icon={MemoryStick} label="ОПЕРАТИВНАЯ ПАМЯТЬ" name={`${system.ram||'—'} ГБ RAM`} detail={memoryReport(system).detail} brands={brandsFor('Память')}/>
   <Hardware component="board" onSelect={selectHardware} selected={hardwareSelection?.component==='board'} icon={Layers3} label="МАТЕРИНСКАЯ ПЛАТА" name={system.board||'Не определена'} detail={system.vendor||'Производитель не определён'} brands={brandsFor('Материнская плата')}/>
   <Hardware component="storage" onSelect={selectHardware} selected={hardwareSelection?.component==='storage'} icon={HardDrive} label="НАКОПИТЕЛИ" name={disk?.name||'Не определены'} detail={system.disks?.map(d=>[d.size?d.size+' ГБ':null,d.type].filter(Boolean).join(' · ')).join(' / ')||'Нет данных'} brands={brandsFor('Накопитель')}/>
   <Hardware component="os" onSelect={selectHardware} selected={hardwareSelection?.component==='os'} icon={Monitor} label="ОПЕРАЦИОННАЯ СИСТЕМА" name={system.os||'Windows'} detail={`Сборка ${system.build||'—'} · ${system.architecture==='unknown'?'Архитектура не определена':system.architecture||'—'}`} platform={system.version}/>
  </div>
  <HardwareDetails sensors={sensors} animate={effects.enabled} onClose={()=>setHardwareSelection(null)} overview={overview.error?null:overview.data} system={system} selection={hardwareSelection}/>
  {fps.state?.enabled&&<FpsStatistics state={fps.state} busy={fps.busy} error={fps.error} onAddGame={()=>void fps.addGame()} onSettings={()=>setSettingsOpen(true)}/>}
  <SystemSecurity refreshKey={securityRefresh}/>
  <Computer animated={effects.running&&!introActive} onResume={()=>effects.setEnabled(true)} system={system} onTweaks={()=>{setPage('tweaks');window.scrollTo(0,0)}}/>
  <div className="bottom-cards"><button className="quick-card quick-tweaks" onClick={()=>{setPage('tweaks');window.scrollTo(0,0)}}><span className="quick-icon"><Settings2 size={21}/></span>Перейти в раздел «Твики»<ArrowUpRight size={20}/></button><div className="uptime-card"><Clock3 size={21}/><div><span>ВРЕМЯ РАБОТЫ</span><b>{system.uptime??'—'} ч <small>с последнего запуска</small></b></div><Activity size={38} className="uptime-graph"/></div></div>
 </>}
 {<div hidden={page!=='tweaks'}><OptimizationPanel active={page==='tweaks'} native={native} version={version} actualVersion={system.version} build={system.build} mismatch={mismatch} status={optState} error={optError} checking={checkingOptimization} onRefresh={refreshOptimization} onProgressOpen={setTweakProgressOpen} onOperationFinished={response=>{operationCue(response);setOptState(previous=>previous?{...previous,running:false,operation:null}:previous);setActivityRevision(value=>value+1)}}/><details hidden={page!=='tweaks'} className="manual-tools"><summary>Дополнительные инструменты Windows и очистка</summary><p>Эти действия выполняются отдельно от обратимого профиля. Очистка файлов необратима.</p><div className="tool-grid">{tweaks.filter(t=>['temp','apps','optimize','startup'].includes(t.id)).map(t=><article className="tool-card" data-action-id={t.id} key={t.id}><div className="tool-top"><span className="tile-icon"><t.icon size={22}/></span><span className="tag">{t.tag}</span></div><h3>{t.name}</h3><p>{t.desc}</p><button disabled={!!busy||mismatch} className="button secondary" onClick={()=>setConfirm(t.id)}>{busy===t.id?'Выполнение…':t.button}<ArrowUpRight size={14}/></button></article>)}</div></details></div>}
 {page==='apps'&&<ApplicationCatalog installed={installed} error={installedError} query={query} setQuery={setQuery}
   category={category} setCategory={setCategory} busy={busy} progress={progress} open={open} download={download}/>}
 <div key="game-workspace" hidden={page!=='gaming'}><React.Suspense fallback={<p>Загрузка библиотеки игр…</p>}><GameLibrary system={system} activityRequest={activityRoute?.page==='gaming'?{game:activityRoute.game,request:activityRoute.request}:undefined} native={native} active={page==='gaming'} version={version} mismatch={mismatch} onCompleted={()=>setActivityRevision(value=>value+1)}/></React.Suspense></div>
 <div key="driver-workspace" hidden={page!=='drivers'}><Drivers active={page==='drivers'} system={system} version={version} installed={installed} onCompleted={ok=>{setActivityRevision(value=>value+1);if(ok)void refresh()}}/></div>
 <div className="workspace-end" aria-hidden="true"/>

 </main></div>
 {toast&&<div className="toast" role="status"><Info size={21}/><span>{toast}</span><button aria-label="Закрыть сообщение" onClick={()=>setToast('')}><X size={17}/></button></div>}
 {help&&<div className="modal-backdrop" onClick={()=>setHelp(false)}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={e=>e.stopPropagation()}><button className="modal-close" aria-label="Закрыть" onClick={()=>setHelp(false)}><X/></button><ShieldCheck size={32} className="green-text"/><h2 id="help-title">Как работает GTM PC</h2><p>GTM PC подбирает драйверы по оборудованию, применяет системные твики и сохраняет профили игр для следующих запусков.</p><p>Профиль применяется после просмотра списка изменений и подтверждения Windows. Исходные параметры сохраняются для отката, а выполненные действия проверяются. Очистка временных файлов вне профиля необратима.</p><p>Приложение не обещает прирост FPS и не отключает защиту Windows. В браузере доступен только демонстрационный интерфейс.</p><button className="button primary" onClick={()=>setHelp(false)}>Понятно <Check size={16}/></button></div></div>}
 {confirm&&<div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="action-title"><Settings2 size={30} className="green-text"/><h2 id="action-title">{tweaks.find(t=>t.id===confirm)?.name}</h2><p>{tweaks.find(t=>t.id===confirm)?.desc}</p><p>{tweaks.find(t=>t.id===confirm)?.risk||'Откроется инструмент Windows или будет применена выбранная настройка.'} Рекомендуем предварительно создать точку восстановления.</p><div className="modal-actions"><button className="button secondary" onClick={()=>setConfirm(null)}>Отмена</button><button className="button primary" disabled={!!busy} onClick={()=>void act(confirm)}>Продолжить <ArrowRight size={15}/></button></div></div></div>}
 </>}
 </div></>;
}
function Hardware({icon:Icon,label,name,detail,brands=[],platform,component,onSelect,selected}:{icon:typeof Cpu;label:string;name:string;detail:string;brands?:HardwareBrand[];platform?:Version;component:string;onSelect:(component:string)=>void;selected:boolean}){return <button type="button" className="hardware-card" data-component={component} aria-controls="hardware-details" aria-pressed={selected} onClick={()=>onSelect(component)}><div className="hardware-top"><span className="tile-icon"><Icon size={23}/></span><span className="hardware-label">{label}</span><ArrowUpRight className="hardware-link" size={16}/></div><h3>{name}</h3><div className="hardware-detail"><span>{detail}</span><div className="hardware-brand-marks">{brands.map(brand=><HardwareLogo key={brand.key} brand={brand} compact/>)}{platform&&<span className="hardware-windows-mark" role="img" aria-label={'Windows '+platform} title={'Windows '+platform}><WindowsLogo eleven={platform==='11'}/></span>}</div></div></button>}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/><AppDialogHost/></React.StrictMode>);
