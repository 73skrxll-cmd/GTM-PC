import {useEffect,useRef,useState} from 'react';
import {ArrowDownWideNarrow,ChevronDown,Play,RotateCcw,Timer,TriangleAlert} from 'lucide-react';
import type {FpsState} from './bridge';
import {compareScene,measures,profiles,type ActiveScene,type BenchmarkRequest,type BenchmarkRun,type BenchmarkState,type Context,type Measure,type Summary} from '../shared/benchmark.mjs';
import {withTimeout} from '../shared/optimization-view.mjs';
import plans from '../shared/power-plans.json';
import catalog from '../shared/optimization.json';
import './benchmark.css';

const labels={average:'Средний FPS',low1:'1% Low',low01:'0,1% Low'};
const names=new Map(catalog.steps.map(step=>[step.id,step.label||step.name]));
names.set('game-ambiguous','Не удалось однозначно определить профиль EXE');
names.set('nvidia-managed','Профиль NVIDIA под управлением GTM PC');
const format=(n:number|null)=>n==null?'—':n.toLocaleString('ru-RU',{maximumFractionDigits:1});
const stamp=new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});

function initialGraphics(last?:ActiveScene){
 try{if(localStorage.getItem('gtm-recording-test')==='true')return 'Игра с записью'}catch{}
 return last?.context.graphics==='Игра с записью'?'':last?.context.graphics||'';
}
async function conditions(gameId:string,graphics:string,exe?:string):Promise<Context>{
 const api=window.lagophone!;
 const [hardware,system,library]=await withTimeout(Promise.all([
   api.system().catch(()=>null),api.optimizationStatus().catch(()=>null),api.gameOptimizationStatus().catch(()=>null)
 ]),30000,'Не удалось завершить подготовку за 30 секунд. Повторите замер.');
 if(system?.running||library?.running)throw Error('Дождитесь завершения операции Windows перед тестом.');
 const driver=hardware?.gpuDrivers?.map(d=>d.name+' '+d.version).sort().join(', ')||'';
 const guid=system?.power?.toLowerCase();
 const power=guid?(plans.find(p=>p.guid===guid)?.name||guid):'';
 const perGame=new Set(catalog.steps.filter(s=>s.special==='game').map(s=>s.id));
 const settings=system?.ok&&library?.ok?system.checks.filter(row=>row.enabled&&!perGame.has(row.id)&&row.id!=='power').map(row=>row.id):null;
 // Custom games have independent IDs in FPS and the library. Resolve only
 // unambiguous EXE matches and never copy the installation path to history.
 const matches=library?.savedGames?.filter(g=>exe
   ? g.gamePath.split(/[\\/]/).pop()?.toLowerCase()===exe.toLowerCase()
   : g.id===gameId)||[];
 const game=matches.length===1?matches[0]:null;
 if(settings&&matches.length>1)settings.push('game-ambiguous');
 if(settings&&game){
   for(const target of library?.appliedTargets||[])if(target.enabled&&target.gamePath===game.gamePath)settings.push(target.id);
   if(game.driverManaged)settings.push('nvidia-managed');
 }
 return {driver,power,settings,graphics};
}
function ContextText({context}:{context:Context}){
 return <div className="bm-context">
   <p>Драйвер · {context.driver||'Нет данных'}</p><p>Питание · {context.power||'Нет данных'}</p>
   <p>Графика со слов игрока · {context.graphics||'Без пометки'}</p>
   <p>Активные параметры · {context.settings?.map(s=>names.get(s)||s).join(', ')??'Нет данных'}{context.settings?.length===0?'Нет отмеченных настроек':''}</p>
 </div>;
}
function Metric({summary}:{summary:Summary|null}){
 if(!summary)return <>—</>;
 const {median,lo,hi,n,percent,result}=summary;
 return <>
  <b>{format(median)}</b>
  {percent!=null&&<span className="fps-delta" data-direction={result==='higher'?1:result==='lower'?-1:0}>{percent>=.05?'+':''}{format(Math.abs(percent)<.05?0:percent)}%</span>}
  <small>{n>1?format(lo)+' – '+format(hi):'1 замер'}</small>
 </>;
}
function Countdown({active}:{active:ActiveScene}){
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),200);return()=>clearInterval(timer)},[]);
 const start=Date.parse(active.startedAt),elapsed=Math.floor((now-start)/1000);
 return <div className="bm-live">
   <div><strong>{active.name} · {active.scene}</strong><p>{active.profile} · {active.seconds} с</p></div>
   <div><b>{elapsed<0?'До старта '+(-elapsed)+' с':elapsed>=active.seconds?'Проверяем кадры…':'Осталось '+(active.seconds-elapsed)+' с'}</b>
    <progress max={active.seconds} value={Math.max(0,elapsed)} aria-label="Время замера"/></div>
 </div>;
}
function History({runs,busy,onRepeat,send}:{runs:BenchmarkRun[];busy:boolean;onRepeat:(run:BenchmarkRun)=>void;send:(input:BenchmarkRequest)=>Promise<boolean>}){
 const [mark,setMark]=useState(''),[reason,setReason]=useState('');
 const [expanded,setExpanded]=useState(false);
 return <details className="bm-history" onToggle={e=>setExpanded(e.currentTarget.open)}><summary>Все замеры сцены ({runs.length})<ChevronDown size={14}/></summary>
  {expanded&&runs.map(run=><div key={run.id} className="bm-run">
   <div><b>{stamp.format(new Date(run.startedAt))} · {run.profile}</b>
    {run.reason?<p className="bm-warning">Исключён · {run.reason}</p>:<p>{measures.map(field=>labels[field]+' '+format(run[field])).join('  ·  ')}</p>}
    <details><summary>Условия замера</summary><ContextText context={run.context}/></details>
   </div>
   <div>
    {!run.reason&&<button className="button secondary" disabled={busy} onClick={()=>{setMark(mark===run.id?'':run.id);setReason('')}}>Сбой во время теста</button>}
    <button className="button secondary" disabled={busy} onClick={()=>onRepeat(run)}><RotateCcw size={13}/>Повторить</button>
   </div>
   {!run.reason&&mark===run.id&&<form onSubmit={async e=>{
     e.preventDefault();if(await send({action:'discard',id:mark,reason}))setMark('');
   }}>
    <input required value={reason} onChange={e=>setReason(e.target.value)} maxLength={120} aria-label="Причина исключения" placeholder="Например, игра свернулась"/>
    <button className="button secondary" disabled={busy||!reason.trim()}>Исключить из сравнения</button>
   </form>}
  </div>)}
 </details>;
}
function Comparison({runs,gameId,scene,seconds}:{runs:BenchmarkRun[];gameId:string;scene:string;seconds:number}){
 const [sort,setSort]=useState<'profile'|Measure>('profile');
 const groups=compareScene(runs,gameId,scene,seconds,sort);
 if(!groups.length)return <p>Все замеры этой сцены исключены. Повторите тест.</p>;
 const multiple=groups.length>1;
 const baseline=groups.some(g=>g.profile===profiles[0]);
 return <section className="bm-compare">
  <div className="bm-row"><h3>Сравнение профилей</h3>
   <label><ArrowDownWideNarrow size={15}/><select aria-label="Сортировка профилей" value={sort} onChange={e=>setSort(e.target.value as typeof sort)}>
    <option value="profile">По профилю</option>{measures.map(field=><option key={field} value={field}>{field==='low01'?'По плавности · ':''}{labels[field]}</option>)}
   </select></label>
  </div>
  <p>Медиана и диапазон повторов. Процент считается относительно «До». Прочерк означает, что кадров недостаточно.</p>
  <div className="bm-table"><table>
   <thead><tr><th>Вариант</th>{measures.map(field=><th key={field}>{labels[field]}</th>)}</tr></thead>
   <tbody>{groups.map(group=><tr key={group.profile}><th scope="row">{group.profile}<small>Повторов · {group.count}</small></th>
     {measures.map(field=><td key={field}><Metric summary={group[field]}/></td>)}
   </tr>)}</tbody>
  </table></div>
  {!baseline&&<p>Запишите исходное состояние «До», чтобы увидеть разницу.</p>}
  {groups.some(g=>g.count<3)&&<p>Для надёжного сравнения сделайте хотя бы три повтора каждого варианта.</p>}
  {groups.map(g=>{
   const unclear=measures.filter(k=>g[k]?.result==='unclear');
   return <div key={g.profile}>
     {unclear.length>0&&<p><b>{g.profile}</b> · Явного улучшения не видно. Разница укладывается в разброс повторов ({unclear.map(k=>labels[k]).join(', ')}).</p>}
     {g.changes.length>0&&<p className="bm-warning"><TriangleAlert size={13}/> {g.profile} · Отличаются {g.changes.join(', ')}. {g.changes.length>1&&'Нельзя выделить влияние одного изменения.'}</p>}
     {g.excluded>0&&<p className="bm-warning">{g.profile} · В таблицу вошли повторы с условиями последнего замера. С другими условиями пропущено {g.excluded}.</p>}
     <details><summary>{g.profile} · Условия и настройки <ChevronDown size={14}/></summary><ContextText context={g.context}/></details>
   </div>;
  })}
  {multiple&&groups.some(g=>!g.context.graphics||!g.context.power||!g.context.driver||!g.context.settings||g.context.settings.includes('game-ambiguous'))&&<p>Часть условий неизвестна. Перепроверьте их перед выводами.</p>}
 </section>;
}
export function Benchmark({state}:{state:FpsState}){
 const [view,setView]=useState<BenchmarkState|undefined>(state.benchmark);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[clearing,setClearing]=useState(false);
 const mounted=useRef(false),form=useRef<HTMLDivElement>(null),panel=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>{if(!busy)setView(state.benchmark)},[state.benchmark]);
 const active=view?.active;
 const [expanded,setExpanded]=useState(!!active);
 useEffect(()=>{if(active&&panel.current)panel.current.open=true},[active?.id]);
 const runs=view?.runs||[];
 const last=active||runs[0];
 const [game,setGame]=useState(''),[scene,setScene]=useState(last?.scene||'Сцена 1'),[profile,setProfile]=useState(last?.profile||profiles[0]);
 const [seconds,setSeconds]=useState<60|120>(last?.seconds||60),[graphics,setGraphics]=useState(()=>initialGraphics(last));
 const games=new Map([...runs,...state.games].map(row=>[row.gameId,row.name]));
 for(const running of state.runningGames)games.set(running.id,running.name);
 const id=active?.gameId||game||state.runningGames[0]?.id||last?.gameId||state.games[0]?.gameId||'';
 const ready=!!id&&state.phase==='watching'&&state.runningGames.filter(row=>row.id===id).length===1&&state.games.some(row=>row.gameId===id&&row.alive);
 const sceneRuns=runs.filter(r=>r.gameId===id&&r.scene===scene.trim()&&r.seconds===seconds);
 const existing=[...new Set(runs.filter(r=>r.gameId===id).map(r=>r.scene))];
 async function send(input:BenchmarkRequest){
   const api=window.lagophone?.benchmark;
   if(!api)return false;
   setError('');setBusy(true);
   try{setView(await api(input));return true}
   catch(e){setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/,''));return false}
   finally{setBusy(false)}
 }
 async function start(){
   setBusy(true);setError('');setGame(id);setClearing(false);
   try{
     const running:(typeof state.runningGames)[number]&{exe?:string}|undefined=state.runningGames.find(g=>g.id===id);
     const context=await conditions(id,graphics,running?.exe);
     if(!mounted.current||!panel.current?.open||!panel.current.closest('main[data-page="system"]'))return;
     await send({action:'start',gameId:id,scene,seconds,profile,context});
   }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 function repeat(run:BenchmarkRun){
   setProfile(run.profile);setGraphics(run.context.graphics);
   form.current?.scrollIntoView({block:'center'});form.current?.querySelector('select')?.focus({preventScroll:true});
 }
 return <details className="benchmark" ref={panel} onToggle={e=>setExpanded(e.currentTarget.open)}>
  <summary><Timer size={17}/> GTM Benchmark · Тест одной сцены <span>{active?'Идёт замер':runs.length?'Замеров · '+runs.length:'60 или 120 с'}</span><ChevronDown size={16}/></summary>
  {(expanded||active)&&<div className="bm-content">
   {active?<><Countdown active={active}/><div className="bm-row"><p>Вернитесь в игру. Замер продолжится, пока GTM PC открыт.</p>
    <button className="button secondary" disabled={busy} onClick={()=>void send({action:'cancel'})}>Остановить замер</button></div></>:<>
    <p>Прогрейте игру и подготовьте повтор. После запуска у вас будет 10 секунд, чтобы вернуться в игру. Начинайте с одной точки при одинаковой графике.</p>
    <div className="bm-fields" ref={form}>
     <label>Игра<select disabled={busy} value={id} onChange={e=>setGame(e.target.value)}>
      {!games.size&&<option value="">Запустите игру</option>}
      {[...games].map(([key,name])=><option key={key} value={key}>{name}</option>)}
     </select></label>
     <label>Название сцены<input maxLength={60} disabled={busy} list="bm-scenes" value={scene} onChange={e=>setScene(e.target.value)}/></label>
     <datalist id="bm-scenes">{existing.map(name=><option key={name}>{name}</option>)}</datalist>
     <label>Вариант<select disabled={busy} value={profile} onChange={e=>setProfile(e.target.value)}>{profiles.map(p=><option key={p}>{p}</option>)}</select></label>
     <label>Время<select disabled={busy} value={seconds} onChange={e=>setSeconds(e.target.value==='60'?60:120)}><option value="60">60 с</option><option value="120">120 с</option></select></label>
     <label>Графика и условия · ваша пометка<input maxLength={120} disabled={busy} value={graphics} onChange={e=>setGraphics(e.target.value)} placeholder="Например, 1080p, высокие, без записи"/></label>
     <button className="button primary" disabled={!ready||!scene.trim()||busy} onClick={()=>void start()}><Play size={14}/>{busy?'Подготовка…':'Начать замер'}</button>
    </div>
    {!ready&&<p>Для замера запустите один экземпляр игры и дождитесь появления FPS. Для своей игры нажмите «Указать игру» ниже.</p>}
    {sceneRuns.length>0&&<>
     <Comparison runs={runs} gameId={id} scene={scene.trim()} seconds={seconds}/>
     <History runs={sceneRuns} busy={busy} onRepeat={repeat} send={send}/>
    </>}
    {runs.length>0&&<div className="bm-row bm-footer">
     <select aria-label="Открыть сохранённую сцену" value="" disabled={busy} onChange={e=>{
       const item=runs.find(r=>r.id===e.target.value);
       if(item){setGame(item.gameId);setScene(item.scene);setSeconds(item.seconds);setProfile(item.profile);setGraphics(item.context.graphics)}
     }}><option disabled value="">Сохранённые сцены</option>
       {[...new Map([...runs].reverse().map(r=>[JSON.stringify([r.gameId,r.scene,r.seconds]),r])).values()].reverse().map(r=>
         <option key={r.id} value={r.id}>{r.name} · {r.scene} · {r.seconds} с</option>)}
     </select>
     {clearing?<div><button className="button secondary" onClick={()=>setClearing(false)}>Отмена</button>
       <button className="button secondary" disabled={busy} onClick={()=>{setClearing(false);void send({action:'clear'})}}>Удалить все замеры сцен</button></div>
       :<button className="bm-reset" onClick={()=>setClearing(true)}>Очистить тесты</button>}
    </div>}
   </>}
   {(error||view?.warning)&&<p className="bm-warning" role="alert">{error||view?.warning}</p>}
  </div>}
 </details>;
}
