// SMBIOS uses 0 for an unknown rate and 0xffff for an extended rate.
// Keep the two firmware fields separate: Speed is not a configured clock.
const rate=value=>Number.isSafeInteger(value)&&value>0&&value<0xffff?value:null;
const label=value=>typeof value==='string'?value.trim():'';
const plural=new Intl.PluralRules('ru');

export function memoryReport(system){
 const modules=(Array.isArray(system?.memory)?system.memory:[]).map(module=>{
  const configured=rate(module?.configuredSpeed),speed=rate(module?.speed);
  const model=[label(module?.manufacturer),label(module?.partNumber)].filter(Boolean).join(' ');
  const capacity=Number.isFinite(module?.capacityGiB)&&module.capacityGiB>0?module.capacityGiB:null;
  // Allow for small firmware rounding differences, e.g. 2666 and 2667.
  const slower=!!(configured&&speed&&configured<speed*0.99);
  return {configured,speed,model,capacity,slower};
 });
 const count=modules.length||(Number.isSafeInteger(system?.slots)&&system.slots>0?system.slots:null);
 const rates=new Set(modules.map(m=>m.configured));
 const complete=modules.length>0&&!rates.has(null);
 const summary=complete
  ? rates.size===1 ? modules[0].configured+' МТ/с' : 'Разные скорости'
  : null;
 const moduleCount=count&&count+' '+({one:'модуль',few:'модуля',many:'модулей'})[plural.select(count)];
 const detail=[summary,moduleCount].filter(Boolean).join(' · ')||'Нет данных о модулях';
 return {modules,detail,slower:modules.some(m=>m.slower)};
}
