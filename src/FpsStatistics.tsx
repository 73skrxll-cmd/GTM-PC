import {useEffect,useRef,useState} from 'react';
import {Activity,ArrowLeftRight,Clock3,FolderPlus,Info,Settings2,X} from 'lucide-react';
import type {FpsState,FpsGame} from './bridge';
import {compareRates,completedSamples,comparisonPair,isEarlier,type FpsSample} from '../shared/fps-comparison.mjs';
import {Benchmark} from './Benchmark';
import './fps-statistics.css';
export function useFps(delayNotice=false){
 const [state,setState]=useState<FpsState|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(false);
 const previous=useRef<boolean|null>(null);
 const update=(value:FpsState)=>{if(value.enabled&&previous.current!==true)setNotice(true);previous.current=value.enabled;setState(value)};
 useEffect(()=>{let disposed=false,reading=false;const refresh=async()=>{if(reading||document.hidden)return;reading=true;try{const value=await window.lagophone?.fpsStatus?.();if(!disposed)update(value||{enabled:false,supported:false,phase:'unavailable',message:'Сбор FPS доступен в Windows.',version:'2.6.0',games:[],runningGames:[]})}catch{if(!disposed)setError('Не удалось получить состояние статистики FPS.')}finally{reading=false}};void refresh();const timer=setInterval(()=>void refresh(),2000);window.addEventListener('focus',refresh);return()=>{disposed=true;clearInterval(timer);window.removeEventListener('focus',refresh)}},[]);
 useEffect(()=>{if(!notice||delayNotice)return;const timer=setTimeout(()=>setNotice(false),10000);return()=>clearTimeout(timer)},[notice,delayNotice]);
 async function enable(value:boolean){setBusy(true);setError('');try{if(!window.lagophone?.setFpsEnabled)throw Error('Доступно в Windows-версии.');update(await window.lagophone.setFpsEnabled(value));if(!value)setNotice(false)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function addGame(){setBusy(true);setError('');try{if(window.lagophone?.addFpsGame)update(await window.lagophone.addFpsGame())}catch{setError('Не удалось добавить игру. Выберите её EXE.')}finally{setBusy(false)}}
 return {state,busy,error,notice,dismissNotice:()=>setNotice(false),enable,addGame};
}
export function FpsNotice({onSettings,onClose}:{onSettings:()=>void;onClose:()=>void}){return <div className="fps-notice" role="status"><Activity size={20}/><div><b>Сбор FPS включён</b><p>Отключить его можно в общих настройках.</p></div><button aria-label="Открыть настройки статистики FPS" onClick={onSettings}><Settings2 size={17}/></button><button aria-label="Закрыть уведомление FPS" onClick={onClose}><X size={16}/></button></div>}
const fps=(value:number|null)=>value===null||!Number.isFinite(value)?'—':value.toLocaleString('ru-RU',{maximumFractionDigits:1});
function duration(ms:number){const total=Math.max(0,Math.floor(ms/1000)),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=total%60;return h?`${h} ч ${m} мин`:`${m} мин ${s} с`}
function WeekChart({game}:{game:FpsGame}){
 const values=game.week,maximum=Math.max(1,...values.map(d=>d.average||0)),scaleY=(n:number)=>150-n/maximum*120;
 const parts:string[][]=[];let part:string[]=[];for(let i=0;i<values.length;i++){const value=values[i].average;if(value===null){if(part.length)parts.push(part);part=[]}else part.push(`${30+i*75},${scaleY(value)}`)}if(part.length)parts.push(part);
 return <div className="fps-week" aria-label={'История FPS за неделю: '+game.name}><svg viewBox="0 0 510 185" role="img" aria-label="Средний FPS по дням. Дни без измерений не соединяются."><path d="M30 25V150H480" className="fps-axis"/>{parts.map((points,i)=><polyline key={i} points={points.join(' ')} className="fps-line"/>)}{values.map((day,i)=><g key={day.date}>{day.average!==null&&<><circle cx={30+i*75} cy={scaleY(day.average)} r="4"/><text x={30+i*75} y={scaleY(day.average)-10} textAnchor="middle">{fps(day.average)}</text></>}<text x={30+i*75} y="175" textAnchor="middle">{day.date.slice(8)}.{day.date.slice(5,7)}</text></g>)}</svg><p>Средний FPS за день по записанным кадрам. Пустые дни — без измерений.</p><div className="fps-week-days">{values.filter(d=>d.sessions>0).map(day=><div key={day.date}><b>{day.date.slice(8)}.{day.date.slice(5,7)}</b><span>{fps(day.average)} FPS</span><span>{duration(day.durationMs)}</span><small>Записей: {day.sessions}</small></div>)}</div></div>;
}
const comparisonTime=new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const comparisonMetrics=[['average','Средний FPS'],['low1','1% low'],['low01','0,1% low']] as const;

function signed(number:number,unit:string){
 const amount=Math.abs(number);
 if(!amount)return '0'+unit;
 if(amount<.005)return '≈0'+unit;
 const value=amount<.05?amount.toLocaleString('ru-RU',{maximumFractionDigits:2}):fps(amount);
 return (number>0?'+':'−')+value+unit;
}

function SessionChoice({role,options,choice,onChoose}:{
 role:'before'|'after';options:FpsSample[];choice:FpsSample;onChoose:(id:string)=>void;
}){
 return <label>
   {role==='before'?'До':'После'}
   <select name={role} value={choice.id} onChange={event=>onChoose(event.target.value)}>
     {options.map(row=><option key={row.id} value={row.id}>{comparisonTime.format(new Date(row.startedAt))}</option>)}
   </select>
   <small>{duration(choice.durationMs)}{choice.partial&&' · неполная запись'}</small>
 </label>;
}

function SessionComparison({game}:{game:FpsGame}){
 const samples=completedSamples(game.gameId,game.history);
 const [selection,setSelection]=useState<{beforeId?:string;afterId?:string}>({});
 const pair=comparisonPair(samples,selection.beforeId,selection.afterId);
 if(!pair)return <p className="fps-compare-empty">Нужны два завершённых сеанса этой игры за последние 7 дней. Запустите одну и ту же сцену до и после изменения настройки. Закройте игру после каждого замера.</p>;
 const {before,after}=pair;
 const latest=samples[samples.length-1];
 return <section className="fps-comparison" aria-label={'Сравнение сеансов · '+game.name}>
   <div className="fps-compare-choices">
     <SessionChoice role="before" options={samples.filter(row=>isEarlier(row,latest))} choice={before}
      onChoose={beforeId=>setSelection({beforeId,afterId:after.id})}/>
     <SessionChoice role="after" options={samples.filter(row=>isEarlier(before,row))} choice={after}
      onChoose={afterId=>setSelection({beforeId:before.id,afterId})}/>
   </div>
   <div aria-live="polite" aria-atomic="true">
     <table>
       <thead><tr><th scope="col">Показатель</th><th scope="col">До</th><th scope="col">После</th><th scope="col">Разница</th></tr></thead>
       <tbody>{comparisonMetrics.map(([key,title])=>{
         const delta=compareRates(before[key],after[key]);
         return <tr key={key} data-metric={key}>
           <th scope="row">{title}</th>
           <td>{fps(before[key])}</td><td>{fps(after[key])}</td>
           <td><strong className="fps-delta" data-direction={delta&&Math.abs(delta.percent)>=.005?Math.sign(delta.percent):0}>{delta?signed(delta.percent,'%'):'—'}</strong>
             {delta&&<small>{signed(delta.change,' FPS')}</small>}
           </td>
         </tr>;
       })}</tbody>
     </table>
     {[before,after].some(row=>row.low1===null||row.low01===null)&&<p>Прочерк означает, что для расчёта недостаточно кадров.</p>}
   </div>
   <p>Доступно до 30 сеансов за 7 дней. Сравнивайте одну сцену с одинаковой графикой. Фоновые задачи и время в меню влияют на результат.</p>
 </section>;
}
export function FpsStatistics({state,busy,error,onAddGame,onSettings}:{state:FpsState;busy:boolean;error:string;onAddGame:()=>void;onSettings:()=>void}){
 const [expanded,setExpanded]=useState<{id:string;view:'week'|'compare'}|null>(null);
 function toggle(id:string,view:'week'|'compare'){
   setExpanded(previous=>previous?.id===id&&previous.view===view?null:{id,view});
 }
 const status=({starting:'Подключение к событиям Windows…',permission:'Windows запрашивает разрешение на сбор кадров…',watching:state.runningGames.length?'Игра обнаружена. Сбор кадров активен.':'Ожидание игры', 'waiting-game':'Ожидание запуска игры',error:state.message,unavailable:state.message} as Record<string,string>)[state.phase]||'Ожидание запуска игры';
 return <section className="fps-statistics" aria-labelledby="fps-statistics-title"><div className="fps-stats-heading"><div><span className="eyebrow">РЕАЛЬНЫЕ ИЗМЕРЕНИЯ · PRESENTMON</span><h2 id="fps-statistics-title"><Activity size={23}/> Статистика FPS</h2></div><button className="button secondary" onClick={onSettings}><Settings2 size={15}/>Настройки</button></div><p className="fps-engine-status" role="status">{status}{state.runningGames.length>0&&' · '+[...new Set(state.runningGames.map(g=>g.name))].join(', ')}</p>
  {error&&<p className="optimization-message" role="alert">{error}</p>}
  {window.lagophone?.benchmark&&state.benchmark&&<Benchmark state={state}/>}
  {!state.games.length?<div className="fps-empty"><Activity size={31}/><h3>{state.runningGames.length?'Игра обнаружена — ожидаем кадры':'Пока не запущено ни одной игры'}</h3><p>Запустите игру при включённой статистике. Здесь появятся измеренные FPS и длительность сеанса.</p></div>:<div className="fps-session-grid">{state.games.map(game=>{
    const current=expanded?.id===game.gameId?expanded.view:null;
    return <article className="fps-session-card" data-fps-game={game.gameId} data-expanded={!!current} key={game.gameId}>
      <div className="fps-session-summary">
        <div className="fps-session-top">
          <h3>{game.name}</h3>
          <span>{game.alive?'Игра запущена':'Последний сеанс'}</span>
        </div>
        <dl>
          <div><dt>Средний FPS</dt><dd>{fps(game.average)}</dd></div>
          <div><dt>1% low</dt><dd>{fps(game.low1)}</dd></div>
          <div title="Средний FPS на 0,1% самых медленных кадров. Нужно от 1 000 кадров."><dt>0,1% low</dt><dd>{fps(game.low01)}</dd></div>
        </dl>
        {!!game.rejected&&<p className="fps-partial">Ложных замеров исключено: {game.rejected.toLocaleString('ru-RU')}</p>}
        <p className="fps-duration"><Clock3 size={15}/>{game.partialEnd?'До остановки записи':'Длительность сеанса'}: {duration(game.durationMs)}</p>
        {game.partial&&<p className="fps-partial">FPS записан только за часть сеанса.</p>}
        <small>{new Date(game.startedAt).toLocaleString('ru-RU')} · {game.frames.toLocaleString('ru-RU')} интервалов кадров</small>
        <button className="button secondary" onClick={()=>toggle(game.gameId,'week')} aria-expanded={current==='week'}>
          {current==='week'?'Скрыть график':'За последние 7 дней'}
        </button>
        <button className="button secondary fps-compare-toggle" onClick={()=>toggle(game.gameId,'compare')} aria-expanded={current==='compare'}>
          <ArrowLeftRight size={14}/>{current==='compare'?'Скрыть сравнение':'Сравнить сеансы'}
        </button>
      </div>
      {current==='week'&&<WeekChart game={game}/>}
      {current==='compare'&&<SessionComparison game={game}/>}
    </article>
  })}</div>}
  <div className="fps-stats-tools"><button className="button secondary" disabled={busy||!state.supported} onClick={onAddGame}><FolderPlus size={16}/>Указать игру</button><span>Игра определяется по её EXE. Если её нет в списке, укажите файл.</span></div>
  <details className="fps-method"><summary><Info size={16}/> Как считаются показатели</summary><p>Источник — реальные события Present приложения, без внедрения, оверлея и чтения памяти игры. Это скорость кадров, представленных игрой, а не частота монитора. Генерация кадров, Vulkan/OpenGL и защита игры могут ограничить доступность измерений.</p><p>Средний FPS = число интервалов / суммарное время. 1% low и 0,1% low показывают просадки на самых медленных кадрах. Для расчёта нужны минимум 100 и 1 000 интервалов соответственно. Берём 1 000 и делим на среднее время этих кадров в миллисекундах с шагом 0,1 мс. Интервалы короче 0,5 мс (свыше 2 000 FPS) считаются ложными и исключаются.</p><p>Учитывается основной swapchain с наибольшим числом кадров. Меню и загрузки входят в запись. Длительность определяется по времени работы процесса; если сбор начался позже или был остановлен, часть записи отмечена. График группирует записи по дню начала. Отключение полностью останавливает сбор и скрывает этот блок.</p><p>Нагрузка снижена отключением датчиков GPU, ввода и отслеживания вывода на экран. Нулевая нагрузка не обещается.</p></details>
 </section>;
}
