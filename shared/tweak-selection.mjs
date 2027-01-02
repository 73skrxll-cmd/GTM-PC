// A new library entry never becomes part of a preset unless named explicitly.
export function presetSteps(profiles,profileId,available) {
  const profile=profiles.find(item=>item.id===profileId);
  if(!profile)return [];
  const ids=new Set(profiles.filter(p=>p.level<=profile.level).flatMap(p=>p.additions));
  return available.filter(step=>ids.has(step.id)&&!step.special&&!step.service&&!step.experimental&&!step.sensitive&&step.level<=profile.level);
}

// The worker accepts precise action IDs. It must not infer extra changes from
// the tier, from an unfinished questionnaire in an older version or from a search.
export function systemInput(catalog,selection,profileId) {
  const profile=catalog.profiles.find(row=>row.id===profileId);
  const selected=new Set(selection);
  const steps=catalog.steps.filter(s=>!s.special&&selected.has(s.id));
  if(!steps.length||steps.length!==selection.length)throw Error('Проверьте список выбранных твиков.');
  const level=Math.max(...steps.map(step=>step.level));
  const allFeatures=new Set(steps.map(step=>step.feature).filter(Boolean));
  return {
    profile:profile&&profile.level>=level?profile.id:catalog.profiles.find(p=>p.level===level).id,
    game:'none',power:'keep',sysmain:selected.has('sysmain'),selected:steps.map(s=>s.id),
    uses:Object.fromEntries(catalog.features.map(item=>[item.id,!allFeatures.has(item.id)]))
  };
}

export function searchTweaks(steps,text,category,selected){
  const fold=value=>value.toLocaleLowerCase('ru').replace(/ё/g,'е');
  const words=fold(text).trim().split(/\s+/).filter(Boolean);
  return steps.filter(step=>{
    if(category==='selected'?!selected.has(step.id):category&&step.category!==category)return false;
    const terms=fold([step.label,step.summary,step.name,step.category,step.id,step.service,step.keywords].filter(Boolean).join(' '));
    return words.every(word=>terms.includes(word));
  });
}
