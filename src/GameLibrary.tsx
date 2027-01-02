import {useCallback,useEffect,useRef,useState} from 'react';
import {Check,CheckCircle2,CircleAlert,Cpu,Expand,FolderOpen,Gamepad2,LoaderCircle,Monitor,Plus,RefreshCw,Search,Trash2,X} from 'lucide-react';
import catalog from '../shared/optimization.json';
import {withTimeout} from '../shared/optimization-view.mjs';
import type {OptimizationResult,OptimizationStatus} from './Optimization';
import {operationCue,playCue} from './sounds';
import dota from '../assets/games/dota2.svg';
import cs2 from '../assets/games/cs2.svg';
import pubg from '../assets/games/pubg.svg';
import valorant from '../assets/games/valorant.svg';
import './game-library.css';
import {GameProfileEditor,SteamLaunch,GamePower} from './GameProfile';
import type {System} from './main';
import {GameDriver} from './GameTools';
import {BackgroundCheck} from './WindowsExtras';

type Game=NonNullable<OptimizationStatus['savedGames']>[number]&{selected?:string[]};
type Props={
  system:System;native:boolean;active:boolean;version:'10'|'11';mismatch:boolean;
  onCompleted:()=>void;activityRequest?:{game?:string;request:number};
};
const marks:Record<string,string>={dota2:dota,cs2,pubg,valorant};
const fileKey=(path:string)=>path.replaceAll('\\','/').toLowerCase();
const fileName=(path:string)=>path.split(/[\\/]/).at(-1)?.replace(/\.exe$/i,'')||'Игра';
const title=(game:Game)=>catalog.games.find(item=>item.id===game.id)?.name||fileName(game.gamePath);
const friendlyError=(error:unknown)=>String((error as Error)?.message||error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
function profileState(game:Game,status:OptimizationStatus|null){
  const targets=status?.appliedTargets?.filter(t=>t.gamePath&&fileKey(t.gamePath)===fileKey(game.gamePath))||[];
  const build=status?.windows?.build||17134;
  const selected=game.selected||['game-priority',...(build>=17134?['game-gpu']:[]),...(build>=15063?['game-fullscreen']:[])];
  const enabled=(id:string)=>selected.includes(id)&&targets.some(t=>t.id===id&&t.enabled)&&!targets.some(t=>t.id===id&&!t.enabled);
  const gpuSupported=build>=17134,fullscreenSupported=build>=15063;
  const fullscreen=enabled('game-fullscreen');
  const cpu=enabled('game-priority'),gpu=enabled('game-gpu');
  return {cpu,gpu,gpuSupported,fullscreen,fullscreenSupported,watch:!selected.length,ready:game.available!==false&&selected.every(enabled)};
}

export function GameLibrary({system,native,active,version,mismatch,onCompleted,activityRequest}:Props){
  const [editor,setEditor]=useState<{game:Game;add:boolean}|null>(null);
  const [status,setStatus]=useState<OptimizationStatus|null>(null);
  const [error,setError]=useState(''),[note,setNote]=useState('');
  const [checking,setChecking]=useState(false),[busy,setBusy]=useState('');
  const [driverCard,setDriverCard]=useState(''),[driverBusy,setDriverBusy]=useState(false);
  const [query,setQuery]=useState(''),[highlight,setHighlight]=useState('');
  const lock=useRef(false),revision=useRef(0),lastVisit=useRef(0);
  const grid=useRef<HTMLDivElement>(null);

  const refresh=useCallback(async()=>{
    if(!native)return null;
    const token=++revision.current;
    setChecking(true);
    try{
      const data=await withTimeout(window.lagophone!.gameOptimizationStatus(),25000,'Проверка затянулась. Повторите её через минуту.');
      if(!data.ok)throw Error(data.error||'Не удалось проверить библиотеку.');
      if(token===revision.current){setStatus(data);setError('')}
      return data;
    } catch(e){
      if(token===revision.current)setError(friendlyError(e));
      return null;
    } finally {if(token===revision.current)setChecking(false)}
  },[native]);

  useEffect(()=>{
    if(!active||!native)return;
    const check=()=>{if(!document.hidden&&!lock.current)void refresh()};
    check();
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{
      window.removeEventListener('focus',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[native,active,refresh]);
  useEffect(()=>{
    if(!active||!status?.running||error||busy||checking)return;
    const timer=setTimeout(()=>void refresh(),2000);
    return ()=>clearTimeout(timer);
  },[active,status?.running,busy,checking,error,refresh]);
  useEffect(()=>{
    if(driverBusy||!active||!activityRequest?.game||(!status&&!error&&native)||busy||lastVisit.current===activityRequest.request)return;
    lastVisit.current=activityRequest.request;
    setQuery('');setHighlight(activityRequest.game);
  },[active,activityRequest,status,busy,error,native,driverBusy]);
  useEffect(()=>{
    if(!active||!highlight||checking||busy)return;
    const frame=requestAnimationFrame(()=>{
      const card=Array.from(grid.current?.querySelectorAll<HTMLElement>('[data-game-id]')||[]).find(e=>e.dataset.gameId===highlight);
      const target=card||document.querySelector<HTMLElement>('.page-title h1');
      target?.setAttribute('tabindex','-1');
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:'nearest'});
      setHighlight('');
    });
    return ()=>cancelAnimationFrame(frame);
  },[active,highlight,checking,busy]);

  const games=status?.savedGames||[];
  const filtered=games.filter(game=>(title(game)+' '+game.gamePath).toLowerCase().includes(query.trim().toLowerCase()));
  const unavailable=driverBusy||!native||mismatch||!!busy||checking||!!status?.running||!!error||!status?.ok;
  const locked=unavailable||!!status?.needsRecovery;
  const build=status?.windows?.build||17134;
  const profileIds=catalog.steps.filter(step=>step.special==='game'&&step.minBuild<=build).map(step=>step.id);
  async function act(action:'add'|'edit'|'repair'|'remove'|'recover',game?:Game,selected?:string[]){
    if(lock.current||unavailable||(status?.needsRecovery&&action!=='recover'))return;
    lock.current=true;
    setNote('');setHighlight('');setBusy(action==='add'?'Выберите EXE игры…':'Проверяем профиль…');
    let modified=false;
    try{
      const api=window.lagophone!;
      if(action==='add'&&!game){
        const choice=await api.chooseOtherGame();
        if(!choice)return;
        game=choice;
        if(choice.existing||games.some(item=>fileKey(item.gamePath)===fileKey(choice.gamePath))){
          setQuery('');setHighlight(choice.id);setNote('Эта игра уже есть в библиотеке.');
          await refresh();
          return;
        }
        setEditor({game:choice,add:true});return;
      }
      setBusy(action==='remove'?'Возвращаем настройки игры…':'Подтвердите изменения и дождитесь ответа Windows…');
      modified=true;
      let result:OptimizationResult;
      if(action==='recover')result=await api.restoreGameOptimization();
      else if(action==='remove')result=await api.removeGame(game!.id);
      else result=await api.optimize({
        scope:'game',profile:'basic',power:'keep',game:game!.id,sysmain:false,
        uses:Object.fromEntries(catalog.features.map(feature=>[feature.id,true])),selected:selected||game!.selected||profileIds
      },version);
      if(result.cancelled){if(result.driverRestored)await refresh();if(result.driverRestored)setDriverCard('');setNote(result.driverRestored?'Игра осталась в библиотеке. Настройка NVIDIA отменена.':'Действие отменено.');return}
      if(!result.ok){
        await refresh();
        setNote(result.error||'Не удалось изменить профиль. Проверьте его состояние.');
        playCue('error');return;
      }
      if(action==='remove'){
        if(driverCard===game!.id)setDriverCard('');
        // Windows already verified the rollback. Do not start a second worker
        // just to enumerate every other game. Recheck on the next visit.
        const removed=game!;
        setStatus(previous=>{
          if(!previous)return previous;
          const savedGames=previous.savedGames?.filter(item=>item.id!==removed.id)||[];
          return {...previous,active:savedGames.length>0,savedGames,
            appliedTargets:previous.appliedTargets?.filter(target=>target.gamePath!==removed.gamePath)};
        });
        setNote(result.report.some(row=>row.status==='skipped')?'Игра убрана. Ручные изменения сохранены.':'Игра убрана из библиотеки. Файлы остались на диске.');
        if(result.reportWarning)setNote(s=>s+' Не удалось сохранить копию отчёта.');
        operationCue(result);return;
      }
      setBusy('Проверяем сохранённые настройки…');
      const current=await refresh();
      if(!current)return;
      if(action==='add'||action==='edit'||action==='repair'){
        const saved=current.savedGames?.find(item=>item.id===game!.id);
        if(!saved){setNote('Не удалось подтвердить сохранение. Обновите библиотеку.');playCue('error');return}
        setQuery('');setHighlight(saved.id);
        if(!profileState(saved,current).ready){
          setNote('Профиль сохранён частично. Закройте игру и проверьте настройки ещё раз.');
          playCue('error');return;
        }
        setNote('watchWarning' in result&&typeof result.watchWarning==='string'?result.watchWarning:profileState(saved,current).watch?'Наблюдение без игровых твиков. Для замеров включите статистику FPS.':action==='edit'?'Профиль сохранён. Перезапустите игру.':title(saved)+(action==='add'?' добавлена. Профиль будет действовать при следующих запусках.':' — настройки восстановлены.'));
      }else setNote('Восстановление завершено.');
      if(result.reportWarning)setNote(s=>s+' Не удалось сохранить копию отчёта.');
      operationCue(result);
    } catch(e){
      if(modified)await refresh();
      setNote(friendlyError(e));playCue('error');
    } finally {
      lock.current=false;setBusy('');
      if(modified)onCompleted();
    }
  }

  return <section className="game-library" aria-label="Игровые профили">
    <div className="library-toolbar">
      <p>Выберите EXE игры и настройте профиль Windows или добавьте игру только для наблюдения за FPS.</p>
      <div>
        <button className="button secondary" aria-label="Проверить игровые профили" title="Проверить игровые профили" disabled={!native||!!busy||checking||driverBusy} onClick={()=>{setNote('');void refresh()}}>
          <RefreshCw className={checking?'spin':''} size={16}/>
        </button>
        <button className="button primary" disabled={locked} onClick={()=>void act('add')}><Plus size={17}/>Добавить игру</button>
      </div>
    </div>
    {editor&&<GameProfileEditor {...editor} name={title(editor.game)} supported={profileIds} onClose={()=>setEditor(null)}
      onSave={selected=>{if(locked)return;setEditor(null);void act(editor.add?'add':'edit',editor.game,selected)}}/>}
    {native&&active&&<GamePower id={null} version={version} locked={locked}/>}
    {!native&&<p className="library-feedback">Выбрать файл и применить профиль можно в приложении для Windows.</p>}
    {status?.needsRecovery&&<div className="library-recovery" role="alert">
      <CircleAlert size={20}/><span>Настройка игры прервалась. Завершите восстановление перед изменением библиотеки.</span>
      <button className="button secondary" disabled={unavailable} onClick={()=>void act('recover')}>{status.removingGame?'Завершить удаление':'Восстановить'}</button>
    </div>}
    {(error||busy||note||status?.running||checking&&!status)&&<div className="library-feedback" role="status">
      {(busy||checking||status?.running&&!error)&&<LoaderCircle className="spin" size={16}/>}
      {busy||error||note||(status?.running?'Дождитесь окончания операции Windows.':'Проверяем игровые профили…')}
    </div>}
    {!games.length&&!error&&(!native||status&&!status.running&&!status.needsRecovery)&&<div className="library-empty">
      <div><Gamepad2 size={37} strokeWidth={1.6}/></div>
      <h2>Здесь появятся ваши игры</h2>
      <p>Нажмите «Добавить игру», выберите файл .exe и подтвердите изменения. Если вы уже настраивали игры в GTM PC, их профили появятся автоматически.</p>
    </div>}
    {games.length>0&&<>
      <div className="library-heading">
        <h2>Мои игры <span>{games.length}</span></h2>
        {(games.length>4||query)&&<div className="search"><Search size={16}/><input disabled={driverBusy} aria-label="Поиск игр" placeholder="Название или путь" value={query} onChange={e=>{setQuery(e.target.value);setHighlight('')}}/>{query&&<button disabled={driverBusy} aria-label="Очистить поиск игр" onClick={()=>setQuery('')}><X size={14}/></button>}</div>}
      </div>
      <div ref={grid} className="library-grid">
        {filtered.map(game=>{
          const {ready,watch,gpu,cpu,gpuSupported,fullscreen,fullscreenSupported}=profileState(game,status);
          const missing=game.available===false;
          const verified=!error&&!status?.running&&!status?.needsRecovery;
          const label=missing?'Файл не найден':!verified?'Требует проверки':watch?'Только наблюдение':ready?'Оптимизирована':'Настройки изменились';
          return <article className="library-game" data-game-id={game.id} key={game.id} tabIndex={-1} aria-label={title(game)}>
            <div className="library-game-title">
              <div aria-hidden="true">{marks[game.id]?<img src={marks[game.id]} alt=""/>:<Gamepad2 size={24}/>}</div>
              <div><h3>{title(game)}</h3><span data-ready={verified&&ready}>{verified&&ready?<CheckCircle2 size={14}/>:<CircleAlert size={14}/>}{label}</span></div>
              <button className="library-remove" disabled={locked} title="Убрать из библиотеки" aria-label={'Убрать из библиотеки '+title(game)} onClick={()=>void act('remove',game)}><Trash2 size={16}/></button>
            </div>
            <p className="library-path" title={game.gamePath}>{game.gamePath}</p>
            <div className="library-rules">
              <span title="Высокий приоритет процесса"><Cpu size={15}/>CPU{verified&&cpu&&<Check size={14} aria-label="Действует"/>}</span>
              {gpuSupported&&<span title="Предпочтение производительной видеокарты"><Monitor size={15}/>GPU{verified&&gpu&&<Check size={14} aria-label="Действует"/>}</span>}
              {fullscreenSupported&&<span title="Оптимизация во весь экран отключена для выбранного EXE"><Expand size={15}/>Полный экран{verified&&fullscreen&&<Check size={14} aria-label="Действует"/>}</span>}
            </div>
            {missing?<p className="library-missing">Если игру перенесли, уберите карточку и добавьте EXE из новой папки.</p>:!ready&&verified&&<button className="button secondary library-repair" disabled={locked} onClick={()=>void act('repair',game)}><RefreshCw size={14}/>Восстановить профиль</button>}
            {!missing&&<button className="button secondary game-edit-profile" disabled={locked} onClick={()=>setEditor({game,add:false})}>Изменить профиль</button>}
            <SteamLaunch game={game}/>
            <GamePower id={game.id} version={version} locked={locked}/>
            <GameDriver system={system} game={game} name={title(game)} version={version}
              locked={locked&&!(status?.needsRecovery&&!unavailable&&game.driverManaged)}
              opened={driverCard===game.id} onToggle={()=>setDriverCard(driverCard===game.id?'':game.id)}
              onBusy={value=>{lock.current=value;setDriverBusy(value)}}
              onChange={managed=>{
                setStatus(old=>old&&({...old,savedGames:old.savedGames?.map(row=>row.id===game.id?{...row,driverManaged:managed}:row)}));
                onCompleted();
              }}/>
          </article>;
        })}
      </div>
      {!filtered.length&&<p className="library-feedback">По этому запросу игр нет.</p>}
    </>}
    {native&&<BackgroundCheck locked={mismatch||!!busy||driverBusy}/>}
    <div className="library-footnote"><FolderOpen size={16}/><p>Настройки CPU, GPU и экрана работают и при закрытом GTM PC. Приоритет общий для файлов с одинаковым именем. Удаление карточки возвращает прежние настройки и оставляет файлы игры на диске.</p></div>
  </section>;
}
