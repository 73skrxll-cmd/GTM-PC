import {playCue,operationCue} from './sounds';
import {useEffect,useRef,useState} from 'react';
import {CheckCircle2,Info,LoaderCircle,Undo2,Zap} from 'lucide-react';
import type {OptimizationStatus} from './Optimization';
import {withTimeout} from '../shared/optimization-view.mjs';
import catalog from '../shared/optimization.json';
import plans from '../shared/power-plans.json';
import './power-plan.css';
type Status=OptimizationStatus & {plans?:Record<string,boolean>};
export function PowerPlan({native,version,mismatch,value,onChange,onCompleted}:{native:boolean;version:'10'|'11';mismatch:boolean;value:string;onChange:(value:string)=>void;onCompleted:()=>void}){
 const [status,setStatus]=useState<Status|null>(null),[checking,setChecking]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[failure,setFailure]=useState(''),[message,setMessage]=useState('');
 const reading=useRef<Promise<void>|null>(null);
 function refresh(){
  if(!native)return Promise.resolve();
  if(reading.current)return reading.current;
  setChecking(true);
  const task=withTimeout(Promise.resolve().then(()=>window.lagophone!.powerOptimizationStatus()),25000,'Проверка питания не ответила за 25 секунд. Нажмите «Повторить проверку».')
   .then(state=>{setStatus(state);setError(state.ok?'':state.error||'Не удалось проверить питание.')})
   .catch(e=>setError((e as Error).message)).finally(()=>{setChecking(false);reading.current=null});
  reading.current=task;return task;
 }
 useEffect(()=>{void refresh();const check=()=>{if(!document.hidden)void refresh()};window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);return()=>{window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check)}},[native]);
 useEffect(()=>{if(error||(!busy&&!status?.running))return;const timer=setInterval(()=>void refresh(),2000);return()=>clearInterval(timer)},[busy,status?.running,error]);
 const selected=plans.find(plan=>plan.id===value);
 const current=plans.find(plan=>plan.guid&&plan.guid===status?.power?.toLowerCase()&&status.plans?.[plan.id]!==false);
 const alreadyActive=!!selected?.guid&&status?.power?.toLowerCase()===selected.guid;
 const running=busy||!!status?.running&&!error;
 const available=status?.plans?.[value]!==false;
 const wrongVersion=mismatch||!!status?.windows&&status.windows.version!==version;
 const blocked=!native||running||checking||!status?.ok||!!error||wrongVersion;
 const disabled=blocked||!selected||value==='keep'||alreadyActive||!available||!!status?.needsRecovery;
 const canRestore=!!(status?.active||status?.needsRecovery);
 async function execute(restore=false){
  if(restore?blocked||!canRestore:disabled)return;
  setBusy(true);setError('');setFailure('');setMessage('');
  try{
   const result=restore?await window.lagophone!.restorePowerOptimization():await window.lagophone!.optimize({scope:'power',profile:'basic',power:value,game:'none',sysmain:false,uses:Object.fromEntries(catalog.features.map(feature=>[feature.id,true])),selected:['power']},version);
   operationCue(result);
   if(result.cancelled)setMessage('Действие отменено.');
   else if(result.ok){
    if(restore){setMessage('Исходный план питания восстановлен.');onChange('keep')}
    else if(result.noChanges)setMessage(result.report.find(row=>row.id==='power')?.message||'План не изменён.');
    if(result.reportWarning)setMessage('План проверен. Копию отчёта сохранить не удалось. Повторять действие не нужно.');
   }else setFailure(result.error||result.report.find(row=>row.status==='error')?.message||(restore?'Не удалось вернуть исходный план питания.':'Не удалось применить план питания.'));
  }catch(e){playCue('error');setFailure((e as Error).message)}finally{
   if(reading.current)await reading.current;
   await refresh();setBusy(false);onCompleted();
  }
 }
 const phase=status?.operation?.phase;
 const buttonLabel=running?(status?.operation?.mode&&status.operation.mode!=='power'?'Дождитесь текущей операции':phase==='confirmation'?'Ожидание подтверждения…':phase==='windows'?'Windows применяет план…':'Подготовка плана питания…'):checking?'Проверка питания…':alreadyActive?'План уже активен':'Применить только питание';
 return <section className="power-first" aria-label="План питания">
  <div>
   <span className="eyebrow">РЕЖИМ РАБОТЫ ПК</span>
   <h2><Zap size={22}/>План питания</h2>
   <p>Применяется отдельно. Ранее установленные твики сохраняются.</p>
   {native&&status?.ok&&status.power&&!error&&<p className="power-current" role="status">Сейчас действует <strong>{current?.name||'Другой план Windows'}</strong></p>}
  </div>
  <div>
   <select aria-label="План питания" aria-describedby="plan-description" value={value} disabled={running} onChange={event=>{onChange(event.target.value);setMessage('');setFailure('')}}>
    {plans.map(plan=><option key={plan.id} value={plan.id} disabled={plan.id!=='keep'&&status?.plans?.[plan.id]===false}>{plan.name}{status?.plans?.[plan.id]===false?' — недоступен на этом ПК':''}</option>)}
   </select>
   <small id="plan-description">{selected?.detail}</small>
   <button className="button primary" disabled={disabled} onClick={()=>void execute()}>
    {running||checking?<LoaderCircle className="spin" size={16}/>:alreadyActive?<CheckCircle2 size={16}/>:<Zap size={16}/>}<span>{buttonLabel}</span>
   </button>
   {wrongVersion&&<p role="alert">Выберите установленную версию Windows.</p>}
   {message&&<p className="power-message" role="status">{message}</p>}
   {(error||failure)&&<div className="power-error" role="alert">
    <p><Info size={14}/>{error||failure}</p>
    <button className="button secondary" disabled={running||checking} onClick={()=>{setFailure('');void refresh()}}>Повторить проверку</button>
   </div>}
   {canRestore&&<div className="power-restore">
    <p>{status?.needsRecovery?'Предыдущее изменение питания прервано. ':''}GTM PC вернёт план, действовавший до первого изменения, и удалит созданные копии.</p>
    <button className="button secondary" disabled={blocked} onClick={()=>void execute(true)}><Undo2 size={15}/>Вернуть исходный план</button>
   </div>}
  </div>
 </section>;
}
