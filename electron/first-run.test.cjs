'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');
const {prepare,createFirstRun}=require('./first-run.cjs');
const {createOptimizerSession}=require('./optimizer-session.cjs');
const {catalog}=require('./optimization.cjs');
const status=(build=26200)=>({
  ok:true,windows:{build,version:build>=22000?'11':'10'},
  availability:Object.fromEntries(catalog.steps.map(s=>[s.id,{available:true}])),
  tweakRecords:[{id:'transparency',conflict:true}],checks:[{id:'windows-tips',enabled:true}]
});
const inventory=()=>({edge:true,cloud:'unused',apps:['Microsoft.BingNews','Microsoft.Copilot','OneDrive','Microsoft.WindowsStore','unknown'].map(id=>({id,stamp:id+'-stamp'}))});
function fixture(params={}){
 const calls=[],session=createOptimizerSession();
 const service=createFirstRun({session,
  inspect:async()=>status(),scan:async()=>inventory(),
  run:async(mode,payload)=>{
    calls.push({mode,payload});
    return {ok:true,report:payload.ids?.map(id=>({id,status:'applied'}))||[],provisioned:['Microsoft.BingNews']};
  },
  progress:()=>{},activities:{add:async()=>true},
  remove:async(build,row)=>{calls.push({mode:'remove',build,...row});return {id:row.id,status:'removed'}},
  ...params
 });
 return {...service,calls,session};
}
test('first launch on 10/11 uses detected build, excludes unsupported, protected and previously managed settings',()=>{
 for(const build of [19045,22000,22631,26200]){
  const state=status(build),version=state.windows.version;
  const {options}=prepare(state,inventory(),version);
  const items=options.map(o=>o.id);
  assert.equal(new Set(options.map(o=>o.group)).size,7);
  assert.equal(items.includes('start-tips'),build>=22631);
  assert.equal(items.includes('game-background'),true);
  assert.match(options.find(o=>o.id==='widgets').label,version==='10'?/Новости/:/виджетов/);
  for(const key of ['Microsoft.WindowsStore','unknown','transparency','windows-tips','capture','spooler','onedrive-startup','sysmain','power'])assert.ok(!items.includes(key));
  assert.throws(()=>prepare(state,{},version==='10'?'11':'10'));
  assert.throws(()=>prepare({...state,needsRecovery:true},{},version));
  assert.throws(()=>prepare(state,{build:0},version));
 }
});
test('review does not mutate, never exposes package stamp, token is scoped and single-use',async()=>{
 const f=fixture(),plan=await f.review('11');
 assert.doesNotMatch(JSON.stringify(plan),/stamp/);
 for(const ids of [[],['widgets','widgets'],['unknown'],['capture'],['Microsoft.WindowsStore'],['../path'],[{}]])await assert.rejects(f.apply(plan.token,ids));
 await assert.rejects(f.apply('fake',['widgets']));
 assert.deepEqual(f.calls,[]);
 const first=f.apply(plan.token,['widgets','Microsoft.Copilot']);
 assert.ok(f.session.isRunning());
 await assert.rejects(f.apply(plan.token,['widgets']));
 assert.deepEqual((await first).removed,['Microsoft Copilot']);
 assert.deepEqual(f.calls[0].payload.ids,['widgets']);
 assert.equal(f.calls.length,2);
 assert.equal(f.session.isRunning(),false);
});
test('stale preview, recovery and package replacement do not trigger removals',async()=>{
 let now=0;
 const f=fixture({clock:()=>now});
 const plan=await f.review('11');
 now=16*60000;
 await assert.rejects(f.apply(plan.token,['widgets']));
 assert.deepEqual(f.calls,[]);
 const data=inventory(),g=fixture({scan:async()=>data});
 const selected=await g.review('11');
 data.cloud='protected';
 data.apps[1].stamp='changed';
 const r=await g.apply(selected.token,['Microsoft.Copilot','OneDrive']);
 assert.equal(r.skipped.length,2);assert.deepEqual(g.calls,[]);
 const h=fixture({scan:async()=>{throw Error('offline')}});
 const partial=await h.review('11');
 assert.ok(partial.unavailable);assert.ok(partial.options.every(item=>!item.remove));
});
test('UAC refusal and rollback stop before any removal',async()=>{
 for(const cancelled of [true,false]){
  const f=fixture({run:async()=>({ok:cancelled,cancelled,restored:true})});
  const p=await f.review('11'),action=f.apply(p.token,p.options.map(o=>o.id));
  if(cancelled)assert.deepEqual(await action,{cancelled:true});
  else await assert.rejects(action,/возвращены/);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.session.isRunning(),false);
 }
});
test('never remove unconfirmed inbox apps, report partial results separately and only write selected tweaks',async()=>{
 const f=fixture({run:async()=>({ok:true,report:[{id:'animations',status:'applied'}],provisioned:[]})});
 const p=await f.review('11');
 const r=await f.apply(p.token,['Microsoft.BingNews','animations','OneDrive']);
 assert.equal(r.skipped.length,1);assert.equal(r.applied.length,1);
 assert.deepEqual(r.removed,['Microsoft OneDrive']);assert.equal(f.calls[0].id,'OneDrive');
 const h=fixture({remove:async()=>{throw Error('offline')}});
 const q=await h.review('11');
 const result=await h.apply(q.token,['Microsoft.BingNews']);
 assert.equal(h.calls[0].mode,'provisioned');assert.equal(result.skipped.length,1);
 assert.deepEqual(result.removed,[]);
});
const shell=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('production user worker filters system apps, checks identity immediately before removal and protects synced folders',{skip:!shell},()=>{
 const worker=path.join(__dirname,'first-run.ps1');
 const source=fs.readFileSync(worker,'utf8');
 assert.doesNotMatch(source,/\s-AllUsers|Remove-AppxProvisionedPackage|Remove-Item|Invoke-Expression|Stop-Process/i);
 const script=`
 $ErrorActionPreference='Stop'
 $tokens=$null;$errors=$null
 $ast=[Management.Automation.Language.Parser]::ParseFile('${worker.replaceAll("'","''")}',[ref]$tokens,[ref]$errors)
 if($errors.Count){throw ($errors|Out-String)}
 foreach($n in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -or
  ($n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$optional')},$false)){
   Invoke-Expression $n.Extent.Text
 }
 $script:removed=''
 function Get-AppxPackage($Name,$PackageTypeFilter){
   if($script:removed){return}
   foreach($app in @('Microsoft.Copilot','Microsoft.WindowsStore','Microsoft.BingWeather','Microsoft.Getstarted')){
     @{Name=$app;PackageFamilyName=$app+'_8wekyb3d8bbwe';SignatureKind='Store';PackageFullName=$app+'_stamp';NonRemovable=($app -eq 'Microsoft.BingWeather');IsFramework=($app -eq 'Microsoft.Getstarted')}
   }
   @{Name='Microsoft.BingNews';PackageFamilyName='Microsoft.BingNews_untrusted';SignatureKind='Store';PackageFullName='fake'}
 }
 function Remove-AppxPackage($Package,$Confirm){$script:removed=$Package}
 $rows=@(Read-OptionalApps)
 if($rows.Count -ne 1 -or $rows[0].id -ne 'Microsoft.Copilot'){throw 'unexpected candidates'}
 if((Remove-Optional @{id='Microsoft.Copilot';stamp='old'}) -ne 'changed' -or $script:removed){throw 'stale identity'}
 if((Remove-Optional $rows[0]) -ne 'removed' -or $script:removed -ne 'Microsoft.Copilot_stamp'){throw 'wrong removal'}
 $env:OneDrive='in use';$env:LOCALAPPDATA=[IO.Path]::GetTempPath()
 function Test-Path($LiteralPath){return $true}
 if((Get-CloudState).status -ne 'protected'){throw 'cloud use not detected'}
 if((Remove-Optional @{id='OneDrive';stamp='old'}) -ne 'changed'){throw 'sync protection'}
 'PASS'
 `;
 const output=execFileSync(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',timeout:30000,windowsHide:true,env:process.platform==='win32'?windowsPowerShellEnvironment():process.env});
 assert.match(output,/PASS/);
});
