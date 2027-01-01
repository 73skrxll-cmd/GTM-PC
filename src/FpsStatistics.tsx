import {useEffect,useRef,useState} from 'react';
import {Activity,Clock3,FolderPlus,Info,Settings2,X} from 'lucide-react';
import type {FpsState,FpsGame} from './bridge';
import {compareRates} from '../shared/fps-comparison.mjs';
import dota from '../assets/games/dota2.svg';
import cs2 from '../assets/games/cs2.svg';
import pubg from '../assets/games/pubg.svg';
import valorant from '../assets/games/valorant.svg';
import lol from '../assets/games/lol.svg';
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

const marks:Record<string,string>={dota2:dota,cs2,pubg,valorant,lol};
const initials:Record<string,string>={fortnite:'F',tarkov:'EFT',apex:'A',gta5:'V',cyberpunk2077:'2077',rdr2:'RDR',rust:'R','rocket-league':'RL',overwatch2:'OW',deadlock:'DL',genshin:'GI','war-thunder':'WT'};
function GameMark({game}:{game:FpsGame}){
 const asset=marks[game.gameId];
 const icon=game.icon?.startsWith('data:image/png;base64,')?game.icon:'';
 return <div aria-hidden="true" className="fps-logo" data-kind={asset?'mark':icon?'native':'type'}>
  {asset||icon?<img src={asset||icon} alt=""/>:initials[game.gameId]||game.name.split(/[ _-]/).map(s=>s[0]).join('').slice(0,2).toUpperCase()}
 </div>;
}
function SessionComparison({game}:{game:FpsGame}){
 const sample=game.comparison;
 if(!sample)return null;
 const {before,after,changedAt,elapsed,requiredMs}=sample;
 if(sample.pending)return <div className="fps-compare-empty">
   <b>{before?'До оптимизации · '+fps(before.average)+' FPS':'Ожидаем применения настроек'}</b>
   <p>{sample.pending==='reboot'?'Замер «После» начнётся после перезагрузки Windows.':'Замер «После» начнётся при следующем запуске игры.'}</p>
 </div>;
 if(!before||!after){
  const progress=Math.min(requiredMs,elapsed);
  return <div className="fps-compare-empty">
   {!changedAt&&before?<><b>До оптимизации · {fps(before.average)} FPS</b><p>После изменений GTM PC автоматически сравнит результаты.</p></>:
    changedAt&&!before?<><b>Нет замера до изменений</b><p>{after?'Текущий результат сохранён для следующего сравнения.':'Играйте одну минуту, чтобы сохранить текущий результат.'}</p></>:
    <><b>{changedAt?'После оптимизации':'До оптимизации'}</b><span>{Math.floor(progress/1000)} / {Math.round(requiredMs/1000)} с</span>
      <progress aria-label="Активное время игры" value={progress} max={requiredMs}/><p>Замер идёт автоматически, пока игра на переднем плане.</p></>}
  </div>;
 }
 return <section className="fps-comparison" aria-label={'Результат оптимизации · '+game.name}>
  <table>
   <thead><tr><th scope="col">Показатель</th><th scope="col">До</th><th scope="col">После</th><th scope="col">Разница</th></tr></thead>
   <tbody>{comparisonMetrics.map(([key,title])=>{
    const delta=compareRates(before[key],after[key]);
    return <tr key={key} data-metric={key}>
     <th scope="row">{title}</th>
     <td>{fps(before[key])}</td><td>{fps(after[key])}</td>
     <td><strong className="fps-delta" data-direction={delta&&Math.abs(delta.percent)>=.005?Math.sign(delta.percent):0}>
      {delta?signed(delta.percent,'%'):'—'}</strong></td>
    </tr>;
   })}</tbody>
  </table>
  <p>До · {comparisonTime.format(new Date(before.startedAt))}　После · {comparisonTime.format(new Date(after.startedAt))}</p>
 </section>;
}
export function FpsStatistics({state,busy,error,onAddGame,onSettings}:{state:FpsState;busy:boolean;error:string;onAddGame:()=>void;onSettings:()=>void}){
 const [expanded,setExpanded]=useState<string|null>(null);
 const focused=state.games.some(g=>g.alive&&g.focused);
 const status=({starting:'Подключение к событиям Windows…',permission:'Windows запрашивает разрешение на сбор кадров…',watching:focused?'Измеряем FPS':state.runningGames.length?'Пауза · вернитесь в окно игры':'Ожидание игры', 'waiting-game':'Ожидание запуска игры',error:state.message,unavailable:state.message} as Record<string,string>)[state.phase]||'Ожидание запуска игры';
 return <section className="fps-statistics" aria-labelledby="fps-statistics-title"><div className="fps-stats-heading"><div><span className="eyebrow">РЕАЛЬНЫЕ ИЗМЕРЕНИЯ · PRESENTMON</span><h2 id="fps-statistics-title"><Activity size={23}/> Статистика FPS</h2></div><button className="button secondary" onClick={onSettings}><Settings2 size={15}/>Настройки</button></div><p className="fps-engine-status" role="status">{status}{state.runningGames.length>0&&' · '+[...new Set(state.runningGames.map(g=>g.name))].join(', ')}</p>
  {error&&<p className="optimization-message" role="alert">{error}</p>}

  {!state.games.length?<div className="fps-empty"><Activity size={31}/><h3>{state.runningGames.length?'Игра обнаружена — ожидаем кадры':'Пока не запущено ни одной игры'}</h3><p>Играйте одну минуту до изменения настроек. Следующий замер после оптимизации начнётся автоматически.</p></div>:<div className="fps-session-grid">{state.games.map(game=>{
    const current=expanded===game.gameId;
    return <article className="fps-session-card" data-fps-game={game.gameId} data-expanded={!!current} key={game.gameId}>
      <div className="fps-session-summary">
        <div className="fps-session-top">
          <GameMark game={game}/><h3>{game.name}</h3>
          <span>{game.alive?game.focused?'Идёт запись':'На паузе':'Последний сеанс'}</span>
        </div>
        <dl>
          <div><dt>Средний FPS</dt><dd>{fps(game.average)}</dd></div>
          <div><dt>1% low</dt><dd>{fps(game.low1)}</dd></div>
          <div title="Средний FPS на 0,1% самых медленных кадров. Нужно от 1 000 кадров."><dt>0,1% low</dt><dd>{fps(game.low01)}</dd></div>
        </dl>
        <p className="fps-duration"><Clock3 size={15}/>В игре · {duration(game.durationMs)}</p>
        <SessionComparison game={game}/>
        {state.measurement?.session===game.id&&<button className="button secondary" onClick={()=>{
          const toggle=document.querySelector<HTMLButtonElement>('.load-toggle');
          if(toggle?.getAttribute('aria-expanded')==='false')toggle.click();
          toggle?.focus({preventScroll:true});toggle?.scrollIntoView({block:'start'});
        }}>Открыть разбор нагрузки</button>}
        <button className="button secondary" onClick={()=>setExpanded(current?null:game.gameId)} aria-expanded={current}>
          {current?'Скрыть график':'За последние 7 дней'}
        </button>
      </div>
      {current&&<WeekChart game={game}/>}
    </article>
  })}</div>}
  <div className="fps-stats-tools"><button className="button secondary" disabled={busy||!state.supported} onClick={onAddGame}><FolderPlus size={16}/>Указать игру</button><span>Игра определяется по её EXE. Если её нет в списке, укажите файл.</span></div>
  <details className="fps-method"><summary><Info size={16}/> Как считаются показатели</summary><p>Источник — реальные события Present приложения, без внедрения, оверлея и чтения памяти игры. Это скорость кадров, представленных игрой, а не частота монитора. Генерация кадров, Vulkan/OpenGL и защита игры могут ограничить доступность измерений.</p><p>Средний FPS = число интервалов / суммарное время. 1% low и 0,1% low показывают просадки на самых медленных кадрах. Для расчёта нужны минимум 100 и 1 000 интервалов соответственно. Берём 1 000 и делим на среднее время этих кадров в миллисекундах с шагом 0,1 мс. Интервалы короче 0,5 мс (свыше 2 000 FPS) считаются ложными и исключаются.</p><p>Учитываем только интервалы, когда окно игры видно и оно активно. При сворачивании и Alt + Tab время замера останавливается. Меню и загрузки активной игры могут попасть в запись.</p><p>Сравниваем первую минуту активной игры с минутой после подтверждённых изменений. Профиль игры влияет только на неё, системные изменения — на все игры. Разные сцены, графика и нагрузка могут повлиять на результат. Прочерк означает, что кадров недостаточно.</p></details>
 </section>;
}
