const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {catalog,buildPlan}=require('./optimization.cjs');
const {presetSteps,systemInput}=require('../shared/tweak-selection.mjs');
const {forWindows}=require('../shared/windows-compatibility.mjs');
const {buildDriverCatalog,buildDriverRecommendations}=require('../shared/drivers.mjs');
const {createDriverUpdates}=require('./driver-updates.cjs');
const {createGameTools}=require('./game-tools.cjs');
const {createOptimizerSession}=require('./optimizer-session.cjs');
const {windowsPowerShellExecutable,windowsPowerShellEnvironment}=require('./windows-powershell.cjs');
const registry=require('./registry-specs.json');
const plans=require('../shared/power-plans.json');

// Simulated OS identifiers. Windows 11 also reports a 10.0 kernel version.
// Counts are upper bounds before the per-PC availability checks.
const versions=[
 {version:'10',build:19045,library:104,windowed:false},
 {version:'11',build:22000,library:106,windowed:false},
 {version:'11',build:22621,library:107,windowed:true},
 {version:'11',build:26100,library:116,windowed:true}
];
const game={id:'cs2',gamePath:'D:\\Games\\cs2.exe'};
const base={profile:'basic',uses:Object.fromEntries(catalog.features.map(f=>[f.id,true])),sysmain:false};
const byId=steps=>steps.map(s=>s.id);
const available=({version,build})=>forWindows(catalog.steps,version,build).filter(step=>!step.special);
for(const os of versions){
 const {version,build}=os,other=version==='10'?'11':'10';
 const label='Windows '+version+' build '+build;
 const hardware={demo:false,version,build:String(build),architecture:'x64',cpu:'AMD Ryzen',vendor:'ASRock',
  board:'B450M-HDV R4.0',gpu:['NVIDIA GeForce GTX 1660 SUPER'],network:[{name:'Realtek PCIe GbE'},{name:'ZeroTier Virtual Port'}]};
 const plan=(input,file=null)=>buildPlan(input,version,version,file,build);
 test(label+' | presets, individual actions and native registry targets agree',()=>{
  const steps=available(os),ids=byId(steps);
  assert.equal(steps.length,os.library);
  const applies=row=>!row.legacy&&(!row.minBuild||row.minBuild<=build)&&(!row.maxBuild||row.maxBuild>=build);
  const supported=Object.keys(registry).filter(id=>registry[id].some(applies));
  assert.deepEqual(byId(steps.filter(s=>!s.service)).sort(),supported.sort());
  assert.equal(steps.find(s=>s.id==='widgets').label,version==='10'?'Отключить «Новости и интересы»':'Отключить панель виджетов');
  assert.deepEqual(registry.widgets.filter(applies).map(r=>r.name),[version==='10'?'ShellFeedsTaskbarViewMode':'AllowNewsAndInterests']);
  assert.equal(ids.includes('activity-sync'),version==='10');
  assert.equal(ids.includes('no-snap-bar'),os.windowed);
  assert.equal(ids.includes('taskbar-left'),version==='11');
  for(const item of catalog.steps.filter(s=>!s.special)){
   const input=systemInput(catalog,[item.id]);
   if(ids.includes(item.id))assert.deepEqual(plan(input).ids,[item.id]);
   else assert.throws(()=>plan(input),item.id+' should not be selectable');
  }
  for(const profile of catalog.profiles){
   const selected=byId(presetSteps(catalog.profiles,profile.id,steps));
   const native=plan(systemInput(catalog,selected,profile.id));
   assert.deepEqual(native.ids,selected);
   assert.equal(native.ids.length,[10,21,version==='10'?31:30][profile.level]);
   assert.ok(native.ratingPlan.ids.every(id=>ids.includes(id)));
   assert.ok(!native.ids.includes('power')&&!native.ids.includes('hags'));
  }
  const input=systemInput(catalog,['game-mode']);
  assert.throws(()=>buildPlan(input,other,version,null,build),/Windows/);
  assert.throws(()=>buildPlan(input,other,other,null,build),/Windows/);
 });

 test(label+' | dedicated power and per-EXE plans reject a different Windows selection',()=>{
  for(const {id} of plans){
   const input={...base,scope:'power',power:id,game:'none',selected:['power']};
   if(id==='keep'){assert.throws(()=>plan(input));continue}
   const chosen=plan(input);
   assert.equal(chosen.power,id);
   assert.deepEqual(chosen.ids,['power']);
   assert.deepEqual(chosen.ratingPlan.ids,[]);
   assert.throws(()=>buildPlan(input,other,version,null,build),/Windows/);
  }
  const input={...base,scope:'game',game:game.id,power:'keep',selected:['game-gpu','game-fullscreen','game-priority']};
  const chosen=plan(input,game.gamePath);
  assert.deepEqual(chosen.ids,input.selected);
  assert.equal(chosen.gamePath,game.gamePath);
  assert.throws(()=>buildPlan(input,other,version,game.gamePath,build),/Windows/);
 });

 test(label+' | driver recommendations and Windows Update use the detected OS',async()=>{
  const data=buildDriverCatalog(hardware,other);
  assert.ok(data.every(category=>category.windows===version));
  const links=buildDriverRecommendations(data).map(row=>row.link);
  assert.deepEqual(links.filter(l=>l.id.includes('vcredist')).map(l=>l.id),['components:vcredist-x64']);
  for(const id of ['gpu:nvidia-driver','chipset:amd-chipset-b450'])
   assert.ok(links.find(l=>l.id===id).note.includes('Windows '+version));
  assert.equal(data.find(c=>c.id==='network').device,'Realtek PCIe GbE');
  const offer={id:'11111111-2222-3333-4444-555555555555',revision:1,class:'Display',title:'Fixture',blocked:''};
  const calls=[];
  const service=createDriverUpdates({
   worker:'fixture.ps1',platform:'win32',release:()=>'10.0.'+build,optimizer:createOptimizerSession(),
   confirm:async()=>({response:0}),
   execute:(exe,args,options,done)=>{
    calls.push(args.at(-1));assert.equal(options.windowsHide,true);
    done(null,JSON.stringify({ok:true,updates:[offer]}));
   }
  });
  assert.throws(()=>service.search(other),/Windows/);
  assert.equal((await service.search(version)).updates.length,1);
  await assert.rejects(service.install(other,offer.id,offer.revision),/Windows/);
  assert.equal((await service.install(version,offer.id,offer.revision)).cancelled,true);
  assert.deepEqual(calls,['scan']);
 });

 test(label+' | game tools expose only supported settings and guard NVIDIA operations',async()=>{
  const visits=[],changes=[];
  const tools=createGameTools({
   system:async()=>hardware,gameState:async()=>({ok:true,windows:{version,build},savedGames:[game]}),
   session:createOptimizerSession(),exists:async()=>true,confirm:async()=>({response:1}),
   driver:{prepare:async()=>({}),apply:async target=>{changes.push(target.gamePath);return {state:'applied'}}},
   shell:{openExternal:async uri=>{visits.push(uri)}},activities:{add:async()=>{}}
  });
  await assert.rejects(tools.open('startup',null,other),/Windows/);
  await tools.open('startup',null,version);
  if(os.windowed)await tools.open('graphics',null,version);
  else await assert.rejects(tools.open('graphics',null,version));
  assert.deepEqual(visits,os.windowed?['ms-settings:startupapps','ms-settings:display-advancedgraphics']:['ms-settings:startupapps']);
  await assert.rejects(tools.profile('apply',game.id,other),/Windows/);
  await tools.profile('apply',game.id,version);
  assert.deepEqual(changes,[game.gamePath]);
 });
}

