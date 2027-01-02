const { windowsPowerShellEnvironment, windowsPowerShellExecutable } = require('./windows-powershell.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const worker=path.join(__dirname,'optimizer.ps1');
function ps(code){return execFileSync(windowsPowerShellExecutable(),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "+code,'utf16le').toString('base64')],{env:windowsPowerShellEnvironment(),encoding:'utf8',timeout:120000,windowsHide:true}).trim()}
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
const skip=process.platform!=='win32';
test('Windows PowerShell loads its own security module when launched from a PowerShell 7 environment', {skip},()=>{
 const inherited={...process.env,PSModulePath:path.win32.join(process.env.ProgramFiles||'C:\\Program Files','PowerShell','7','Modules'),PSModuleAnalysisCachePath:path.join(require('node:os').tmpdir(),'pwsh7-analysis-cache-fixture')};
 // Windows PowerShell can expose built-in commands as snap-ins, so ModuleBase is
 // not a reliable identity check. Verify the command assembly and exercise its ACL API.
 const code=`
 $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8;
 Import-Module Microsoft.PowerShell.Security -ErrorAction Stop;
 $command=Get-Command Set-Acl -CommandType Cmdlet -ErrorAction Stop;
 $assembly=$command.ImplementingType.Assembly.GetName();
 $directory=[IO.Path]::Combine([IO.Path]::GetTempPath(),'lagophone-acl-'+[guid]::NewGuid().ToString());
 [IO.Directory]::CreateDirectory($directory) | Out-Null;
 try {
   $original=Get-Acl -LiteralPath $directory;
   $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Group;
   $beforeSddl=$original.GetSecurityDescriptorSddlForm($sections);
   Set-Acl -LiteralPath $directory -AclObject $original -ErrorAction Stop;
   $roundtripSddl=(Get-Acl -LiteralPath $directory).GetSecurityDescriptorSddlForm($sections);
   # Compare intended access, not byte-for-byte SDDL flags from inherited ACLs.
   $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;
   $desired=[Security.AccessControl.DirectorySecurity]::new();
   $desired.SetOwner($original.GetOwner([Security.Principal.SecurityIdentifier]));
   $desired.SetGroup($original.GetGroup([Security.Principal.SecurityIdentifier]));
   $desired.SetAccessRuleProtection($true,$false);
   $desired.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'));
   Set-Acl -LiteralPath $directory -AclObject $desired -ErrorAction Stop;
   $actual=Get-Acl -LiteralPath $directory;
   $rules=@($actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object {@{sid=$_.IdentityReference.Value;rights=[int]$_.FileSystemRights;inheritance=[int]$_.InheritanceFlags;propagation=[int]$_.PropagationFlags;inherited=$_.IsInherited;type=[string]$_.AccessControlType}});
   $probe=[IO.Path]::Combine($directory,'write-probe.txt');
   [IO.File]::WriteAllText($probe,'ACL access verified');
   $writeVerified=([IO.File]::ReadAllText($probe) -eq 'ACL access verified');
   [IO.File]::Delete($probe);
   @{version=$PSVersionTable.PSVersion.Major;source=$command.Source;assembly=$assembly.Name;assemblyMajor=$assembly.Version.Major;implementation=$command.ImplementingType.FullName;beforeSddl=$beforeSddl;roundtripSddl=$roundtripSddl;desiredSddl=$desired.GetSecurityDescriptorSddlForm($sections);actualSddl=$actual.GetSecurityDescriptorSddlForm($sections);protected=$actual.AreAccessRulesProtected;owner=$actual.GetOwner([Security.Principal.SecurityIdentifier]).Value;expectedOwner=$original.GetOwner([Security.Principal.SecurityIdentifier]).Value;userSid=$sid.Value;rules=$rules;writeVerified=$writeVerified} | ConvertTo-Json -Depth 6 -Compress;
 } finally { Remove-Item -LiteralPath $directory -Recurse -Force }
 `;
 const result=JSON.parse(execFileSync(windowsPowerShellExecutable(),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{env:windowsPowerShellEnvironment(inherited),encoding:'utf8',timeout:30000,windowsHide:true}).trim());
 assert.equal(result.version,5,JSON.stringify(result));
 assert.equal(result.source,'Microsoft.PowerShell.Security',JSON.stringify(result));
 assert.equal(result.assembly,'Microsoft.PowerShell.Security',JSON.stringify(result));
 assert.equal(result.assemblyMajor,3,JSON.stringify(result));
 assert.equal(result.implementation,'Microsoft.PowerShell.Commands.SetAclCommand',JSON.stringify(result));
 assert.equal(result.protected,true,JSON.stringify(result));
 assert.equal(result.owner,result.expectedOwner,JSON.stringify(result));
 assert.deepEqual(result.rules,[{sid:result.userSid,rights:2032127,inheritance:3,propagation:0,inherited:false,type:'Allow'}],JSON.stringify(result));
 assert.equal(result.writeVerified,true,JSON.stringify(result));
});
test('Windows PowerShell 5.1 parses production worker', {skip},()=>{
 assert.equal(ps(`$tokens=$null;$errors=$null;[Management.Automation.Language.Parser]::ParseFile(${quote(worker)},[ref]$tokens,[ref]$errors) | Out-Null;if($errors.Count){throw ($errors | Out-String)}; 'OK'`),'OK');
});
test('PowerShell production rollback logic with in-memory providers', {skip},()=>{
 const script=path.join(__dirname,'optimizer.logic.tests.ps1');
 const result=execFileSync(windowsPowerShellExecutable(),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{env:windowsPowerShellEnvironment(),encoding:'utf8',timeout:30000,windowsHide:true});
 assert.match(result,/PASS: production rollback logic/);
});
test('Windows journal: read settings, apply user registry profile, verify, restore exact prior state', {skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},()=>{
 // This test changes real user settings only on an explicitly opted-in disposable Windows runner.
 const sid=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
 const version=ps("if([int](Get-CimInstance Win32_OperatingSystem).BuildNumber -ge 22000){'11'}else{'10'}");
 const run=(mode,payload={})=>{
   const encoded=Buffer.from(JSON.stringify({sid,...payload})).toString('base64');
   return JSON.parse(ps(`& ${quote(worker)} -Mode '${mode}' -PayloadBase64 '${encoded}'`));
 };
 const initial=run('inspect');
 assert.equal(initial.ok,true,JSON.stringify(initial));
 assert.equal(initial.audit.basis,'baseline-v1');
 assert.equal(initial.audit.checks.length,18);
 assert.ok(initial.audit.checks.every(check=>typeof check.available==='boolean'&&(check.enabled===null||typeof check.enabled==='boolean')));
 assert.equal(initial.active,false,'Disposable runner must not have an active profile');
 const locations=[
   {p:['Registry::HKEY_USERS',sid,'Software','Microsoft','GameBar'].join('\\'),n:'AutoGameModeEnabled'},
   {p:['Registry::HKEY_USERS',sid,'Software','Microsoft','Windows','CurrentVersion','Themes','Personalize'].join('\\'),n:'EnableTransparency'},
   {p:['Registry::HKEY_USERS',sid,'Control Panel','Desktop','WindowMetrics'].join('\\'),n:'MinAnimate'},
 ];
 for(const id of ['advertising-id','explorer-recent','explorer-frequent','edge-background']){const spec=require('./registry-specs.json')[id][0];locations.push({p:'Registry::HKEY_USERS\\'+sid+'\\'+spec.path,n:spec.name})}
 const encodedLocations=Buffer.from(JSON.stringify(locations)).toString('base64');
 const capture=()=>ps(`$paths=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedLocations}')) | ConvertFrom-Json;$out=@();foreach($item in $paths){$key=Get-Item -LiteralPath $item.p -ErrorAction SilentlyContinue;$exists=$key -and $key.GetValueNames() -contains $item.n;$out+=@{name=$item.n;exists=[bool]$exists;value=$(if($exists){$key.GetValue($item.n)}else{$null});kind=$(if($exists){[string]$key.GetValueKind($item.n)}else{$null})}};$out | ConvertTo-Json -Compress`);
 const before=capture();
 try {
   const result=run('apply',{ids:['game-mode','transparency','animations','explorer-recent','explorer-frequent','edge-background'],ratingPlan:{basis:'profiles-v2',ids:['edge-background']},version,profile:'balanced',power:'keep'});
   assert.equal(result.ok,true,JSON.stringify(result));
   const first=JSON.parse(capture());
   assert.deepEqual(first.find(v=>v.name==='Enabled'),JSON.parse(before).find(v=>v.name==='Enabled'),'First batch must not apply unselected settings');
   const appended=run('apply',{ids:['advertising-id'],version,profile:'balanced',power:'keep',ratingPlan:{basis:'profiles-v2',ids:['edge-background']}});
   assert.equal(appended.ok,true,JSON.stringify(appended));
   const changed=JSON.parse(capture());
   assert.deepEqual(changed.map(v=>({name:v.name,exists:v.exists,value:v.value,kind:v.kind})),[{name:'AutoGameModeEnabled',exists:true,value:1,kind:'DWord'},{name:'EnableTransparency',exists:true,value:0,kind:'DWord'},{name:'MinAnimate',exists:true,value:'0',kind:'String'},...['Enabled','ShowRecent','ShowFrequent','BackgroundModeEnabled'].map(name=>({name,exists:true,value:0,kind:'DWord'}))]);
   const status=run('inspect');
   assert.equal(status.ok,true,JSON.stringify(status));
   assert.equal(status.profileAudit.basis,'profiles-v2');
   assert.deepEqual(status.profileAudit.expectedIds,['edge-background']);
   assert.equal(status.profileAudit.checks[0].enabled,true);
   assert.ok(status.checks.filter(c=>['game-mode','transparency'].includes(c.id)).every(c=>c.enabled));
   if(status.active){
     const permissions=JSON.parse(ps("$file=[IO.Path]::Combine($env:ProgramData,'LAGOPHONE','optimization-state.json');$acl=Get-Acl -LiteralPath $file;$rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object {@{sid=$_.IdentityReference.Value;rights=[int]$_.FileSystemRights;type=[string]$_.AccessControlType}});@{owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$acl.AreAccessRulesProtected;rules=$rules} | ConvertTo-Json -Depth 5 -Compress"));
     assert.equal(permissions.owner,'S-1-5-32-544',JSON.stringify(permissions));
     assert.equal(permissions.protected,true,JSON.stringify(permissions));
     assert.equal(permissions.rules.length,3,JSON.stringify(permissions));
     const users=permissions.rules.find(r=>r.sid==='S-1-5-32-545');
     assert.ok(users&&users.type==='Allow',JSON.stringify(permissions));
     assert.equal(users.rights&(2|4|16|64|256|65536|262144|524288),0,'Journal must not grant ordinary users write/delete/owner/ACL control');
     const duplicate=run('apply',{ids:['game-mode'],version,profile:'deep',power:'keep',ratingPlan:{basis:'profiles-v2',ids:['maps']}});
     assert.equal(duplicate.ok,true,'Already installed settings should be skipped without losing the existing journal');
     assert.equal(duplicate.noChanges,true);
     const same=run('inspect');
     assert.equal(same.profile,status.profile,'An unchanged selection must not relabel the saved profile');
     assert.deepEqual(same.profileAudit.expectedIds,status.profileAudit.expectedIds);
     assert.equal(same.remaining,status.remaining);
     // Each call starts a separate Windows PowerShell 5.1 process, like an
     // application relaunch. Only touch the reversible test keys above.
     assert.ok(Array.isArray(same.tweakRecords)&&same.tweakRecords.length>0);
     const record=same.tweakRecords[0];
     assert.match(record.stamp,/^[0-9A-F]{64}$/);
     assert.equal(record.conflict,false);
     assert.deepEqual(record.related,[]);
     const single={id:record.id,stamp:record.stamp,version};
     assert.equal(run('restore-tweak',{...single,version:version==='10'?'11':'10'}).ok,false);
     assert.equal(run('restore-tweak',{...single,stamp:'0'.repeat(64)}).ok,false);
     assert.deepEqual(JSON.parse(capture()),changed,'Stale or mismatched requests cannot modify registry values');
     const undone=run('restore-tweak',single);
     assert.equal(undone.ok,true,JSON.stringify(undone));
     const names=record.items.map(item=>item.name),original=JSON.parse(before);
     assert.deepEqual(JSON.parse(capture()),changed.map((row,i)=>names.includes(row.name)?original[i]:row));
     const reloaded=run('inspect');
     assert.equal(reloaded.ok,true,JSON.stringify(reloaded));
     assert.deepEqual(reloaded.tweakRecords.map(item=>item.id).sort(),same.tweakRecords.slice(1).map(item=>item.id).sort());
     assert.equal(reloaded.active,same.tweakRecords.length>1);
     assert.equal(run('restore-tweak',single).ok,false,'Do not repeat a completed restore');
   }
 } finally {
   const status=run('inspect');
   if(status.active){const result=run('restore');assert.equal(result.ok,true,JSON.stringify(result));}
 }
 assert.deepEqual(JSON.parse(capture()),JSON.parse(before),'Registry values, absence and types must be restored exactly');
 assert.equal(run('inspect').active,false);
});

test('standalone game profile sets real High priority now and at next launch without changing the system journal',{skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},()=>{
 const sid=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
 const version=ps("if([int](Get-CimInstance Win32_OperatingSystem).BuildNumber -ge 22000){'11'}else{'10'}");
 const run=(mode,payload={})=>{const encoded=Buffer.from(JSON.stringify({sid,...payload})).toString('base64');return JSON.parse(ps(`& ${quote(worker)} -Mode '${mode}' -PayloadBase64 '${encoded}'`))};
 const folder=ps("$d=Join-Path ([IO.Path]::GetTempPath()) ('lagophone-game-'+[guid]::NewGuid());New-Item -ItemType Directory -Path $d | Out-Null;Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\\cmd.exe') -Destination (Join-Path $d 'cs2.exe');$d");
 const exe=path.win32.join(folder,'cs2.exe');let firstPid=0,secondPid=0,customPid=0;
 const start=()=>Number(ps(`$p=Start-Process -FilePath ${quote(exe)} -ArgumentList '/d /c ping -n 300 127.0.0.1 > nul' -WindowStyle Hidden -PassThru;$p.Id`));
 const priority=pid=>ps(`(Get-Process -Id ${pid}).PriorityClass.ToString()`);
 const key='Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\cs2.exe\\PerfOptions';
 const capture=()=>ps(`$key=Get-Item -LiteralPath ${quote(key)} -ErrorAction SilentlyContinue;$exists=$key -and $key.GetValueNames() -contains 'CpuPriorityClass';@{exists=[bool]$exists;value=$(if($exists){$key.GetValue('CpuPriorityClass')}else{$null});kind=$(if($exists){[string]$key.GetValueKind('CpuPriorityClass')}else{$null})} | ConvertTo-Json -Compress`);
 const original=capture();
 try{
  assert.equal(run('inspect',{scope:'game'}).active,false,'Disposable runner must start without a game journal');
  assert.equal(run('apply',{ids:['transparency'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:['transparency']}}).ok,true);
  const systemHash=()=>ps("(Get-FileHash -LiteralPath (Join-Path $env:ProgramData 'LAGOPHONE\\optimization-state.json') -Algorithm SHA256).Hash");
  const beforeSystem=systemHash();firstPid=start();const beforePriority=priority(firstPid);
  const result=run('apply',{scope:'game',game:'cs2',gamePath:exe,ids:['game-gpu','game-fullscreen','game-priority'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:[]}});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(priority(firstPid),'High',JSON.stringify(result));
  assert.equal(JSON.parse(capture()).value,3);assert.equal(systemHash(),beforeSystem,'Game optimization must not alter system backup');
  secondPid=start();assert.equal(priority(secondPid),'High','Saved Windows image priority must work on the next launch');
  const customExe=path.win32.join(folder,'MyOwnGame.exe'),customId='custom-'+require('node:crypto').randomUUID().replaceAll('-','');
  ps(`Copy-Item -LiteralPath ${quote(exe)} -Destination ${quote(customExe)};'OK'`);
  customPid=Number(ps(`(Start-Process -FilePath ${quote(customExe)} -ArgumentList '/d /c ping -n 300 127.0.0.1 > nul' -WindowStyle Hidden -PassThru).Id`));
  const customBefore=priority(customPid);
  const customResult=run('apply',{scope:'game',game:'deadlock',gamePath:customExe,ids:['game-gpu','game-fullscreen','game-priority'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:[]}});
  assert.equal(customResult.ok,true,JSON.stringify(customResult));assert.equal(priority(customPid),'High','A second, manually selected game must be optimizable without restoring the first');
  assert.equal(systemHash(),beforeSystem);
  const status=run('inspect',{scope:'game'});assert.ok(Array.isArray(status.savedGames),JSON.stringify(status.savedGames));assert.equal(status.savedGames[0].id,'cs2');
  assert.equal(status.appliedTargets.filter(t=>t.id==='game-fullscreen'&&t.enabled).length,2);
  assert.equal(status.savedGames.length,2);assert.equal(status.savedGames[1].id,'deadlock','A preset must accept an explicitly selected EXE with a nonstandard filename');
  const repeat=run('apply',{scope:'game',game:'cs2',gamePath:exe,ids:['game-gpu','game-fullscreen','game-priority'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:[]}});
  assert.equal(repeat.ok,true,JSON.stringify(repeat));assert.equal(run('inspect',{scope:'game'}).savedGames.length,2,'Repeated optimization must not duplicate or lose saved games');
  const anotherExe=path.win32.join(folder,'AnotherCustomGame.exe');ps(`Copy-Item -LiteralPath ${quote(exe)} -Destination ${quote(anotherExe)};'OK'`);
  const own=run('apply',{scope:'game',game:customId,gamePath:anotherExe,ids:['game-gpu','game-fullscreen','game-priority'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:[]}});
  assert.equal(own.ok,true,JSON.stringify(own));assert.equal(run('inspect',{scope:'game'}).savedGames.length,3);assert.equal(systemHash(),beforeSystem);

  assert.ok(status.appliedTargets.filter(row=>row.id==='game-priority').every(row=>row.enabled));
  assert.equal(run('restore',{scope:'game',game:'deadlock',gamePath:anotherExe}).ok,false,'Do not accept an unrelated path');
  const removed=run('restore',{scope:'game',game:'deadlock',gamePath:customExe});
  assert.equal(removed.ok,true,JSON.stringify(removed));
  assert.equal(ps(`$key=Get-Item -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -ErrorAction SilentlyContinue;[bool]($key -and $key.GetValueNames() -contains ${quote(customExe)})`),'False','Compatibility flag removed for this EXE only');
  assert.equal(priority(customPid),customBefore);
  assert.equal(priority(firstPid),'High');
  const afterRemoval=run('inspect',{scope:'game'});
  assert.deepEqual(afterRemoval.savedGames.map(row=>row.id).sort(),['cs2',customId].sort());
  assert.equal(afterRemoval.appliedTargets.length,6);
  assert.ok(afterRemoval.appliedTargets.every(row=>row.enabled));
  assert.equal(systemHash(),beforeSystem);
  assert.equal(run('restore',{scope:'game'}).ok,true);assert.equal(priority(firstPid),beforePriority);assert.equal(priority(customPid),customBefore);
  assert.deepEqual(JSON.parse(capture()),JSON.parse(original),'Priority registry type, value and absence must remain recoverable');
  assert.equal(systemHash(),beforeSystem,'Emergency game recovery must leave system tweaks unchanged');
 }finally{
  for(const pid of [firstPid,secondPid,customPid])if(pid)ps(`& taskkill.exe /PID ${pid} /T /F 2>$null | Out-Null; 'OK'`);
  if(run('inspect',{scope:'game'}).active)assert.equal(run('restore',{scope:'game'}).ok,true);
  if(run('inspect').active)assert.equal(run('restore').ok,true);
  ps(`Remove-Item -LiteralPath ${quote(folder)} -Recurse -Force; 'OK'`);
 }
});

test('Adaptive is opt-in only, matches the allowlisted worker and records accurate success or failure',()=>{
 const {catalog,buildPlan}=require('./optimization.cjs');
 const {optimizationEvents}=require('./activity.cjs');
 const plans=require('../shared/power-plans.json');
 const adaptive=plans.find(p=>p.id==='adaptive');
 const script=require('node:fs').readFileSync(worker,'utf8');
 assert.equal(new Set(plans.map(p=>p.guid)).size,plans.length);
 for(const {guid} of plans)if(guid)assert.ok(script.includes(guid),guid);
 assert.ok(script.includes(adaptive.name));
 const input={scope:'power',profile:'basic',power:'adaptive',selected:['power'],game:'none',sysmain:false,uses:Object.fromEntries(catalog.features.map(({id})=>[id,true]))};
 const plan=buildPlan(input,'11','11',null,26100);
 assert.deepEqual(plan.ids,['power']);assert.deepEqual(plan.ratingPlan.ids,[]);
 assert.throws(()=>buildPlan(input,'10','11',null,26100));
 assert.throws(()=>buildPlan({...input,scope:undefined},'10','10',null,19045));
 assert.throws(()=>buildPlan({...input,selected:['power','game-mode']},'11','11'));
 const ok=optimizationEvents('apply',plan,{ok:true,report:[{id:'power',status:'applied'}]});
 assert.equal(ok[1].detail,'GTM PC Adaptive');
 const failed=optimizationEvents('restore',plan,{ok:false,report:[{id:'power',status:'restored'},{id:'power',status:'error'}]});
 assert.ok(failed.every(event=>event.status==='error'));
});

test('standalone Adaptive and Performance apply and roll back without touching a pending system journal',{skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},()=>{
 const sid=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
 const version=ps("if([int](Get-ItemPropertyValue -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -Name CurrentBuildNumber) -ge 22000){'11'}else{'10'}");
 const run=(mode,payload={})=>JSON.parse(ps(`& ${quote(worker)} -Mode '${mode}' -PayloadBase64 '${Buffer.from(JSON.stringify({sid,...payload})).toString('base64')}'`));
 const plans=require('../shared/power-plans.json');
 const guid=plans.find(p=>p.id==='lagophone').guid;
 const adaptive=plans.find(p=>p.id==='adaptive').guid;
 const systemFile="(Join-Path $env:ProgramData 'LAGOPHONE\\optimization-state.json')";
 const systemHash=()=>ps(`(Get-FileHash -LiteralPath ${systemFile} -Algorithm SHA256).Hash`);
 const power=()=>run('inspect',{scope:'power'});
 const apply=plan=>run('apply',{scope:'power',expectedPower:power().power,power:plan,ids:['power'],profile:'basic',version,ratingPlan:{basis:'profiles-v2',ids:[]}});
 const before=power();assert.equal(before.active,false,'Disposable runner starts without a separate power journal');
 try{
  assert.equal(run('apply',{ids:['transparency'],profile:'basic',version,power:'keep',ratingPlan:{basis:'profiles-v2',ids:['transparency']}}).ok,true);
  ps(`$file=${systemFile};$state=Get-Content -LiteralPath $file -Raw | ConvertFrom-Json;$state.phase='pending';[IO.File]::WriteAllText($file,($state | ConvertTo-Json -Depth 20));'OK'`);
  assert.equal(run('inspect').needsRecovery,true);
  const hash=systemHash();const result=apply('lagophone');assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(power().power,guid,'Own plan must actually become active');assert.equal(systemHash(),hash,'Do not touch the pending system journal');
  const adaptiveResult=apply('adaptive');assert.equal(adaptiveResult.ok,true,JSON.stringify(adaptiveResult));
  const active=power();assert.equal(active.power,adaptive);assert.equal(active.active,true);assert.equal(active.needsRecovery,false);
  const alternate=Object.entries(active.plans).find(([id,available])=>available&&!['adaptive','lagophone'].includes(id))[0];
  assert.equal(apply(alternate).ok,true);assert.notEqual(power().power,guid);
  assert.equal(apply('lagophone').ok,true,'Return to an already created owned scheme without restoring anything first');
  assert.equal(power().power,guid);assert.equal(systemHash(),hash);
  assert.equal(apply('adaptive').ok,true,'Reuse the other clone without overwriting it');
  assert.equal(power().power,adaptive);
  // A manual switch in Control Panel must not strand the active journal.
  assert.match(before.power,/^[0-9a-f-]{36}$/i);
  ps(`& powercfg.exe /setactive ${before.power}; if($LASTEXITCODE -ne 0){throw 'External switch failed'}; 'OK'`);
  assert.equal(power().power,before.power);
  assert.equal(power().needsRecovery,false);
  assert.equal(run('restore',{scope:'power',expectedPower:adaptive}).ok,false,'Stale approval cannot switch or remove plans');
  assert.equal(power().power,before.power);
  const resumed=apply('adaptive');assert.equal(resumed.ok,true,JSON.stringify(resumed));
  assert.equal(power().power,adaptive);
  const restored=run('restore',{scope:'power',expectedPower:adaptive});
  assert.equal(restored.ok,true,JSON.stringify(restored));assert.equal(power().power,before.power);
  const list=ps('& powercfg.exe /list').toLowerCase();
  assert.ok(!list.includes(adaptive)&&!list.includes(guid),'Both owned plans must be removed after rollback');
  assert.equal(systemHash(),hash,'Power recovery must leave system recovery history untouched');
 }finally{
  try{
   const status=power();
   if(status.active)assert.equal(run('restore',{scope:'power',expectedPower:status.power}).ok,true);
  }finally{
   if(run('inspect').active)assert.equal(run('restore').ok,true);
  }
 }
});

test('installed application inspection reads Windows registries without requiring elevation',{skip},()=>{const rows=JSON.parse(ps(require('./installed-apps.cjs').query));assert.ok(Array.isArray(rows));for(const row of rows)assert.equal(typeof row.name,'string')});

test('large library on Windows: apply, re-read and restore real user settings on the disposable runner only',
 {skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},()=>{
 const {catalog,buildPlan}=require('./optimization.cjs');
 const {systemInput}=require('../shared/tweak-selection.mjs');
 const specs=require('./registry-specs.json');
 const sid=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
 const run=(mode,payload={})=>{
  const encoded=Buffer.from(JSON.stringify({sid,...payload})).toString('base64');
  return JSON.parse(ps(`& ${quote(worker)} -Mode '${mode}' -PayloadBase64 '${encoded}'`));
 };
 const initial=run('inspect');
 assert.equal(initial.ok,true);
 assert.equal(initial.active,false);
 const {version,build}=initial.windows;
 const ids=['extensions','this-pc','drive-first','folder-merge','copy-details','game-tips','key-delay','mouse-linear','search-history','task-view'];
 const plan=buildPlan(systemInput(catalog,ids),version,version,null,build);
 const targets=ids.flatMap(id=>specs[id]);
 assert.ok(targets.every(t=>!t.hive&&!t.afterAbsent&&!t.requireExisting));
 const locations=Buffer.from(JSON.stringify(targets.map(({path,name})=>({path,name})))).toString('base64');
 const snapshot=()=>JSON.parse(ps(`
  $targets=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${locations}'))|ConvertFrom-Json
  $values=foreach($target in $targets){
    $key=Get-Item -LiteralPath ('Registry::HKEY_USERS\\${sid}\\'+$target.path) -ErrorAction SilentlyContinue
    $name=$target.name
    if($key -and $key.GetValueNames() -contains $name){
      @{kind=[string]$key.GetValueKind($name);value=$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}
    }else{@{kind='absent'}}
  }
  $values|ConvertTo-Json -Compress`));
 const before=snapshot();
 try{
  const result=run('apply',plan);
  assert.ok(result.ok,JSON.stringify(result));
  assert.deepEqual(snapshot(),targets.map(({kind,value})=>({kind,value})));
  const checked=run('inspect').checks;
  for(const id of ids)assert.equal(checked.find(item=>item.id===id)?.enabled,true,id);
  const duplicate=run('apply',plan);
  assert.equal(duplicate.ok,true);
  assert.equal(duplicate.noChanges,true);
 }finally{
  if(run('inspect').active)assert.equal(run('restore').ok,true,'Production recovery');
 }
 assert.deepEqual(snapshot(),before,'Full restoration including value types and absent keys');
});

test('Windows launch options: hidden PowerShell child exits with the real result code on a pre-elevated disposable runner',
 {skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},async t=>{
 const {elevatedWorker}=require('./windows-powershell.cjs');
 const admin=ps('([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)');
 if(admin!=='True')return t.skip('No interactive privilege prompt in tests');
 const code=await elevatedWorker(`$ErrorActionPreference='Stop'
  if([Diagnostics.Process]::GetCurrentProcess().MainWindowHandle -ne [IntPtr]::Zero){exit 91}
  if(-not (Test-Path -LiteralPath ${quote(worker)})){exit 92}
  exit 10`);
 assert.equal(code,10);
});

test('first run on a disposable Windows user verifies the actual seven-group review, Run approval and exact rollback',
 {skip:skip||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},async()=>{
 const {createFirstRun}=require('./first-run.cjs');
 const {createOptimizerSession}=require('./optimizer-session.cjs');
 const sid=ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
 const run=async(mode,payload={})=>{
  const data=Buffer.from(JSON.stringify({sid,...payload})).toString('base64');
  return JSON.parse(ps(`& ${quote(worker)} -Mode '${mode}' -PayloadBase64 '${data}'`));
 };
 const root='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion';
 const keys=`$launch='${root}\\Run';$approved='${root}\\Explorer\\StartupApproved\\Run';`;
 const initial=await run('inspect');
 assert.equal(initial.active,false);
 const available=ps(keys+`$free=$true;foreach($p in @($launch,$approved)){
   $key=Get-Item -LiteralPath $p -ErrorAction SilentlyContinue
   if($key -and $key.GetValueNames() -contains 'Steam'){$free=$false}
 };$free`);
 assert.equal(available,'True','Never overwrite an existing startup entry');
 const scan=async()=>JSON.parse(ps(`& ${quote(path.join(__dirname,'first-run.ps1'))} -Mode scan`));
 const service=createFirstRun({inspect:()=>run('inspect'),scan,run,
   remove:async()=>assert.fail('App removal not requested'),session:createOptimizerSession(),
   activities:{add:async()=>true},progress:()=>{}});
 try{
   ps(keys+`if(!(Test-Path -LiteralPath $launch)){New-Item $launch -Force|Out-Null}
    New-ItemProperty -LiteralPath $launch -Name Steam -PropertyType String -Value '"C:\\GtmTest\\Steam\\steam.exe" -silent'|Out-Null`);
   const preview=await service.review(initial.windows.version);
   assert.equal(new Set(preview.rows.map(row=>row.group)).size,7);
   assert.ok(preview.options.some(row=>row.id==='startup-steam'));
   const selected=preview.options.filter(row=>['startup-steam','game-background','animations','suggested-toasts'].includes(row.id)).map(row=>row.id);
   const result=await service.apply(preview.token,selected);
   assert.deepEqual(result.skipped,[]);
   assert.equal(result.applied.length,selected.length);
   assert.equal(result.removed.length,0);
   assert.equal(ps(keys+"(Get-Item -LiteralPath $approved).GetValue('Steam')[0]"),'3');
   assert.equal(ps(keys+"(Get-Item -LiteralPath $launch).GetValue('Steam')"),'"C:\\GtmTest\\Steam\\steam.exe" -silent');
   assert.equal((await run('restore')).ok,true);
   assert.equal(ps(keys+"(Get-Item -LiteralPath $approved).GetValueNames() -contains 'Steam'"),'False');
 }finally{
   try{if((await run('inspect')).active)await run('restore')}
   finally{
     // A successful restore already removed the approval. A second delete
     // produces exit code 1 on PowerShell 5.1 and masks earlier assertions.
     ps(keys+`foreach($p in @($launch,$approved)){
       $key=Get-Item -LiteralPath $p -ErrorAction SilentlyContinue
       if($key -and $key.GetValueNames() -contains 'Steam'){
         Remove-ItemProperty -LiteralPath $p -Name Steam -ErrorAction Stop
       }
     }; Write-Output 'clean'`);
   }
 }
});
