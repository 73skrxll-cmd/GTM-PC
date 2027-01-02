import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowDownToLine,CheckCircle2,Download,RefreshCw,X} from 'lucide-react';
import {version} from '../package.json';
import './update.css';

export type UpdateState={
 phase:'idle'|'unsupported'|'checking'|'available'|'downloading'|'ready'|'installing'|'current'|'error';
 action?:Action; version?:string; size?:number; percent?:number; retry?:boolean; message?:string;
};
type Action='status'|'check'|'download'|'cancel'|'install';
const dismissedKey='gtm-update-postponed';
function postponed(){
 try{return localStorage.getItem(dismissedKey)}catch{return null}
}

// The header and settings use one subscription, even if a dialog closes mid-transfer.
export function useAppUpdate(active:boolean){
 const api=window.lagophone;
 const [state,setState]=useState<UpdateState>({phase:'idle'});
 const [initialized,setInitialized]=useState(false);
 const [manual,setManual]=useState(false);
 const [hidden,setHidden]=useState(postponed);
 const sequence=useRef(0),lastCheck=useRef(0);
 const request=useCallback(async(action:Action)=>{
  if(!api?.updateApp)return;
  if(action==='check')lastCheck.current=Date.now();
  const id=++sequence.current;
  try{
   const next=await api.updateApp(action);
   if(next&&sequence.current===id)setState(next);
  }catch{
   if(sequence.current===id)setState({phase:'error',action,message:'Не удалось проверить обновление. Повторите попытку.'});
  }
 },[api]);
 useEffect(()=>{
  if(!api?.updateApp)return;
  let live=true;
  const off=api.onAppUpdate?.(value=>{sequence.current++;setState(value)});
  void request('status').then(()=>{if(live)setInitialized(true)});
  return ()=>{live=false;sequence.current++;off?.()};
 },[api,request]);
 const {phase}=state;
 const checkedKey='gtm-last-check-'+version;
 useEffect(()=>{
  try{
   if(phase==='current')localStorage.setItem(checkedKey,String(Date.now()));
   else if(phase==='available')localStorage.removeItem(checkedKey);
  }catch{}
 },[phase,checkedKey]);
 let prior='';
 if(phase==='error'&&(!state.action||state.action==='check')){
  try{
   const at=Number(localStorage.getItem(checkedKey));
   if(at>0&&at<=Date.now())prior=' По проверке от '+new Date(at).toLocaleString('ru-RU')+' версия '+version+' была последней.';
  }catch{}
 }

 useEffect(()=>{
  if(!active||!initialized||!['idle','current','available','error'].includes(phase))return;
  const check=()=>{
   if(document.hidden||!navigator.onLine)return;
   const now=Date.now(),elapsed=now-lastCheck.current;
   if(lastCheck.current&&elapsed>=0&&elapsed<(phase==='error'?15:60)*60000)return;
   void request('check');
  };
  const timer=setTimeout(check,2200),interval=setInterval(check,60000);
  document.addEventListener('visibilitychange',check);
  window.addEventListener('online',check);
  return ()=>{
   clearTimeout(timer);clearInterval(interval);
   document.removeEventListener('visibilitychange',check);
   window.removeEventListener('online',check);
  };
 },[active,initialized,phase,request]);
 const hasUpdate=!!state.version&&['available','downloading','ready','installing'].includes(phase);
 const visible=manual||(hasUpdate&&state.version!==hidden);
 function hide(){
  setManual(false);
  if(!state.version)return;
  setHidden(state.version);
  try{localStorage.setItem(dismissedKey,state.version)}catch{}
 }
 function toggle(){
  if(visible){hide();return}
  setManual(true);
  if(['idle','error','current'].includes(phase))void request('check');
 }
 const checking=phase==='checking',downloading=phase==='downloading';
 const label=checking||downloading?'Отменить':phase==='available'?'Скачать':phase==='ready'?(state.retry?'Повторить установку':'Обновить и перезапустить'):phase==='installing'?'Установка…':'Проверить';
 const message=state.message?state.message+prior:({
  idle:'Проверяем новые версии при открытии и каждый час.',checking:'Проверяем выпуски на GitHub…',
  unsupported:'Встроенное обновление доступно в переносной сборке Windows x64.',
  available:'Версия '+state.version+' · '+Math.ceil((state.size||0)/1048576)+' МБ. Можно продолжать работу во время загрузки.',
  downloading:'Загрузка версии '+state.version+' · '+state.percent+' %',
  ready:'Версия '+state.version+' проверена. Перезапустится только GTM PC. Настройки и игры сохранятся.',
  installing:'Подготавливаем перезапуск GTM PC…',current:'У вас последняя версия.',error:'Обновление недоступно.'
 })[phase];
 const act=()=>{
  if(phase==='available'||phase==='ready'||phase==='downloading')setManual(true);
  void request(checking||downloading?'cancel':phase==='available'?'download':phase==='ready'?'install':'check');
 };
 return {state,visible,hide,toggle,hasUpdate,label,message,act,supported:!!api?.updateApp&&phase!=='unsupported'};
}
type Props={update:ReturnType<typeof useAppUpdate>};
function ActionButton({update:u}:Props){
 return <button className={'button '+(['available','ready'].includes(u.state.phase)?'primary':'secondary')}
   disabled={u.state.phase==='installing'} onClick={u.act}>{u.state.phase==='available'&&<Download size={15}/>}{u.label}</button>;
}
function Recovery({update:u}:Props){
 return u.state.retry?<button type="button" className="sensor-link" onClick={()=>void window.lagophone?.open('releases')}>Открыть выпуски на GitHub</button>:null;
}
function Progress({update:{state}}:Props){
 return state.phase==='downloading'?<progress value={state.percent} max={100} aria-label="Загрузка GTM PC"/>:null;
}
export function UpdateTrigger({update:u}:Props){
 if(!u.supported)return null;
 const {phase,percent}=u.state;
 return <button className="update-trigger" data-highlight={u.hasUpdate} onClick={u.toggle}
   aria-expanded={u.visible} aria-controls="app-update-notice" title={'GTM PC '+version+' · '+u.message}>
   <ArrowDownToLine size={16}/><span>{phase==='downloading'?percent+' %':phase==='ready'?'Установить':u.hasUpdate?'Обновить':'Обновления'}</span>
 </button>;
}
export function UpdateNotice({update:u}:Props){
 const {phase}=u.state;
 if(!u.supported||!u.visible)return null;
 const title=({idle:'Обновления GTM PC',unsupported:'Обновления GTM PC',checking:'Проверяем обновления',
  current:'У вас последняя версия',available:'Вышло обновление GTM PC',downloading:'Скачиваем обновление',
  ready:u.state.retry?'Не удалось запустить установку':'Обновление готово к установке',installing:'Обновляем GTM PC',error:u.state.action==='download'?'Загрузка прервана':u.state.action==='install'?'Установка прервана':'Не удалось проверить версию'})[phase];
 const Icon=phase==='ready'||phase==='current'?CheckCircle2:phase==='checking'?RefreshCw:Download;
 return <section className="update-notice" id="app-update-notice" aria-label="Обновление GTM PC" data-highlight={u.hasUpdate}>
  <span className="update-symbol"><Icon size={24} className={phase==='checking'?'spin':''}/></span>
  <div className="update-copy">
   <h2 role="status">{title}</h2>
   <p>{phase==='current'?'Установлена версия '+version+'.':u.message}</p><Progress update={u}/><Recovery update={u}/>
  </div>
  <div className="update-buttons"><ActionButton update={u}/>
   {phase==='available'||phase==='ready'?<button className="button secondary" onClick={u.hide}>Позже</button>:null}
   <button className="update-close" aria-label="Свернуть уведомление об обновлении" onClick={u.hide}><X size={17}/></button>
  </div>
 </section>;
}
export function AppUpdate({update:u}:Props){
 if(!window.lagophone?.updateApp)return null;
 return <section className="settings-row app-update" aria-label="Обновление GTM PC">
  <div><RefreshCw className={u.state.phase==='checking'?'spin':''} size={20}/>
   <span><b>Обновление GTM PC · {version}</b><small role="status">{u.message}</small><Progress update={u}/><Recovery update={u}/></span>
  </div>
  {u.supported&&<ActionButton update={u}/>}
 </section>;
}
