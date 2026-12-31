import {useEffect,useRef,useState} from 'react';
import {ArrowRight,CheckCircle2,ChevronDown,TriangleAlert,LoaderCircle,RefreshCw,ShieldCheck,Sparkles,X} from 'lucide-react';
import type {FirstRunItem,FirstRunPlan,FirstRunResult,FirstRunRow} from './bridge';
import {BrandMark} from './Brand';
import {WindowsLogo} from './WindowsSelection';
import {playCue} from './sounds';
import './first-run.css';

const seenKey='gtm-first-run-seen';
export function shouldOfferFirstRun(){
 if(!window.lagophone?.firstRunReview)return false;
 try{return localStorage.getItem(seenKey)!=='1'}catch{return false}
}
const groups={
 widgets:'Copilot и виджеты',drive:'OneDrive',ads:'Рекламные рекомендации',apps:'Предустановленные приложения',
 startup:'Автозагрузка',clips:'Фоновая запись клипов',effects:'Визуальные эффекты'
};
const names:Record<string,string>={
 'startup-steam':'Steam','startup-epic':'Epic Games','startup-discord':'Discord','startup-spotify':'Spotify',
 'edge-startup':'предзагрузка Edge','restart-apps':'повторный запуск окон'
};
function describe(group:FirstRunItem['group'],items:FirstRunRow[],result:boolean){
 const count=(state:FirstRunRow['state'])=>items.filter(item=>item.state===state).length;
 const ready=items.filter(item=>item.state==='ready'),changed=count('changed'),removed=count('removed');
 const failed=count('unknown')+count('skipped'),kept=items.filter(item=>item.state==='protected');
 const parts:string[]=[];
 if(ready.length){
  if(group==='drive')parts.push('Удалим неиспользуемый клиент');
  else if(group==='startup')parts.push('Отключим '+ready.map(row=>names[row.id]||row.label).join(', '));
  else if(group==='widgets')parts.push(ready.map(row=>row.remove?'Удалим Copilot':row.id==='legacy-copilot'?'Отключим панель Copilot':row.label.includes('Новости')?'Скроем новости':'Отключим виджеты').join(' · '));
  else if(group==='clips')parts.push('Отключим фоновую запись, ручная останется');
  else if(group==='apps')parts.push('К удалению — '+ready.length);
  else parts.push('К отключению — '+ready.length);
 }
 if(changed)parts.push('Изменено — '+changed);
 if(removed)parts.push('Удалено — '+removed);
 if(count('done'))parts.push(count('done')===1&&!parts.length?'Уже настроено':'Уже настроено — '+count('done'));
 if(kept.length)parts.push(kept.length===1&&!parts.length?kept[0].reason:'Сохранено — '+kept.length);
 if(failed)parts.push(result?'Не выполнено — '+failed:'Не удалось проверить');
 if(count('excluded'))parts.push('Исключено — '+count('excluded'));
 if(group==='widgets'&&items.some(row=>row.id==='Microsoft.Copilot'&&row.state==='absent'))parts.push('Приложения Copilot нет');
 if(!parts.length)parts.push(group==='apps'?'Подходящих приложений нет':group==='drive'?'Не установлен':'Нет доступных настроек');
 return {text:parts.join(' · '),tone:failed?'warn':changed||removed?'ok':ready.length?'ready':'quiet'};
}
function Checklist({rows,version,excluded,toggle,finished}:{rows:FirstRunRow[];version:'10'|'11';excluded:Set<string>;toggle:(row:FirstRunItem)=>void;finished:boolean}){
 return <div className="fr-checks">{(Object.keys(groups) as FirstRunItem['group'][]).map(group=>{
  const items=rows.filter(row=>row.group===group);
  const visible=items.map(row=>excluded.has(row.id)&&row.state==='ready'?{...row,state:'excluded' as const}:row);
  const status=describe(group,visible,finished);
  return <details key={group} data-group={group}>
   <summary><b>{group==='widgets'&&version==='10'?'Copilot и новости':groups[group]}</b>
    <span data-tone={status.tone}>{status.text}</span><ChevronDown size={15}/></summary>
   <div className="fr-options">
    {items.map(row=>row.state==='ready'&&!finished?
      <label key={row.id}><input type="checkbox" checked={!excluded.has(row.id)} onChange={()=>toggle(row)}/><span>{row.remove?'Удалить ':''}{row.label}</span></label>
      :<div className="fr-record" key={row.id}><span>{row.label}</span><span data-tone={row.state==='changed'||row.state==='removed'?'ok':row.state==='unknown'||row.state==='skipped'?'warn':'quiet'}>{row.reason}</span></div>)}
    {!items.length&&<p>Для этой сборки Windows подходящих параметров нет.</p>}
    {group==='startup'&&<small>Проверяем автозапуск Steam, Epic Games Launcher, Discord и Spotify для вашего пользователя, предзагрузку Edge и повторное открытие окон. Сами программы останутся.</small>}
    {group==='apps'&&!finished&&<small>Удалим только пакеты, предустановку которых подтвердит Windows.</small>}
   </div>
  </details>;
 })}</div>;
}
type Props={version:'10'|'11';visible:boolean;onClose:(changed:boolean)=>void;onChoose:()=>void};
type Outcome=Exclude<FirstRunResult,{cancelled:true}>;
function message(error:unknown){
 return error instanceof Error?error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/,''):'Не удалось получить ответ от Windows.';
}
export function FirstRun({version,visible,onClose,onChoose}:Props){
 const [plan,setPlan]=useState<FirstRunPlan>(),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 const [excluded,setExcluded]=useState(new Set<string>());
 const [progress,setProgress]=useState<{percent:number;label:string}|null>(null),[result,setResult]=useState<Outcome>();
 const lock=useRef(false),heading=useRef<HTMLHeadingElement>(null);
 const [notice,setNotice]=useState('');
 const selected=plan?.options.filter(item=>!excluded.has(item.id))||[];
 const removals=selected.filter(o=>o.remove).map(o=>o.label);
 const changes=selected.filter(o=>!o.remove);
 const close=()=>{if(!lock.current)onClose(!!result)};
 useEffect(()=>{
  if(!visible)return;
  // A normal window close after seeing the offer also counts as a dismissal.
  try{localStorage.setItem(seenKey,'1')}catch{}
  heading.current?.focus({preventScroll:true});
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.repeat&&!e.defaultPrevented)close()};
  document.addEventListener('keydown',key);
  return ()=>document.removeEventListener('keydown',key);
 },[visible,result]);
 useEffect(()=>{
  if(!visible)return;
  let stale=false;
  setPlan(undefined);setError('');
  void Promise.resolve().then(async()=>{
   if(stale)return;
   const data=await window.lagophone!.firstRunReview!(version);
   if(!stale)setPlan(data);
  }).catch(e=>{if(!stale)setError(message(e))});
  return ()=>{stale=true};
 },[version,revision,visible]);
 function toggle(item:FirstRunItem){
  setExcluded(prev=>{const next=new Set(prev);if(next.has(item.id))next.delete(item.id);else next.add(item.id);return next});
 }
 async function apply(){
  if(!visible||!plan||!selected.length||lock.current||!window.lagophone?.firstRunApply)return;
  lock.current=true;setNotice('');setProgress({percent:2,label:'Проверяем выбранные пункты'});
  window.scrollTo(0,0);
  const update=(percent:number,label:string)=>setProgress(last=>last&&percent>=last.percent?{percent,label}:last);
  const off=window.lagophone.onFirstRunProgress?.(p=>update(p.percent,p.label));
  const stop=window.lagophone.onOptimizationProgress?.(p=>{
   const title=changes.find(o=>o.id===p.id)?.label;
   const percent=p.phase==='preparing'?20: p.phase==='applying'?35+Math.floor(p.completed*33/p.total):70;
   update(percent,p.phase==='rolling-back'?'Возвращаем прежние настройки':p.phase==='preparing'?'Сохраняем исходные значения':p.phase==='verifying'?'Проверяем настройки':title||'Применяем настройки');
  });
  try{
   const response=await window.lagophone.firstRunApply(plan.token,selected.map(o=>o.id));
   if(response.cancelled){
    setPlan(undefined);setNotice('Запрос Windows отменён. Ничего не изменилось.');
    setRevision(n=>n+1);
   }else{
    setResult(response);
    playCue(response.incomplete?'notification':'confirm');
   }
  }catch(e){setError(message(e));setPlan(undefined);playCue('error')}
  finally{off?.();stop?.();lock.current=false;setProgress(null)}
 }
 const percent=result?100:progress?.percent;
 const ready=!!plan&&plan.options.length>0;
 const uncertain=plan?.rows.some(row=>row.state==='unknown');
 const changed=result&&(result.applied.length+result.removed.length)>0;
 return <section className="first-run" aria-labelledby="fr-title">
  <div className="fr-top">
   <div className="welcome-brand"><BrandMark/>GTM PC</div>
   <div className="fr-os"><WindowsLogo eleven={version==='11'}/>Windows {version}{plan&&<span>· {plan.build}</span>}</div>
   <button className="fr-x" aria-label="Закрыть первый запуск" disabled={!!progress} onClick={close} title="Закрыть (Esc)"><X size={21}/></button>
  </div>
  <div className="fr-content">
   <div className="fr-emblem">{result?result.incomplete?<TriangleAlert/>:<CheckCircle2/>:progress?<LoaderCircle className="spin"/>:<Sparkles/>}</div>
   <h1 id="fr-title" ref={heading} tabIndex={-1}>{result?result.incomplete?(changed?'Выполнено частично':'Есть пропуски'):changed?'Готово':'Без изменений':progress?'Настраиваем Windows':'Первый запуск'}</h1>
   {percent!==undefined?<div className="fr-process" role="status">
    <div><span>{result?'Обработка завершена':progress?.label}</span><b>{percent}%</b></div>
    <div role="progressbar" aria-label="Подготовка Windows" aria-valuenow={percent} aria-valuemax={100} aria-valuemin={0}><div style={{width:percent+'%'}}/></div>
   </div>:null}
   {progress&&<p className="fr-hint">Дождитесь завершения операции. Если появится запрос Windows, подтвердите его.</p>}
   {result&&<>
    <div className="fr-review fr-done">
     <Checklist rows={result.rows} version={version} excluded={excluded} toggle={toggle} finished/>
     {!!result.applied.length&&<p>Изменено настроек — {result.applied.length}. Откат доступен в «Твиках». Для части настроек потребуется повторный вход или перезагрузка.</p>}
     {!!result.removed.length&&<p><b>Удалено</b> {result.removed.join(', ')}. Для возврата потребуется переустановка.</p>}
     {result.notes.map(t=><p key={t}>{t}</p>)}
    </div>
    <button className="button primary fr-go" onClick={close}>Перейти в «Систему» <ArrowRight size={17}/></button>
   </>}
   {!progress&&!result&&<>
    {!plan&&!error&&<p className="fr-hint" role="status"><LoaderCircle className="spin" size={16}/> Проверяем компоненты Windows…</p>}
    {error&&<><p className="fr-hint" role="alert">{error}</p>
     <button className="button secondary" onClick={()=>setRevision(n=>n+1)}><RefreshCw size={15}/>Проверить снова</button>
     {error.includes('версию Windows')&&<button className="button secondary" onClick={onChoose}>Выбрать Windows</button>}</>}
    {notice&&<p className="fr-hint" role="status">{notice}</p>}
    {plan&&<>
     <p className="fr-sub">{ready?'Раскройте любую строку, чтобы проверить список и убрать галочки.':uncertain?'Часть проверок недоступна. Изменений нет.':'Для этой системы новых действий нет. Подробности в каждой строке.'}</p>
     <div className="fr-review">
      <Checklist rows={plan.rows} version={version} excluded={excluded} toggle={toggle} finished={false}/>
      {removals.length>0&&<p><b>К удалению</b> {removals.join(', ')}.<small>Возможна потеря локальных данных. Для возврата потребуется переустановка.</small></p>}
      {ready&&!selected.length&&<p>Все пункты исключены. Можно закрыть окно без изменений.</p>}
     </div>
     {!ready&&uncertain&&<button className="button secondary" onClick={()=>setRevision(n=>n+1)}><RefreshCw size={15}/>Проверить снова</button>}
     {ready&&<button className="button primary fr-go" disabled={!selected.length||!visible} onClick={()=>void apply()}><Sparkles size={17}/>Убрать лишнее</button>}
    </>}
    <button className="fr-skip" onClick={close}>{plan&&!ready?'Перейти в «Систему»':'Пропустить'}</button>
   </>}
  </div>
  <div className="fr-foot"><span><ShieldCheck size={15}/>Защита Windows и обновления сохранятся</span><span>Открыть снова можно в разделе «Система».</span></div>
 </section>;
}
