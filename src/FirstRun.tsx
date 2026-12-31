import {useEffect,useRef,useState} from 'react';
import {ArrowRight,CheckCircle2,ChevronDown,Info,LoaderCircle,RefreshCw,ShieldCheck,Sparkles,X} from 'lucide-react';
import type {FirstRunItem,FirstRunPlan,FirstRunResult} from './bridge';
import {BrandMark} from './Brand';
import {WindowsLogo} from './WindowsSelection';
import {playCue} from './sounds';
import './first-run.css';

const seenKey='gtm-first-run-seen';
export function shouldOfferFirstRun(){
 if(!window.lagophone?.firstRunReview)return false;
 try{return localStorage.getItem(seenKey)!=='1'}catch{return false}
}
const groups={widgets:'Copilot и виджеты',drive:'OneDrive',ads:'Рекомендации и реклама',apps:'Приложения',startup:'Автозапуск приложений',clips:'Запись игровых клипов',effects:'Оформление'};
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
  let stale=false;
  setPlan(undefined);setError('');
  window.lagophone!.firstRunReview!(version).then(data=>{
   if(!stale)setPlan(data);
  }).catch(e=>{if(!stale)setError(message(e))});
  return ()=>{stale=true};
 },[version,revision]);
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
    playCue(response.skipped.length?'notification':'confirm');
   }
  }catch(e){setError(message(e));setPlan(undefined);playCue('error')}
  finally{off?.();stop?.();lock.current=false;setProgress(null)}
 }
 const percent=result?100:progress?.percent;
 const ready=!!plan&&plan.options.length>0;
 const items=changes.length?Array.from(new Set(changes.map(item=>item.group))):[];
 const summary={...groups,startup:changes.filter(o=>o.group==='startup').map(o=>o.id==='edge-startup'?'Предзагрузка Edge':'Повторное открытие приложений при входе').join(' · '),widgets:version==='11'?'Виджеты':'Новости и интересы',clips:'Фоновая запись клипов',effects:changes.filter(o=>o.group==='effects').map(o=>({'transparency':'Прозрачность','animations':'Анимация окон','taskbar-animation':'Анимации панели задач'}[o.id]||o.label)).join(' · ')};
 return <section className="first-run" aria-labelledby="fr-title">
  <div className="fr-top">
   <div className="welcome-brand"><BrandMark/>GTM PC</div>
   <div className="fr-os"><WindowsLogo eleven={version==='11'}/>Windows {version}</div>
   <button className="fr-x" aria-label="Закрыть первый запуск" disabled={!!progress} onClick={close} title="Закрыть (Esc)"><X size={21}/></button>
  </div>
  <div className="fr-content">
   <div className="fr-emblem">{result?<CheckCircle2/>:progress?<LoaderCircle className="spin"/>:<Sparkles/>}</div>
   <h1 id="fr-title" ref={heading} tabIndex={-1}>{result?result.skipped.length?'Готово с пропусками':'Готово':progress?'Настраиваем Windows':'Первый запуск'}</h1>
   {percent!==undefined?<div className="fr-process" role="status">
    <div><span>{result?'Проверка завершена':progress?.label}</span><b>{percent}%</b></div>
    <div role="progressbar" aria-label="Подготовка Windows" aria-valuenow={percent} aria-valuemax={100} aria-valuemin={0}><div style={{width:percent+'%'}}/></div>
   </div>:null}
   {progress&&<p className="fr-hint">Дождитесь завершения операции. Если появится запрос Windows, подтвердите его.</p>}
   {result&&<>
    <div className="fr-review fr-done">
     <p><b>Изменено настроек — {result.applied.length}</b> {result.applied.length>0&&'Вернуть их можно в разделе «Твики». Для части изменений перезагрузите ПК, когда будет удобно.'}</p>
     {result.removed.length>0&&<p><b>Удалено</b> {result.removed.join(', ')}. Для возврата потребуется переустановка.</p>}
     {result.skipped.map(t=><p key={t}>{t}</p>)}
     {result.notes.map(t=><p key={t}>{t}</p>)}
     {!!result.applied.length&&<details><summary>Что изменилось<ChevronDown size={16}/></summary>{result.applied.map(t=><p key={t}>{t}</p>)}</details>}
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
     <p className="fr-sub">{ready?'Уберите лишнее из Windows одним нажатием.':'По результатам проверки менять ничего не нужно.'}</p>
     <div className="fr-review">
      {items.length>0&&<p><b>Отключим</b> {items.map(id=>summary[id]).join(' · ')}</p>}
      {removals.length>0&&<p><b>Удалим</b> {removals.join(', ')}.<small>Локальные данные этих приложений могут исчезнуть. Для возврата потребуется переустановка.</small></p>}
      {ready&&!selected.length&&<p>Все пункты исключены. Можно закрыть окно без изменений.</p>}
      {plan.unavailable&&<p><Info size={14}/> Не удалось проверить приложения. Их удаление пропущено.</p>}
      {plan.cloud==='protected'&&<small>OneDrive и его автозапуск останутся. Возможно, используется синхронизация.</small>}
      {ready&&<details><summary>Настроить список <ChevronDown size={16}/></summary>
       <div className="fr-options">{(Object.keys(groups) as FirstRunItem['group'][]).map(group=>{
        const entries=plan.options.filter(o=>o.group===group);
        return entries.length?<fieldset key={group}><legend>{group==='widgets'&&version==='10'?'Copilot и новости':groups[group]}</legend>
         {entries.map(item=><label key={item.id}><input type="checkbox" checked={!excluded.has(item.id)} onChange={()=>toggle(item)}/><span>{item.remove?'Удалить ':''}{item.label}</span></label>)}
        </fieldset>:null;
       })}</div>
      </details>}
     </div>
     {ready&&<button className="button primary fr-go" disabled={!selected.length||!visible} onClick={()=>void apply()}><Sparkles size={17}/>Убрать лишнее</button>}
    </>}
    <button className="fr-skip" onClick={close}>{plan&&!ready?'Перейти в «Систему»':'Пропустить'}</button>
   </>}
  </div>
  <div className="fr-foot"><span><ShieldCheck size={15}/>Защита Windows и обновления сохранятся</span><span>Открыть снова можно в разделе «Система».</span></div>
 </section>;
}
