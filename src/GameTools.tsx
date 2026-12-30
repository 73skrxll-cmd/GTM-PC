import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,CheckCircle2,ChevronDown,Copy,LoaderCircle,SlidersHorizontal,Undo2,Zap} from 'lucide-react';
import type {DriverProfile} from './bridge';
import type {System} from './main';
import {BackgroundCheck,SettingsLink} from './WindowsExtras';
import {graphicsAdapters} from '../shared/graphics-adapters.mjs';
import {playCue} from './sounds';
import './game-tools.css';

type Common={system:System;version:'10'|'11';locked:boolean};
type DriverAction='inspect'|'apply'|'restore'|'forget';
function explain(error:unknown){
 return String((error as Error)?.message||error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
}

export function GameTools({system,version,locked}:Common){
 const [error,setError]=useState('');
 const windowed=system.version==='11'&&Number(system.build)>=22621;
 const startup=Number(system.build)>=17134;
 async function open(action:'graphics'|'startup'){
  setError('');
  try{await window.lagophone!.gameTool(action,null,version)}
  catch(e){setError(explain(e));playCue('error')}
 }
 if(!windowed&&!startup)return null;
 return <><BackgroundCheck locked={locked}/><details className="game-settings">
  <summary><SlidersHorizontal size={16}/>Настройки Windows для игр<ChevronDown size={16}/></summary>
  {windowed&&<div>
   <div><h3>Оптимизация для игр в оконном режиме</h3>
   <p>В разделе «Графика» проверьте этот параметр для игр DirectX 10 и 11 в окне или без рамки. Он может уменьшить задержку. После изменения перезапустите игру.</p></div>
   <button className="button secondary" disabled={locked} onClick={()=>void open('graphics')}>Графика<ArrowUpRight size={14}/></button>
  </div>}
  {startup&&window.lagophone?.settingsPage&&<div>
   <div><h3>Тихий режим во время игры</h3><p>{Number(system.build)>=22621?'Включите «Не беспокоить» автоматически для игр.':'Откройте «Фокусировку внимания» и включите правило «Когда я играю».'} Оставьте будильники и нужные контакты в исключениях. После выхода из игры проверьте, что уведомления вернулись.</p></div>
   <SettingsLink version={version} route="quiet" disabled={locked}>Уведомления</SettingsLink>
  </div>}
  {startup&&<div>
   <div><h3>Автозагрузка</h3><p>Оставьте только нужные при входе приложения. Проверьте лаунчеры и мессенджеры. Сохраните защиту Windows и программы управления устройствами.</p></div>
   <button className="button secondary" disabled={locked} onClick={()=>void open('startup')}>Автозагрузка<ArrowUpRight size={14}/></button>
  </div>}
  {error&&<p role="alert">{error}</p>}
 </details></>;
}

type Game={id:string;gamePath:string;available?:boolean;driverManaged?:boolean};
type Props=Common&{game:Game;name:string;opened:boolean;onToggle:()=>void;
 onBusy:(busy:boolean)=>void;onChange:(managed:boolean)=>void};
export function GameDriver({system,game,name,version,locked,opened,onToggle,onBusy,onChange}:Props){
 const [data,setData]=useState<DriverProfile|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [note,setNote]=useState<{panel:'nvidia'|'amd';text:string}|null>(null);
 const request=useRef(0);
 const adapters=graphicsAdapters(system);
 const nvidia=adapters.nvidia||!!game.driverManaged;
 const available=game.available!==false;
 const amd=adapters.amd&&available;
 async function change(action:DriverAction){
   const token=++request.current,write=action!=='inspect';
   if(write)onBusy(true);
   setBusy(true);setError('');setNote(null);
   try{
    const result=await window.lagophone!.gameDriver(action,game.id,version);
    if(request.current!==token||'cancelled' in result)return;
    setData(result);
    if(write){onChange(result.managed);playCue('confirm')}
   }catch(e){
    if(request.current===token){setData(null);setError(explain(e));if(write)playCue('error')}
   }finally{
    if(request.current===token)setBusy(false);
    if(write)onBusy(false);
   }
 }
 useEffect(()=>{
   setData(null);setError('');setBusy(false);setNote(null);
   if(opened&&nvidia)void change('inspect');
   return ()=>{++request.current};
 },[opened,game.id,game.gamePath,version,nvidia]);
 async function open(action:'amd'|'copy',panel:'nvidia'|'amd'){
   setNote(null);
   try{await window.lagophone!.gameTool(action,game.id,version);if(action==='copy')setNote({panel,text:'Путь скопирован.'})}
   catch(e){setNote({panel,text:explain(e)});playCue('error')}
 }
 if(!nvidia&&!amd)return null;
 const controls=locked||busy;
 const manual=data?.state==='conflict'||data?.state==='external';
 const copyPath=(panel:'nvidia'|'amd')=><button className="button secondary" disabled={controls} onClick={()=>void open('copy',panel)}><Copy size={14}/>Скопировать путь</button>;
 return <div className="game-driver">
  <button className="driver-toggle" aria-expanded={opened} disabled={locked} onClick={onToggle} aria-label={'Настройки драйвера · '+name}>
    <SlidersHorizontal size={14}/> {nvidia&&amd?'Настройки драйверов':nvidia?'Профиль NVIDIA':'Профиль AMD'}
    {game.driverManaged&&<CheckCircle2 size={14} aria-label="Есть сохранённая настройка NVIDIA"/>}<ChevronDown size={15}/>
  </button>
  {opened&&<div className="driver-options">
   {nvidia&&<div>
    <h4>Питание NVIDIA{data?.profileName&&<> · <bdi>{data.profileName}</bdi></>}</h4>
    {busy?<p role="status"><LoaderCircle className="spin" size={14}/> Проверяем профиль…</p>:
     error?<p role="alert">{error}</p>:<p role="status">{data?.message}</p>}
    {data?.applications&&data.applications.length>1&&<details className="driver-scope">
     <summary>Режим общий для всех EXE профиля ({data.applications.length})<ChevronDown size={14}/></summary>
     <ul>{data.applications.map((exe,index)=><li key={index}><bdi>{exe}</bdi></li>)}</ul>
    </details>}
    {manual&&<p>Панель управления NVIDIA → Управление параметрами 3D → Программные настройки</p>}
    <div className="driver-actions">
     {manual&&available&&copyPath('nvidia')}
     {data?.state==='available'&&available&&<button className="button secondary" disabled={controls} onClick={()=>void change('apply')}><Zap size={14}/>Макс. производительность</button>}
     {data?.managed&&data.state!=='unsupported'&&data.state!=='conflict'&&<button className="button secondary" disabled={controls} onClick={()=>void change('restore')}><Undo2 size={14}/>Вернуть настройки NVIDIA</button>}
     {data?.managed&&data.state==='unsupported'&&<button className="button secondary" disabled={controls} onClick={()=>void change('forget')}>Удалить запись без отката</button>}
     {(error||data?.state!=='available')&&!busy&&<button className="driver-recheck" disabled={controls} onClick={()=>void change('inspect')}>Проверить ещё раз</button>}
    </div>
    {note?.panel==='nvidia'&&<p role="status">{note.text}</p>}
   </div>}
   {amd&&<div>
    <h4>AMD Software · Adrenalin</h4>
    <p>Выберите «Игры» и добавьте EXE этой игры. В её профиле проверьте, не ограничивает ли Radeon Chill частоту кадров. Сравните результат при одинаковых настройках графики.</p>
    <div className="driver-actions">
     {copyPath('amd')}
     <button className="button secondary" disabled={controls} onClick={()=>void open('amd','amd')}>AMD Software<ArrowUpRight size={14}/></button>
    </div>
    {note?.panel==='amd'&&<p role="status">{note.text}</p>}
   </div>}
  </div>}
 </div>;
}
