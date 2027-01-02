import {useEffect,useRef,useState} from 'react';
import {Copy,X,Zap} from 'lucide-react';
import catalog from '../shared/optimization.json';
import './game-profile.css';

type Version='10'|'11';
type Game={id:string;gamePath:string;selected?:string[]};
export type GamePowerStatus={
  plans:{guid:string;name:string}[];selected?:string;active?:boolean;recovery?:boolean;
  warning?:string;advanced?:{epp:boolean;boost:boolean};
};
const settings=[
  ['game-priority','Высокий приоритет CPU','Действует для всех копий EXE с таким именем. Может мешать другим программам.'],
  ['game-gpu','Производительная видеокарта','Windows отдаст предпочтение более мощной видеокарте для этого EXE.'],
  ['game-fullscreen','Отключить оптимизацию во весь экран','Проверьте плавность и переключение между окнами после перезапуска игры.'],
];

export function GameProfileEditor({game,name,supported,add,onSave,onClose}:{
  game:Game;name:string;supported:string[];add:boolean;onSave:(ids:string[])=>void;onClose:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [picked,setPicked]=useState(()=>supported.filter(id=>!game.selected||game.selected.includes(id)));
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog className="game-profile-editor" aria-labelledby="game-profile-title" ref={dialog} onCancel={onClose}>
    <header><h2 id="game-profile-title">{add?'Добавить игру':'Изменить профиль'}</h2><button aria-label="Закрыть" onClick={onClose}><X size={19}/></button></header>
    <h3>{name}</h3>
    <p>{game.gamePath}</p>
    <div className="profile-controls">
      {settings.map(([id,label,hint])=><label key={id}>
        <input type="checkbox" disabled={!supported.includes(id)} checked={picked.includes(id)} onChange={event=>{
          setPicked(event.target.checked?[...picked,id]:picked.filter(value=>value!==id));
        }}/>
        <span>{label}<small>{supported.includes(id)?hint:'Недоступно в этой сборке Windows.'}</small></span>
      </label>)}
    </div>
    <button className="profile-subtle" disabled={!picked.length} onClick={()=>setPicked([])}>Только наблюдение</button>
    <p>{!picked.length?'Без игровых твиков Windows. Для замеров включите статистику FPS. ':'Выберите один параметр, чтобы проверить его влияние на FPS. '}
      {!add&&'Для снятых галочек GTM PC вернёт исходные значения, если они не менялись вручную. Питание и драйвер настраиваются отдельно.'}</p>
    <footer><button className="button secondary" onClick={onClose}>Отмена</button>
      <button className="button primary" data-save-profile onClick={()=>onSave(supported.filter(id=>picked.includes(id)))}>
        {add?'Добавить':'Сохранить профиль'}
      </button></footer>
  </dialog>;
}

const sourceGames=['cs2','dota2','deadlock'];
export function SteamLaunch({game}:{game:Game}){
 const exe=game.gamePath.split(/[\\/]/).at(-1)?.toLowerCase()||'';
 const id=/^fortniteclient-win64-shipping(?:_eac(?:_eos)?|_be)?\.exe$/.test(exe)?'fortnite':
  catalog.games.find(row=>row.executables.includes(exe))?.id||'';
 const [message,setMessage]=useState(''),[menu,setMenu]=useState(false),[quality,setQuality]=useState(false),[limit,setLimit]=useState('144');
 const epic=id==='fortnite'||id==='pubg'&&/[\\/]Epic Games[\\/]/i.test(game.gamePath);
 const engine=sourceGames.includes(id);
 const launcher=epic?'Epic Games':'Steam';
 const menuOption=menu?' +fps_max_ui 60':'';
 let line='',detail='';
 if(engine){
  line=(id==='dota2'?'-novid ':'')+'-fullscreen +fps_max 0'+menuOption;
  detail=(id==='dota2'?'Пропускает заставку. ':'')+'Запускает игру на весь экран и снимает внутриигровой лимит FPS. Нагрузка и нагрев могут вырасти.';
 }else if(id==='fortnite'){
  line=quality?'-d3d12 -sm6':'-d3d12 -FeatureLevelEs31';
  detail=quality?'DirectX 12 с Shader Model 6 для совместимых видеокарт.':'Режим производительности DirectX 12 снижает детализацию. При первом запуске возможны задержки из-за компиляции шейдеров.';
 }else if(id==='pubg'){
  line='-fullscreen';
  detail='Запрос полноэкранного режима. Если игра его проигнорирует, выберите «Полный экран» в настройках графики PUBG.';
 }else if(id==='apex'){
  line='+fps_max '+limit;
  detail='Лимит FPS в матче. Выберите значение, которое ПК стабильно удерживает.';
 }else return null;
 return <details className="game-profile-details steam-launch" onChange={()=>setMessage('')}>
  <summary>Параметры запуска {launcher}</summary>
  <strong>Рекомендуем эти параметры запуска</strong>
  {engine&&<label><input type="checkbox" checked={menu} onChange={event=>setMenu(event.target.checked)}/> Ограничить только меню до 60 FPS</label>}
  {id==='fortnite'&&<select aria-label="Режим графики Fortnite" value={quality?'sm6':'performance'} onChange={event=>setQuality(event.target.value==='sm6')}>
   <option value="performance">Производительность</option><option value="sm6">Качество · DirectX 12</option>
  </select>}
  {id==='apex'&&<select aria-label="Лимит кадров" value={limit} onChange={event=>setLimit(event.target.value)}>{[60,90,120,144,165,180,240,300].map(n=><option key={n} value={n}>{n} FPS</option>)}</select>}
  <div className="steam-line"><code>{line}</code>
   <button className="button secondary" onClick={async()=>{
    try{await navigator.clipboard.writeText(line);setMessage('Скопировано')}
    catch{setMessage('Выделите строку и нажмите Ctrl+C.')}
   }}><Copy size={14}/>Скопировать</button>
  </div>
  {message&&<p role="status">{message}</p>}
  <p>{detail}</p>
  <p>{epic?'Epic Games → Библиотека → ⋯ у игры → Управление → Параметры запуска.':'Steam → Библиотека → Свойства игры → Общие → Параметры запуска.'} Сохраните прежнюю строку перед заменой.</p>
 </details>;
}

export function GamePower({id,version,locked}:{id:string|null;version:Version;locked:boolean}){
  const [status,setStatus]=useState<GamePowerStatus>();
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false);
  const [chosen,setChosen]=useState(''),[error,setError]=useState('');
  const api=window.lagophone?.gamePower;
  async function perform(action:'status'|'bind'|'recover'|'keep'){
    if(!api||busy)return;
    setBusy(true);setError('');
    try{
      const data=await api(action,id,version,action==='bind'?chosen:undefined);
      setStatus(data);setChosen(data.selected||'');
    }catch(error){setError(String((error as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/,''))}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    if(!api||id&&!open)return;
    let cancelled=false;
    const update=()=>{if(!document.hidden&&!busy)api('status',id,version).then(data=>{
      if(cancelled)return;
      setStatus(data);setChosen(data.selected||'');setError('');
    }).catch(()=>{if(!cancelled&&id)setError('Не удалось проверить планы питания.')})};
    update();
    const timer=!id?setInterval(update,10000):undefined;
    return ()=>{cancelled=true;clearInterval(timer)};
  },[api,id,version,open,busy]);
  if(!api)return null;
  if(!id)return status?.recovery?<div className="library-recovery" role="alert">
    <Zap size={18}/><span>После игры остался временный план питания. Вернуть предыдущий? {error||status.warning}</span>
    <button className="button secondary" disabled={busy||locked} onClick={()=>void perform('keep')}>Оставить</button>
    <button className="button primary" disabled={busy||locked} onClick={()=>void perform('recover')}>Вернуть</button>
  </div>:null;
  return <details className="game-profile-details" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Питание во время игры</summary>
    <p>Пока GTM PC открыт и компьютер подключён к сети. План первой игры действует до выхода из последней игры с привязкой. Ручной выбор имеет приоритет.</p>
    {status&&<>
      <select aria-label="План на время игры" value={chosen} disabled={busy||locked} onChange={e=>setChosen(e.target.value)}>
        <option value="">Не переключать</option>
        {status.selected&&!status.plans.some(row=>row.guid===status.selected)&&<option disabled value={status.selected}>План недоступен</option>}
        {status.plans.map(row=><option key={row.guid} value={row.guid}>{row.name}</option>)}
      </select>
      <button className="button secondary" disabled={locked||busy||status.recovery||chosen===(status.selected||'')} onClick={()=>void perform('bind')}>Сохранить план</button>
      {status.active&&<p>Действует временный план.</p>}
      <p>{status.advanced?'Предпочтение производительности CPU (PERFEPP) — '+(status.advanced.epp?'доступно':'не найдено')+'. Политика ускорения (PERFBOOSTPOL) — '+(status.advanced.boost?'доступна':'не найдена')+'.':'Диагностика параметров CPU недоступна.'}</p>
    </>}
    {(error||status?.warning||busy||!status)&&<p role="status">{error||status?.warning||'Проверяем питание…'}</p>}
    <button className="profile-subtle" disabled={busy} onClick={()=>void perform('status')}>Обновить</button>
  </details>;
}
