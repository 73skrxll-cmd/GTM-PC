import {gameAnalysis} from './load-analysis.mjs';

const devices={desktop:'Настольный ПК',laptop:'Ноутбук','all-in-one':'Моноблок','mini-pc':'Мини-ПК'};
const kinds={24:'DDR3',26:'DDR4',34:'DDR5'};
const formats={8:'DIMM',12:'SO-DIMM'};
const validRate=n=>Number.isSafeInteger(n)&&n>=400&&n<16000;
const clean=v=>typeof v==='string'&&!/^(unknown|default string|system product name|to be filled by o.e.m.|none)$/i.test(v.trim())?v.trim():'';
export function recommendations(system,measurement,health){
 const cards=[];
 const add=(id,category,title,reason,check,action)=>cards.push({id,category,title,reason,check,action});
 const type=system.deviceConflict?'unknown':system.deviceType;
 const label=devices[type]||'Ваш компьютер';
 const desktop=type==='desktop'&&!system.unavailable?.includes('enclosure');
 if(system.readState==='error'||system.readState==='loading'||system.demo)return {label,cards};
 const board=clean(system.board),model=clean(system.model);
 const base=desktop?board:model;
 const samples=measurement?.phase==='complete'&&measurement.samples.length>=12?measurement.samples:[];
 const evidence=gameAnalysis(samples).matches;
 const ramBusy=evidence.some(m=>m.name==='Оперативная память');
 const game=clean(measurement?.name)||'Игре';
 const priority=health?.disks?.filter(d=>['critical','poor'].includes(d.grade))||[];
 if(priority.length){
  const failed=priority.some(d=>d.grade==='critical');
  add('backup','Сохранность данных',failed?'Сразу сохраните важные файлы':'Проверьте накопитель после резервной копии',
   priority.map(d=>d.name).join(', ')+'. '+(failed?'Есть критическое предупреждение.':'Есть предупреждение о состоянии диска.'),
   'Скопируйте данные на другой физический диск. Проверьте SMART перед очисткой или заменой.');
 }
 if(!system.unavailable?.includes('volumes')&&!priority.length){
  const low=(system.volumes||[]).filter(v=>/^[A-Z]:$/i.test(v.drive)&&v.size>=16&&Number.isFinite(v.free)&&v.free>=0&&v.free<=v.size&&
   (v.free<Math.min(v.size*.1,35)||v.system&&v.free<Math.min(15,v.size*.2))).sort((a,b)=>Number(b.system)-Number(a.system)||a.free-b.free);
  if(low.length){
   const v=low[0],target=Math.ceil(Math.min(v.size*.2,Math.max(v.system?20:10,Math.min(v.size*.15,50)))-v.free);
   add('space','Место на диске','Освободите около '+Math.max(1,target)+' ГБ на '+v.drive,
    low.map(d=>d.drive+' свободно '+d.free.toLocaleString('ru-RU',{maximumFractionDigits:1})+' из '+Math.floor(d.size)+' ГБ').join(' · '),
    'Проверьте временные файлы и перенесите крупные игры. Перед удалением просмотрите «Загрузки».','storage');
  }
 }
 const modules=system.memory||[],one=modules.length===1?modules[0]:null;
 const total=system.memorySlots;
 const slots=Number.isInteger(total)&&total>=modules.length&&total<=16?total:null;
 const room=slots&&slots>modules.length;
 const capacity=one?.capacityGiB;
 const size=Number.isInteger(capacity)&&capacity>=2&&capacity<=256&&(!system.ram||Math.abs(system.ram-capacity)<=Math.max(2,capacity*.12))?capacity:null;
 const typeName=kinds[one?.kind],form=formats[one?.form];
 const fixed=one&&([14,15,16,30,31,35].includes(one.form)||[27,28,29,30,35].includes(one.kind));
 const limit=system.memoryLimitGB;
 const insufficient=Number.isFinite(limit)&&limit>0&&size&&size*2>limit;
 const compatible=room&&size&&typeName&&form&&!one.ecc&&!fixed&&!insufficient&&devices[type]&&!system.deviceConflict&&
  !system.unavailable?.includes('memory')&&(!system.slots||system.slots===1)&&!(desktop&&form!=='DIMM')&&!(type==='laptop'&&form!=='SO-DIMM');
 if(compatible){
  const speed=validRate(one.configuredSpeed)?' · '+one.configuredSpeed+' МТ/с':'';
  add('ram','Оперативная память','Добавьте ещё '+size+' ГБ '+typeName+' '+form,
   'Один модуль из '+slots+speed+'. '+(ramBusy?'В игре памяти не хватает.':'Пара одинаковых модулей может увеличить пропускную способность.'),
   'Проверьте свободный разъём и поддержку '+(size*2)+' ГБ в инструкции '+(base||'устройства')+'. '+(type==='laptop'?'Часть памяти может быть распаяна. ':'')+'Подберите такой же модуль по маркировке, частоте и напряжению.');
 }else if(one||ramBusy){
  if(fixed){
   if(ramBusy||room)add('ram','Оперативная память','Проверьте, есть ли разъём для памяти','Возможна распаянная память. Количество модулей не подтверждает наличие разъёма.',
    'Сверьтесь с сервисной инструкцией '+(base||'устройства')+'. Если слота нет, расширить память нельзя.');
  }else if(ramBusy||one&&slots!==1&&!insufficient){
   add('ram','Оперативная память',slots===modules.length?'Проверьте замену комплекта памяти':'Уточните возможность расширения памяти',
    ramBusy?'В '+game+' просадки повторялись при нехватке свободной памяти.':'Windows видит один модуль. Данных для подбора второго недостаточно.',
    'Сверьте с инструкцией '+(base||'устройства')+' тип, число разъёмов и максимальный объём. До проверки покупать память рано.');
  }
 }
 const hot=samples.filter(s=>s.point.cpu.temp>=95).length;
 if(hot>=4)add('cooling','Охлаждение','Проверьте охлаждение процессора',
  'В '+game+' температура несколько раз достигала 95 °C. Допустимый предел зависит от модели.',
  'Сверьте предел для своего CPU. Проверьте вентиляцию и чистоту радиатора до покупки деталей.');
 const discrete=(system.gpu||[]).filter(g=>/GeForce (?:GTX|RTX|GT)\s*\d|Radeon (?:RX|Pro)\s*\w*\d|Arc(?:\(TM\))? [AB]\d{3}/i.test(g)&&!/mobile|laptop|Max-Q|\dM\b/i.test(g));
 const gpu=discrete.length===1?discrete[0]:null;
 const cpuBusy=evidence.some(m=>['Процессор','Поток процессора'].includes(m.name));
 const gpuBusy=gpu&&evidence.some(m=>m.name===gpu+' · 3D');
 const headroom=samples.filter(s=>Number.isFinite(s.point.cpu.load)&&s.point.cpu.load<80&&Number.isFinite(s.point.cpu.peak)&&s.point.cpu.peak<94).length;
 if(desktop&&board&&!system.unavailable?.some(f=>['board','gpu','cpu'].includes(f))&&system.cpu&&!ramBusy&&hot<4&&!priority.length){
  if(gpuBusy&&!cpuBusy&&headroom>=samples.length*.75){
   add('graphics','Видеокарта','Рассмотрите замену видеокарты',
    'В '+game+' просадки совпали с пределом '+gpu+'. У процессора оставался запас.',
    'Сначала снизьте разрешение и сравните ту же сцену. Проверьте PCIe x16 на '+board+', длину и толщину карты, мощность и разъёмы БП.');
  }else if(!cpuBusy&&!ramBusy&&gpu&&/\b(?:GTX\s*(?:9[5678]0|10[5678]0|16[56]0)|RX\s*[45][56789]0)\b/i.test(gpu)){
   const six=/1660\s*SUPER/i.test(gpu);
   add('gpu-model','Видеокарта · по модели','Для новых игр в Full HD начните с видеокарты',
    gpu+(six?' с 6 ГБ памяти':'')+' может ограничивать качество текстур и частоту кадров. Это ориентир по модели. Влияние на FPS в вашей игре пока не подтверждено.',
    'Сравните тесты вашей игры с Radeon RX 6700 XT 12 ГБ. До покупки сверьте размеры с корпусом, разъёмы и мощность блока питания с требованиями конкретной карты.');
  }else if(cpuBusy&&!gpuBusy&&gpu&&samples.filter(s=>s.point.gpu?.some(g=>g.name===gpu&&Number.isFinite(g.load)&&g.load<85)).length>=samples.length*.75){
   add('processor','Процессор','Проверьте возможности платы перед заменой CPU',
    'В '+game+' просадки совпали с нагрузкой на процессор. Сначала закройте фоновые задачи и повторите игру.',
    'Для '+board+' сверьте ревизию, сокет, список CPU и BIOS'+(clean(system.bios)?' (сейчас '+clean(system.bios)+')':'')+'. Уточните лимиты питания VRM и охлаждение по документации платы.');
  }
  if(/^(?:ASRock\s+)?B450M-HDV\s+R4\.0$/i.test(board)&&(!clean(system.vendor)||/ASRock/i.test(system.vendor))){
   add('board','Материнская плата · AM4','Проверьте питание платы перед заменой процессора',
    'ASRock B450M-HDV R4.0 имеет 6 фаз питания по спецификации и 4-контактный разъём питания CPU. По числу фаз нельзя определить перегрев или троттлинг.',
    'Для более мощного процессора проверьте список поддерживаемых CPU, версию BIOS и обдув VRM. Для видеокарты есть PCIe 3.0 x16, число линий зависит от процессора.');
  }
 }else if(!desktop&&!ramBusy&&hot<4&&evidence.some(m=>m.name.endsWith(' · 3D'))){
  add('settings','Игры','Снизьте разрешение рендеринга','В '+game+' просадки повторялись при высокой нагрузке на графику.',
   'Сравните ту же сцену. Попробуйте режим масштабирования «Качество», если игра его поддерживает.');
 }
 return {label,cards};
}
