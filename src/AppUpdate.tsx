import {useEffect,useRef,useState} from 'react';
import {Download,RefreshCw} from 'lucide-react';
import {version} from '../package.json';

export type UpdateState={
 phase:'idle'|'unsupported'|'checking'|'available'|'downloading'|'ready'|'installing'|'current'|'error';
 version?:string; size?:number; percent?:number; message?:string;
};
export function AppUpdate(){
 const api=window.lagophone;
 const [state,setState]=useState<UpdateState>({phase:'idle'});
 const sequence=useRef(0);
 async function request(action:'status'|'check'|'download'|'cancel'|'install'){
  const id=++sequence.current;
  try{
   const next=await api?.updateApp?.(action);
   if(next&&sequence.current===id)setState(next);
  }catch{
   if(sequence.current===id)setState({phase:'error',message:'Не удалось проверить обновление. Повторите попытку.'});
  }
 }
 useEffect(()=>{
  if(!api?.updateApp)return;
  const unsubscribe=api.onAppUpdate?.(value=>{sequence.current++;setState(value)});
  void request('status');
  return ()=>{sequence.current++;unsubscribe?.()};
 },[api]);
 if(!api?.updateApp)return null;
 const {phase,percent}=state;
 const checking=phase==='checking',downloading=phase==='downloading';
 const label=checking||downloading?'Отменить':phase==='available'?'Скачать':phase==='ready'?'Обновить и перезапустить':phase==='installing'?'Установка…':'Проверить';
 const message=state.message||({
  idle:'Проверить, есть ли новая версия GTM PC.',checking:'Проверяем выпуски на GitHub…',
  unsupported:'Встроенное обновление доступно в переносной сборке Windows x64.',
  available:'Доступна версия '+state.version+' · '+Math.ceil((state.size||0)/1048576)+' МБ. Подпись выпуска проверена.',
  downloading:'Загрузка версии '+state.version+' · '+percent+' %',
  ready:'Версия '+state.version+' проверена. Перезапустится только GTM PC. Настройки и игры сохранятся.',
  installing:'Подготавливаем перезапуск GTM PC…',current:'У вас последняя версия.',error:'Обновление недоступно.'
 })[phase];
 return <section className="settings-row app-update" aria-label="Обновление GTM PC">
  <div>{downloading?<Download size={20}/>:<RefreshCw className={checking?'spin':''} size={20}/>}
   <span><b>Обновление GTM PC · {version}</b><small role="status">{message}</small>
   {downloading&&<progress value={percent} max={100} aria-label="Загрузка GTM PC"/>}</span>
  </div>
  {phase!=='unsupported'&&<button className={'button '+(phase==='ready'?'primary':'secondary')} disabled={phase==='installing'}
   onClick={()=>void request(checking||downloading?'cancel':phase==='available'?'download':phase==='ready'?'install':'check')}>{label}</button>}
 </section>;
}
