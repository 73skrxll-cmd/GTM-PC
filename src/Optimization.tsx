import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Check,CheckCircle2,ChevronDown,ChevronRight,Clock3,Info,Layers3,LoaderCircle,RefreshCw,RotateCcw,Search,ShieldCheck,SlidersHorizontal,Star,TriangleAlert,X} from 'lucide-react';
import {forWindows} from '../shared/windows-compatibility.mjs';
import type {OptimizationAudit,ProfileAudit} from '../shared/optimization-rating.mjs';
import {optimizationView} from '../shared/optimization-view.mjs';
import {presetSteps,searchTweaks,systemInput} from '../shared/tweak-selection.mjs';
import catalog from '../shared/optimization.json';
import type {RestartRequest} from './bridge';
import {TweakProgress,type ProgressSession} from './TweakProgress';
import {WindowsExtras,SearchReview} from './WindowsExtras';
import {PowerPlan} from './PowerPlan';
import {playCue} from './sounds';
import './tweak-library.css';

type TweakRecord={id:string;items:{name:string;current:string;before:string;original:boolean;conflict:boolean}[];related:string[];conflict:boolean};
export type OptimizationResult={rechecked?:boolean;reportWarning?:boolean;effect?:'reboot'|'game'|'now';checkpoint?:string;driverRestored?:boolean;restart?:RestartRequest|null;ok:boolean;error?:string;cancelled?:boolean;restored?:boolean;noChanges?:boolean;report:{id:string;status:string;message:string}[]};
export type OptimizationStatus={tweakRecords?:TweakRecord[];savedGames?:{id:string;gamePath:string;available?:boolean;driverManaged?:boolean}[];removingGame?:string;pendingGame?:boolean;appliedTargets?:{id:string;gamePath?:string;power?:string;enabled:boolean}[];windows?:{version:'10'|'11';build:number};audit?:OptimizationAudit;profileAudit?:ProfileAudit;ok:boolean;error?:string;active:boolean;needsRecovery?:boolean;profile?:string;remaining:number;availability?:Record<string,{available:boolean;reason?:string}>;created?:string;power?:string;checks:{id:string;enabled:boolean}[];last?:OptimizationResult & {date:string;mode:string};running?:boolean;operation?:{mode:string;phase:string;startedAt:number}|null};
export type OptimizationInput={scope?:'game'|'power';profile:string;uses:Record<string,boolean>;power:string;game:string;sysmain:boolean;selected:string[]};
type Step=typeof catalog.steps[number];
type Profile=typeof catalog.profiles[number];
type Props={
 active?:boolean;native:boolean;version:'10'|'11';mismatch:boolean;
 status:OptimizationStatus|null;error:string;checking?:boolean;actualVersion?:'10'|'11';build?:string;
 onRefresh:()=>Promise<void>;onProgressOpen:(open:boolean)=>void;onOperationFinished:(result:OptimizationResult)=>void;
};
type Review={profile?:Profile;options:string[];checked:Set<string>};
const facets={all:'Все',applied:'Применённые',available:'Неприменённые',favorites:'Избранные',restart:'С перезагрузкой'};
type Facet=keyof typeof facets;
const favoriteKey='gtm.tweaks.favorites';
function readFavorites():Set<string>{
 try{
  const ids=JSON.parse(localStorage.getItem(favoriteKey)||'[]');
  if(Array.isArray(ids))return new Set(catalog.steps.filter(step=>!step.special&&ids.includes(step.id)).map(step=>step.id));
 }catch{/* Favorites remain usable in memory when storage is disabled. */}
 return new Set();
}
const order=['Игры','Интерфейс','Мышь и клавиатура','Службы','Автозагрузка','Фоновые процессы','Проводник','Панель задач','Поиск','Конфиденциальность','Рекомендации','Microsoft Edge','Устройства','Экспериментальные'];
const preview=[
 ['Для повседневной работы','Включает игровой режим','Убирает советы и подборки Windows','Сохраняет службы и устройства'],
 ['Для работы и игр','Все твики базового профиля','Убирает анимацию окон','Отключает предзагрузку Edge'],
 ['Для игрового ПК','Все твики среднего профиля','Отключает запись игр и облачный поиск','Останавливает фоновые расширения Edge']
];
function toggle(set:Set<string>,id:string){
 const next=new Set(set);
 if(next.has(id))next.delete(id);else next.add(id);
 return next;
}
function plural(count:number){
 const units=count%10;
 return (count%100>=11&&count%100<=14)?'твиков':units===1?'твик':units>=2&&units<=4?'твика':'твиков';
}

