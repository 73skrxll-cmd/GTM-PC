import {useEffect,useState,type ReactNode} from 'react';
import {ArrowUpRight,ChevronDown,Activity,SlidersHorizontal} from 'lucide-react';
import type {Extras,Load,ProcessUse} from './Diagnostics';
type Version='10'|'11';
export function SettingsLink({version,route,disabled,children}:{version:Version;route:string;disabled?:boolean;children:ReactNode}){
 const [failed,setFailed]=useState(false);
 const open=async()=>{setFailed(false);try{await window.lagophone!.settingsPage!(route,version)}catch{setFailed(true)}};
 return <span className="pc-link"><button disabled={disabled||!window.lagophone?.settingsPage} className="button secondary" onClick={()=>void open()}>{children}<ArrowUpRight size={14}/></button>{failed&&<small role="alert">Раздел недоступен. Проверьте выбранную версию Windows.</small>}</span>;
}
const memory=(mb:number)=>mb>=1024?(mb/1024).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ГБ':mb+' МБ';
const cpu=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:1})+'%';
function ProcessRow({row,at,focus}:{row:ProcessUse;at:number;focus:'cpu'|'ram'}){
 const [reply,setReply]=useState(''),[running,setRunning]=useState(false);
 const api=window.lagophone?.inspectProcess;
 async function inspect(action:'location'|'signature'|'startup'){
  if(!api||running)return;
  setReply('');setRunning(true);
  try{
   const info=await api(action,row.pid,at);
   if(action==='signature')setReply(info.status==='Valid'?'Подпись действительна'+(info.publisher?' · '+info.publisher:''):
    info.status==='NotSigned'?'Файл без подписи. Само по себе это не говорит об опасности.':
    info.status==='HashMismatch'?'Содержимое файла не соответствует подписи. Проверьте файл в «Безопасности Windows».':'Не удалось подтвердить подпись файла.');
   if(action==='startup')setReply('В списке Windows отключайте только знакомые приложения, если они не нужны при входе.');
  }catch{setReply('Проверьте, что процесс ещё запущен, и повторите замер. Доступ к системным файлам может быть ограничен.')}
  finally{setRunning(false)}
 }
 return <details className="process-row">
  <summary><span>{row.name}</span><b>{focus==='ram'?memory(row.ram):cpu(row.cpu)}</b><ChevronDown size={14}/></summary>
  <div>
   <h4>{row.name}.exe · PID {row.pid}</h4>
   <p>{row.instances>1?'Сумма по группе из '+row.instances+' процессов. Действия относятся к процессу с наибольшим расходом памяти. ':''}
    CPU {cpu(row.cpu)} · ОЗУ {memory(row.ram)}</p>
   <p>{row.sustained?'Стабильно нагружает процессор в простое. Если приложение сейчас не нужно, закройте его обычным способом и повторите проверку.':
     focus==='ram'?'Эту память приложение держит в ОЗУ. Если свободной памяти мало, перед игрой можно закрыть ненужные вкладки и программы.':
     'Это средняя доля мощности всего процессора. Влияние на FPS зависит от игры и свободных ресурсов.'}</p>
   <div className="process-actions">
    <button className="button secondary" disabled={!api||running} onClick={()=>void inspect('signature')}>Проверить подпись</button>
    <button className="button secondary" disabled={!api||running} onClick={()=>void inspect('location')}>Показать файл</button>
    {row.startup&&<button className="button secondary" disabled={!api||running} onClick={()=>void inspect('startup')}>Проверить автозапуск</button>}
   </div>
   {(running||reply)&&<p role="status">{running?'Проверяем…':reply}</p>}
  </div>
 </details>;
}
export function BackgroundCheck({locked}:{locked:boolean}){
 const [load,setLoad]=useState<Load|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const [elapsed,setElapsed]=useState(0);
 useEffect(()=>{
  if(!busy)return;
  const start=Date.now(),timer=setInterval(()=>setElapsed(Math.min(30,Math.floor((Date.now()-start)/1000))),500);
  return ()=>clearInterval(timer);
 },[busy]);
 useEffect(()=>{
  let active=true;
  void window.lagophone?.diagnostics?.('lastLoad').then(value=>{if(active&&value?.ram)setLoad(value)}).catch(()=>{});
  return ()=>{active=false};
 },[]);
 if(!window.lagophone?.diagnostics)return null;
 async function run(){
  if(!window.lagophone?.diagnostics||busy)return;
  setElapsed(0);setBusy(true);setError(false);setLoad(null);
  try{setLoad(await window.lagophone.diagnostics('background'))}catch{setError(true)}
  finally{setBusy(false)}
 }
 const high=load?.cpu.filter(x=>x.sustained).map(x=>x.name);
 return <details className="pc-drawer process-check">
  <summary><Activity size={16}/>Анализ фоновых процессов<ChevronDown size={16}/></summary>
  <div className="pc-body">
   <div className="pc-between"><div><h3>Что занимает оперативную память и процессор</h3>
    <p>Запустите проверку и оставьте ПК в покое на 30 секунд. Игры и GTM PC исключим. Программы останутся открытыми.</p></div>
    <button className="button secondary" onClick={()=>void run()} disabled={locked||busy}>{busy?elapsed===30?'Сводим данные…':elapsed+' / 30 с':load?'Проверить снова':'Проверить нагрузку'}</button>
   </div>
   {busy&&<progress value={elapsed} max={30} aria-label="Замер фоновой нагрузки"/>}
   {error&&<p role="alert">Windows не предоставила данные о процессах. Повторите проверку.</p>}
   {load&&<>
    <div role="status" className="process-result">
     <b>{!load.idle?'Во время проверки ПК использовался':high?.length?'Постоянная нагрузка в простое · '+high.join(', '):'Постоянной нагрузки на CPU в простое не обнаружено'}</b>
     <p>{!load.idle?'Для оценки простоя повторите проверку без мыши и клавиатуры.':'Отмечаем приложения, которые занимали от 5% CPU не менее чем в 60% замеров в простое.'}</p>
    </div>
    <div className="process-lists">{(['ram','cpu'] as const).map(key=><section key={key}>
     <h4>{key==='ram'?'Оперативная память':'Процессор'}</h4>
     {load[key].map(row=><ProcessRow key={row.pid} row={row} at={load.at} focus={key}/>)}
     {!load[key].length&&<p>Нет данных о заметной нагрузке.</p>}
    </section>)}</div>
    <p>Средние значения за {load.seconds} с · {new Date(load.at).toLocaleTimeString('ru-RU')}. Нажмите на процесс, чтобы проверить файл и увидеть рекомендации.</p>
   </>}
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
  <span>{load?'Индексатор · '+cpu(load.indexer)+' CPU в последнем тесте. ':'Нагрузка индексатора не измерена. '}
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
     <p>{data.lastLoad?'Индексатор занимал '+cpu(data.lastLoad.indexer)+' CPU. ':'Сначала измерьте нагрузку в «Оптимизация игр» → «Анализ фоновых процессов». '}В окне индексирования нажмите «Изменить». Если каталог игры отмечен, можно снять галочку только с него. Чтобы вернуть папку в поиск, отметьте её снова.</p></div>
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
