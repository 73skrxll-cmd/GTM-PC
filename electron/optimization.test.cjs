const {test}=require('node:test');
const assert=require('node:assert/strict');
const {catalog,buildPlan}=require('./optimization.cjs');
const input=(extra={})=>({profile:'basic',uses:Object.fromEntries(catalog.features.map(f=>[f.id,true])),power:'keep',game:'none',sysmain:false,selected:['game-mode','transparency'],...extra});
test('basic preset never disables services; all features are preserved by default',()=>{
 const plan=buildPlan(input(),'11','11');
 assert.deepEqual(new Set(plan.ids),new Set(['game-mode','transparency']));
 for(const p of catalog.profiles){assert.deepEqual(new Set(buildPlan(input({profile:p.id}),'10','10').ids),new Set(['game-mode','transparency']))}
});
test('service changes require matching feature answers and profile level',()=>{
 for(const step of catalog.steps.filter(s=>s.feature)){
   const profile=catalog.profiles.find(p=>p.level===step.level).id,version=step.windows[0];
   assert.throws(()=>buildPlan(input({profile,selected:[step.id]}),version,version));
   const plan=buildPlan(input({profile,uses:{...input().uses,[step.feature]:false},selected:[step.id]}),version,version);
   assert.deepEqual(plan.ids,[step.id]);
   assert.throws(()=>buildPlan(input({uses:{...input().uses,[step.feature]:false},selected:[step.id]}),version,version));
 }
});
test('SysMain is opt-in and only available in deep profile',()=>{
 assert.throws(()=>buildPlan(input({profile:'deep',selected:['sysmain']}),'11','11'));
 assert.throws(()=>buildPlan(input({profile:'balanced',sysmain:true,selected:['sysmain']}),'11','11'));
 assert.deepEqual(buildPlan(input({profile:'deep',sysmain:true,selected:['sysmain']}),'11','11').ids,['sysmain']);
});
test('refuses unknown OS, duplicate actions, malformed options and injection',()=>{
 for(const changes of [{profile:'unknown'},{power:';cmd'},{game:'unknown'},{uses:{}},{sysmain:'true'},{selected:['game-mode','game-mode']},{selected:['Defender']},{selected:['__proto__']},{selected:[]}])assert.throws(()=>buildPlan(input(changes),'11','11'));
 assert.throws(()=>buildPlan(input(),'11','10'));
 assert.throws(()=>buildPlan(input(),'12','12'));
 assert.throws(()=>buildPlan(null,'11','11'));
});
test('power and per-game GPU requests require actual choices and a main-process game path',()=>{
 assert.throws(()=>buildPlan(input({selected:['power']}),'11','11'));
 assert.deepEqual(buildPlan(input({power:'high',selected:['power']}),'11','11').ids,['power']);
 assert.throws(()=>buildPlan(input({game:'cs2',selected:['game-gpu']}),'11','11'));
 const plan=buildPlan(input({game:'cs2',selected:['game-gpu']}),'11','11','C:\\Games\\cs2.exe');
 assert.equal(plan.gamePath,'C:\\Games\\cs2.exe');
 assert.equal(buildPlan(input({game:'cs2'}),'11','11','C:\\Games\\cs2.exe').gamePath,null);
});
test('catalog has unique identifiers and excludes protected services and risky commands',()=>{
 assert.equal(new Set(catalog.steps.map(s=>s.id)).size,catalog.steps.length);
 const allowed=['Spooler','bthserv','Fax','WSearch','MapsBroker','WMPNetworkSvc','RemoteRegistry','SysMain'];
 for(const step of catalog.steps.filter(s=>s.service))assert.ok(allowed.includes(step.service));
 const fs=require('node:fs');const script=fs.readFileSync(require('node:path').join(__dirname,'optimizer.ps1'),'utf8');
 assert.doesNotMatch(script,/Stop-Service[^\r\n]*-Force|Remove-AppxPackage|bcdedit|Set-MpPreference|netsh|Remove-Item[^\r\n]*-Recurse/i);
 const registry=require('./registry-specs.json');
 for(const id of catalog.steps.map(s=>s.id))assert.ok(Object.hasOwn(registry,id)||script.includes("'"+id+"'")||script.includes(id+'='),id+' missing in worker');
});

