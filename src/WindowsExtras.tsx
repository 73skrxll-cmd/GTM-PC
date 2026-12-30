import {useEffect,useState,type ReactNode} from 'react';
import {ArrowUpRight,ChevronDown,Activity,SlidersHorizontal} from 'lucide-react';
import type {Extras,Load} from './Diagnostics';
type Version='10'|'11';
export function SettingsLink({version,route,disabled,children}:{version:Version;route:string;disabled?:boolean;children:ReactNode}){
 const [failed,setFailed]=useState(false);
 const open=async()=>{setFailed(false);try{await window.lagophone!.settingsPage!(route,version)}catch{setFailed(true)}};
 return <span className="pc-link"><button disabled={disabled||!window.lagophone?.settingsPage} className="button secondary" onClick={()=>void open()}>{children}<ArrowUpRight size={14}/></button>{failed&&<small role="alert">Раздел недоступен. Проверьте выбранную версию Windows.</small>}</span>;
}
export function BackgroundCheck({locked}:{locked:boolean}){
 const [load,setLoad]=useState<Load|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const [elapsed,setElapsed]=useState(0);
 const [record,setRecord]=useState(()=>{try{return localStorage.getItem('gtm-recording-test')==='true'}catch{return false}});
 useEffect(()=>{
  if(!busy)return;
  const start=Date.now(),timer=setInterval(()=>setElapsed(Math.min(30,Math.floor((Date.now()-start)/1000))),500);
  return ()=>clearInterval(timer);
 },[busy]);
 if(!window.lagophone?.diagnostics)return null;
 async function run(){
  if(!window.lagophone?.diagnostics||busy)return;
  setElapsed(0);setBusy(true);setError(false);setLoad(null);
  try{setLoad(await window.lagophone.diagnostics('background'))}catch{setError(true)}
  finally{setBusy(false)}
 }
 return <details className="pc-drawer">
  <summary><Activity size={16}/>Перед запуском игры<ChevronDown size={16}/></summary>
  <div className="pc-body">
   <div className="pc-between"><div><h3>Фоновые приложения</h3>
    <p>За 30 секунд покажем три самых активных процесса по каждой метрике. Ввод-вывод включает диск, сеть и устройства. Ничего не закроется.</p></div>
    <button className="button secondary" onClick={()=>void run()} disabled={locked||busy}>{busy?elapsed===30?'Сводим данные…':elapsed+' / 30 с':'Проверить нагрузку'}</button>
   </div>
   {busy&&<progress value={elapsed} max={30} aria-label="Замер фоновой нагрузки"/>}
   {error&&<p role="alert">Windows не предоставила счётчики процессов. Повторите проверку.</p>}
   {load&&<><div className="pc-ranks">{(['cpu','io'] as const).map(key=><div key={key}><h4>{key==='cpu'?'Процессор':'Ввод-вывод'}</h4>
    {load[key].map(row=><div key={row.name} className="pc-between"><span>{row.name}</span><b>{row[key]} {key==='cpu'?'%':'МБ/с'}</b></div>)}
    {!load[key].length&&<p>Заметной активности нет.</p>}
   </div>)}</div>
   <p>Средние значения за {load.seconds} с. Индексатор Windows · {load.indexer.toFixed(2)} МБ/с.</p>
   {load.obs&&<p>Открыт OBS. Для сравнения повторите тест с тем же режимом записи.</p>}</>}
   <label className="pc-record"><input type="checkbox" checked={record} onChange={e=>{setRecord(e.target.checked);try{localStorage.setItem('gtm-recording-test',String(e.target.checked))}catch{}}}/>Игра с записью · пометка для GTM Benchmark</label>
  </div>
 </details>;
}
export function SearchReview({version,locked}:{version:Version;locked:boolean}){
 const [load,setLoad]=useState<Load|null>(null);
 useEffect(()=>{
  let active=true;
  void window.lagophone?.diagnostics?.('lastLoad').then(value=>{if(active)setLoad(value)}).catch(()=>{});
  return ()=>{active=false};
 },[]);
 if(!window.lagophone?.settingsPage)return null;
 return <div className="tw-index-review">
  <span>{load?'Индексатор · '+load.indexer.toFixed(2)+' МБ/с ввода-вывода в последнем тесте. ':'Нагрузка индексатора не измерена. '}
  Можно оставить поиск в почте и документах. В окне индексирования нажмите «Изменить» и снимите отметку с папки игры, если она включена. Затем уберите этот твик из списка.</span>
  <SettingsLink version={version} route="indexPanel" disabled={locked}>Индексирование</SettingsLink>
 </div>;
}
export function WindowsExtras({version}:{version:Version}){
 const [data,setData]=useState<Extras|null>(null),[build,setBuild]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 async function load(){
  const api=window.lagophone;
  if(!api?.diagnostics||busy)return;
  setBusy(true);setError(false);setData(null);
  try{
   const [extra,hw]=await Promise.all([api.diagnostics('extras'),api.system()]);
   if(version!==hw.version)throw Error();
   setData(extra);setBuild(Number(hw.build));
  }catch{setError(true)}finally{setBusy(false)}
 }
 if(!window.lagophone?.diagnostics)return null;
 return <details className="pc-drawer pc-extras" onToggle={e=>{if(e.currentTarget.open)void load()}}>
  <summary><SlidersHorizontal size={16}/>Фоновые процессы и устройства<ChevronDown size={16}/></summary>
  <div className="pc-body">
   {busy&&<p role="status">Проверяем фоновые процессы…</p>}
   {error&&<p role="alert">Проверьте выбранную версию Windows и повторите попытку.</p>}
   {data&&<>
    <div className="pc-line"><div><h3>Обновления Windows</h3>
     <p>Активных загрузок через оптимизацию доставки · {data.downloads??'нет данных'}. {data.restart==null?'Статус перезагрузки неизвестен.':data.restart?'Ожидается перезагрузка.':'Запроса на перезагрузку от Центра обновления нет.'}</p></div>
     <div className="pc-bar">{build>=14393&&<SettingsLink version={version} route="hours">Часы активности</SettingsLink>}{build>=16299&&<SettingsLink version={version} route="limits">Лимиты загрузки</SettingsLink>}</div></div>
    <div className="pc-line"><div><h3>Индексация файлов</h3>
     <p>{data.lastLoad?'Ввод-вывод индексатора в последней проверке · '+data.lastLoad.indexer.toFixed(2)+' МБ/с. ':'Сначала измерьте нагрузку в «Оптимизация игр» → «Перед запуском игры». '}В окне индексирования нажмите «Изменить». Если каталог игры отмечен, можно снять галочку только с него. Чтобы вернуть папку в поиск, отметьте её снова.</p></div>
     <SettingsLink version={version} route="indexPanel">Индексирование</SettingsLink></div>
    {version==='11'&&build>=22631&&<div className="pc-line"><div><h3>Динамическое освещение</h3>
     <p>Если подсветка сбрасывается, проверьте приоритет программ в разделе «Управление фоновым освещением». {data.rgb.length>1&&'Открыто несколько утилит подсветки. Возможен конфликт.'}</p></div>
     <SettingsLink version={version} route="rgb">Подсветка</SettingsLink></div>}
    {build>=15063&&<div className="pc-line"><div><h3>Общий доступ между устройствами</h3><p>Если отключить эту возможность, продолжение работы с приложениями на другом ПК может стать недоступным. Проверьте также параметры синхронизации.</p></div>
     <SettingsLink version={version} route="sharing">Устройства</SettingsLink></div>}
   </>}
   <button className="button secondary" disabled={busy} onClick={()=>void load()}>Повторить проверку</button>
  </div>
 </details>;
}
