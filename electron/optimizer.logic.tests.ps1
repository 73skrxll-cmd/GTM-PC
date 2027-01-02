$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'optimizer.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors | Out-String)}
# Import actual production definitions, but never execute the Windows mutation entrypoint.
foreach($node in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){Invoke-Expression $node.Extent.Text}
$script:FixtureRoot=$PSScriptRoot
foreach($node in $ast.FindAll({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -in @('$registry','$services','$plans','$managedPlan','$adaptivePlan','$gameExecutables')},$false)){Invoke-Expression ($node.Extent.Text.Replace('$PSScriptRoot','$script:FixtureRoot'))}
$sid='S-1-5-21-1-2-3-1000'
$root=Join-Path ([IO.Path]::GetTempPath()) ('lagophone-test-'+[guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $root | Out-Null
$statePath=Join-Path $root 'optimization-state.json'
$script:values=@{};$script:fakeServices=@{};$script:report=New-Object Collections.ArrayList
function Protect-StateFile($file) {}
function Assert($condition,$message){if(!$condition){throw $message}}
# Replace only provider boundaries; all journal validation and restore logic above is production code.
function Get-Registry($path,$name){$key=$path+'|'+$name;if($script:values.ContainsKey($key)){return $script:values[$key]};return @{exists=$false;value=$null;kind='DWord'}}
function Write-Registry($path,$name,$value){
 if($script:failName -and $script:failName -eq $name){$script:failName=$null;throw 'Injected provider write failure'}
 if($path -match 'Services\\([^\\]+)$' -and $name -eq 'DelayedAutoStart'){$script:fakeServices[$Matches[1]].delayed=$value;return}
 $key=$path+'|'+$name;if($value.exists){$script:values[$key]=$value}else{$script:values.Remove($key)}
}
function Service-State($name){return $script:fakeServices[$name]}
function Set-Service($Name,$StartupType){$script:fakeServices[$Name].start=@{Automatic=2;Manual=3;Disabled=4}[$StartupType]}
function Start-Service($Name){$script:fakeServices[$Name].running=$true}
function Stop-Service($Name){$script:fakeServices[$Name].running=$false}
function Get-Service($Name){
 $service=[pscustomobject]@{Status=$(if($script:fakeServices[$Name].running){'Running'}else{'Stopped'})}
 $service | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value {param($status,$timeout) if($this.Status -ne $status){throw 'Mock did not reach expected state'}}
 return $service
}
$script:active='381b4222-f694-41f0-9685-ff5bb260df2e'
function Active-Plan{return $script:active}
$script:existingPlans=@{'381b4222-f694-41f0-9685-ff5bb260df2e'=$true;'8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'=$true}
$script:acValues=@{}
function Invoke-PowerCfg {
 param($op,$guid,$arg2,$arg3,$arg4)
 $global:LASTEXITCODE=0
 switch($op){
  '/setactive' {$script:active=$guid}
  '/list' {$script:existingPlans.Keys | ForEach-Object {
   if($script:legacyMock -and $_ -eq $managedPlan){Write-Output ($_+'  ('+$script:schemeName+')')}else{Write-Output $_}
  }}
  '/duplicatescheme' {if($script:existingPlans[$arg2]){$global:LASTEXITCODE=1}else{$script:existingPlans[$arg2]=$true}}
  '/changename' {$script:schemeName=$arg2}
  '/setacvalueindex' {if($script:failPowerSetting){$global:LASTEXITCODE=1}else{$script:acValues[($guid+'|'+$arg2+'|'+$arg3)]=[int]$arg4}}
  '/delete' {$script:existingPlans.Remove($guid)}
  default {throw 'Unexpected power operation: '+$op}
 }
}
function Get-ItemPropertyValue($LiteralPath,$Name){
 if($Name -eq 'CurrentBuildNumber'){return '26100'}
 if($Name -ne 'ACSettingIndex'){throw 'Unexpected registry query'}
 $parts=$LiteralPath -split '\\'
 return $script:acValues[($parts[-3]+'|'+$parts[-2]+'|'+$parts[-1])]
}
try {
 $path="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
 $absent=@{exists=$false;value=$null;kind='DWord'};$on=@{exists=$true;value=1;kind='DWord'};$off=@{exists=$true;value=0;kind='DWord'}
 $entry=@{id='transparency';kind='registry';path=$path;name='EnableTransparency';before=$absent;after=$off}
 Write-Registry $path 'EnableTransparency' $off
 Restore-Entry $entry
 Assert (!(Get-Registry $path 'EnableTransparency').exists) 'Undo must delete originally absent values'
 $entry.before=$on;Write-Registry $path 'EnableTransparency' $on
 Restore-Entry $entry
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $on) 'Untouched entries from an interrupted apply must be no-op restores'
 $external=@{exists=$true;value=2;kind='DWord'}
 Write-Registry $path 'EnableTransparency' $external
 $failed=$false;try{Restore-Entry $entry}catch{$failed=$true}
 Assert $failed 'Conflicting external values must not be overwritten'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $external) 'External value must be preserved'
 $state=@{schema=1;sid=$sid;profile='basic';created='fixture';entries=@($entry)}
 Save-State $state
 $state=Read-State
 Assert ($state.entries.Count -eq 1) 'Journal must roundtrip all entries'
 $restored=Restore-State $state
 Assert (!$restored) 'A conflicting value must report incomplete restore'
 Assert (Test-Path -LiteralPath $statePath) 'Incomplete rollback must retain its journal'
 Assert ((Read-State).entries.Count -eq 1) 'Retry journal must retain only unresolved entries'
 Write-Registry $path 'EnableTransparency' $off
 Assert (Restore-State (Read-State)) 'Retry should restore after conflict is resolved'
 Assert (!(Test-Path -LiteralPath $statePath)) 'Successful rollback should clear active journal'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $on) 'Rollback must restore the original numeric type and value'
 $entry.path='Registry::HKEY_LOCAL_MACHINE\Software\OtherProgram'
 Save-State @{schema=1;sid=$sid;entries=@($entry)}
 $rejected=$false;try{Read-State | Out-Null}catch{$rejected=$true}
 Assert $rejected 'Tampered backup must not target arbitrary registry destinations'
 Remove-Item $statePath
 $delayed=@{exists=$true;value=1;kind='DWord'}
 $script:fakeServices['Spooler']=@{start=4;running=$false;delayed=$absent}
 $service=@{id='spooler';kind='service';name='Spooler';before=@{start=2;running=$true;delayed=$delayed}}
 Restore-Entry $service
 Assert ($script:fakeServices.Spooler.start -eq 2 -and $script:fakeServices.Spooler.running) 'Service startup and running state must be restored'
 Assert (Same-Registry $script:fakeServices.Spooler.delayed $delayed) 'Delayed automatic startup must be restored exactly'
 $script:active='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
 Restore-Entry @{id='power';kind='power';before='381b4222-f694-41f0-9685-ff5bb260df2e';after=$script:active}
 Assert ($script:active -eq '381b4222-f694-41f0-9685-ff5bb260df2e') 'Original power plan must be restored'
 # Exercise the exact production batch try/catch, injecting a failure in its second write.
 $transparency=@{id='transparency';kind='registry';path=$path;name='EnableTransparency';before=$on;after=$off}
 $gamePath="Registry::HKEY_USERS\$sid\Software\Microsoft\GameBar"
 $game=@{id='game-mode';kind='registry';path=$gamePath;name='AutoGameModeEnabled';before=$absent;after=$on}
 Write-Registry $path 'EnableTransparency' $on
 $entries=@($transparency,$game)
 $state=@{schema=1;phase='pending';sid=$sid;profile='basic';created='fixture';entries=$entries}
 Save-State $state
 $script:failName='AutoGameModeEnabled'
 $batch=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.TryStatementAst] -and $n.Body.Extent.Text -match 'foreach\(\$entry in \$entries\)' -and $n.Extent.Text -match 'Undo-ApplyBatch'},$false) | Sort-Object {$_.Extent.Text.Length})[0]
 Assert ($null -ne $batch) 'Production batch control flow must be located'
 $Mode='apply';$ResultPath=Join-Path $root 'failed.json'
 $payload=@{ids=@('transparency','game-mode')}
 Open-TweakProgress
 Invoke-Expression $batch.Extent.Text
 Close-TweakProgress
 $events=[IO.File]::ReadAllLines($ResultPath+'.progress') -join ','
 Assert ($events -ceq 'applying|transparency|0|2,applying|game-mode|1|2,rolling-back|game-mode|0|2,rolling-back|transparency|1|2') 'Failure should report the failed step and reverse-order recovery'
 Open-TweakProgress
 Assert (!$script:progressWriter) 'An existing progress file must never be overwritten'
 $Mode=$null;$ResultPath=$null
 Assert (!$result.ok -and $result.restored) 'Failed batch must report failure and successful automatic rollback'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $on) 'Earlier applied values must be restored after later failure'
 Assert (!(Get-Registry $gamePath 'AutoGameModeEnabled').exists) 'Failed write must preserve originally absent value'
 Assert (!(Test-Path -LiteralPath $statePath)) 'Successful automatic rollback must clear active journal'
 # Report actual preparation and verification. One tweak is already set, the other has two writes.
 & {
  $ResultPath=Join-Path $root 'success.json'
  foreach($scope in @('game','power')){
   $Mode='apply';$payload=@{scope=$scope};Open-TweakProgress
   Assert (!$script:progressWriter) 'Only system tweaks should publish progress'
  }
  $payload=@{profile='basic';ids=@('transparency','capture')}
  $Mode='restore';Open-TweakProgress
  Assert (!$script:progressWriter) 'Manual restore must not publish apply progress'
  $prepare=$ast.Find({param($node) $node -is [Management.Automation.Language.ForEachStatementAst] -and $node.Extent.Text.StartsWith('foreach($id in $payload.ids)')},$false)
  $Mode='apply';$build=22631;$prepared=0;$entries=New-Object Collections.ArrayList
  Write-Registry $path 'EnableTransparency' $off
  Open-TweakProgress
  Invoke-Expression $prepare.Extent.Text
  Assert ($entries.Count -eq 2) 'Expected two capture writes'
  $state=New-ApplyState $null $payload $entries;Save-State $state
  Invoke-Expression $batch.Extent.Text
  Close-TweakProgress
  Assert $result.ok 'Publishing progress should not affect apply'
  $events=[IO.File]::ReadAllLines($ResultPath+'.progress') -join ','
  Assert ($events -ceq 'preparing|transparency|0|2,preparing|capture|1|2,applying|capture|1|2,verifying||2|2') 'Progress should count each chosen tweak once, including skipped and multi-write tweaks'
  Assert (Restore-State (Read-State)) 'Progress should not interfere with later restore'
 }
 Write-Output 'PASS: system tweak progress, multi-write and skipped actions, failure and rollback'
 # Append a second successful batch without undoing the first.
 $previousState=$null
 Write-Registry $path 'EnableTransparency' $on
 $entries=@($transparency);$payload=@{profile='basic';ids=@('transparency');ratingPlan=@{basis='profiles-v2';ids=@('transparency')}}
 $state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'First incremental batch should apply'
 $previousState=Read-State
 $entries=@($game);$payload=@{profile='balanced';ids=@('game-mode');ratingPlan=@{basis='profiles-v2';ids=@('game-mode')}}
 $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Second batch should append without restoring the first'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $off) 'First batch must remain active'
 Assert (Same-Registry (Get-Registry $gamePath 'AutoGameModeEnabled') $on) 'Second batch must be applied'
 Assert ((Read-State).entries.Count -eq 2) 'Shared journal must retain both original snapshots'
 Assert ((Read-State).ratingPlan.ids.Count -eq 2) 'Read-only audit requirements must accumulate'
 Assert (Restore-State (Read-State)) 'Complete rollback should restore all batches'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $on) 'Complete rollback must restore state before the first apply'
 Assert (!(Get-Registry $gamePath 'AutoGameModeEnabled').exists) 'Second originally absent target must be removed'
 # Failure of an appended batch must not undo a successful earlier batch.
 Write-Registry $path 'EnableTransparency' $off
 $previousState=@{schema=1;phase='applied';sid=$sid;profile='deep';created='original';entries=@($transparency);ratingPlan=@{basis='profiles-v2';ids=@('transparency');gamePath='C:Gamesold.exe'}}
 Save-State $previousState
 $privacyNew=@{id='advertising-id';kind='registry';path=(Resolve-RegistryPath $registry['advertising-id'][0]);name='Enabled';before=$absent;after=$off}
 Write-Registry $privacyNew.path $privacyNew.name $absent
 $entries=@($game,$privacyNew);$payload=@{profile='basic';ids=@('game-mode','advertising-id');ratingPlan=@{basis='profiles-v2';ids=@('game-mode')}}
 $state=New-ApplyState $previousState $payload $entries
 Assert ($state.profile -eq 'deep' -and $state.ratingPlan.gamePath -eq 'C:Gamesold.exe') 'Adding basic settings must retain the deeper profile and game metadata'
 Save-State $state;$script:failName='Enabled';Invoke-Expression $batch.Extent.Text
 Assert (!$result.ok -and $result.restored) 'Failed appended batch must report rollback of new entries only'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $off) 'Earlier batch must survive an appended failure'
 Assert (!(Get-Registry $gamePath 'AutoGameModeEnabled').exists) 'An earlier write in the failed new batch must be rolled back'
 Assert ((Read-State).entries.Count -eq 1 -and (Read-State).phase -eq 'applied') 'Previous journal must remain usable after new batch rollback'
 Assert (Restore-State (Read-State)) 'Earlier batch must still be fully restorable after appended failure'
 # Repeated changes to one target retain chronological originals and retry order.
 $middle=@{exists=$true;kind='DWord';value=2}
 $later=@{id='transparency';kind='registry';path=$path;name='EnableTransparency';before=$off;after=$middle}
 $chain=@{schema=1;phase='applied';sid=$sid;profile='deep';entries=@($transparency,$later)}
 Write-Registry $path 'EnableTransparency' $on;Save-State $chain
 Assert (!(Restore-State (Read-State))) 'External conflict must retain the entire dependency chain'
 Assert ((Read-State).entries.Count -eq 2) 'Conflict must not discard the earliest original value'
 Write-Registry $path 'EnableTransparency' $middle
 Assert (Restore-State (Read-State)) 'Ordered retry must unwind repeated writes'
 Assert (Same-Registry (Get-Registry $path 'EnableTransparency') $on) 'Ordered retry must reach the original state before any batch'
 $previousState=$null
 # Remove a startup value and restore its exact type/text.
 $runPath="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Run"
 $runBefore=@{exists=$true;kind='ExpandString';value='"%LOCALAPPDATA%\Microsoft\OneDrive.exe" /background'}
 $runEntry=@{id='onedrive-startup';kind='registry';path=$runPath;name='OneDrive';before=$runBefore;after=$absent}
 Write-Registry $runPath 'OneDrive' $runBefore
 $entries=@($runEntry);$state=@{schema=1;phase='pending';sid=$sid;profile='balanced';entries=$entries};Save-State $state
 Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Removing a selected autorun value should succeed'
 Assert (!(Get-Registry $runPath 'OneDrive').exists) 'Autorun value should be absent after apply'
 Assert (Restore-State (Read-State)) 'Autorun rollback should succeed'
 Assert (Same-Registry (Get-Registry $runPath 'OneDrive') $runBefore) 'Autorun text and ExpandString type must be preserved'
 # Own power plan: mutate only the clone, verify all AC settings and delete only our clone on rollback.
 $script:active='381b4222-f694-41f0-9685-ff5bb260df2e';$script:acValues=@{}
 $powerEntry=@{id='power';kind='power';before=$script:active;after=$managedPlan;managed=$true}
 $entries=@($powerEntry);$state=@{schema=1;phase='pending';sid=$sid;profile='deep';entries=$entries};Save-State $state
 Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Dedicated power scheme should be created and applied'
 Assert ($script:active -eq $managedPlan) 'Created scheme should be active'
 Assert ($script:acValues.Count -eq 4) 'All four documented AC settings must be applied'
 Assert ($script:schemeName -eq 'GTM PC Performance') 'Performance plan keeps its name'
 $cpuKey=$managedPlan+'|54533251-82be-4824-96c1-47b60b740d00|'
 Assert ($script:acValues[($cpuKey+'893dee8e-2bef-41e0-89c6-b55d0929964c')] -eq 100) 'Performance minimum CPU'
 Assert ($script:acValues[($cpuKey+'be337238-0d82-4146-a960-4f3749d470c7')] -eq 2) 'Performance boost'
 Assert (@($script:acValues.Keys | Where-Object {$_ -notlike ($managedPlan+'|*')}).Count -eq 0) 'Existing power plans must not be edited'
 Assert (Restore-State (Read-State)) 'Dedicated power scheme rollback should succeed'
 Assert ($script:active -eq $powerEntry.before) 'Original power plan must be reactivated'
 Assert (!(Power-Exists $managedPlan)) 'Only the newly created scheme should be deleted'
 Assert (Power-Exists $powerEntry.before) 'Original power scheme must still exist'
 # Failure after cloning but before activation must still remove the orphan clone.
 $script:failPowerSetting=$true
 $entries=@($powerEntry);$state=@{schema=1;phase='pending';sid=$sid;profile='deep';entries=$entries};Save-State $state
 Invoke-Expression $batch.Extent.Text
 Assert (!$result.ok -and $result.restored) 'Unsupported power setting should fail and roll back the batch'
 Assert (!(Power-Exists $managedPlan)) 'Failed clone should be cleaned up even if never activated'
 Assert (!(Test-Path -LiteralPath $statePath)) 'Clean failed-plan rollback should clear the journal'
 $script:failPowerSetting=$false
 # Appending a different power plan must keep the original plan and owned clone lifecycle.
 $previousState=$null;$script:active='381b4222-f694-41f0-9685-ff5bb260df2e'
 $entries=@($powerEntry);$payload=@{profile='deep';ids=@('power')}
 $state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Initial owned power plan must apply'
 $previousState=Read-State
 $entries=@(@{id='power';kind='power';before=$managedPlan;after='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'})
 $payload=@{profile='basic';ids=@('power')};$state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Another plan must apply without restoring the previous batches'
 Assert ((Read-State).entries.Count -eq 2) 'Both power transitions must remain in the rollback chain'
 $previousState=Read-State
 $entries=@(@{id='power';kind='power';before='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';after=$managedPlan;reused=$true})
 $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'An owned plan must be selectable again without recreating it'
 Assert ((Read-State).entries.Count -eq 3) 'Reactivation must keep the original creator backup'

 Assert (Restore-State (Read-State)) 'Full power rollback must unwind both transitions'
 Assert ($script:active -eq '381b4222-f694-41f0-9685-ff5bb260df2e') 'Full rollback must return to the very first power plan'
 Assert (!(Power-Exists $managedPlan)) 'Full rollback must still remove only the owned clone'
 $previousState=$null
 # A standalone journal may activate a scheme owned by the legacy system journal,
 # but must never edit or delete it, or alter the legacy pending journal.
 $legacyPath=$statePath;$payload=@{profile='deep';ids=@('power')}
 $entries=@($powerEntry);$state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 $legacyBytes=[IO.File]::ReadAllText($legacyPath);$settingsBefore=$script:acValues.Count
 $script:active='381b4222-f694-41f0-9685-ff5bb260df2e'
 $statePath=Join-Path $root 'power-optimization-state.json';$payload=@{scope='power';profile='basic';ids=@('power')}
 $entries=@(@{id='power';kind='power';before=$script:active;after=$managedPlan;existing=$true})
 $state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Standalone activation of a pre-existing scheme must succeed'
 Assert ($script:active -eq $managedPlan) 'Pre-existing scheme must become active'
 Assert ($script:acValues.Count -eq $settingsBefore) 'Do not edit the settings of a scheme owned by another journal'
 Assert (Restore-State (Read-State)) 'Standalone power activation must remain reversible'
 Assert (Power-Exists $managedPlan) 'A scheme owned by the legacy journal must not be deleted'
 Assert ([IO.File]::ReadAllText($legacyPath) -ceq $legacyBytes) 'Legacy system journal must remain byte-for-byte unchanged'
 $payload=@{profile='deep'};$statePath=$legacyPath
 Assert (Restore-State (Read-State)) 'The original owner can still restore and remove its own scheme'
 $previousState=$null
 # Adaptive has a distinct lifecycle, exactly three AC settings and no PCIe change.
 $statePath=Join-Path $root 'power-optimization-state.json'
 $payload=@{scope='power';profile='basic';power='adaptive';ids=@('power')}
 $script:active=$plans.balanced
 $script:acValues=@{}
 Assert (Power-Inspect).plans.adaptive 'Adaptive is offered if the clone can be created'
 $entries=@(New-PowerEntry $payload $null)
 Assert ($entries.Count -eq 1 -and $entries[0].managed -and $entries[0].after -eq $adaptivePlan) 'Prepare independent clone'
 $state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert ($result.ok -and $script:schemeName -eq 'GTM PC Adaptive') 'Create named Adaptive plan'
 Assert ($script:active -eq $adaptivePlan -and $script:acValues.Count -eq 3) 'Three Adaptive settings'
 $cpuKey=$adaptivePlan+'|54533251-82be-4824-96c1-47b60b740d00|'
 Assert ($script:acValues[($cpuKey+'893dee8e-2bef-41e0-89c6-b55d0929964c')] -eq 5) 'Adaptive minimum CPU'
 Assert ($script:acValues[($cpuKey+'bc5038f7-23e0-4960-96da-33abaf5935ec')] -eq 100) 'Adaptive maximum CPU'
 Assert ($script:acValues[($cpuKey+'be337238-0d82-4146-a960-4f3749d470c7')] -eq 1) 'Adaptive boost enabled'
 Assert (@(New-PowerEntry $payload (Read-State)).Count -eq 0) 'Reapplying the active plan is a no-op'
 Assert (Power-Inspect).active 'Restore must remain available after success'
 foreach($planId in @('lagophone','adaptive')){
   $payload.power=$planId
   $previousState=Read-State
   $entries=@(New-PowerEntry $payload $previousState)
   $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
   Assert $result.ok 'Switch both ways without modifying an existing clone'
 }
 Assert ($script:active -eq $adaptivePlan -and (Read-State).entries[-1].reused) 'Adaptive is reused'
 $script:active=$plans.high
 $rejected=$false;try{New-PowerEntry $payload (Read-State) | Out-Null}catch{$rejected=$true}
 Assert $rejected 'Do not append an unrelated external switch to our rollback history'
 Assert ($script:active -eq $plans.high -and (Power-Inspect).active -and !(Power-Inspect).needsRecovery) 'A manual switch is not an interrupted transaction'
 $payload.expectedPower=$plans.high
 $confirmed=New-PowerEntry $payload (Read-State)
 Assert ($confirmed.before -eq $plans.high -and $confirmed.after -eq $adaptivePlan) 'Reapply after confirming the actual plan'
 $payload.expectedPower=$plans.balanced
 $rejected=$false;try{New-PowerEntry $payload (Read-State)|Out-Null}catch{$rejected=$true}
 Assert $rejected 'Do not apply when the plan changes during confirmation'
 $payload.Remove('expectedPower')
 Assert (!(Restore-State (Read-State))) 'Preserve a plan switched outside GTM PC during an unconfirmed rollback'
 Assert (Power-Inspect).needsRecovery 'A failed rollback requires explicit recovery'
 Assert (Restore-PowerHistory (Read-State) $plans.high) 'Explicit restore after a manual switch rolls back both clones'
 Assert ($script:active -eq $plans.balanced -and !(Power-Exists $adaptivePlan) -and !(Power-Exists $managedPlan)) 'Only managed clones are removed'
 $previousState=$null
 $entries=@(New-PowerEntry $payload $null)
 $state=New-ApplyState $null $payload $entries;Save-State $state
 $script:failPowerSetting=$true
 Invoke-Expression $batch.Extent.Text
 $script:failPowerSetting=$false
 Assert (!$result.ok -and $result.restored -and !(Power-Exists $adaptivePlan)) 'Unsupported boost rolls back a partially written clone'
 $entries=@(New-PowerEntry $payload $null)
 $state=New-ApplyState $null $payload $entries;Save-State $state
 $script:existingPlans[$adaptivePlan]=$true
 Invoke-Expression $batch.Extent.Text
 Assert (!$result.ok -and $result.restored -and (Power-Exists $adaptivePlan)) 'A duplicate GUID race cannot remove an unowned plan'
 Assert (!(Power-Inspect).plans.adaptive) 'Foreign Adaptive GUID is unavailable'
 $rejected=$false;try{New-PowerEntry $payload $null | Out-Null}catch{$rejected=$true}
 Assert $rejected 'Do not claim an existing Adaptive GUID'
 $script:existingPlans.Remove($adaptivePlan)
 $rejected=$false;try{New-PowerEntry @{power='adaptive'} $null | Out-Null}catch{$rejected=$true}
 Assert $rejected 'Adaptive needs the dedicated power journal'
 Save-State @{schema=1;phase='applied';sid=$sid;entries=@($powerEntry,@{id='power';kind='power';before=$managedPlan;after=$adaptivePlan;reused=$true})}
 $rejected=$false;try{Read-State | Out-Null}catch{$rejected=$true}
 Assert $rejected 'Ownership of Performance never implies ownership of Adaptive'
 Remove-Item $statePath
 $script:legacyMock=$true
 $script:existingPlans[$managedPlan]=$true
 $script:schemeName='LAGOPHONE Performance'
 $payload.power='lagophone';$payload.renameLegacy=$true;$payload.expectedPower=$script:active
 Assert (Power-Inspect).legacyPerformance 'Recognize legacy plan by exact ID and name'
 $entries=@(New-PowerEntry $payload $null)
 $state=New-ApplyState $null $payload $entries;Save-State $state
 Invoke-Expression $batch.Extent.Text
 Assert ($result.ok -and $script:schemeName -eq 'GTM PC Performance' -and $script:active -eq $managedPlan) 'Rebrand and activate'
 Assert (Restore-PowerHistory (Read-State) $managedPlan) 'Explicit legacy restore'
 Assert ($script:schemeName -eq 'LAGOPHONE Performance' -and (Power-Exists $managedPlan)) 'Keep unowned legacy scheme and restore name'
 $script:legacyMock=$false
 $statePath=$legacyPath
 Write-Output 'PASS: Adaptive and Performance AC settings, switching, exact ownership, rollback and conflicts'
 # Per-game preparation keeps unrelated compatibility flags and GPU preferences.
 $exe=Join-Path $root 'cs2.exe';[IO.File]::WriteAllText($exe,'fixture')
 $payload=@{gamePath=$exe}
 $layerPath="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers"
 Write-Registry $layerPath $exe @{exists=$true;kind='String';value='~ RUNASADMIN'}
 $id='game-fullscreen'
 $prepare=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.StartsWith("if(`$id -eq 'game-fullscreen')")},$false))[0]
 Invoke-Expression $prepare.Extent.Text
 Assert ($specs[0].value -eq '~ RUNASADMIN DISABLEDXMAXIMIZEDWINDOWEDMODE') 'Existing game compatibility flags must be preserved'
 Write-Registry $layerPath $exe @{exists=$true;kind='String';value=$specs[0].value}
 Invoke-Expression $prepare.Extent.Text
 Assert ($specs[0].value -eq '~ RUNASADMIN DISABLEDXMAXIMIZEDWINDOWEDMODE') 'Per-game flag must not duplicate on repeat'
 $gpuPath="Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences"
 Write-Registry $gpuPath $exe @{exists=$true;kind='String';value='SwapEffectUpgradeEnable=1;GpuPreference=1;'}
 $id='game-gpu'
 $prepare=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.StartsWith("if(`$id -eq 'game-gpu')")},$false))[0]
 Invoke-Expression $prepare.Extent.Text
 Assert ($specs[0].value -eq 'GpuPreference=2;SwapEffectUpgradeEnable=1;') 'GPU choice must not erase unrelated game preferences'
 # New optional settings exercise production preparation, journal validation and apply/rollback.
 $prepareRegistry=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.ForEachStatementAst] -and $n.Extent.Text.StartsWith('foreach($spec in $specs)')},$false))[0]
 Assert ($null -ne $prepareRegistry) 'Production registry preparation must be located'
 foreach($newId in @('advertising-id','explorer-recent','explorer-frequent')){
  Assert (!(Registry-Compatible $newId 10239)) 'New settings must reject pre-Windows-10 builds'
  foreach($newBuild in @(10240,19045,22000,26100)){
   Assert (Registry-Compatible $newId $newBuild) 'New settings must support Windows 10 and 11'
   $newSpec=$registry[$newId][0];$newPath=Resolve-RegistryPath $newSpec
   foreach($original in @($absent,@{exists=$true;kind='DWord';value=1},@{exists=$true;kind='String';value='previous'})){
    $script:values=@{};Write-Registry $newPath $newSpec.name $original
    $build=$newBuild;$id=$newId;$specs=$registry[$id];$entries=New-Object Collections.ArrayList
    Invoke-Expression $prepareRegistry.Extent.Text
    Assert ($entries.Count -eq 1) 'Explicit selection must prepare exactly one registry value'
    $state=@{schema=1;phase='pending';sid=$sid;profile='balanced';entries=@($entries)};Save-State $state
    Invoke-Expression $batch.Extent.Text
    Assert $result.ok 'New selected setting must apply successfully'
    Assert (Same-Registry (Get-Registry $newPath $newSpec.name) @{exists=$true;kind='DWord';value=0}) 'New target must be verified'
    Assert (Restore-State (Read-State)) 'New setting journal must be accepted and restored'
    Assert (Same-Registry (Get-Registry $newPath $newSpec.name) $original) 'Rollback must restore exact absence/type/value'
    Restore-Entry $entries[0]
    Assert (Same-Registry (Get-Registry $newPath $newSpec.name) $original) 'Repeated rollback must be harmless'
   }
  }
  # Unsupported builds and already configured values must not produce writes.
  $script:values=@{};$id=$newId;$specs=$registry[$id];$build=10239;$entries=New-Object Collections.ArrayList
  Invoke-Expression $prepareRegistry.Extent.Text
  Assert ($entries.Count -eq 0) 'Unsupported build must be skipped by production preparation'
  $build=26100;Write-Registry $newPath $newSpec.name @{exists=$true;kind='DWord';value=0}
  Invoke-Expression $prepareRegistry.Extent.Text
  Assert ($entries.Count -eq 0) 'Already configured settings must be skipped'
 }
 # Restore a single system tweak, then load the remaining journal in a fresh read.
 $script:values=@{}
 $payload=@{ids=@('transparency','game-mode')}
 $state=@{schema=1;phase='applied';sid=$sid;profile='basic';entries=@($transparency,$game);ratingPlan=@{basis='profiles-v2';ids=$payload.ids}}
 Write-Registry $transparency.path $transparency.name $off
 Write-Registry $game.path $game.name $on
 Save-State $state
 $rows=@(Get-TweakRecords (Read-State))
 Assert ($rows.Count -eq 2) 'Expected two independent tweak summaries'
 $row=Get-TweakRecords (Read-State) 'transparency'
 Assert (!$row.conflict -and $row.items[0].before -eq '1' -and $row.items[0].current -eq '0') 'Show exact numeric values'
 $caught=$false
 try{Restore-OneTweak (Read-State) $row.id ('0'*64)}catch{$caught=$true}
 Assert ($caught -and (Read-State).entries.Count -eq 2) 'Stale selections must not change anything'
 Write-Registry $transparency.path $transparency.name $external
 Assert ((Get-TweakRecords (Read-State) $row.id).conflict) 'External changes must be reported before a restore'
 $caught=$false
 try{Restore-OneTweak (Read-State) $row.id $row.stamp}catch{$caught=$true}
 Assert ($caught -and (Same-Registry (Get-Registry $transparency.path $transparency.name) $external)) 'Preserve external changes made after confirmation'
 Write-Registry $transparency.path $transparency.name $off
 $single=Restore-OneTweak (Read-State) $row.id $row.stamp
 Assert ($single.ok -and (Same-Registry (Get-Registry $transparency.path $transparency.name) $on)) 'Restore just the selected setting'
 $left=Read-State
 Assert ($left.entries.Count -eq 1 -and $left.entries[0].id -eq 'game-mode' -and $left.ratingPlan.ids.Count -eq 1 -and $left.ratingPlan.ids[0] -eq 'game-mode') 'Keep remaining entries and rating IDs'
 Assert (Same-Registry (Get-Registry $game.path $game.name) $on) 'Second setting must still be active'
 $second=Get-TweakRecords $left 'game-mode'
 $single=Restore-OneTweak $left 'game-mode' $second.stamp
 Assert ($single.ok -and !(Test-Path -LiteralPath $statePath) -and !(Get-Registry $game.path $game.name).exists) 'Last setting is still restorable and clears its journal'
 Assert ((Format-TweakValue 'registry' @{exists=$true;kind='String';value='D:\private\test.exe'}) -notmatch 'private') 'Never expose executable paths from registry'
 $script:fakeServices.Spooler=@{start=4;running=$false;delayed=$absent}
 $service.after=@{start=4;running=$false;delayed=$absent}
 Save-State @{schema=1;phase='applied';sid=$sid;entries=@($service)}
 $storedService=Get-TweakRecords (Read-State) 'spooler'
 Assert (!$storedService.conflict) 'Confirmed service state should allow rollback'
 $script:fakeServices.Spooler.delayed=$delayed
 Assert ((Get-TweakRecords (Read-State) 'spooler').conflict) 'External delayed-start edit must block rollback'
 $script:fakeServices.Spooler.delayed=$absent
 $single=Restore-OneTweak (Read-State) 'spooler' $storedService.stamp
 Assert ($single.ok -and $script:fakeServices.Spooler.running) 'Restore previous service state'
 # Interrupted rollback of a two-value tweak keeps the entire journal
 # retryable. Neither the already-restored value nor other IDs are overwritten.
 $paired=@()
 foreach($spec in $registry.capture){
  $where=Resolve-RegistryPath $spec
  Write-Registry $where $spec.name $off
  $paired+=@{id='capture';kind='registry';path=$where;name=$spec.name;before=$on;after=$off}
 }
 Write-Registry $transparency.path $transparency.name $off
 Save-State @{schema=1;phase='applied';sid=$sid;entries=@($transparency)+$paired}
 $record=Get-TweakRecords (Read-State) 'capture'
 $script:failName=$paired[0].name
 $caught=$false
 try{Restore-OneTweak (Read-State) 'capture' $record.stamp}catch{$caught=$true}
 Assert ($caught -and (Read-State).entries.Count -eq 3) 'Incomplete rollback must keep all entries'
 $partial=Get-TweakRecords (Read-State) 'capture'
 Assert (!$partial.conflict -and $partial.items[1].original -and !$partial.items[0].original) 'Recognize already restored keys'
 $retry=Restore-OneTweak (Read-State) 'capture' $partial.stamp
 Assert ($retry.ok -and (Read-State).entries.Count -eq 1 -and (Read-State).entries[0].id -eq 'transparency') 'Retry must preserve independent settings'
 foreach($piece in $paired){Assert (Same-Registry (Get-Registry $piece.path $piece.name) $on) 'Retry must restore both original values'}
 $other=$transparency.Clone();$other.id='capture'
 $linked=Get-TweakRecords @{phase='applied';entries=@($transparency,$other)} 'transparency'
 Assert ($linked.related.Count -eq 1 -and $linked.related[0] -eq 'capture') 'A shared registry key must identify the linked setting'
 $caught=$false
 try{Restore-OneTweak @{phase='applied';entries=@($transparency,$other)} 'transparency' $linked.stamp}catch{$caught=$true}
 Assert ($caught -and (Same-Registry (Get-Registry $transparency.path $transparency.name) $off)) 'Prevent a partial restore of a shared key'
 Assert (Restore-State (Read-State)) 'Last independent setting remains recoverable'
 # Replace Windows System Restore entirely. Even a successful command requires
 # a new sequence number and a matching description before claiming success.
 $script:restorePoints=@(@{SequenceNumber=12;Description='Old'})
 function Get-ComputerRestorePoint {return $script:restorePoints}
 function Checkpoint-Computer($Description,$RestorePointType){
   if($RestorePointType -ne 'MODIFY_SETTINGS'){throw 'wrong type'}
   $script:restorePoints+=@{SequenceNumber=13;Description=$Description}
 }
 $checkpoint=New-VerifiedCheckpoint 'balanced'
 Assert ($checkpoint.ok -and $checkpoint.checkpoint -like 'GTM PC*' -and $checkpoint.checkpoint -eq $script:restorePoints[-1].Description) 'Verify point using unique name and sequence'
 $caught=$false
 try{New-VerifiedCheckpoint 'invalid'}catch{$caught=$true}
 Assert ($caught -and $script:restorePoints.Count -eq 2) 'Unknown profiles must be rejected before attempting creation'
 function Checkpoint-Computer($Description,$RestorePointType){throw 'Service disabled'}
 $caught=$false
 try{New-VerifiedCheckpoint 'basic'}catch{$caught=$true}
 Assert $caught 'Disabled protection must not be reported as a successful checkpoint'
 function Checkpoint-Computer {
   [CmdletBinding()]param($Description,$RestorePointType)
   $script:restorePoints+=@{SequenceNumber=12;Description=$Description}
   Write-Warning 'Frequency limit'
 }
 $caught=$false
 try{New-VerifiedCheckpoint 'custom'}catch{$caught=$true}
 Assert $caught 'A matching label with an old sequence cannot count as a fresh point'
 Write-Output 'PASS: verified individual rollback, protected external changes, local checkpoints'
 # A failure in the second new setting rolls back the first, preserving absent values.
 $script:values=@{};$entries=New-Object Collections.ArrayList;$build=26100
 foreach($id in @('explorer-recent','explorer-frequent')){$specs=$registry[$id];Invoke-Expression $prepareRegistry.Extent.Text}
 $state=@{schema=1;phase='pending';sid=$sid;profile='balanced';entries=@($entries)};Save-State $state
 $script:failName='ShowFrequent';Invoke-Expression $batch.Extent.Text
 Assert (!$result.ok -and $result.restored) 'Failure in new settings must trigger automatic batch rollback'
 Assert ($script:values.Count -eq 0) 'Failed optional batch must restore originally absent values'
 # External changes remain untouched, and the new setting journal remains retryable.
 $newSpec=$registry['advertising-id'][0];$newPath=Resolve-RegistryPath $newSpec
 $entry=@{id='advertising-id';kind='registry';path=$newPath;name=$newSpec.name;before=$absent;after=$off}
 Write-Registry $newPath $newSpec.name $external
 Save-State @{schema=1;phase='applied';sid=$sid;profile='balanced';entries=@($entry)}
 Assert (!(Restore-State (Read-State))) 'Conflicting new settings must retain recovery journal'
 Assert (Same-Registry (Get-Registry $newPath $newSpec.name) $external) 'New settings must preserve external changes'
 Write-Registry $newPath $newSpec.name $off
 Assert (Restore-State (Read-State)) 'New setting rollback can be retried after conflict resolution'
 Assert (!(Get-Registry $newPath $newSpec.name).exists) 'Retry must restore original absence'
 # Windows-specific target selection is checked again in the production worker.
 Assert (Registry-Compatible 'widgets' 19045) 'Windows 10 feed setting must have a concrete compatible target'
 Assert (Registry-Compatible 'widgets' 26100) 'Windows 11 widgets must have a concrete compatible target'
 Assert (!(Registry-Compatible 'activity-sync' 26100)) 'Timeline must not be applied on Windows 11'
 Assert (!(Registry-Compatible 'desktop-peek' 26100)) 'Legacy desktop Peek must not be proposed on Windows 11'
 Assert (!(Registry-Compatible 'game-mode' 14393)) 'Game Mode must not be applied before its Windows release'
 Assert (!(Registry-Compatible 'hags' 18363)) 'HAGS must not be applied before Windows 10 2004'
 $tenTargets=@($registry['widgets'] | Where-Object {(!$_.minBuild -or 19045 -ge $_.minBuild) -and (!$_.maxBuild -or 19045 -le $_.maxBuild)})
 $elevenTargets=@($registry['widgets'] | Where-Object {(!$_.minBuild -or 26100 -ge $_.minBuild) -and (!$_.maxBuild -or 26100 -le $_.maxBuild)})
 Assert ($tenTargets.Count -eq 1 -and $tenTargets[0].name -eq 'ShellFeedsTaskbarViewMode') 'Windows 10 must use the actual taskbar feed setting'
 Assert ($elevenTargets.Count -eq 1 -and $elevenTargets[0].name -eq 'AllowNewsAndInterests') 'Windows 11 must use its widgets policy'
 # Advanced rating re-reads expected settings, including values already correct before apply.
 $script:values=@{}
 $edge=$registry['edge-background'][0]
 Write-Registry (Resolve-RegistryPath $edge) $edge.name @{exists=$true;kind='DWord';value=0}
 $script:fakeServices['MapsBroker']=@{start=4;running=$false;delayed=$absent}
 Write-Registry $gpuPath $exe @{exists=$true;kind='String';value='GpuPreference=2;SwapEffectUpgradeEnable=1;'}
 $ratedState=@{schema=1;sid=$sid;phase='applied';profile='deep';entries=@();ratingPlan=@{basis='profiles-v2';ids=@('transparency','edge-background','maps');gamePath=$exe}}
 Save-State $ratedState
 $profileAudit=Profile-Audit 26100 (Read-State)
 Assert ($profileAudit.checks.Count -eq 3 -and $profileAudit.expectedIds.Count -eq 3) 'Advanced audit must include required medium/deep/game targets without rollback entries'
 Assert (@($profileAudit.checks | Where-Object {!$_.enabled}).Count -eq 0) 'Already correct targets must count after a real read'
 $unsupportedGame=Profile-Audit 10240 (Read-State)
 Assert (!(@($unsupportedGame.checks | Where-Object {$_.id -eq 'game-gpu'})[0].enabled)) 'GPU rating must respect the target minimum Windows build'
 Write-Registry (Resolve-RegistryPath $edge) $edge.name @{exists=$true;kind='DWord';value=1}
 $profileAudit=Profile-Audit 26100 (Read-State)
 Assert (!(@($profileAudit.checks | Where-Object {$_.id -eq 'edge-background'})[0].enabled)) 'External registry changes must lower the rating'
 $script:fakeServices['MapsBroker'].running=$true
 $profileAudit=Profile-Audit 26100 (Read-State)
 Assert (!(@($profileAudit.checks | Where-Object {$_.id -eq 'maps'})[0].enabled)) 'Running service must not count as disabled'
 Write-Registry $gpuPath $exe @{exists=$true;kind='String';value='GpuPreference=1;'}
 $profileAudit=Profile-Audit 26100 (Read-State)
 Assert (!(@($profileAudit.checks | Where-Object {$_.id -eq 'game-gpu'})[0].enabled)) 'Changing GPU preference must revoke game points'
 Write-Registry $gpuPath $exe @{exists=$true;kind='String';value='GpuPreference=2;'}
 Remove-Item -LiteralPath $exe
 $profileAudit=Profile-Audit 26100 (Read-State)
 Assert (!(@($profileAudit.checks | Where-Object {$_.id -eq 'game-gpu'})[0].enabled)) 'A removed EXE must revoke game points'
 $ratedState.phase='pending'
 Assert ($null -eq (Profile-Audit 26100 $ratedState)) 'Incomplete apply must never produce advanced points'
 Assert ($null -eq (Profile-Audit 26100 @{phase='applied';profile='deep';entries=@()})) 'Legacy journal profile names cannot produce advanced points'
 Assert (Restore-State (Read-State)) 'A plan with no writes must still have a valid restorable session'
 Assert ($null -eq (Profile-Audit 26100 (Read-State))) 'Restore must revoke applied profile evidence'
 # The UI must get a fresh verification for every registry action after restart.
 function Get-CimInstance($ClassName){return @{BuildNumber='26100'}}
 $script:values=@{}
 $trans=$registry['transparency'][0];$transPath=Resolve-RegistryPath $trans
 Write-Registry $transPath $trans.name @{exists=$true;kind='DWord';value=0}
 $live=Inspect
 Assert (@($live.checks | Where-Object {!$_.id}).Count -eq 0) 'Live checks must retain actual IDs on Windows PowerShell 5.1'
 Assert (@($live.checks | Where-Object {$_.id -eq 'transparency'}).Count -eq 1) 'Duplicate summary and catalog reads must merge into one actual ID'
 Assert ((@($live.checks | Where-Object {$_.id -eq 'transparency'})[0].enabled)) 'Live status must mark an installed tweak as applied'
 $privacy=$registry['advertising-id'][0]
 Write-Registry (Resolve-RegistryPath $privacy) $privacy.name @{exists=$true;kind='DWord';value=0}
 $live=Inspect
 Assert ((@($live.checks | Where-Object {$_.id -eq 'advertising-id'})[0].enabled)) 'Live status must include optional tweaks outside the old two-item summary'
 Write-Registry $transPath $trans.name @{exists=$true;kind='DWord';value=1}
 $live=Inspect
 Assert (!(@($live.checks | Where-Object {$_.id -eq 'transparency'})[0].enabled)) 'An external change must clear the applied marker'
 # A full read-only baseline audit must inspect all targets of all 18 basic actions.
 $script:values=@{}
 foreach($auditId in @($registry.Keys | Where-Object {$registry[$_][0].audit})){
  foreach($auditSpec in $registry[$auditId]){Write-Registry (Resolve-RegistryPath $auditSpec) $auditSpec.name @{exists=(!$auditSpec.afterAbsent);value=$auditSpec.value;kind=$auditSpec.kind}}
 }
 $beforeAudit=$script:values | ConvertTo-Json -Depth 12 -Compress
 $audit=Optimization-Audit 26100
 Assert ($audit.basis -eq 'baseline-v1' -and $audit.checks.Count -eq 18) 'Audit must cover the complete fixed baseline'
 Assert (@($audit.checks | Where-Object {!$_.enabled}).Count -eq 0) 'Exact targets must pass the audit'
 Assert (($script:values | ConvertTo-Json -Depth 12 -Compress) -ceq $beforeAudit) 'Audit must not mutate settings'
 $wrong=$registry['animations'][0]
 Write-Registry (Resolve-RegistryPath $wrong) $wrong.name @{exists=$true;kind=$wrong.kind;value='1'}
 $audit=Optimization-Audit 26100
 Assert (!(@($audit.checks | Where-Object {$_.id -eq 'animations'})[0].enabled)) 'A changed target must lower the measured match count'
 $gameSpec=$registry['game-mode'][0]
 Write-Registry (Resolve-RegistryPath $gameSpec) $gameSpec.name @{exists=$false;kind='DWord';value=$null}
 $audit=Optimization-Audit 26100
 Assert ((@($audit.checks | Where-Object {$_.id -eq 'game-mode'})[0].enabled)) 'Absent Game Mode value retains the known Windows enabled default'
 # Persistent and live game priority use a separate file and exact process identity.
 $systemPath=$statePath
 Save-State @{schema=1;sid=$sid;phase='applied';profile='basic';entries=@()}
 $systemBytes=[IO.File]::ReadAllText($systemPath)
 $statePath=Join-Path $root 'game-optimization-state.json'
 $exe=Join-Path $root 'cs2.exe';[IO.File]::WriteAllText($exe,'fixture')
 $script:fakeGameProcesses=@(@{processId=123;started='639000000000000000';gamePath=$exe;priority='Normal'})
 function Get-GameProcesses($gamePath){return @($script:fakeGameProcesses | Where-Object {$_.gamePath -eq $gamePath})}
 function Set-GamePriority($processId,$started,$gamePath,$priority){
  $process=Get-GameProcessState $processId $started $gamePath
  if(!$process){return $false}
  $process.priority=$priority;return $true
 }
 $payload=@{scope='game';game='cs2';profile='basic';gamePath=$exe;ids=@('game-priority');ratingPlan=@{basis='profiles-v2';ids=@()}}
 $id='game-priority';$build=26100;$previousState=$null;$entries=New-Object Collections.ArrayList
 $preparePriority=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.StartsWith("if(`$id -eq 'game-priority')")},$false))[0]
 Assert ($null -ne $preparePriority) 'Production priority preparation must be located'
 Invoke-Expression $preparePriority.Extent.Text
 Invoke-Expression $prepareRegistry.Extent.Text
 Assert ($entries.Count -eq 2) 'Game optimization should prepare exact live process and persistent priority entries'
 $state=New-ApplyState $null $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert $result.ok 'Standalone game priority should apply'
 Assert ($script:fakeGameProcesses[0].priority -eq 'High') 'Selected running game must receive High priority'
 $priorityEntry=@($entries | Where-Object {$_.kind -eq 'registry'})[0]
 Assert ((Get-Registry $priorityEntry.path 'CpuPriorityClass').value -eq 3) 'Future launches must receive the saved High-priority rule'
 Assert ((Read-State).games[0].id -eq 'cs2') 'Selected game and path must persist for later use'
 Assert ([IO.File]::ReadAllText($systemPath) -ceq $systemBytes) 'Game apply must not change the system journal'
 Assert (Restore-State (Read-State)) 'Emergency game recovery must be exact'
 Assert ($script:fakeGameProcesses[0].priority -eq 'Normal') 'Live original priority must be recoverable'
 Assert (!(Get-Registry $priorityEntry.path 'CpuPriorityClass').exists) 'Originally absent priority rules must be removed by emergency recovery'
 Assert ([IO.File]::ReadAllText($systemPath) -ceq $systemBytes) 'Game recovery must not change system settings'
 $processEntry=@($entries | Where-Object {$_.kind -eq 'process'})[0]
 $script:fakeGameProcesses[0].started='different-process';$script:fakeGameProcesses[0].priority='AboveNormal'
 Restore-Entry $processEntry
 Assert ($script:fakeGameProcesses[0].priority -eq 'AboveNormal') 'PID reuse must never change a different process'
 # A removal preserves the other installation and the first owner's CPU backup.
 $exeA=Join-Path $root 'Game.exe'
 $exeB=Join-Path (Join-Path $root 'Other') 'Game.exe'
 $keyCpu='Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\Game.exe\PerfOptions'
 $keyGpu="Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences"
 $priorGpu=@{exists=$true;kind='String';value='GpuPreference=1;AutoHDREnable=1;'}
 $afterGpu=@{exists=$true;kind='String';value='GpuPreference=2;AutoHDREnable=1;'}
 $afterCpu=@{exists=$true;kind='DWord';value=3}
 $cpuA=@{id='game-priority';kind='registry';game='cs2';gamePath=$exeA;path=$keyCpu;name='CpuPriorityClass';before=$absent;after=$afterCpu}
 $gpuA=@{id='game-gpu';kind='registry';game='cs2';gamePath=$exeA;path=$keyGpu;name=$exeA;before=$priorGpu;after=$afterGpu}
 $gpuB=@{id='game-gpu';kind='registry';game='dota2';gamePath=$exeB;path=$keyGpu;name=$exeB;before=$absent;after=$afterGpu}
 $a=New-ApplyState $null @{scope='game';game='cs2';profile='basic';gamePath=$exeA} @($cpuA,$gpuA)
 $a.phase='applied';$a.Remove('pendingGame')
 Write-Registry $keyCpu 'CpuPriorityClass' $afterCpu
 Write-Registry $keyGpu $exeA $afterGpu
 Write-Registry $keyGpu $exeB $afterGpu
 $b=New-ApplyState $a @{scope='game';game='dota2';profile='basic';gamePath=$exeB} @($gpuB)
 Save-State $b
 Assert (Recover-GameBatch (Read-State)) 'Recover only the pending addition'
 Assert ((Read-State).games.Count -eq 1 -and (Read-State).entries.Count -eq 2) 'The previous profile must survive a failed second apply'
 Assert ((Same-Registry (Get-Registry $keyGpu $exeA) $afterGpu) -and !(Get-Registry $keyGpu $exeB).exists) 'Undo only the new GPU preference'
 Write-Registry $keyGpu $exeB $afterGpu
 $b.phase='applied';$b.Remove('pendingGame');Save-State $b
 $caught=$false
 try{Remove-GameProfile (Read-State) 'cs2' $exeB}catch{$caught=$true}
 Assert $caught 'A stale path cannot remove another game'
 $script:failName=$exeA
 Assert (!(Remove-GameProfile (Read-State) 'cs2' $exeA)) 'A failed GPU restore needs a retry'
 $pending=Read-State
 Assert ($pending.phase -eq 'removing' -and $pending.removingGame -eq 'cs2' -and $pending.games.Count -eq 2) 'Retry must keep the original selection'
 $caught=$false
 try{Remove-GameProfile $pending 'dota2' $exeB}catch{$caught=$true}
 Assert $caught 'Retry cannot change its game'
 Assert (Remove-GameProfile (Read-State) 'cs2' $exeA) 'Retry can finish without an existing EXE'
 $saved=Read-State
 Assert ($saved.phase -eq 'applied' -and $saved.games.Count -eq 1 -and $saved.games[0].id -eq 'dota2') 'Keep just the second game'
 Assert ($saved.entries.Count -eq 2 -and $saved.entries[0].gamePath -eq $exeB) 'Transfer the CPU backup to the surviving owner'
 Assert (Same-Registry (Get-Registry $keyGpu $exeA) $priorGpu) 'Restore the exact GPU string, including unrelated flags'
 Assert (Same-Registry (Get-Registry $keyGpu $exeB) $afterGpu) 'Leave the second path untouched'
 Assert (Same-Registry (Get-Registry $keyCpu 'CpuPriorityClass') $afterCpu) 'Shared CPU rule survives'
 $outside=@{exists=$true;kind='String';value='GpuPreference=1;AutoHDREnable=0;'}
 Write-Registry $keyGpu $exeB $outside
 Assert (Remove-GameProfile (Read-State) 'dota2' $exeB) 'Remove the last profile'
 Assert (!(Test-Path -LiteralPath $statePath)) 'No stale journal when the last profile is removed'
 Assert (!(Get-Registry $keyCpu 'CpuPriorityClass').exists) 'Last owner restores original CPU settings'
 Assert (Same-Registry (Get-Registry $keyGpu $exeB) $outside) 'Preserve external changes'
 Assert ([IO.File]::ReadAllText($systemPath) -ceq $systemBytes) 'Game library must never touch the system journal'
 $noop=New-ApplyState $null @{scope='game';game='cs2';profile='basic';gamePath=$exeA} @()
 $noop.phase='applied';$noop.Remove('pendingGame');Save-State $noop
 Assert (Remove-GameProfile (Read-State) 'cs2' $exeA) 'A game whose settings already matched can still be removed'
 # An edit is transactional. Keep CPU while rolling back GPU, then observe only.
 $payload=@{scope='game';game='cs2';profile='basic';gamePath=$exeA;ids=@('game-priority')}
 $previousState=$a
 Write-Registry $keyGpu $exeA $afterGpu
 Write-Registry $keyCpu 'CpuPriorityClass' $afterCpu
 $entries=New-Object Collections.ArrayList
 Prepare-GameEdit $previousState $payload $entries
 Assert ($entries.Count -eq 1 -and $entries[0].undoGame -and $entries[0].id -eq 'game-gpu') 'Only the deselected GPU rule is reversed'
 $state=New-ApplyState $previousState $payload $entries;Save-State $state
 Write-Registry $keyGpu $exeA $priorGpu
 Assert (Recover-GameBatch (Read-State)) 'Interrupted edit restores original profile'
 Assert (Same-Registry (Get-Registry $keyGpu $exeA) $afterGpu) 'Interrupted GPU rollback reapplies managed GPU value'
 $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 $previousState=Read-State
 Assert ($result.ok -and $previousState.entries.Count -eq 1 -and $previousState.games[0].selected[0] -eq 'game-priority') 'Persist CPU-only choice and backup'
 Assert (Same-Registry (Get-Registry $keyGpu $exeA) $priorGpu) 'A deselection restores all original GPU flags'
 Assert (Same-Registry (Get-Registry $keyCpu 'CpuPriorityClass') $afterCpu) 'Selected CPU option stays on'
 $payload.ids=@()
 $entries=New-Object Collections.ArrayList
 Prepare-GameEdit $previousState $payload $entries
 $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 $saved=Read-State
 Assert ($result.ok -and $saved.entries.Count -eq 0 -and $null -ne $saved.games[0].selected -and $saved.games[0].selected.Count -eq 0) 'Observation-only card persists empty choice and no writes'
 Assert (!(Get-Registry $keyCpu 'CpuPriorityClass').exists) 'Observation leaves no owned high priority rule'
 Assert (Remove-GameProfile $saved 'cs2' $exeA) 'Remove observation card'
 # Second installation has GPU only. It must not inherit a CPU rule.
 $previousState=$b
 $previousState.games[1].selected=@('game-gpu')
 Write-Registry $keyCpu 'CpuPriorityClass' $afterCpu
 Write-Registry $keyGpu $exeA $outside
 $entries=New-Object Collections.ArrayList
 Prepare-GameEdit $previousState $payload $entries
 $state=New-ApplyState $previousState $payload $entries;Save-State $state;Invoke-Expression $batch.Extent.Text
 Assert ($result.ok -and !(Get-Registry $keyCpu 'CpuPriorityClass').exists) 'No CPU transfer to a GPU-only game'
 Assert (Same-Registry (Get-Registry $keyGpu $exeA) $outside) 'Keep manual changes on deselection'
 Assert (Remove-GameProfile (Read-State) 'cs2' $exeA) 'Remove edited game independently'
 Assert (Remove-GameProfile (Read-State) 'dota2' $exeB) 'Remove remaining GPU-only game'
 Write-Output 'PASS: editable game profiles, interrupted rollback, shared ownership and observation'
 $payload=@{}
 Write-Output 'PASS: game library persistence, targeted recovery, shared EXE priority, external changes and independent removal'
 $statePath=$systemPath
 Assert (Restore-State (Read-State)) 'Fixture system journal remains independently usable'
 # Exercise the whole expanded library through production targeting,
 # journal validation, writes, status verification and rollback using fakes.
 $catalog=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../shared/optimization.json') -Raw -Encoding UTF8 | ConvertFrom-Json
 $tested=@{}
 foreach($build in @(19045,26100)){
  $payload=@{profile='deep';game='none'}
  $previousState=$null;$script:values=@{};$script:report.Clear()
  $entries=New-Object Collections.ArrayList
  $total=0
  foreach($step in @($catalog.steps | Where-Object {$_.source})){
   $id=$step.id
   if(!(Registry-Compatible $id $build)){continue}
   $tested[$id]=$true
   $specs=$registry[$id]
   foreach($spec in $specs){
    $total++
    if($spec.requireExisting -or ($total % 2 -eq 0)){
     $prior=if($spec.kind -eq 'String'){@{exists=$true;kind='String';value='42'}}else{@{exists=$true;kind='DWord';value=77}}
     Write-Registry (Resolve-RegistryPath $spec) $spec.name $prior
    }
   }
   Invoke-Expression $prepareRegistry.Extent.Text
  }
  Assert ($total -gt 50 -and $entries.Count -eq $total) 'Every selected and compatible target must be captured'
  $state=New-ApplyState $null $payload $entries;Save-State $state
  Invoke-Expression $batch.Extent.Text
  Assert $result.ok 'All new library writes must be accepted'
  $persisted=Read-State
  Assert ($persisted.entries.Count -eq $total) 'All targets must survive journal decoding'
  foreach($item in $persisted.entries){
   Assert (Same-Registry (Get-Registry $item.path $item.name) $item.after) ('Write mismatch '+$item.id)
  }
  Assert (Restore-State $persisted) 'Library changes must remain reversible'
  foreach($item in $persisted.entries){
   Assert (Same-Registry (Get-Registry $item.path $item.name) $item.before) ('Restoration mismatch '+$item.id)
  }
 }
 Assert ($tested.Count -eq @($catalog.steps | Where-Object {$_.source}).Count) 'No library target left untested'
 Write-Output ('PASS: '+$tested.Count+' new library actions, exact round-trip across two Windows build fixtures')
 # First-run startup cleanup keeps the executable string intact. Exercise
 # the same plan, save, verify and restore code with an in-memory registry.
 $script:values=@{}
 $startupPath="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Run"
 $launches=@{
  'startup-steam'='"C:\Game Apps\Steam\steam.exe" -silent'
  'startup-epic'='"C:\Launcher\Portal\Win64\EpicGamesLauncher.exe" -silent'
  'startup-discord'='"C:\Local\Discord\Update.exe" --processStart Discord.exe'
  'startup-spotify'='"C:\Apps\Spotify\Spotify.exe" --autostart'
 }
 foreach($id in $launches.Keys){
  $build=19045
  $specs=$registry[$id];$target=$specs[0]
  $switchPath=Resolve-RegistryPath $target
  Assert ((Get-OptionalStartup $target) -eq 'missing') 'Absent startup command must be ignored'
  Write-Registry $startupPath $target.name @{exists=$true;kind='String';value='"C:\Other\other.exe" -silent'}
  Assert ((Get-OptionalStartup $target) -eq 'unknown') 'Do not trust the value name on its own'
  $command=@{exists=$true;kind='String';value=$launches[$id]}
  Write-Registry $startupPath $target.name $command
  foreach($original in @($absent,@{exists=$true;kind='Binary';value=[byte[]]@(2,0,0,0,0,0,0,0,0,0,0,0)})){
   Write-Registry $switchPath $target.name $original
   Assert ((Get-OptionalStartup $target) -eq 'enabled') ('Recognize exact startup command '+$id)
   $payload=@{profile='balanced';game='none';ids=@($id)}
   $previousState=$null;$entries=New-Object Collections.ArrayList
   Invoke-Expression $prepareRegistry.Extent.Text
   Assert ($entries.Count -eq 1) 'Capture one approval switch only'
   $state=New-ApplyState $null $payload $entries;Save-State $state
   Invoke-Expression $batch.Extent.Text
   Assert ($result.ok -and (Get-OptionalStartup $target) -eq 'disabled') 'Startup switch was not disabled'
   Assert (Same-Registry (Get-Registry $startupPath $target.name) $command) 'Startup command was modified'
   Assert (Restore-State (Read-State)) 'Restore approval switch'
   Assert (Same-Registry (Get-Registry $switchPath $target.name) $original) 'Restore exact original approval'
  }
  Write-Registry $switchPath $target.name @{exists=$true;kind='Binary';value=[byte[]]@(3,0,0,0,1,2,3,4,5,6,7,8)}
  Assert ((Get-OptionalStartup $target) -eq 'disabled') 'Respect existing disabled timestamp'
  Write-Registry $switchPath $target.name @{exists=$true;kind='Binary';value=[byte[]]@(6,0,0,0)}
  Assert ((Get-OptionalStartup $target) -eq 'unknown') 'Protect unknown approval values'
 }
 $script:values=@{}
 $id='widgets';$specs=$registry[$id]
 foreach($build in @(19045,26100)){
   $entries=New-Object Collections.ArrayList
   Invoke-Expression $prepareRegistry.Extent.Text
   Assert ($entries.Count -eq 1) 'First-run widget target must work on an empty registry'
   Assert ($entries[0].name -eq $(if($build -eq 19045){'ShellFeedsTaskbarViewMode'}else{'AllowNewsAndInterests'})) 'Version-specific widget policy'
 }
 Write-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" 'ShowCopilotButton' @{exists=$true;kind='DWord';value=1}
 Assert ((Test-LegacyCopilot 19045) -and (Test-LegacyCopilot 22631) -and !(Test-LegacyCopilot 22000) -and !(Test-LegacyCopilot 26100)) 'Only compatible shell versions get legacy Copilot settings'
 Write-Output 'PASS: four startup switches, exact restoration, old and new Windows shell targets'
 Write-Output 'PASS: production rollback logic: absent values, interrupted apply, conflict protection, retry journal, tamper rejection, delayed services, power restore, automatic batch rollback, autorun type, owned scheme lifecycle/failure, per-game flag preservation, optional privacy/Explorer build gating and exact rollback, applied profile audits and game verification'
} finally {Close-TweakProgress;Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue}
