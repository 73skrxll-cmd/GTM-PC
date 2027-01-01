import {useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Check,CheckCircle2,Info,LoaderCircle,RotateCw,TriangleAlert} from 'lucide-react';
import type {TweakProgressEvent} from './bridge';
import type {OptimizationResult} from './Optimization';
import {BrandMark} from './Brand';
import './tweak-progress.css';

export type ProgressSession={
 profile?:string;
 names:Map<string,string>;
 event?:TweakProgressEvent;
 result?:OptimizationResult;
};

const titles={
 waiting:'Подготовка',preparing:'Сохраняем настройки',applying:'Применяем твики',verifying:'Завершаем настройку',
 'rolling-back':'Возвращаем настройки',success:'Готово',cancelled:'Действие отменено',error:'Ошибка применения'
};

// A step may have several writes. The worker counts unique settings and
// verifies their values. Only its final result can complete the progress bar.
function percentage(event?:TweakProgressEvent){
 if(!event)return 0;
 const ratio=event.completed/Math.max(1,event.total);
 switch(event.phase){
  case 'preparing':return Math.floor(20*ratio);
  case 'applying':return 20+Math.floor(75*ratio);
  case 'verifying':return 99;
  case 'rolling-back':return Math.floor(99*ratio);
 }
}

export function TweakProgress({session:{event,profile,names,result},onClose}:{session:ProgressSession;onClose:()=>void}){
 const ref=useRef<HTMLDivElement>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const phase=result?(result.cancelled?'cancelled':result.ok?'success':'error'):event?.phase||'waiting';
 const success=phase==='success',rollback=phase==='rolling-back';
 const applied=new Set(result?.report.filter(row=>row.status==='applied').map(row=>row.id)).size;
 const restart=success&&!result?.noChanges&&applied>0&&result?.restart?.required?result.restart:null;
 const value=success?100:percentage(event);
 const step=event?.id&&names.get(event.id);
 const stage=phase==='applying'?1:phase==='verifying'?2:success?3:0;
 const action=phase==='waiting'?'Проверяем Windows и выбранные твики':
  phase==='verifying'?'Сохраняем результат':step||titles[phase];
 const total=event?.total||names.size;
 const summary=result?.cancelled?'Применение отменено.':
  !success?result?.error||'Проверьте состояние настроек и отчёт об операции.':
  result?.rechecked&&!result.noChanges?'Windows завершила применение настроек. Подробный отчёт недоступен.':
  result?.noChanges||!applied?'Изменений нет. Настройки уже применены или недоступны.':
  'Применено '+applied+' из '+names.size+'.'+(applied<names.size?' Пропущенные пункты указаны в отчёте.':'');
 const Icon=success?CheckCircle2:phase==='error'?TriangleAlert:Info;

 useLayoutEffect(()=>{
  // The confirmation for a reboot is a separate, higher-priority portal.
  const root=document.getElementById('root')!;
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const inert=root.inert,overflow=document.body.style.overflow;
  root.inert=true;document.body.style.overflow='hidden';
  ref.current?.focus({preventScroll:true});
  return ()=>{
   root.inert=inert;document.body.style.overflow=overflow;
   if(previous?.isConnected)previous.focus({preventScroll:true});
  };
 },[]);

 async function finish(now=false){
  if(!result||busy)return;
  if(!restart){onClose();return}
  setBusy(true);setError('');
  try{
   if(now){
    const reply=await window.lagophone!.restartNow();
    if(reply.cancelled)return;
    if(!reply.ok)throw Error('Перезагрузите компьютер через меню «Пуск».');
   }else await window.lagophone!.restartLater();
   onClose();
  }catch(e){setError((e as Error).message)}
  finally{setBusy(false)}
 }
 return createPortal(<div className="tw-progress-shade">
  <div className="tw-progress" data-phase={phase} role="dialog" aria-modal="true" tabIndex={-1}
    aria-labelledby="tw-progress-title" aria-describedby="tw-progress-detail" ref={ref}
    onKeyDown={e=>{
     if(e.key==='Escape'){e.preventDefault();e.stopPropagation();void finish()}
     if(e.key==='Tab'){
      e.preventDefault();
      const buttons=[...ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next=index<0?(e.shiftKey?buttons.length-1:0):(index+(e.shiftKey?-1:1)+buttons.length)%buttons.length;
      (buttons[next]||ref.current)?.focus();
     }
    }}>
   <div className="tw-progress-meta"><BrandMark size={26}/><b>GTM PC</b><span>{profile?'Профиль «'+profile+'»':'Выбранные твики'}</span></div>
   <div className="tw-progress-head">
    <h2 id="tw-progress-title">{titles[phase]}</h2>
    {(!result||success)&&<strong aria-hidden="true">{value}<small>%</small></strong>}
   </div>
   {(!result||success)&&<>
    <div role="progressbar" aria-label={rollback?'Возврат настроек':'Применение настроек'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
     <div style={{width:value+'%'}}/>
    </div>
    {!rollback&&<ol className="tw-progress-stages">
     {['Подготовка','Применение','Проверка'].map((title,i)=><li key={title} aria-current={i===stage?'step':undefined} data-done={i<stage}>
      <span>{i<stage?<Check size={12} strokeWidth={3}/>:i+1}</span>{title}
     </li>)}
    </ol>}
   </>}
   <div id="tw-progress-detail" aria-live="polite" aria-atomic="true">
    {!result?<><LoaderCircle className="spin" size={21}/><div>
      <b>{action}</b>
      <p>{phase==='waiting'?'Подтвердите запрос Windows, если он появится.':
       phase==='verifying'?'Все выбранные пункты обработаны.':
       (rollback?'Обработано при откате':phase==='preparing'?'Проверено':'Обработано')+' '+(event?.completed||0)+' из '+total}</p>
     </div></>:<><Icon size={22}/><div><b>{summary}</b>
      {restart&&<p>Перед перезагрузкой сохраните открытые файлы. {restart.scheduled?'После входа в Windows GTM PC откроется один раз и проверит настройки.':'После входа в Windows откройте GTM PC для проверки.'}</p>}
      {success&&!restart&&applied>0&&<p>Исходные значения можно восстановить в разделе «Твики».</p>}
      {phase==='error'&&<p>{result.restored===true?'Исходные значения восстановлены.':result.restored===false?'Часть изменений осталась. Выберите «Восстановить настройки» в разделе «Твики».':'Проверьте состояние настроек перед повторной попыткой.'}</p>}
     </div></>}
   </div>
   {success&&result?.reportWarning&&<p className="tw-progress-warning">Не удалось сохранить копию отчёта. Повторно применять настройки не нужно.</p>}
   {success&&result?.effect==='game'&&<p>Для применения настроек перезапустите игру.</p>}
   {restart?.warning&&<p className="tw-progress-warning">{restart.warning}</p>}
   {error&&<p role="alert" className="tw-progress-warning">{error}</p>}
   {result&&<div className="tw-progress-actions">
    <button className={'button tw-progress-later '+(restart?'secondary':'primary')} onClick={()=>void finish()} disabled={busy}>{restart?'Позже':'Закрыть'}</button>
    {restart&&<button className="button primary tw-progress-restart" onClick={()=>void finish(true)} disabled={busy}><RotateCw size={15}/>Перезагрузить компьютер</button>}
   </div>}
  </div>
 </div>,document.body);
}
