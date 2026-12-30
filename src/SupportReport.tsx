import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FileText,X} from 'lucide-react';
export function SupportReport({onClose}:{onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [manual,setManual]=useState('unknown'),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [preview,setPreview]=useState<{id?:string;text?:string}|null>(null);
 useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close()},[]);
 async function run(action:'baseline'|'preview'|'save'){
  if(busy||!window.lagophone?.supportReport)return;
  setBusy(true);setMessage('');
  if(action!=='save')setPreview(null);
  try{
   const result=await window.lagophone.supportReport(action,action==='save'?preview?.id:manual);
   if(action==='preview')setPreview(result);
   if(action==='baseline')setMessage(result.saved?'Текущее состояние сохранено для сравнения.':'Не удалось сохранить исходное состояние.');
   if(action==='save')setMessage(result.saved?'Отчёт сохранён на компьютере.':'Сохранение отменено.');
  }catch{setMessage('Не удалось завершить действие. Дождитесь окончания других операций и повторите попытку.')}
  finally{setBusy(false)}
 }
 return createPortal(<dialog className="pc-report" ref={dialog} onCancel={onClose} aria-label="Проверка результата">
  <div className="pc-between"><h2><FileText size={20}/>Проверка результата</h2><button aria-label="Закрыть отчёт" onClick={onClose}><X size={18}/></button></div>
  <p>Перед применением системных твиков GTM PC сохраняет сведения о подключении, звуке и лаунчерах. Для другой проверки можно вручную заменить исходный замер.</p>
  <label className="pc-between">Запуск игры после изменений<select disabled={busy} value={manual} onChange={e=>{setPreview(null);setMessage('');setManual(e.target.value)}}>
   <option value="unknown">Не проверял</option><option value="ok">Игра запустилась</option><option value="fail">Не запустилась</option>
  </select></label>
  <div className="pc-bar"><button className="button primary" disabled={busy} onClick={()=>void run('preview')}>Проверить результат</button>
   <button className="button secondary" disabled={busy} onClick={()=>void run('baseline')}>Обновить исходный замер</button></div>
  {busy&&<p role="status">Подождите…</p>}
  {preview?.text&&<><pre tabIndex={0}>{preview.text}</pre>
   <p>В TXT попадёт только текст выше. Программа никуда его не отправляет.</p>
   <button className="button primary" disabled={busy} onClick={()=>void run('save')}>Сохранить TXT</button></>}
  {message&&<p role="status">{message}</p>}
 </dialog>,document.body);
}