test('basic has 18 choices without disabling services, user functions or machine policies',()=>{
 const basic=catalog.steps.filter(s=>s.level===0&&!s.special);
 assert.equal(basic.length,18);
 assert.ok(basic.every(s=>!s.feature&&!s.service));
 const specs=require('./registry-specs.json');
 for(const step of basic){assert.ok(specs[step.id]?.length);for(const spec of specs[step.id]){assert.notEqual(spec.hive,'machine');assert.notEqual(spec.afterAbsent,true);}}
});
test('recommendations materially differ and a dedicated power scheme is independent of system profile',()=>{
 const basic=['animations','transparency','menu-delay','hover-delay','taskbar-animation','selection-effects','icon-shadows','drag-content','startup-delay','explorer-promos','windows-tips','welcome-promos','lockscreen-facts','start-promos','settings-promos','suggested-installs','search-highlights','game-mode'];
 const medium=[...basic,'fax','edge-startup','edge-background','widgets','restart-apps','delivery-p2p','desktop-peek','power'];
 const deep=[...medium,'maps','media','remote-registry','activity-sync','mmcss'];
 const uses=Object.fromEntries(catalog.features.map(f=>[f.id,f.defaultUse]));
 for(const [profile,power,selected] of [['basic','keep',basic],['balanced','high',medium],['deep','lagophone',deep]]){
   assert.deepEqual(new Set(buildPlan(input({profile,power,selected,uses}),'10','10').ids),new Set(selected));
 }
 for(const profile of ['basic','balanced','deep'])assert.deepEqual(buildPlan(input({profile,power:'lagophone',selected:['power']}),'11','11').ids,['power']);
});
test('every registry tweak is scoped and independently reversible without duplicate targets',()=>{
 const specs=require('./registry-specs.json'),targets=new Set();
 for(const [id,items] of Object.entries(specs)){
  assert.ok(catalog.steps.some(s=>s.id===id)||id==='power-throttling'&&items.every(s=>s.legacy===true));
  for(const spec of items){
   if(spec.autorun){
     assert.equal(spec.kind,'Binary');assert.ok(/^startup-(steam|epic|discord|spotify)$/.test(id));
     assert.equal(spec.path,'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run');
     assert.deepEqual(spec.value,[3,...Array(11).fill(0)]);
   }else assert.ok(['DWord','String'].includes(spec.kind));
   assert.ok(!spec.hive||spec.hive==='machine');
   assert.ok(!spec.path.includes('..')&&!spec.path.startsWith('Registry:'));
   const target=[spec.hive||'user',spec.path,spec.name].join('|').toLowerCase();
   assert.ok(!targets.has(target),'Overlapping settings would corrupt batch rollback: '+id);targets.add(target);
  }
 }
});
test('fullscreen experiment is scoped to the chosen executable and keeps the game path in the worker payload',()=>{
 assert.throws(()=>buildPlan(input({profile:'balanced',game:'cs2',selected:['game-fullscreen']}),'11','11'));
 assert.throws(()=>buildPlan(input({game:'cs2',selected:['game-fullscreen']}),'11','11','C:\\Games\\cs2.exe'));
 const result=buildPlan(input({profile:'balanced',game:'cs2',selected:['game-fullscreen']}),'11','11','C:\\Games\\cs2.exe');
 assert.equal(result.gamePath,'C:\\Games\\cs2.exe');assert.deepEqual(result.ids,['game-fullscreen']);
});

test('background power throttling removal is no longer an applicable gaming tweak',()=>{
 assert.equal(catalog.steps.some(s=>s.id==='power-throttling'),false);
 assert.throws(()=>buildPlan(input({profile:'deep',selected:['power-throttling']}),'11','11'));
 const legacy=require('./registry-specs.json')['power-throttling'];assert.ok(legacy.every(s=>s.legacy===true),'Keep exact targets available only for old journal restoration');
});
test('descriptions explain benefits and costs without registry instructions',()=>{
 for(const step of catalog.steps){assert.ok(step.benefit&&step.tradeoff);assert.doesNotMatch(step.detail,/HwSchMode|GpuPreference|PowerThrottlingOff|SystemResponsiveness|HKCU|HKLM|=\s*[0-9]/)}
 for(const id of ['hags','power','mmcss','spooler','bluetooth','game-fullscreen'])assert.ok(catalog.steps.find(s=>s.id===id).attention);
});

test('standalone game optimization accepts only the chosen game actions and no system settings',()=>{
 const selection=input({scope:'game',game:'cs2',selected:['game-gpu','game-priority']});
 const plan=buildPlan(selection,'11','11','C:\Games\cs2.exe',26100);
 assert.equal(plan.scope,'game');assert.equal(plan.game,'cs2');assert.deepEqual(plan.ids,['game-gpu','game-priority']);assert.deepEqual(plan.ratingPlan.ids,[]);
 for(const selected of [['transparency'],['power'],['game-gpu','transparency']])assert.throws(()=>buildPlan({...selection,selected},'11','11','C:\Games\cs2.exe',26100));
 assert.throws(()=>buildPlan({...selection,power:'high'},'11','11','C:\Games\cs2.exe',26100));
 assert.throws(()=>buildPlan(selection,'11','11',null,26100));
 const whitelist=require('./game-executables.json');assert.deepEqual([...whitelist].sort(),[...new Set(catalog.games.flatMap(g=>g.executables))].sort());
 for(const game of ['dota2','cs2','pubg','deadlock','fortnite'])assert.ok(catalog.games.find(g=>g.id===game)?.executables.length);
});