// Run the PowerShell reader and native inspection functions on the same fixtures.
// No Windows writes, credential prompts, real provider calls or network access.
const pwsh=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('hardware, system, power and game inspection agree on all four build numbers',{skip:!pwsh},()=>{
 const script=`
 $ErrorActionPreference='Stop'
 $root='${__dirname.replaceAll("'","''")}'
 $tokens=$null;$errors=$null
 $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'optimizer.ps1'),[ref]$tokens,[ref]$errors)
 if($errors.Count){throw ($errors|Out-String)}
 foreach($node in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){
   Invoke-Expression $node.Extent.Text
 }
 foreach($node in $ast.FindAll({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -in @('$services','$plans','$managedPlan','$adaptivePlan')},$false)){
   Invoke-Expression $node.Extent.Text
 }
 $registry=Load-RegistryCatalog (Join-Path $root 'registry-specs.json')
 function Read-State {}
 function Get-PhysicalDisk {}
 function Get-CimInstance($ClassName,$Property) {
   switch($ClassName){
    'Win32_OperatingSystem' {@{BuildNumber=$global:fixtureBuild;LastBootUpTime=(Get-Date).AddHours(-1)}}
    'Win32_Processor' {@{Architecture=9}}
    'Win32_ComputerSystem' {@{TotalPhysicalMemory=16GB}}
   }
 }
 function Get-ItemPropertyValue($LiteralPath,$Name){
   if($Name -ne 'CurrentBuildNumber'){throw $Name}
   return $global:fixtureBuild
 }
 function Get-Registry($path,$name){return @{exists=$true;kind='DWord';value=0}}
 function Get-Service($Name){return @{Status='Running'}}
 function Service-State($name){return @{start=2;running=$true}}
 function Active-Plan {return $plans.balanced}
 function Invoke-PowerCfg($op){if($op -ne '/list'){throw $op};$global:LASTEXITCODE=0;return $plans.balanced}
 $rows=foreach($number in @(${versions.map(v=>v.build).join(',')})){
   $global:fixtureBuild=$number
   $hw=(& (Join-Path $root 'hardware.ps1'))|ConvertFrom-Json
   $sys=Inspect
   $power=Power-Inspect
   $game=Game-Inspect
   @{version=$hw.version;build=[int]$hw.build;system=$sys.windows;game=$game.windows;power=$power.windows;
     plans=$power.plans;ids=@($sys.checks|ForEach-Object {$_.id})}
 }
 ConvertTo-Json -InputObject $rows -Depth 6 -Compress
 `;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  env:process.platform==='win32'?windowsPowerShellEnvironment():process.env,timeout:30000,encoding:'utf8',windowsHide:true
 });
 const actual=JSON.parse(raw.replace(/^\uFEFF/,''));
 assert.equal(actual.length,versions.length);
 for(const [index,row] of actual.entries()){
  const {version,build}=versions[index];
  assert.equal(row.version,version);assert.equal(row.build,build);
  for(const scope of ['system','game','power'])assert.deepEqual(row[scope],{version,build});
  assert.deepEqual(row.plans,{adaptive:true,lagophone:true,balanced:true,high:false,ultimate:false});
  assert.deepEqual(row.ids.sort(),byId(available(versions[index])).sort());
 }
});
