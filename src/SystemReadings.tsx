import {useEffect,useState} from 'react';
import type {System} from './main';
const labels:Record<string,string>={cpu:'процессор',gpu:'видеокарта',ram:'объём памяти',memory:'скорость памяти',board:'плата',os:'Windows',disks:'накопители',pnp:'подключённые устройства',network:'сеть',audio:'звук',computer:'модель ПК',enclosure:'корпус',apps:'программы',startup:'автозагрузка',updates:'обновления Windows',graphics:'видеодрайверы',power:'питание'};
const names=(keys:string[])=>keys.map(k=>labels[k]||k).join(', ');
const time=(at:number)=>new Date(at).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
export function ReadingNotice({system}:{system:System}){
 const old=Object.entries(system.previous||{});
 if(!system.deviceConflict&&!system.unavailable?.length&&system.readState!=='error')return null;
 return <div className="reading-note" role="status">
   {system.readState==='error'?<p>Не удалось прочитать данные компьютера. Нажмите «Обновить данные».</p>:
    !!system.unavailable?.length&&<p>Нет свежих данных — {names(system.unavailable)}.</p>}
   {system.deviceConflict&&<p>Сведения о корпусе и модели расходятся. Рекомендации по совместимости ограничены.</p>}
   {old.length>0&&<details><summary>Последние известные значения</summary>
     <p>Эти сведения не участвуют в подборе драйверов и рекомендациях.</p>
     {old.map(([id,item])=><p key={id}>{time(item.at)} · {labels[id]} — {item.text}{id==='memory'?' МТ/с':''}</p>)}
   </details>}
 </div>;
}
type Summary=Awaited<ReturnType<NonNullable<NonNullable<Window['lagophone']>['systemHistory']>>>;
export function LocalHistory({revision}:{revision:number}){
 const [data,setData]=useState<Summary|null>(null);
 useEffect(()=>{
   let active=true;
   window.lagophone?.systemHistory?.().then(d=>{if(active)setData(d)}).catch(()=>{if(active)setData(null)});
   return ()=>{active=false};
 },[revision]);
 if(!data)return null;
 return <details className="local-history">
   <summary>Изменения за 7 дней <span>{data.error?'История недоступна':data.checkedAt?'Проверено '+time(data.checkedAt):'Ожидаем первую проверку'}</span></summary>
   <p>Действий GTM PC — {data.actions}. Изменений, обнаруженных при проверках, — {data.changes}.</p>
   <p>Программы, автозагрузка, обновления Windows, видеодрайверы и план питания сравниваются с предыдущей проверкой. Первое чтение каждой группы служит точкой отсчёта. История хранится на этом ПК.</p>
   {!!data.missing.length&&<p>Не удалось обновить — {names(data.missing)}. Предыдущие данные сохранены.</p>}
 </details>;
}