test('standalone power accepts only one power action and carries no system rating plan',()=>{
 const plan=buildPlan({...input({power:'lagophone',selected:['power']}),scope:'power'},'11','11');
 assert.deepEqual(plan.ids,['power']);assert.deepEqual(plan.ratingPlan.ids,[]);assert.equal(plan.scope,'power');
 for(const selected of [['transparency'],['power','transparency'],[]])assert.throws(()=>buildPlan({...input({power:'lagophone',selected}),scope:'power'},'11','11'));
 assert.throws(()=>buildPlan({...input({power:'lagophone',selected:['power'],game:'cs2'}),scope:'power'},'11','11'));
});

test('a manually selected game can receive only game actions',()=>{
 const id='custom-'+'a'.repeat(32),gamePath='D:\\Games\\MyGame.exe';
 const plan=buildPlan(input({scope:'game',game:id,selected:['game-gpu','game-priority']}),'11','11',gamePath);
 assert.equal(plan.game,id);assert.equal(plan.gamePath,gamePath);assert.deepEqual(plan.ids,['game-gpu','game-priority']);
 assert.throws(()=>buildPlan(input({scope:'game',game:id,selected:['game-gpu']}),'11','11',null));
 assert.throws(()=>buildPlan(input({scope:'game',game:id,selected:['transparency']}),'11','11',gamePath));
});
test('the three prepared profiles are cumulative, compatible and never pick a service, peripheral or experimental item',()=>{
 const {presetSteps,systemInput}=require('../shared/tweak-selection.mjs');
 const {forWindows}=require('../shared/windows-compatibility.mjs');
 assert.deepEqual(catalog.profiles.map(p=>p.name),['Базовый','Средний','Глубокий']);
 const allowlist=catalog.profiles.flatMap(p=>p.additions);
 assert.equal(allowlist.length,new Set(allowlist).size);
 for(const id of allowlist)assert.ok(catalog.steps.find(s=>s.id===id),id);
 for(const [version,build,expected] of [['10',19045,[10,21,31]],['11',26100,[10,21,30]]]){
  const available=forWindows(catalog.steps,version,build);
  let previous=[];
  for(const p of catalog.profiles){
   const rows=presetSteps(catalog.profiles,p.id,available);
   assert.ok(rows.every(s=>!s.special&&!s.service&&!s.experimental&&!s.sensitive));
   const ids=rows.map(s=>s.id);
   assert.equal(ids.length,expected[p.level]);
   assert.ok(previous.every(id=>ids.includes(id)));
   assert.equal(ids.includes('capture'),p.id==='deep');
   const input=systemInput(catalog,ids,p.id);
   assert.equal(input.power,'keep');assert.equal(input.game,'none');
   for(const feature of ['printer','bluetooth','search','oneDrive'])assert.equal(input.uses[feature],true);
   assert.deepEqual(buildPlan(input,version,version,null,build).ids,ids);
   previous=ids;
  }
 }
});
test('every selectable library action produces exactly one compatible native change request, with no companion actions',()=>{
 const {systemInput,searchTweaks}=require('../shared/tweak-selection.mjs');
 const {forWindows}=require('../shared/windows-compatibility.mjs');
 const tested=new Set();
 for(const [version,build] of [['10',19045],['11',26100]]){
  const rows=forWindows(catalog.steps,version,build).filter(s=>!s.special);
  assert.ok(rows.length>=100);
  for(const s of rows){
   assert.ok(s.label&&s.summary&&s.summary.length<=145,s.id);
   const request=systemInput(catalog,[s.id]);
   assert.deepEqual(buildPlan(request,version,version,null,build).ids,[s.id]);
   if(s.service)assert.equal(s.sensitive,true);
   tested.add(s.id);
  }
  for(const [text,match] of [['ПРИНТЕР','spooler'],['блютуз','bluetooth'],['hags','hags'],['МЫШЬ ускорение','mouse-linear']]){
   assert.ok(searchTweaks(rows,text,'',new Set()).some(s=>s.id===match),text);
  }
  assert.deepEqual(searchTweaks(rows,'','selected',new Set(['spooler'])).map(s=>s.id),['spooler']);
  for(const id of ['game-gpu','power','wrong'])assert.throws(()=>systemInput(catalog,[id]));
 }
 assert.equal(tested.size,catalog.steps.filter(s=>!s.special).length);
});
test('even a full library request stays below the Windows command line limit',async()=>{
 const {systemInput}=require('../shared/tweak-selection.mjs');
 const {forWindows}=require('../shared/windows-compatibility.mjs');
 const {elevatedWorker}=require('./windows-powershell.cjs');
 const rows=forWindows(catalog.steps,'11',26100).filter(s=>!s.special);
 const plan=buildPlan(systemInput(catalog,rows.map(s=>s.id)),'11','11',null,26100);
 const encoded=Buffer.from(JSON.stringify({...plan,sid:'S-1-5-21-1-2-3-1000'}),'utf8').toString('base64');
 const code=await elevatedWorker(`& '${'w'.repeat(260)}' -Mode apply -PayloadBase64 '${encoded}' -ResultPath '${'r'.repeat(260)}'`,(program,args,opts,done)=>{
  assert.ok(program.length+args.join(' ').length<32000);done(null,'0');
 });
 assert.equal(code,0);
});