const TweakOption=memo(function TweakOption({step,selected,applied=false,disabled=false,onChange}:{
 step:Step;selected:boolean;applied?:boolean;disabled?:boolean;onChange:(id:string)=>void;
}){
 return <label className="tw-option" data-step={step.id} data-applied={applied} data-selected={selected}>
  <input type="checkbox" checked={selected||applied} disabled={disabled||applied} onChange={()=>onChange(step.id)}
   aria-label={step.label||step.name} aria-description={step.summary||step.detail}/>
  <span className="tw-option-content">
   <b>{step.label||step.name}{applied&&<small>Уже настроено</small>}</b>
   <span>{step.summary||step.detail}</span>
  </span>
  <span className="tw-box" aria-hidden="true">{(selected||applied)&&<Check size={14} strokeWidth={2.6}/>}</span>
 </label>;
});

function RestoreTweak({step,record,disabled,onRestore}:{step:Step;record:TweakRecord;disabled:boolean;onRestore:()=>void}){
 const first=record.items[0];
 const related=record.related.map(id=>catalog.steps.find(step=>step.id===id)?.label||id);
 return <details className="tw-undo" data-conflict={record.conflict}>
  <summary>{record.conflict?'Изменено вне GTM PC':related.length?'Связано с другими твиками':
   record.items.length===1?'Было '+first.before+' · Сейчас '+first.current:'Сохранено параметров — '+record.items.length}</summary>
  <div className="tw-undo-body">
   {record.items.map((row,index)=><div key={index} data-conflict={row.conflict}>
    <strong>{row.name}</strong>
    <span>Было — {row.before}</span>
    <span>Сейчас — {row.current}</span>
   </div>)}
   {record.conflict&&<p>Параметр изменился после применения. Отдельный откат заблокирован, чтобы сохранить текущее значение.</p>}
   {related.length>0&&<p>Общие параметры с другими твиками ({related.join(', ')}). Доступно только общее восстановление.</p>}
   {step.restart&&<p>{step.restart}</p>}
   <button className="button secondary" disabled={disabled||record.conflict||!!related.length} aria-label={'Вернуть выбранное — '+step.label} onClick={onRestore}><RotateCcw size={14}/>Вернуть выбранное</button>
  </div>
 </details>;
}

function ResultReport({result}:{result:OptimizationResult}){
 if(!result.report?.length)return null;
 const names=new Map(catalog.steps.map(step=>[step.id,step.label||step.name]));
 const states:Record<string,string>={applied:'Применено',skipped:'Пропущено',restored:'Возвращено',error:'Ошибка'};
 return <details className="tw-report">
  <summary><Clock3 size={15}/>Отчёт о последней операции<ChevronDown size={15}/></summary>
  <ul>{result.report.map((row,index)=><li key={index}><b>{names.get(row.id)||row.id}</b><span>{states[row.status]||''}</span><p>{row.message}</p></li>)}</ul>
 </details>;
}

export function OptimizationPanel({active=true,native,version,mismatch,status,error,checking=false,actualVersion,build,onRefresh,onProgressOpen,onOperationFinished}:Props){
 const [category,setCategory]=useState(''),[query,setQuery]=useState('');
 const [facet,setFacet]=useState<Facet>('all'),[favorites,setFavorites]=useState(readFavorites);
 const [checkpoint,setCheckpoint]=useState<OptimizationResult|null>(null);
 const [selection,setSelection]=useState(new Set<string>());
 const [power,setPower]=useState('keep');
 const [choosing,setChoosing]=useState(false),[review,setReview]=useState<Review|null>(null);
 const [agreed,setAgreed]=useState(false),[busy,setBusy]=useState('');
 const [message,setMessage]=useState(''),[result,setResult]=useState<OptimizationResult|null>(null);
 const [progress,setProgress]=useState<ProgressSession|null>(null);
 const confirmRef=useRef<HTMLDialogElement>(null),reviewTitle=useRef<HTMLHeadingElement>(null);
 const operation=useRef(false),notice=useRef<HTMLDivElement>(null);
 const library=useRef<HTMLElement>(null);
 const selectStep=useCallback((id:string)=>setSelection(previous=>toggle(previous,id)),[]);
 const view=optimizationView({status,error,busy,native});
 const sameSystem=native&&(status?.windows?.version||actualVersion)===version;
 const actualBuild=sameSystem?(Number(status?.windows?.build||build)||undefined):undefined;
 const availability=sameSystem?status?.availability:undefined;
 const records=useMemo(()=>new Map((sameSystem&&status?.ok&&!error?status.tweakRecords||[]:[]).map(record=>[record.id,record])),[sameSystem,status,error]);
 const steps=useMemo(()=>forWindows(catalog.steps,version,actualBuild)
  .filter(step=>!step.special&&(records.has(step.id)||availability?.[step.id]?.available!==false)),[version,actualBuild,availability,records]);
 const applied=useMemo(()=>new Set(sameSystem&&status?.ok&&!error?(status.checks||[]).filter(row=>row.enabled).map(row=>row.id):[]),[sameSystem,status,error]);
 // A changed setting with a backup must stay visible for conflict review.
 const locked=useMemo(()=>new Set([...applied,...records.keys()]),[applied,records]);
 const selected=useMemo(()=>new Set(steps.filter(s=>selection.has(s.id)&&!locked.has(s.id)).map(s=>s.id)),[selection,steps,locked]);
 const groups=useMemo(()=>[...new Set(steps.map(step=>step.category))].sort((a,b)=>order.indexOf(a)-order.indexOf(b)),[steps]);
 const visible=useMemo(()=>searchTweaks(steps,query,category,selected).filter(step=>{
  switch(facet){
   case 'applied':return locked.has(step.id);
   case 'available':return !locked.has(step.id);
   case 'favorites':return favorites.has(step.id);
   case 'restart':return /перезагруз/i.test(step.restart);
   default:return true;
  }
 }),[steps,query,category,selected,facet,locked,favorites]);
 const presets=useMemo(()=>catalog.profiles.map(profile=>({profile,items:presetSteps(catalog.profiles,profile.id,steps)})),[steps]);
 const options=review?steps.filter(s=>review.options.includes(s.id)&&!locked.has(s.id)).sort((a,b)=>Number(!!b.sensitive)-Number(!!a.sensitive)):[];
 const chosen=options.filter(s=>review?.checked.has(s.id));
 const attention=chosen.filter(s=>s.sensitive);
 const permitted=native&&sameSystem&&!mismatch&&view.canApply&&chosen.length>0&&(!attention.length||agreed);
 const open=active&&(choosing||!!review);
 const hasRecovery=status?.needsRecovery===true;
 const problem=error||status?.error;
 const mode=view.mode;
 const running=view.controlsLocked;
 const session=mode==='applied'||mode==='recovery'||mode==='error'||running;
 const summary=running?(busy==='restore'?'Восстанавливаем настройки…':'Ожидаем завершения операции Windows…'):
  problem?'Не удалось проверить настройки':hasRecovery?'Восстановите незавершённую операцию':'Исходные значения сохранены';
 useEffect(()=>{
  setSelection(new Set());setFacet('all');setQuery('');setCategory('');setReview(null);setChoosing(false);
 },[version]);
 useEffect(()=>{if(!active){setReview(null);setChoosing(false)}},[active]);
 useEffect(()=>{if(category==='selected'&&!selected.size)setCategory('')},[category,selected.size]);
 // The filter bar stays pinned even hundreds of rows down. Keep the first
 // result visible when filtering, without pulling a user down from the top.
 useLayoutEffect(()=>{
  const section=library.current;
  if(active&&section&&section.getBoundingClientRect().top<0)section.scrollIntoView({block:'start'});
 },[active,category,query,facet]);
 useEffect(()=>{
  try{localStorage.setItem(favoriteKey,JSON.stringify([...favorites]))}catch{/* In-memory fallback. */}
 },[favorites]);
 useLayoutEffect(()=>{
  const dialog=confirmRef.current;
  if(!dialog||!open)return;
  const before=document.activeElement as HTMLElement|null;
  const previous=document.body.style.overflow;
  document.body.style.overflow='hidden';
  dialog.showModal();
  return ()=>{dialog.close();document.body.style.overflow=previous;before?.focus({preventScroll:true})};
 },[open]);
 useLayoutEffect(()=>{
  if(!open)return;
  reviewTitle.current?.focus({preventScroll:true});
  confirmRef.current?.querySelector('.tw-review-scroll')?.scrollTo(0,0);
 },[open,review?.profile,!!review]);
 function close(){if(busy==='checkpoint')return;setReview(null);setChoosing(false);setAgreed(false)}
 function back(){if(busy==='checkpoint')return;if(review?.profile){setReview(null);setChoosing(true);setAgreed(false)}else close()}
 function begin(items:Step[],profile?:Profile){
  const ids=items.filter(step=>!locked.has(step.id)).map(step=>step.id);
  setCheckpoint(null);setAgreed(false);setChoosing(false);setReview({profile,options:ids,checked:new Set(ids)});
 }
 const adjust=useCallback((id:string)=>{
  setAgreed(false);
  setReview(current=>current?{...current,checked:toggle(current.checked,id)}:null);
 },[]);
 async function createCheckpoint(){
  if(operation.current||!native||!window.lagophone||!review||!sameSystem||mismatch||!view.canApply||!chosen.length)return;
  operation.current=true;setBusy('checkpoint');setCheckpoint(null);
  try{
   const response=await window.lagophone.createRestorePoint(review.profile?.id||'custom',version);
   setCheckpoint(response);onOperationFinished(response);
  }catch(e){setCheckpoint({ok:false,error:(e as Error).message,report:[]});playCue('error')}
  finally{operation.current=false;setBusy('')}
 }
 async function execute(action:'apply'|'restore',tweakId?:string){
  if(operation.current||!native||!window.lagophone)return;
  if(action==='apply'?!permitted:!view.canRestore)return;
  if(tweakId&&(!sameSystem||mismatch||hasRecovery||!records.has(tweakId)))return;
  const ids=chosen.map(s=>s.id);
  const preset=review?.profile;
  operation.current=true;
  close();setBusy(action);setMessage('');setResult(null);
  requestAnimationFrame(()=>notice.current?.scrollIntoView({block:'center',behavior:'auto'}));
  let unsubscribe:(()=>void)|undefined;
  try{
   if(action==='apply'){
    onProgressOpen(true);
    setProgress({profile:preset?.name,names:new Map(chosen.map(step=>[step.id,step.label||step.name]))});
    unsubscribe=window.lagophone.onOptimizationProgress?.(event=>{
     setProgress(current=>current&&!current.result?{...current,event}:current);
    });
   }
   const response=action==='apply'
    ?await window.lagophone.optimize(systemInput(catalog,ids,preset?.id),version)
    :tweakId?await window.lagophone.restoreTweak(tweakId,version):await window.lagophone.restoreOptimization();
   if(action==='apply')setProgress(current=>current&&{...current,result:response});
   onOperationFinished(response);
   setResult(response);
   const count=new Set(response.report.filter(row=>row.status==='applied').map(row=>row.id)).size;
   setMessage(response.cancelled?'Действие отменено.':!response.ok?response.error||'Не все изменения выполнены. Проверьте отчёт.':
    response.rechecked&&!response.noChanges?'Windows завершила применение настроек. Состояние проверено по доступным данным.':tweakId?'Твик возвращён. Другие настройки сохранены.':action==='restore'?'Исходные настройки восстановлены.':response.noChanges||!count?'Изменений нет. Настройки уже применены или недоступны.':
    'Применено '+count+' из '+ids.length+'. '+(count<ids.length?'Подробности в отчёте.':'Исходные значения можно восстановить.'));
   if(action==='apply'&&response.ok&&!response.cancelled){
    setSelection(previous=>new Set([...previous].filter(id=>!ids.includes(id))));
   }
  }catch(e){
   const error=(e as Error).message;
   playCue('error');setMessage(error);
   if(action==='apply')setProgress(current=>current&&{...current,result:{ok:false,error,report:[]}});
  }finally{
   unsubscribe?.();
   try{await onRefresh()}catch{setMessage('Проверьте состояние настроек ещё раз.')}
   operation.current=false;setBusy('');
   requestAnimationFrame(()=>notice.current?.scrollIntoView({block:'nearest'}));
  }
 }
 return <div className="tw-shell">
  {progress&&<TweakProgress session={progress} onClose={()=>{setProgress(null);onProgressOpen(false)}}/>}
  <div ref={notice} className="tw-status" aria-live="polite">
   {session&&<section className="tw-session" data-warning={hasRecovery||!!problem}>
    {running?<LoaderCircle size={19} className="spin"/>:hasRecovery||problem?<TriangleAlert size={19}/>:<ShieldCheck size={19}/>}
    <div><b>{summary}</b>{(problem||hasRecovery||running)&&<p>{problem||(hasRecovery?'Завершите восстановление перед новыми изменениями.':'Не закрывайте GTM PC. Если Windows запросит разрешение, проверьте действие.')}</p>}</div>
    {problem&&<button className="button secondary" onClick={()=>void onRefresh()} disabled={checking||running}><RefreshCw size={15}/>Проверить</button>}
    {view.canRestore&&<button className="button secondary" disabled={running} onClick={()=>void execute('restore')}><RotateCcw size={15}/>Восстановить настройки</button>}
   </section>}
   {message&&<div className="tw-result" role="status">{result?.ok?<CheckCircle2 size={17}/>:<Info size={17}/>}<span>{message}</span><button aria-label="Закрыть сообщение" onClick={()=>setMessage('')}><X size={15}/></button></div>}
  </div>
  <div className="tw-hero">
   <button className="tw-select-profile" disabled={running||hasRecovery} onClick={()=>setChoosing(true)}><Layers3 size={20}/>Выбрать профиль<ArrowRight size={19}/></button>
   <p>Перед применением можно проверить и изменить список.</p>
  </div>
  <section className="tw-library" ref={library} aria-labelledby="tw-library-title">
   <div className="tw-toolbar">
    <h2 id="tw-library-title">Библиотека твиков <span aria-live="polite">{visible.length}</span></h2>
    <div className="tw-filters">
     <div className="tw-search"><Search size={16}/><input aria-label="Поиск твиков" placeholder="Найти твик" value={query} onChange={event=>setQuery(event.target.value)}/>
      {query&&<button aria-label="Очистить поиск твиков" onClick={()=>setQuery('')}><X size={15}/></button>}
     </div>
     <label className="tw-categories"><SlidersHorizontal size={15}/><select aria-label="Категория твиков" value={category} onChange={event=>setCategory(event.target.value)}>
      <option value="">Все категории</option>
      {selected.size>0&&<option value="selected">Выбранные ({selected.size})</option>}
      {groups.map(name=><option key={name}>{name}</option>)}
     </select><ChevronDown size={15}/></label>
    </div>
    <div className="tw-facets" role="group" aria-label="Фильтр твиков">
     {(Object.keys(facets) as Facet[]).map(key=><button key={key} data-facet={key} aria-pressed={facet===key} onClick={()=>setFacet(key)}>{facets[key]}</button>)}
    </div>
   </div>
   {facet==='applied'&&<p className="tw-checking">Вернуть можно только изменения с сохранённым исходным значением. Раскройте строку под твиком, чтобы проверить параметры.</p>}
   {facet==='restart'&&<p className="tw-checking">После этих изменений может потребоваться перезагрузка компьютера.</p>}
   {mode==='checking'&&<p className="tw-checking" role="status">Проверяем текущие параметры Windows…</p>}
   {!visible.length&&<div className="tw-empty" role="status"><Search size={22}/><strong>{facet==='favorites'&&!favorites.size?'Нажмите звезду рядом с твиком, чтобы добавить его в избранное.':'Совпадений нет'}</strong><button className="button secondary" onClick={()=>{setCategory('');setQuery('');setFacet('all')}}>Сбросить фильтры</button></div>}
   {groups.map(group=>{
    const rows=visible.filter(step=>step.category===group);
    if(!rows.length)return null;
    return <section className="tw-group" aria-label={group} key={group}>
     <h3>{group}</h3>
     <div className="tw-rows">{rows.map(step=>{
      const favorite=favorites.has(step.id),record=records.get(step.id);
      return <div key={step.id} className="tw-card">
       <div className="tw-card-main">
        <TweakOption step={step} selected={selected.has(step.id)} applied={applied.has(step.id)} disabled={running||hasRecovery||!!record} onChange={selectStep}/>
        <button className="tw-star" aria-pressed={favorite} title={favorite?'Убрать из избранного':'В избранное'} aria-label={'Избранное — '+step.label} onClick={()=>setFavorites(previous=>toggle(previous,step.id))}><Star size={16} fill={favorite?'currentColor':'none'}/></button>
       </div>
       {record&&<RestoreTweak step={step} record={record} disabled={hasRecovery||mismatch||!view.canRestore} onRestore={()=>void execute('restore',step.id)}/>}
      </div>;
     })}</div>
    </section>;
   })}
   {!!selected.size&&<div className="tw-tray">
    <span><CheckCircle2 size={17}/>Выбрано {selected.size}</span>
    <button className="tw-clear" onClick={()=>{setSelection(new Set());if(category==='selected')setCategory('')}}>Сбросить</button>
    <button className="button primary tw-review-selection" disabled={running||hasRecovery} onClick={()=>begin(steps.filter(step=>selected.has(step.id)))}>Проверить выбор<ArrowRight size={16}/></button>
   </div>}
  </section>
  <PowerPlan native={native&&active} version={version} mismatch={mismatch} value={power} onChange={setPower} onCompleted={()=>void onRefresh()}/>
  {active&&<WindowsExtras version={version}/>}
  {result?.reportWarning&&<p role="status">{result.ok?'Windows завершила операцию. Повторять её не нужно. ':''}Не удалось сохранить копию отчёта.</p>}
  {result?.effect==='game'&&<p>Настройки вступят в силу при следующем запуске игры.</p>}
  {result?.effect==='reboot'&&!result.restart&&<p>Для применения настроек перезагрузите компьютер.</p>}
  {(result||status?.last)&&<ResultReport result={(result||status?.last)!}/>}
  <dialog className="tw-dialog" data-screen={review?'review':'profiles'} aria-labelledby="tw-dialog-title" ref={confirmRef}
   onKeyDownCapture={event=>{if(event.key==='Escape'&&busy==='checkpoint'){event.preventDefault();event.stopPropagation()}}}
   onCancel={event=>{event.preventDefault();close()}}
   onClick={event=>{if(event.target===event.currentTarget)close()}}>
   <div className="tw-overlay-body">
    <div className="tw-dialog-heading">
     <div><h2 id="tw-dialog-title" ref={reviewTitle} tabIndex={-1}>{review?review.profile?'Профиль «'+review.profile.name+'»':'Выбранные твики':'Выберите профиль'}</h2>
      <p>{review?'Снимите отметки с ненужных изменений.':'Нажмите на карточку, чтобы посмотреть изменения.'}</p>
     </div>
     <button className="tw-close" aria-label="Закрыть окно" disabled={busy==='checkpoint'} onClick={close}><X size={20}/></button>
    </div>
    {!review?<><div className="tw-presets">
     {presets.map(({profile,items})=>{
      const count=items.filter(step=>!locked.has(step.id)).length;
      const copy=[...preview[profile.level]];
      if(profile.level===1&&items.some(step=>step.id==='widgets')){
       copy[2]+=version==='10'?' и новости':' и виджеты';
      }
      return <button key={profile.id} className="tw-preset" data-profile={profile.id} aria-label={profile.name+' профиль'} onClick={()=>begin(items,profile)}>
       <span className="tw-preset-top"><span className="tw-level" aria-hidden="true">{[0,1,2].map(n=><i key={n} data-lit={n<=profile.level}/>)}</span><ChevronRight size={20}/></span>
       <strong>{profile.name}</strong><span className="tw-purpose">{copy[0]}</span>
       <span className="tw-highlights">{copy.slice(1).map(text=><span key={text}><Check size={14}/>{text}</span>)}</span>
       <span className="tw-preset-bottom">{count?count+' '+plural(count)+' к применению':'Уже настроено'}<ArrowRight size={16}/></span>
      </button>;
     })}
    </div>
    <p className="tw-safe"><ShieldCheck size={17}/>Во всех профилях сохраняются печать, Bluetooth и защита Windows.</p></>:
    <>
     <div className="tw-review-scroll">
      {!options.length&&<div className="tw-empty"><CheckCircle2 size={23}/><b>Все доступные настройки уже применены.</b></div>}
      {chosen.some(step=>step.id==='search')&&sameSystem&&!mismatch&&<SearchReview version={version} locked={running}/>}
      {options.map(step=><TweakOption step={step} key={step.id} selected={review.checked.has(step.id)} disabled={running} onChange={adjust}/>)}
     </div>
     {attention.length>0&&<label className="tw-consent"><input type="checkbox" checked={agreed} disabled={running} onChange={event=>setAgreed(event.target.checked)}/><span>Я понимаю последствия отмеченных изменений. <b>{attention.slice(0,3).map(s=>s.label).join(', ')}{attention.length>3?' и ещё '+(attention.length-3):''}</b></span></label>}
     {native&&sameSystem&&!mismatch&&options.length>0&&<div className="tw-checkpoint">
      {!checkpoint?.checkpoint&&<button className="button secondary" disabled={running||!chosen.length||!view.canApply} onClick={()=>void createCheckpoint()}>
       {busy==='checkpoint'?<><LoaderCircle className="spin" size={15}/>Проверяем точку…</>:<><ShieldCheck size={15}/>Создать точку восстановления</>}
      </button>}
      <span role="status">{checkpoint?.checkpoint?'Точка проверена в Windows — '+checkpoint.checkpoint:
       checkpoint?.cancelled?'Создание отменено. Твики не применялись.':checkpoint&&!checkpoint.ok?(checkpoint.error||'Точка не подтверждена.')+' Защита системы открывается через Win + R → SystemPropertiesProtection.':
       'По желанию. Точка Windows не заменяет резервную копию файлов.'}</span>
     </div>}
     <p className="tw-safe"><ShieldCheck size={17}/>{!native?'В демонстрационном режиме настройки не применяются.':mismatch?'Сначала выберите установленную версию Windows.':!view.canApply?'Проверьте текущее состояние Windows.':'GTM PC сохранит исходные значения для отката. Windows запросит права администратора.'}</p>
     <div className="tw-review-actions"><button className="button secondary" disabled={busy==='checkpoint'} onClick={back}><ArrowLeft size={15}/>Назад</button>
      <button className="button primary tw-apply" disabled={!permitted} onClick={()=>void execute('apply')}>Применить{chosen.length?' ('+chosen.length+')':''}<Check size={16}/></button>
     </div>
    </>}
   </div>
  </dialog>
 </div>;
}
