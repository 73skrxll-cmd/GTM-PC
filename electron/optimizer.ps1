param(
  [ValidateSet('apply','restore','inspect','restore-tweak','checkpoint','provisioned')][string]$Mode,
  [string]$PayloadBase64,
  [string]$ResultPath
)
$ErrorActionPreference='Stop'
# An elevated process or a direct caller may also inherit PowerShell 7's environment.
# Restrict module loading to the native Windows PowerShell paths before importing anything.
$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')+[IO.Path]::PathSeparator+[IO.Path]::Combine($env:ProgramFiles,'WindowsPowerShell','Modules')
[Environment]::SetEnvironmentVariable('PSModuleAnalysisCachePath',$null,'Process')
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$payload=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
$sid=[string]$payload.sid
if($sid -notmatch '^S-1-(?:5-21|12-1)-\d+-\d+-\d+-\d+$') { throw 'Invalid user SID' }
$root=Join-Path $env:ProgramData 'LAGOPHONE'
$statePath=Join-Path $root $(if($payload.scope -eq 'game'){'game-optimization-state.json'}elseif($payload.scope -eq 'power'){'power-optimization-state.json'}else{'optimization-state.json'})
$script:report=New-Object System.Collections.ArrayList
$script:progressWriter=$null
# Open only a fresh sidecar next to the trusted result path. No new path or
# command is accepted from the UI. A missing reader must never break rollback.
function Close-TweakProgress {
  if($script:progressWriter){
    try{$script:progressWriter.Dispose()}catch{}
    $script:progressWriter=$null
  }
}
function Open-TweakProgress {
  if(!$ResultPath -or $Mode -ne 'apply' -or $payload.scope){return}
  try{
    $script:progressWriter=[IO.File]::Open($ResultPath+'.progress',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  }catch{$script:progressWriter=$null}
}
function Report-TweakProgress($phase,$stepId,$completed,$total){
  if(!$script:progressWriter){return}
  try{
    $record=[Text.Encoding]::ASCII.GetBytes("$phase|$stepId|$completed|$total`n")
    $script:progressWriter.Write($record,0,$record.Length)
    $script:progressWriter.Flush()
  }catch{Close-TweakProgress}
}
function Load-RegistryCatalog($file) {
  $data=Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  $map=@{}
  foreach($property in $data.PSObject.Properties){$map[$property.Name]=@($property.Value)}
  return $map
}
$registry=if($payload.scope -in @('power','game')){@{}}else{Load-RegistryCatalog (Join-Path $PSScriptRoot 'registry-specs.json')}
$services=@{spooler='Spooler';bluetooth='bthserv';fax='Fax';search='WSearch';maps='MapsBroker';media='WMPNetworkSvc';'remote-registry'='RemoteRegistry';sysmain='SysMain'}
$plans=@{balanced='381b4222-f694-41f0-9685-ff5bb260df2e';high='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';ultimate='e9a42b02-d5df-448d-aa00-03f14749eb61'}
$managedPlan='b9e86298-7324-4f93-9066-faf25aa1c0a3'
$adaptivePlan='1d8dd762-b401-4812-97d3-1884236debc2'
function Resolve-RegistryPath($spec) {
  if($spec.hive -eq 'machine'){return "Registry::HKEY_LOCAL_MACHINE\$($spec.path)"}
  return "Registry::HKEY_USERS\$sid\$($spec.path)"
}
function Invoke-PowerCfg {
  param([Parameter(ValueFromRemainingArguments=$true)][string[]]$PowerArguments)
  if(@($PowerArguments | Where-Object {$_ -match '["\\\r\n]'}).Count){throw 'Invalid power command argument'}
  $info=[Diagnostics.ProcessStartInfo]::new()
  $info.FileName=Join-Path ([Environment]::SystemDirectory) 'powercfg.exe'
  $info.Arguments=($PowerArguments | ForEach-Object {'"'+$_+'"'}) -join ' '
  $info.UseShellExecute=$false;$info.CreateNoWindow=$true
  $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
  $process=[Diagnostics.Process]::new();$process.StartInfo=$info
  try{
    [void]$process.Start()
    $output=$process.StandardOutput.ReadToEndAsync();$errors=$process.StandardError.ReadToEndAsync()
    if(!$process.WaitForExit(15000)){
      try{$process.Kill();[void]$process.WaitForExit(1000)}catch{}
      throw 'Windows не ответила на команду питания за 15 секунд. Операция остановлена; проверьте результат.'
    }
    $global:LASTEXITCODE=$process.ExitCode
    $text=$output.GetAwaiter().GetResult();[void]$errors.GetAwaiter().GetResult()
    return $text
  }finally{$process.Dispose()}
}
function Power-Exists($guid) {
  $list=(Invoke-PowerCfg /list) -join ''
  if($LASTEXITCODE -ne 0){throw 'Cannot enumerate power plans'}
  return ($list -match [regex]::Escape($guid))
}
function Protect-StateFile($file) {
  $security=[Security.AccessControl.FileSecurity]::new()
  $security.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
  $security.SetAccessRuleProtection($true,$false)
  foreach($principal in @('S-1-5-18','S-1-5-32-544','S-1-5-32-545')){
    $rights=if($principal -eq 'S-1-5-32-545'){'Read'}else{'FullControl'}
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($principal),$rights,'Allow'))
  }
  Set-Acl -LiteralPath $file -AclObject $security
}
function Note($id,$status,$message) { [void]$script:report.Add(@{id=$id;status=$status;message=$message}) }
function Get-Registry($path,$name) {
  $key=Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
  if($key -and $key.GetValueNames() -contains $name) { return @{exists=$true;value=$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames);kind=[string]$key.GetValueKind($name)} }
  return @{exists=$false;value=$null;kind='DWord'}
}
function Equal-Value($a,$b) { return (($a | ConvertTo-Json -Compress -Depth 8) -ceq ($b | ConvertTo-Json -Compress -Depth 8)) }
function Same-Registry($a,$b) { return ($a.exists -eq $b.exists -and (!$a.exists -or ($a.kind -eq $b.kind -and (Equal-Value $a.value $b.value)))) }
# StartupApproved is a switch, not a command. Keep the original Run value
# untouched and refuse unknown formats, commands and policy-managed states.
function Get-OptionalStartup($spec) {
  $run=Get-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Run" $spec.name
  if(!$run.exists -or $run.kind -notin @('String','ExpandString')){return 'missing'}
  $text=([string]$run.value).Trim()
  $target=[regex]::Escape([string]$spec.autorun)
  $argsPattern=[regex]::Escape([string]$spec.arguments)
  if($spec.name -eq 'Discord'){$argsPattern='--processStart\s+(?:"Discord\.exe"|Discord\.exe)(?:\s+--process-start-args\s+"?--start-minimized"?)?'}
  $pattern='^(?:"[a-z]:\\[^"\r\n]*\\'+$target+'"|[a-z]:\\[^"\s]*\\'+$target+')\s+'+$argsPattern+'$'
  if($text -notmatch $pattern){return 'unknown'}
  $flag=Get-Registry (Resolve-RegistryPath $spec) $spec.name
  if(!$flag.exists){return 'enabled'}
  if($flag.kind -ne 'Binary' -or $flag.value.Length -ne 12){return 'unknown'}
  $status=[BitConverter]::ToInt32([byte[]]$flag.value,0)
  if($status -eq 3){return 'disabled'}
  if($status -eq 2){return 'enabled'}
  return 'unknown'
}
function Test-LegacyCopilot($build){
  if($build -ne 19045 -and ($build -lt 22621 -or $build -ge 26100)){return $false}
  $base="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows"
  $eligible=Get-Registry "$base\Shell\Copilot\BingChat" 'IsUserEligible'
  $button=Get-Registry "$base\CurrentVersion\Explorer\Advanced" 'ShowCopilotButton'
  return (($eligible.exists -and $eligible.value -eq 1) -or ($button.exists -and $button.value -eq 1))
}
function Write-Registry($path,$name,$value) {
  if($value.exists) {
    if(!(Test-Path -LiteralPath $path)){ New-Item -Path $path -Force | Out-Null }
    $data=$value.value
    if($value.kind -eq 'Binary'){$data=[byte[]]$data}
    New-ItemProperty -LiteralPath $path -Name $name -Value $data -PropertyType $value.kind -Force | Out-Null
  } else { Remove-ItemProperty -LiteralPath $path -Name $name -ErrorAction SilentlyContinue }
}
function Active-Plan {
  $text=Invoke-PowerCfg /getactivescheme
  if($LASTEXITCODE -ne 0){throw 'Cannot read active power plan'}
  $match=[regex]::Match(($text -join ''),'[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
  if(!$match.Success){throw 'Cannot parse active power plan'}
  return $match.Value.ToLowerInvariant()
}
function Service-State($name) {
  $service=Get-Service -Name $name -ErrorAction SilentlyContinue
  if(!$service){return $null}
  $path="Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\$name"
  return @{start=[int](Get-ItemPropertyValue -LiteralPath $path -Name Start);running=($service.Status -eq 'Running');delayed=(Get-Registry $path 'DelayedAutoStart')}
}
function Get-GameProcesses($gamePath) {
  $result=@()
  foreach($process in [Diagnostics.Process]::GetProcessesByName([IO.Path]::GetFileNameWithoutExtension($gamePath))){
    try{if($process.MainModule.FileName -ieq $gamePath){$result+=@{processId=$process.Id;started=$process.StartTime.ToUniversalTime().Ticks.ToString();gamePath=$gamePath;priority=[string]$process.PriorityClass}}}catch{$result+=@{processId=$process.Id;started=$null;gamePath=$gamePath;priority='Unknown'};Note 'game-priority' 'skipped' 'Не удалось проверить запущенный процесс игры. Сохранённое правило будет проверено при следующем запуске.'}
    finally{$process.Dispose()}
  }
  return $result
}
function Get-GameProcessState($processId,$started,$gamePath) {
  $matching=@(Get-GameProcesses $gamePath | Where-Object {$_.processId -eq $processId})
  if(@($matching | Where-Object {$_.priority -eq 'Unknown'}).Count){throw 'Cannot verify the game process identity or priority'}
  return @($matching | Where-Object {$_.started -eq $started}) | Select-Object -First 1
}
function Set-GamePriority($processId,$started,$gamePath,$priority) {
  $before=Get-GameProcessState $processId $started $gamePath
  if(!$before){return $false}
  $process=[Diagnostics.Process]::GetProcessById([int]$processId)
  try{
    if($process.StartTime.ToUniversalTime().Ticks.ToString() -ne $started -or $process.MainModule.FileName -ine $gamePath){throw 'Game process identity changed'}
    $process.PriorityClass=[Enum]::Parse([Diagnostics.ProcessPriorityClass],$priority)
    $process.Refresh()
    if([string]$process.PriorityClass -ne $priority){throw 'Game priority verification failed'}
    return $true
  }finally{$process.Dispose()}
}
function Save-State($state) {
  $temp=Join-Path $root ([guid]::NewGuid().ToString()+'.tmp')
  [IO.File]::WriteAllText($temp,($state | ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
  Protect-StateFile $temp
  if(Test-Path -LiteralPath $statePath){ [IO.File]::Replace($temp,$statePath,[NullString]::Value) } else { [IO.File]::Move($temp,$statePath) }
  Protect-StateFile $statePath
}
function Test-GamePath($location,$gameId) {
  if(!$location -or ![IO.Path]::IsPathRooted([string]$location) -or [IO.Path]::GetExtension([string]$location) -ine '.exe'){return $false}
  $name=[IO.Path]::GetFileName([string]$location)
  if($name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0){return $false}
  # The file was explicitly chosen by the user. Preset filenames are suggestions, not restrictions.
  return $true
}
function Read-State($file=$statePath) {
  if(!(Test-Path -LiteralPath $file)){return $null}
  $state=Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  if($state.schema -ne 1 -or $state.sid -ne $sid){throw 'Backup belongs to another user or has an unsupported format'}
  if($payload.scope -eq 'power' -and @($state.entries | Where-Object {$_.kind -ne 'power'}).Count){throw 'Power backup contains unrelated settings'}
  if($payload.scope -eq 'game' -and @($state.entries | Where-Object {$_.kind -notin @('registry','process') -or $_.id -notin @('game-gpu','game-fullscreen','game-priority')}).Count){throw 'Game backup contains unrelated settings'}
  foreach($entry in @($state.entries)){
    if($entry.kind -eq 'registry'){
      $valid=$false
      if($registry.ContainsKey([string]$entry.id)){
        foreach($spec in $registry[[string]$entry.id]){
          if($entry.path -eq (Resolve-RegistryPath $spec) -and $entry.name -eq $spec.name){$valid=$true}
        }
      } elseif($entry.id -eq 'game-priority'){
        $exe=[IO.Path]::GetFileName([string]$entry.gamePath)
        $valid=((Test-GamePath $entry.gamePath $entry.game) -and $entry.name -eq 'CpuPriorityClass' -and $entry.path -eq ('Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\'+$exe+'\PerfOptions'))
      } elseif($entry.id -in @('game-gpu','game-fullscreen')){
        $expected=if($entry.id -eq 'game-gpu'){"Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences"}else{"Registry::HKEY_USERS\$sid\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers"}
        $valid=($entry.path -eq $expected -and [IO.Path]::IsPathRooted($entry.name) -and [IO.Path]::GetExtension($entry.name) -eq '.exe')
      }
      if(!$valid -or $entry.before.kind -notin @('DWord','String','ExpandString','QWord','MultiString','Binary')){throw 'Invalid registry backup entry'}
    } elseif($entry.kind -eq 'process'){
      if($entry.id -ne 'game-priority' -or [int]$entry.processId -le 0 -or !$entry.started -or !(Test-GamePath $entry.gamePath $entry.game) -or $entry.before -notin @('Normal','BelowNormal','AboveNormal','Idle') -or $entry.after -ne 'High'){throw 'Invalid process backup entry'}
    } elseif($entry.kind -eq 'service'){
      if(!$services.ContainsKey([string]$entry.id) -or $services[[string]$entry.id] -ne $entry.name -or $entry.before.start -notin @(2,3,4)){throw 'Invalid service backup entry'}
    } elseif($entry.kind -eq 'power'){
      if($entry.id -ne 'power' -or $entry.before -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or ($entry.before -eq $entry.after -and !($entry.legacyName -and $entry.existing -and $entry.after -eq $managedPlan))){throw 'Invalid power backup entry'}
      $flags=@($entry.managed,$entry.reused,$entry.existing) | Where-Object {$_ -eq $true}
      if($entry.after -in @($managedPlan,$adaptivePlan)){
        if(@($flags).Count -ne 1 -or ($entry.after -eq $adaptivePlan -and ($payload.scope -ne 'power' -or $entry.existing))){throw 'Invalid owned power backup'}
        if($entry.reused -eq $true -and !(Owns-Plan $state $entry.after)){throw 'Missing original owned plan backup'}
      }elseif($entry.after -notin $plans.Values -or $flags){throw 'Invalid power backup target'}
    } else {throw 'Invalid backup kind'}
  }
  return $state
}
function Restore-Entry($entry) {
  if($entry.kind -eq 'registry') {
    $current=Get-Registry $entry.path $entry.name
    if(Same-Registry $current $entry.before){return}
    if(!(Same-Registry $current $entry.after)){throw 'Setting changed outside GTM PC; retained for manual review'}
    Write-Registry $entry.path $entry.name $entry.before
    if(!(Same-Registry (Get-Registry $entry.path $entry.name) $entry.before)){throw 'Registry restore verification failed'}
  } elseif($entry.kind -eq 'process') {
    $current=Get-GameProcessState $entry.processId $entry.started $entry.gamePath
    if(!$current -or $current.priority -eq $entry.before){return}
    if($current.priority -ne 'High'){throw 'Game priority changed outside GTM PC'}
    [void](Set-GamePriority $entry.processId $entry.started $entry.gamePath $entry.before)
  } elseif($entry.kind -eq 'service') {
    $current=Service-State $entry.name
    if(!$current){throw 'Service no longer exists'}
    # Allow retry after restoring the startup mode but failing to restart the service.
    if($current.start -ne 4 -and $current.start -ne $entry.before.start){throw 'Service startup changed outside GTM PC'}
    $startup=@{2='Automatic';3='Manual';4='Disabled'}[[int]$entry.before.start]
    if(!$startup){throw 'Unsupported original service startup mode'}
    Set-Service -Name $entry.name -StartupType $startup
    Write-Registry "Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\$($entry.name)" 'DelayedAutoStart' $entry.before.delayed
    $service=Get-Service -Name $entry.name
    if($entry.before.running -and $service.Status -ne 'Running'){Start-Service -Name $entry.name; (Get-Service $entry.name).WaitForStatus('Running',[TimeSpan]::FromSeconds(15))}
    if(!$entry.before.running -and $service.Status -ne 'Stopped'){Stop-Service -Name $entry.name; (Get-Service $entry.name).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(15))}
    $verified=Service-State $entry.name
    if($verified.start -ne $entry.before.start -or $verified.running -ne $entry.before.running -or !(Same-Registry $verified.delayed $entry.before.delayed)){throw 'Service restore verification failed'}
  } elseif($entry.kind -eq 'power') {
    $current=Active-Plan
    if($current -ne $entry.before){
      if($current -ne $entry.after){throw 'План изменён за пределами GTM PC. Верните последний выбранный в программе план и повторите восстановление.'}
      Invoke-PowerCfg /setactive $entry.before | Out-Null
      if($LASTEXITCODE -ne 0 -or (Active-Plan) -ne $entry.before){throw 'Power plan restore failed'}
    }
    if($entry.legacyName -and $entry.after -eq $managedPlan -and !(Legacy-Performance)){Rename-Performance $true}
    if($entry.managed -eq $true -and !$entry.creating -and $entry.after -in @($managedPlan,$adaptivePlan) -and (Power-Exists $entry.after)){
      Invoke-PowerCfg /delete $entry.after | Out-Null
      if($LASTEXITCODE -ne 0 -or (Power-Exists $entry.after)){throw 'Cannot remove the plan created by GTM PC'}
    }
  } else {throw 'Unknown backup entry'}
}
function Restore-State($state) {
  $remaining=New-Object System.Collections.ArrayList
  $items=@($state.entries)
  $blocked=@{}
  [array]::Reverse($items)
  foreach($entry in $items){
    $key=Entry-Key $entry
    if($blocked.ContainsKey($key)){[void]$remaining.Add($entry);continue}
    try {Restore-Entry $entry; Note $entry.id 'restored' 'Исходное значение восстановлено и проверено.'}
    catch {$blocked[$key]=$true;[void]$remaining.Add($entry); Note $entry.id 'error' $_.Exception.Message}
  }
  if($remaining.Count){$retry=@($remaining);[array]::Reverse($retry);$state.entries=$retry; if($state -is [Collections.IDictionary]){$state['phase']='recovery'}elseif($state.PSObject.Properties['phase']){$state.phase='recovery'}else{$state | Add-Member -NotePropertyName phase -NotePropertyValue 'recovery'}; Save-State $state; return $false}
  Remove-Item -LiteralPath $statePath -Force
  return $true
}
# The GPU key belongs to a full path. The Windows CPU priority rule belongs to
# the executable name and can be shared by two installs in different folders.
function Remove-GameProfile($state,$gameId,$gamePath) {
  $target=@($state.games | Where-Object {$_.id -eq $gameId -and $_.gamePath -eq $gamePath})
  if($target.Count -ne 1 -or !(Test-GamePath $gamePath $gameId)){throw 'Профиль изменился. Обновите библиотеку.'}
  if($state.phase -ne 'applied' -and !($state.phase -eq 'removing' -and $state.removingGame -eq $gameId)){
    throw 'Сначала завершите прерванную операцию в библиотеке.'
  }
  $others=@($state.games | Where-Object {$_.id -ne $gameId})
  $samePath=@($others | Where-Object {$_.gamePath -eq $gamePath})
  $sameName=@(Other-PriorityOwners $others $gameId $gamePath)
  $state.phase='removing'
  if($state -is [Collections.IDictionary]){$state['removingGame']=$gameId}
  else{$state | Add-Member -NotePropertyName removingGame -NotePropertyValue $gameId -Force}
  Save-State $state

  $items=@($state.entries)
  [array]::Reverse($items)
  $keep=New-Object Collections.ArrayList
  $failed=@{}
  $external=@{}
  foreach($entry in $items){
    $priorityKey=$entry.kind -eq 'registry' -and $entry.id -eq 'game-priority'
    $entryPath=if($entry.kind -eq 'registry' -and !$priorityKey){$entry.name}else{$entry.gamePath}
    $owner=$null
    if($entryPath -ne $gamePath){[void]$keep.Add($entry);continue}
    if($samePath.Count){$owner=$samePath[0]}
    elseif($priorityKey -and $sameName.Count){$owner=$sameName[0]}
    if($owner){
      $entry.game=$owner.id
      $entry.gamePath=$owner.gamePath
      [void]$keep.Add($entry)
      continue
    }
    $key=Entry-Key $entry
    if($failed.ContainsKey($key)){[void]$keep.Add($entry);continue}
    if($external.ContainsKey($key)){continue}
    try {
      # A user or graphics control panel may have edited the rule after GTM PC.
      # Leave that value untouched when the user explicitly forgets the game.
      if($entry.kind -eq 'registry'){
        $current=Get-Registry $entry.path $entry.name
        if(!(Same-Registry $current $entry.before) -and !(Same-Registry $current $entry.after)){
          $external[$key]=$true
          Note $entry.id 'skipped' 'Параметр изменён вручную. Текущее значение оставлено без изменений.'
          continue
        }
      } elseif($entry.kind -eq 'process'){
        $current=Get-GameProcessState $entry.processId $entry.started $entry.gamePath
        if($current -and $current.priority -notin @($entry.before,'High')){
          Note $entry.id 'skipped' 'Приоритет запущенной игры уже изменён. Текущее значение сохранено.'
          continue
        }
      }
      Restore-Entry $entry
      Note $entry.id 'restored' 'Исходная настройка игры восстановлена.'
    } catch {
      $failed[$key]=$true
      [void]$keep.Add($entry)
      Note $entry.id 'error' $_.Exception.Message
    }
  }
  $remaining=@($keep)
  [array]::Reverse($remaining)
  $state.entries=$remaining
  if($failed.Count){Save-State $state;return $false}
  $state.games=$others
  $state.phase='applied'
  if($state -is [Collections.IDictionary]){$state.Remove('removingGame')}
  else{$state.PSObject.Properties.Remove('removingGame')}
  if(!$others.Count -and !$remaining.Count){Remove-Item -LiteralPath $statePath -Force}
  else{Save-State $state}
  return $true
}
# CPU rules are shared by executable name. Older cards requested all settings.
function Other-PriorityOwners($games,$id,$location) {
  @($games | Where-Object {
    $_.id -ne $id -and [IO.Path]::GetFileName($_.gamePath) -eq [IO.Path]::GetFileName($location) -and
    ($null -eq $_.selected -or $_.selected -contains 'game-priority')
  })
}
function Is-Deselected($entry,$plan) {
  if($entry.id -in $plan.ids){return $false}
  $location=if($entry.kind -eq 'registry' -and $entry.id -ne 'game-priority'){$entry.name}else{$entry.gamePath}
  return $location -eq $plan.gamePath
}
# Persist each reverse change as part of the pending batch. An interrupted edit
# replays the inverse of only those changes, leaving other games and old backups intact.
function Prepare-GameEdit($previous,$plan,$entries) {
  if(!$previous){return}
  $owners=@(Other-PriorityOwners $previous.games $plan.game $plan.gamePath)
  $groups=@($previous.entries | Where-Object {Is-Deselected $_ $plan} | Group-Object -Property {Entry-Key $_})
  foreach($group in $groups){
    $first=$group.Group[0];$last=$group.Group[-1]
    if($first.kind -eq 'registry'){
      if($first.id -eq 'game-priority' -and $owners.Count){continue}
      $current=Get-Registry $last.path $last.name
      if(Same-Registry $current $first.before){continue}
      if(!(Same-Registry $current $last.after)){
        Note $first.id 'skipped' 'Параметр изменён вручную. Текущее значение сохранено.'
        continue
      }
      # If repair followed a manual change, return to that manual value.
      $original=$last.before
      for($i=$group.Count-2;$i -ge 0;$i--){
        if(!(Same-Registry $original $group.Group[$i].after)){break}
        $original=$group.Group[$i].before
      }
      [void]$entries.Add(@{id=$last.id;kind='registry';game=$plan.game;gamePath=$plan.gamePath;name=$last.name;path=$last.path;before=$current;after=$original;undoGame=$true})
    } elseif($first.kind -eq 'process'){
      $current=Get-GameProcessState $last.processId $last.started $last.gamePath
      if(!$current -or $current.priority -ne 'High'){continue}
      [void]$entries.Add(@{id='game-priority';kind='process';game=$plan.game;gamePath=$plan.gamePath;processId=$last.processId;started=$last.started;before=$last.before;after='High';undoGame=$true})
    }
  }
}
function Complete-GameEdit($state,$plan) {
  $owners=@(Other-PriorityOwners $state.games $plan.game $plan.gamePath)
  $kept=New-Object Collections.ArrayList
  foreach($entry in $state.entries){
    if($entry.undoGame){continue}
    if(Is-Deselected $entry $plan){
      if($entry.kind -ne 'registry' -or $entry.id -ne 'game-priority' -or !$owners.Count){continue}
      # Copy the row so failure of the final atomic save cannot corrupt the
      # previous state used by Undo-ApplyBatch.
      $entry=$entry | ConvertTo-Json -Depth 10 | ConvertFrom-Json
      $entry.game=$owners[0].id;$entry.gamePath=$owners[0].gamePath
    }
    [void]$kept.Add($entry)
  }
  $completed=$state.Clone()
  $completed.entries=@($kept)
  $completed.Remove('pendingGame')
  $completed.phase='applied'
  Save-State $completed
}
function Recover-GameBatch($state) {
  $first=[int]$state.pendingGame.entryCount
  $entries=@($state.entries)
  if($first -lt 0 -or $first -gt $entries.Count -or $state.phase -notin @('pending','recovery')){throw 'Invalid interrupted game batch'}
  $previous=$null
  if($state.pendingGame.existed){
    $previous=@{schema=1;sid=$sid;profile=$state.profile;phase='applied';created=$state.created;games=@($state.pendingGame.games);entries=@($entries | Select-Object -First $first)}
    if($state.ratingPlan){$previous.ratingPlan=$state.ratingPlan}
  }
  return (Undo-ApplyBatch @($entries | Select-Object -Skip $first) $previous $state)
}
function New-ApplyState($previous,$payload,$entries) {
  $oldEntries=@()
  if($previous){$oldEntries=@($previous.entries)}
  $profile=$payload.profile
  $levels=@{basic=0;balanced=1;deep=2}
  if($previous -and $levels[[string]$previous.profile] -gt $levels[[string]$profile]){$profile=$previous.profile}
  $state=@{schema=1;phase='pending';sid=$sid;profile=$profile;created=$(if($previous){$previous.created}else{[DateTime]::UtcNow.ToString('o')});entries=@($oldEntries)+@($entries)}
  $oldRating=if($previous){$previous.ratingPlan}else{$null}
  if($payload.ratingPlan -or $oldRating){
    $ids=@();if($oldRating){$ids+=@($oldRating.ids)};if($payload.ratingPlan){$ids+=@($payload.ratingPlan.ids)}
    $state.ratingPlan=@{basis='profiles-v2';ids=@($ids | Select-Object -Unique);gamePath=$(if($payload.ids -contains 'game-gpu'){$payload.gamePath}elseif($oldRating){$oldRating.gamePath}else{$null})}
  }
  if($payload.scope -eq 'game'){
    $state.pendingGame=@{entryCount=$oldEntries.Count;existed=[bool]$previous;games=@(if($previous){$previous.games})}
    $games=@();if($previous){$games=@($previous.games | Where-Object {$_.id -ne $payload.game})}
    $card=@{id=$payload.game;gamePath=$payload.gamePath}
    if($null -ne $payload.ids){$card.selected=@($payload.ids)}
    $state.games=@($games)+@($card)
  }
  return $state
}
function Undo-ApplyBatch($entries,$previous,$state) {
  # Keep the full crash-recovery journal until the new batch has been undone.
  $items=@($entries);[array]::Reverse($items);$ok=$true
  if($script:progressWriter){
    $rollbackCount=@($items.id | Select-Object -Unique).Count
    $rolledBack=0;$undoId=$null
  }
  foreach($entry in $items){
    if($script:progressWriter -and $entry.id -ne $undoId){
      $undoId=$entry.id
      Report-TweakProgress 'rolling-back' $undoId $rolledBack $rollbackCount
      $rolledBack++
    }
    try{
      if($entry.kind -eq 'process' -and $entry.undoGame){
        $proc=Get-GameProcessState $entry.processId $entry.started $entry.gamePath
        if($proc -and $proc.priority -ne 'High'){
          if($proc.priority -ne $entry.before){throw 'Приоритет уже изменён вручную.'}
          [void](Set-GamePriority $entry.processId $entry.started $entry.gamePath 'High')
        }
      }else{Restore-Entry $entry}
      Note $entry.id 'restored' 'Новое изменение отменено. Предыдущие настройки сохранены.'
    }
    catch{$ok=$false;Note $entry.id 'error' $_.Exception.Message}
  }
  if($ok){if($previous){Save-State $previous}else{Remove-Item -LiteralPath $statePath -Force}}
  else{$state.phase='recovery';Save-State $state}
  return $ok
}
function Entry-Key($entry){if($entry.kind -eq 'process'){return 'process|'+$entry.processId+'|'+$entry.started};return ([string]$entry.kind+'|'+[string]$entry.path+'|'+[string]$entry.name).ToLowerInvariant()}
function Registry-Compatible($id,$build) {
  return @($registry[$id] | Where-Object {(!$_.minBuild -or $build -ge $_.minBuild) -and (!$_.maxBuild -or $build -le $_.maxBuild)}).Count -gt 0
}
function Optimization-Audit($build) {
  $rows=@()
  foreach($id in @($registry.Keys | Where-Object {$registry[$_][0].audit} | Sort-Object)){
    $supported=@();$enabled=$true
    foreach($spec in $registry[$id]){
      if(($spec.minBuild -and $build -lt $spec.minBuild) -or ($spec.maxBuild -and $build -gt $spec.maxBuild)){continue}
      $actual=Get-Registry (Resolve-RegistryPath $spec) $spec.name
      if($spec.requireExisting -and !$actual.exists){continue}
      $supported+=,$spec
      $expected=@{exists=(!$spec.afterAbsent);value=$spec.value;kind=$spec.kind}
      $matchesTarget=Same-Registry $actual $expected
      if($id -eq 'game-mode' -and !$actual.exists){$matchesTarget=$true}
      if(!$matchesTarget){$enabled=$false}
    }
    $available=$supported.Count -gt 0
    $rows+=@{id=$id;available=$available;enabled=$(if($available){[bool]$enabled}else{$null});reason=$(if(!$available){'Не поддерживается этой сборкой Windows.'}else{$null})}
  }
  return @{basis='baseline-v1';checks=@($rows);checkedAt=[DateTime]::UtcNow.ToString('o')}
}
# Re-read the applied plan, including unchanged targets omitted from the rollback entries.
# Personal features protected by the user's answers are absent from this plan.
function Profile-Audit($build,$state,$gameState=$null) {
  if(!$state -or $state.phase -ne 'applied' -or !$state.ratingPlan -or $state.ratingPlan.basis -ne 'profiles-v2'){return $null}
  $rows=@()
  foreach($id in @($state.ratingPlan.ids)){
    if($registry.ContainsKey($id)){
      $tier=$registry[$id][0].tier
      if($tier -notin @(1,2)){continue}
      $supported=@($registry[$id] | Where-Object {(!$_.minBuild -or $build -ge $_.minBuild) -and (!$_.maxBuild -or $build -le $_.maxBuild)})
      $enabled=$true;$available=$supported.Count -gt 0
      foreach($spec in $supported){
        $actual=Get-Registry (Resolve-RegistryPath $spec) $spec.name
        if($spec.requireExisting -and !$actual.exists){$available=$false;continue}
        if(!(Same-Registry $actual @{exists=(!$spec.afterAbsent);value=$spec.value;kind=$spec.kind})){$enabled=$false}
      }
    } elseif($services.ContainsKey($id)) {
      $tier=if($id -in @('search','maps','media','remote-registry','sysmain')){2}else{1}
      $service=Service-State $services[$id];$available=$null -ne $service
      $enabled=$available -and $service.start -eq 4 -and !$service.running
    } else {continue}
    $rows+=@{id=$id;tier=$tier;available=[bool]$available;enabled=$(if($available){[bool]$enabled}else{$null})}
  }
  # An actual EXE and verified GPU preference are required; selecting a game name earns nothing.
  $game=$state.ratingPlan.gamePath
  if($gameState -and $gameState.phase -eq 'applied' -and @($gameState.games).Count){$game=@($gameState.games)[-1].gamePath}
  if($game){
    $value=Get-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences" $game
    $enabled=($build -ge 17134) -and (Test-Path -LiteralPath $game -PathType Leaf) -and $value.exists -and $value.kind -eq 'String' -and [string]$value.value -match '(^|;)GpuPreference=2(;|$)'
    if($gameState -and $gameState.phase -eq 'applied'){
      $priority=Get-Registry ('Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\'+[IO.Path]::GetFileName($game)+'\PerfOptions') 'CpuPriorityClass'
      if(!$priority.exists -or $priority.kind -ne 'DWord' -or $priority.value -ne 3){$enabled=$false}
      foreach($process in @(Get-GameProcesses $game)){if($process.priority -notin @('High','RealTime')){$enabled=$false}}
    }
    $rows+=@{id='game-gpu';tier=3;available=$true;enabled=[bool]$enabled}
  }
  return @{basis='profiles-v2';profile=$state.profile;expectedIds=@($rows | ForEach-Object {$_.id});checks=@($rows)}
}
function Game-Inspect {
  $state=Read-State
  $build=[int](Get-ItemPropertyValue -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber)
  $targets=@()
  if($state){foreach($game in @($state.games)){
    $gpu=Get-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences" $game.gamePath
    $priority=Get-Registry ('Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\'+[IO.Path]::GetFileName($game.gamePath)+'\PerfOptions') 'CpuPriorityClass'
    $enabled=$priority.exists -and $priority.kind -eq 'DWord' -and $priority.value -eq 3
    foreach($process in @(Get-GameProcesses $game.gamePath)){if($process.priority -notin @('High','RealTime')){$enabled=$false}}
    $targets+=@{id='game-gpu';gamePath=$game.gamePath;enabled=[bool]($gpu.exists -and $gpu.kind -eq 'String' -and [string]$gpu.value -match '(^|;)GpuPreference=2(;|$)')}
    $targets+=@{id='game-priority';gamePath=$game.gamePath;enabled=[bool]$enabled}
    if($build -ge 15063){
      $layer=Get-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" $game.gamePath
      $disabled=$layer.exists -and $layer.kind -in @('String','ExpandString') -and [string]$layer.value -match '(?i)(^|\s)DISABLEDXMAXIMIZEDWINDOWEDMODE(\s|$)'
      $targets+=@{id='game-fullscreen';gamePath=$game.gamePath;enabled=[bool]$disabled}
    }
  }}
  return @{ok=$true;active=($null -ne $state);needsRecovery=($state -and $state.phase -ne 'applied');remaining=$(if($state){@($state.entries).Count}else{0});checks=@();appliedTargets=@($targets);savedGames=@(if($state){$state.games});removingGame=$state.removingGame;pendingGame=[bool]$state.pendingGame;windows=@{version=$(if($build -ge 22000){'11'}else{'10'});build=$build}}
}
function Owns-Plan($state,$guid) {
  return ($state -and @($state.entries | Where-Object {$_.kind -eq 'power' -and $_.managed -eq $true -and !$_.creating -and $_.after -eq $guid}).Count -gt 0)
}
function Legacy-Performance {
  $list=(Invoke-PowerCfg /list) -join "`n"
  if($LASTEXITCODE -ne 0){throw 'Не удалось прочитать список схем питания.'}
  return $list -match ('(?im)'+[regex]::Escape($managedPlan)+'\s+\(LAGOPHONE Performance\)\s*\*?\s*$')
}
function Rename-Performance([bool]$legacy){
  $title=if($legacy){'LAGOPHONE Performance'}else{'GTM PC Performance'}
  Invoke-PowerCfg /changename $managedPlan $title | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Не удалось изменить имя плана Performance.'}
}
# The user can change schemes in Control Panel between two GTM operations.
# A confirmed full restore goes directly to the first baseline. Never replay
# stale intermediate plans or delete schemes that were only selected.
function Restore-PowerHistory($state,$expected){
  if(!$state.entries.Count -or !$expected -or (Active-Plan) -ne $expected){throw 'План изменился. Обновите список и подтвердите восстановление ещё раз.'}
  $first=$state.entries[0].before
  if(!(Power-Exists $first)){throw 'Исходный план удалён из Windows. Остальные схемы сохранены.'}
  if($first -ne $expected){
    Invoke-PowerCfg /setactive $first | Out-Null
    if($LASTEXITCODE -ne 0 -or (Active-Plan) -ne $first){throw 'Windows не подтвердила возврат исходной схемы.'}
  }
  foreach($guid in @($managedPlan,$adaptivePlan)){
    if($guid -eq $first -or !(Owns-Plan $state $guid) -or !(Power-Exists $guid)){continue}
    if((Active-Plan) -ne $first){throw 'Активная схема изменилась во время восстановления.'}
    Invoke-PowerCfg /delete $guid | Out-Null
    if($LASTEXITCODE -ne 0 -or (Power-Exists $guid)){throw 'Не удалось удалить созданную GTM PC копию. Повторите восстановление.'}
  }
  if(@($state.entries|Where-Object {$_.legacyName -and $_.after -eq $managedPlan}).Count -and (Power-Exists $managedPlan)){
    $list=(Invoke-PowerCfg /list) -join "`n"
    if($list -match ('(?im)'+[regex]::Escape($managedPlan)+'\s+\(GTM PC Performance\)\s*\*?\s*$')){Rename-Performance $true}
  }
  if((Active-Plan) -ne $first){throw 'Windows выбрала другую схему питания.'}
  Remove-Item -LiteralPath $statePath -Force
  Note 'power' 'restored' 'Исходный план восстановлен и проверен.'
  return $true
}
function New-PowerEntry($payload,$previousState) {
  $id=[string]$payload.power
  $before=Active-Plan
  if($payload.scope -eq 'power'){
    if($payload.expectedPower -and $payload.expectedPower -ne $before){throw 'План изменился во время подтверждения. Выберите его ещё раз.'}
    if(!$payload.expectedPower -and $previousState -and $before -ne $previousState.entries[-1].after){throw 'Подтвердите текущую схему питания Windows.'}
  }
  if($id -in @('lagophone','adaptive')){
    if($id -eq 'adaptive' -and $payload.scope -ne 'power'){throw 'Invalid adaptive plan scope'}
    $target=if($id -eq 'adaptive'){$adaptivePlan}else{$managedPlan}
    $owned=Owns-Plan $previousState $target
    if(Power-Exists $target){
      if($id -eq 'adaptive' -and !$owned){throw 'Этот идентификатор плана занят. Существующий план не изменён.'}
      if($payload.scope -eq 'power' -and $id -eq 'lagophone' -and $payload.renameLegacy -and (Legacy-Performance)){
        return @{id='power';kind='power';before=$before;after=$target;existing=$true;legacyName=$true}
      }
      if($before -ne $target){
        if($owned){return @{id='power';kind='power';before=$before;after=$target;reused=$true}}
        # The older Performance scheme can also be owned by the system journal.
        if($payload.scope -eq 'power'){return @{id='power';kind='power';before=$before;after=$target;existing=$true}}
      }
      Note 'power' 'skipped' 'План GTM PC уже активен или существует. Изменений нет.'
      return
    }
    if($owned){throw 'Сохранённый план удалён за пределами GTM PC. Сначала верните исходный план.'}
    # A failed /duplicatescheme must never cause us to delete a foreign scheme.
    return @{id='power';kind='power';before=$before;after=$target;managed=$true;creating=$true}
  }
  if(!$plans.ContainsKey($id)){throw 'Invalid power plan'}
  $target=$plans[$id]
  if(!(Power-Exists $target)){throw 'Выбранный план недоступен на этом ПК.'}
  if($before -eq $target){Note 'power' 'skipped' 'Этот план уже активен.';return}
  return @{id='power';kind='power';before=$before;after=$target}
}
function Power-Inspect {
  $state=Read-State
  $build=[int](Get-ItemPropertyValue -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber)
  $active=Active-Plan
  $list=(Invoke-PowerCfg /list) -join ''
  if($LASTEXITCODE -ne 0){throw 'Cannot enumerate power plans'}
  $available=@{}
  foreach($id in $plans.Keys){$available[$id]=[bool]($list -match [regex]::Escape($plans[$id]))}
  $available.lagophone=$true
  $legacy=($list -match ([regex]::Escape($managedPlan)+'\s+\(LAGOPHONE Performance\)'))
  $available.adaptive=($list -notmatch [regex]::Escape($adaptivePlan) -or (Owns-Plan $state $adaptivePlan))
  return @{ok=$true;active=($null -ne $state);needsRecovery=($state -and $state.phase -ne 'applied');remaining=$(if($state){@($state.entries).Count}else{0});checks=@();power=$active;legacyPerformance=$legacy;plans=$available;windows=@{version=$(if($build -ge 22000){'11'}else{'10'});build=$build}}
}
# The renderer receives only a summary of allowlisted journal entries. Never
# expose saved command lines, personal paths or binary registry values.
function Format-TweakValue($kind,$value) {
  if($kind -eq 'service'){
    if(!$value){return 'Служба недоступна'}
    $start=@{2='Автоматически';3='Вручную';4='Отключена'}[[int]$value.start]
    if(!$start){$start='Неизвестный тип запуска'}
    if($value.start -eq 2 -and $value.delayed.value -eq 1){$start+=' с задержкой'}
    return $start+$(if($value.running){' · работает'}else{' · остановлена'})
  }
  if(!$value.exists){return 'Не задано'}
  if($value.kind -in @('DWord','QWord')){return [string]$value.value}
  if($value.kind -eq 'String' -and [string]$value.value -match '^[0-9 .,+-]{1,48}$'){return [string]$value.value}
  if($value.kind -in @('String','ExpandString')){
    if(!$value.value){return 'Пустая строка'}
    return 'Строка · знаков '+([string]$value.value).Length
  }
  return 'Данные · '+$value.kind
}
function Same-ServiceValue($a,$b){
  return ($a -and $b -and $a.start -eq $b.start -and $a.running -eq $b.running -and (Same-Registry $a.delayed $b.delayed))
}
function Get-TweakRecords($state,$onlyId='') {
  if(!$state -or $state.phase -ne 'applied'){return}
  $keys=@{};$groups=@{}
  foreach($entry in @($state.entries)){
    $id=[string]$entry.id
    if(($entry.kind -ne 'registry' -or !$registry.ContainsKey($id)) -and ($entry.kind -ne 'service' -or !$services.ContainsKey($id))){continue}
    $key=Entry-Key $entry
    if(!$keys.ContainsKey($key)){$keys[$key]=@()}
    $keys[$key]+=$entry
    if(!$groups.ContainsKey($id)){$groups[$id]=@()}
    if($groups[$id] -notcontains $key){$groups[$id]+=$key}
  }
  foreach($id in $groups.Keys){
    if($onlyId -and $onlyId -ne $id){continue}
    $related=@();$items=@();$conflict=$false
    foreach($key in $groups[$id]){
      $chain=$keys[$key]
      $related+=@($chain | Where-Object {$_.id -ne $id} | ForEach-Object {$_.id})
      $entry=$chain[-1]
      $before=$chain[0].before
      $current=$null;$intact=$false;$original=$false
      try{
        if($entry.kind -eq 'registry'){
          $current=Get-Registry $entry.path $entry.name
          $original=Same-Registry $current $before
          $intact=Same-Registry $current $entry.after
          # Refuse to skip a manual change sandwiched between two writes.
          for($i=1;$i -lt $chain.Count;$i++){
            if(!(Same-Registry $chain[$i].before $chain[$i-1].after)){$intact=$false}
          }
        }else{
          $current=Service-State $entry.name
          $original=Same-ServiceValue $current $before
          $after=$entry.after
          if(!$after){$after=@{start=4;running=$false;delayed=$entry.before.delayed}}
          $intact=($chain.Count -eq 1 -and (Same-ServiceValue $current $after))
        }
      }catch{$intact=$false;$original=$false}
      $external=!$original -and !$intact
      if($external){$conflict=$true}
      $items+=@{name=$entry.name;before=(Format-TweakValue $entry.kind $before);current=$(if($current){Format-TweakValue $entry.kind $current}else{'Нет данных'});conflict=$external;original=[bool]$original}
    }
    # Bind the confirmation to this exact backup, independently of other tweaks.
    $selected=@($state.entries | Where-Object {$_.id -eq $id})
    $json=ConvertTo-Json -InputObject $selected -Depth 20 -Compress
    $sha=[Security.Cryptography.SHA256]::Create()
    try{$stamp=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($json))).Replace('-','')}
    finally{$sha.Dispose()}
    @{id=$id;items=@($items);related=@($related | Select-Object -Unique);conflict=$conflict;stamp=$stamp}
  }
}
function Restore-OneTweak($state,$id,$stamp) {
  if($payload.scope -or !$id -or $stamp -cnotmatch '^[0-9A-F]{64}$'){throw 'Не удалось проверить сохранённые значения.'}
  $record=Get-TweakRecords $state $id
  if(!$record -or $record.stamp -cne $stamp){throw 'Список изменений обновился. Проверьте твик ещё раз.'}
  if($record.related.Count){throw 'Этот параметр связан с другими твиками. Отдельный откат недоступен.'}
  if($record.conflict){throw 'Настройка изменилась вне GTM PC. Текущее значение сохранено.'}
  # Preserve the complete journal until every selected write is verified.
  # On a partial write or crash, already-restored values are safe no-ops.
  $selected=@($state.entries | Where-Object {$_.id -eq $id})
  [array]::Reverse($selected)
  $done=@{}
  foreach($entry in $selected){
    $key=Entry-Key $entry
    if($done.ContainsKey($key)){continue}
    $done[$key]=$true
    if($entry.kind -eq 'registry'){
      $first=@($selected | Where-Object {(Entry-Key $_) -eq $key})[-1]
      Restore-Entry @{kind='registry';path=$entry.path;name=$entry.name;before=$first.before;after=$entry.after}
    }else{
      $current=Service-State $entry.name
      if(Same-ServiceValue $current $entry.before){continue}
      $after=$entry.after
      if(!$after){$after=@{start=4;running=$false;delayed=$entry.before.delayed}}
      if(!(Same-ServiceValue $current $after)){throw 'Состояние службы изменилось. Проверьте твик ещё раз.'}
      Restore-Entry $entry
    }
  }
  $state.entries=@($state.entries | Where-Object {$_.id -ne $id})
  if($state.ratingPlan){$state.ratingPlan.ids=@($state.ratingPlan.ids | Where-Object {$_ -ne $id})}
  if($state.entries.Count){Save-State $state}else{Remove-Item -LiteralPath $statePath -Force}
  Note $id 'restored' 'Исходные значения восстановлены и проверены. Другие твики сохранены.'
  return @{ok=$true;restored=$true;report=@($script:report)}
}
function New-VerifiedCheckpoint($profile) {
  $names=@{basic='Базовый';balanced='Средний';deep='Глубокий';custom='Выбранные твики'}
  if(!$names.ContainsKey([string]$profile)){throw 'Выберите профиль или набор твиков.'}
  $ProgressPreference='SilentlyContinue'
  $label='GTM PC · '+$names[$profile]+' · '+(Get-Date -Format 'dd.MM.yyyy HH:mm:ss')+' · '+[guid]::NewGuid().ToString('N').Substring(0,6)
  try{$existing=@(Get-ComputerRestorePoint -ErrorAction Stop | ForEach-Object {$_.SequenceNumber})}
  catch{throw 'Не удалось прочитать точки восстановления. Проверьте доступность защиты системы в Windows.'}
  $warnings=@()
  try{
    Checkpoint-Computer -Description $label -RestorePointType MODIFY_SETTINGS -WarningAction SilentlyContinue -WarningVariable warnings -ErrorAction Stop | Out-Null
  }catch{
    if($_.Exception.Message -match 'disabled|отключен|отключён|0x80070422'){throw 'Защита системы отключена. Включите её для системного диска и повторите попытку.'}
    throw 'Windows не создала точку. Проверьте защиту системного диска и свободное место.'
  }
  for($i=0;$i -lt 5;$i++){
    if($i){Start-Sleep -Seconds 1}
    $created=@(Get-ComputerRestorePoint -ErrorAction Stop | Where-Object {$_.Description -ceq $label -and $null -ne $_.SequenceNumber -and $existing -notcontains $_.SequenceNumber})
    if($created.Count -eq 1){return @{ok=$true;checkpoint=$label;report=@()}}
    if($warnings.Count){break}
  }
  if($warnings.Count){throw 'Новая точка не появилась. Windows обычно разрешает одну точку в 24 часа. Проверьте время последней точки и защиту диска.'}
  throw 'Windows не подтвердила новую точку восстановления. Проверьте защиту системного диска.'
}
function Inspect {
  $build=[int](Get-CimInstance Win32_OperatingSystem).BuildNumber
  $availability=@{}
  foreach($id in $registry.Keys){
    $available=$false
    foreach($spec in $registry[$id]){
      if(($spec.minBuild -and $build -lt $spec.minBuild) -or ($spec.maxBuild -and $build -gt $spec.maxBuild)){continue}
      if($spec.requireExisting -and !(Get-Registry (Resolve-RegistryPath $spec) $spec.name).exists){continue}
      $available=$true
    }
    $target=$registry[$id][0]
    if($target.autorun){
      $startup=Get-OptionalStartup $target
      $availability[$id]=@{available=($available -and $startup -eq 'enabled');startup=$startup}
      continue
    }
    if($target.legacyCopilot){$available=$available -and (Test-LegacyCopilot $build)}
    $availability[$id]=@{available=$available;reason=$(if(!$available){'Не поддерживается сборкой Windows или нужная настройка отсутствует.'}else{$null})}
  }
  foreach($id in $services.Keys){
    $service=Get-Service -Name $services[$id] -ErrorAction SilentlyContinue
    $availability[$id]=@{available=($null -ne $service);reason=$(if(!$service){'Служба отсутствует на этом ПК.'}else{$null})}
  }
  $checks=@()
  foreach($id in @('game-mode','transparency')){
    $spec=$registry[$id][0]
    $value=Get-Registry "Registry::HKEY_USERS\$sid\$($spec.path)" $spec.name
    $checks+=@{id=$id;enabled=(($id -eq 'game-mode' -and !$value.exists) -or ($value.exists -and [string]$value.value -eq [string]$spec.value))}
  }
  # Read every compatible registry action, not only the two old summary checks.
  foreach($id in $registry.Keys){
    if($registry[$id][0].legacy){continue}
    if($registry[$id][0].autorun){
      $checks+=@{id=$id;enabled=($availability[$id].startup -eq 'disabled')}
      continue
    }
    $supported=@($registry[$id] | Where-Object {(!$_.minBuild -or $build -ge $_.minBuild) -and (!$_.maxBuild -or $build -le $_.maxBuild)})
    if(!$supported.Count){continue}
    $enabled=$true
    foreach($spec in $supported){
      $actualValue=Get-Registry (Resolve-RegistryPath $spec) $spec.name
      if($id -eq 'game-mode' -and !$actualValue.exists){continue}
      if(!(Same-Registry $actualValue @{exists=(!$spec.afterAbsent);value=$spec.value;kind=$spec.kind})){$enabled=$false}
    }
    $checks+=@{id=$id;enabled=[bool]$enabled}
  }
  foreach($id in $services.Keys){
    $service=Service-State $services[$id]
    $checks+=@{id=$id;enabled=[bool]($service -and $service.start -eq 4 -and !$service.running)}
  }
  $state=Read-State
  $appliedTargets=@()
  if($state){
    $latest=@{}
    foreach($entry in @($state.entries)){$latest[(Entry-Key $entry)]=$entry}
    foreach($entry in $latest.Values){
      $enabled=$false
      if($entry.kind -eq 'registry'){ $enabled=Same-Registry (Get-Registry $entry.path $entry.name) $entry.after }
      elseif($entry.kind -eq 'process'){ $process=Get-GameProcessState $entry.processId $entry.started $entry.gamePath;$enabled=(!$process -or $process.priority -eq 'High') }
      elseif($entry.kind -eq 'service'){ $service=Service-State $entry.name; $enabled=($service -and $service.start -eq 4 -and !$service.running) }
      elseif($entry.kind -eq 'power'){ $enabled=((Active-Plan) -eq $entry.after) }
      $checks+=@{id=$entry.id;enabled=[bool]$enabled}
      if($entry.id -in @('game-gpu','game-fullscreen','game-priority','power')){$appliedTargets+=@{id=$entry.id;gamePath=$(if($entry.gamePath){$entry.gamePath}else{$entry.name});power=$entry.after;enabled=[bool]$enabled}}
    }
  }
  if($payload.scope -eq 'game' -and $state){
    foreach($game in @($state.games)){
      $gpu=Get-Registry "Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences" $game.gamePath
      $gpuEnabled=$gpu.exists -and $gpu.kind -eq 'String' -and [string]$gpu.value -match '(^|;)GpuPreference=2(;|$)'
      $priority=Get-Registry ('Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\'+[IO.Path]::GetFileName($game.gamePath)+'\PerfOptions') 'CpuPriorityClass'
      $priorityEnabled=$priority.exists -and $priority.kind -eq 'DWord' -and $priority.value -eq 3
      foreach($process in @(Get-GameProcesses $game.gamePath)){if($process.priority -notin @('High','RealTime')){$priorityEnabled=$false}}
      $appliedTargets+=@{id='game-gpu';gamePath=$game.gamePath;enabled=[bool]$gpuEnabled}
      $appliedTargets+=@{id='game-priority';gamePath=$game.gamePath;enabled=[bool]$priorityEnabled}
    }
  }
  # Windows PowerShell 5.1 does not group hashtable keys as object properties.
  # Aggregate explicitly so IDs and false results survive on both PS 5.1 and 7.
  $byId=@{}
  foreach($check in $checks){
    $checkId=[string]$check.id
    if(!$byId.ContainsKey($checkId)){$byId[$checkId]=$true}
    if(!$check.enabled){$byId[$checkId]=$false}
  }
  $gameState=$null
  if($payload.scope -ne 'game'){try{$gameState=Read-State (Join-Path $root 'game-optimization-state.json')}catch{$gameState=$null}}
  $grouped=@(foreach($checkId in $byId.Keys){@{id=$checkId;enabled=[bool]$byId[$checkId]}})
  return @{ok=$true;windows=@{version=$(if($build -ge 22000){'11'}else{'10'});build=$build};tweakRecords=@(Get-TweakRecords $state);audit=(Optimization-Audit $build);profileAudit=(Profile-Audit $build $state $gameState);availability=$availability;needsRecovery=($state -and $state.phase -ne 'applied');checks=@($grouped);appliedTargets=@($appliedTargets);savedGames=@(if($state){$state.games});active=($null -ne $state);profile=$(if($state){$state.profile}else{$null});remaining=$(if($state){@($state.entries).Count}else{0});created=$(if($state){$state.created}else{$null});power=(Active-Plan)}
}
$mutex=$null;$locked=$false
try {
  if($Mode -eq 'provisioned'){ $result=@{ok=$true;report=@()} }
  elseif($Mode -eq 'inspect') { $result=if($payload.scope -eq 'power'){Power-Inspect}elseif($payload.scope -eq 'game'){Game-Inspect}else{Inspect} }
  else {
    Import-Module Microsoft.PowerShell.Security -ErrorAction Stop
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
    $principal=[Security.Principal.WindowsPrincipal]::new($identity)
    if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Administrator permission is required'}
    $mutex=[Threading.Mutex]::new($false,'Global\LAGOPHONE.Optimization')
    try{$locked=$mutex.WaitOne(0)}catch [Threading.AbandonedMutexException]{$locked=$true}
    if(!$locked){throw 'Another optimization is running'}
    if(!(Test-Path -LiteralPath $root)){New-Item -ItemType Directory -Path $root | Out-Null}
    if((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Backup directory must not be a reparse point'}
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    $acl.SetAccessRuleProtection($true,$false)
    foreach($principal in @('S-1-5-18','S-1-5-32-544','S-1-5-32-545')){
      $rights=if($principal -eq 'S-1-5-32-545'){'ReadAndExecute'}else{'FullControl'}
      $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($principal),$rights,'ContainerInherit,ObjectInherit','None','Allow')
      $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $root -AclObject $acl
    if($Mode -in @('restore-tweak','checkpoint')){
      $build=[int](Get-CimInstance Win32_OperatingSystem).BuildNumber
      $actual=if($build -ge 22000){'11'}else{'10'}
      if($payload.scope -or $build -lt 10240 -or $payload.version -ne $actual){throw 'Выберите установленную версию Windows.'}
      if($Mode -eq 'checkpoint'){$result=New-VerifiedCheckpoint $payload.profile}
      else{$result=Restore-OneTweak (Read-State) $payload.id $payload.stamp}
    } elseif($Mode -eq 'restore') {
      $state=Read-State
      if(!$state){throw 'No active backup to restore'}
      if($payload.scope -eq 'game' -and $payload.game){
        $ok=Remove-GameProfile $state $payload.game $payload.gamePath
      } elseif($payload.scope -eq 'game' -and $state.phase -eq 'removing'){
        throw 'Завершите удаление выбранной игры.'
      } elseif($payload.scope -eq 'game' -and $state.pendingGame){
        $ok=Recover-GameBatch $state
      } else {
        $ok=if($payload.scope -eq 'power'){Restore-PowerHistory $state $payload.expectedPower}else{Restore-State $state}
      }
      $result=@{ok=$ok;restored=$ok;report=@($script:report)}
      if(!$ok -and $payload.scope -eq 'game'){$result.error='Не все настройки удалось вернуть. Закройте игру и повторите восстановление.'}
    } else {
      $previousState=Read-State
      if($previousState -and $previousState.phase -ne 'applied'){throw 'Complete recovery before adding more settings'}
      if($previousState -and $payload.scope -eq 'game' -and @($previousState.games | Where-Object {
        ($_.id -eq $payload.game -and $_.gamePath -ne $payload.gamePath) -or ($_.id -ne $payload.game -and $_.gamePath -eq $payload.gamePath)
      }).Count){throw 'Библиотека изменилась. Обновите список игр.'}
      $build=if($payload.scope -in @('power','game')){[int](Get-ItemPropertyValue -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber)}else{[int](Get-CimInstance Win32_OperatingSystem).BuildNumber}
      $actual=if($build -ge 22000){'11'}else{'10'}
      if($actual -ne $payload.version){throw 'Selected Windows does not match this computer'}
      $allowed=@($registry.Keys | Where-Object {!$registry[$_][0].legacy -and (Registry-Compatible $_ $build)})+@($services.Keys)+@('power')
      if($build -ge 10240){$allowed+=,'game-priority'}
      if($build -ge 17134){$allowed+=,'game-gpu'}
      if($build -ge 15063){$allowed+=,'game-fullscreen'}
      if($payload.scope -eq 'game' -and (
        $null -eq $payload.ids -or !(Test-GamePath $payload.gamePath $payload.game) -or
        !(Test-Path -LiteralPath $payload.gamePath -PathType Leaf) -or [string]::IsNullOrWhiteSpace($payload.game)
      )){throw 'Файл игры недоступен.'}
      if((!$payload.ids.Count -and $payload.scope -ne 'game') -or @($payload.ids | Where-Object {$_ -notin $allowed}).Count -or @($payload.ids | Select-Object -Unique).Count -ne $payload.ids.Count){throw 'Invalid action list'}
      if($payload.scope -eq 'power' -and ($payload.ids.Count -ne 1 -or $payload.ids[0] -ne 'power')){throw 'Power optimization cannot change system tweaks'}
      if($payload.scope -eq 'game' -and @($payload.ids | Where-Object {$_ -notin @('game-gpu','game-fullscreen','game-priority')}).Count){throw 'Game optimization cannot change system tweaks or power'}
      Open-TweakProgress
      $prepared=0
      $entries=New-Object System.Collections.ArrayList
      foreach($id in $payload.ids){
        if($script:progressWriter){
          Report-TweakProgress 'preparing' $id $prepared $payload.ids.Count
          $prepared++
        }
        if($registry.ContainsKey($id) -or $id -in @('game-gpu','game-fullscreen','game-priority')){
          $specs=$registry[$id]
          if($id -eq 'game-priority'){
            $exe=[IO.Path]::GetFileName([string]$payload.gamePath)
            if(!$payload.gamePath -or !(Test-GamePath $payload.gamePath $payload.game) -or !(Test-Path -LiteralPath $payload.gamePath -PathType Leaf)){throw 'Unsupported game executable'}
            $specs=@(@{hive='machine';path=('SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\'+$exe+'\PerfOptions');name='CpuPriorityClass';value=3;kind='DWord';minBuild=10240;restart=$false})
            foreach($process in @(Get-GameProcesses $payload.gamePath)){
              if($process.priority -in @('High','RealTime')){Note $id 'skipped' 'Запущенная игра уже имеет высокий приоритет.';continue}
              if($process.priority -notin @('Normal','BelowNormal','AboveNormal','Idle')){Note $id 'skipped' 'Неизвестный приоритет процесса; не изменялся.';continue}
              [void]$entries.Add(@{id=$id;kind='process';game=$payload.game;processId=$process.processId;started=$process.started;gamePath=$payload.gamePath;before=$process.priority;after='High'})
            }
          }
          if($id -eq 'game-fullscreen'){
            if(!(Test-GamePath $payload.gamePath $payload.game) -or !(Test-Path -LiteralPath $payload.gamePath -PathType Leaf)){throw 'Game executable is unavailable'}
            $layerPath="Registry::HKEY_USERS\$sid\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers"
            $existing=Get-Registry $layerPath ([string]$payload.gamePath)
            if($existing.exists -and $existing.kind -notin @('String','ExpandString')){Note $id 'skipped' 'Неизвестный формат параметров совместимости игры.';continue}
            $value=[string]$existing.value
            if([string]::IsNullOrWhiteSpace($value)){$value='~ DISABLEDXMAXIMIZEDWINDOWEDMODE'}elseif($value -notmatch '(?i)(^|\s)DISABLEDXMAXIMIZEDWINDOWEDMODE(\s|$)'){$value=$value.TrimEnd()+' DISABLEDXMAXIMIZEDWINDOWEDMODE'}
            $kind=if($existing.exists){$existing.kind}else{'String'}
            $specs=@(@{path='Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers';name=[string]$payload.gamePath;value=$value;kind=$kind;minBuild=15063;restart=$true})
          }
          if($id -eq 'game-gpu'){
            if(!(Test-GamePath $payload.gamePath $payload.game) -or !(Test-Path -LiteralPath $payload.gamePath -PathType Leaf)){throw 'Game executable is unavailable'}
            $gpuPath="Registry::HKEY_USERS\$sid\Software\Microsoft\DirectX\UserGpuPreferences"
            $existing=Get-Registry $gpuPath ([string]$payload.gamePath)
            if($existing.exists -and $existing.kind -ne 'String'){Note $id 'skipped' 'Неизвестный формат графических настроек игры.';continue}
            $parts=@(([string]$existing.value -split ';') | Where-Object {$_ -and $_ -notmatch '^GpuPreference='})
            $value='GpuPreference=2;'
            if($parts.Count){$value+=($parts -join ';')+';'}
            $specs=@(@{path='Software\Microsoft\DirectX\UserGpuPreferences';name=[string]$payload.gamePath;value=$value;kind='String';minBuild=17134})
          }
          foreach($spec in $specs){
            $path=Resolve-RegistryPath $spec
            if(($spec.minBuild -and $build -lt $spec.minBuild) -or ($spec.maxBuild -and $build -gt $spec.maxBuild)){Note $id 'skipped' 'Настройка не поддерживается этой сборкой Windows.';continue}
            if($spec.autorun -and (Get-OptionalStartup $spec) -ne 'enabled'){Note $id 'skipped' 'Запись автозагрузки изменилась.';continue}
            if($spec.legacyCopilot -and !(Test-LegacyCopilot $build)){Note $id 'skipped' 'Встроенная панель Copilot не обнаружена.';continue}
            $before=Get-Registry $path $spec.name
            $after=@{exists=(!$spec.afterAbsent);value=$spec.value;kind=$spec.kind}
            if($spec.requireExisting -and !$before.exists){Note $id 'skipped' 'Настройка отсутствует на этом ПК; не создавалась принудительно.';continue}
            if(Same-Registry $before $after){Note $id 'skipped' 'Нужное значение уже установлено.';continue}
            [void]$entries.Add(@{id=$id;kind='registry';game=$payload.game;path=$path;name=$spec.name;before=$before;after=$after;gamePath=$(if($id -like 'game-*'){$payload.gamePath}else{$null});restart=[bool]$spec.restart})
          }
        } elseif($services.ContainsKey($id)) {
          $name=$services[$id];$service=Get-Service -Name $name -ErrorAction SilentlyContinue
          if(!$service){Note $id 'skipped' 'Служба отсутствует.';continue}
          if(@($service.DependentServices | Where-Object Status -ne 'Stopped').Count){Note $id 'skipped' 'Есть активные зависимые службы. Каскадное отключение запрещено.';continue}
          if($service.Status -eq 'Running' -and !$service.CanStop){Note $id 'skipped' 'Служба не принимает команду остановки.';continue}
          if($service.Status -notin @('Running','Stopped')){Note $id 'skipped' 'Служба меняет состояние или приостановлена.';continue}
          $before=Service-State $name
          if($before.start -notin @(2,3,4)){Note $id 'skipped' 'Системный тип запуска не изменяется.';continue}
          if($before.start -eq 4 -and !$before.running){Note $id 'skipped' 'Служба уже отключена.';continue}
          [void]$entries.Add(@{id=$id;kind='service';name=$name;before=$before})
        } elseif($id -eq 'power') {
          $transition=New-PowerEntry $payload $previousState
          if($transition){[void]$entries.Add($transition)}
        }
      }
      if($payload.scope -eq 'game'){Prepare-GameEdit $previousState $payload $entries}
      # Only the game library saves a new card when the requested settings
      # already match. An empty system or power change has nothing to restore.
      if(!$entries.Count -and $payload.scope -ne 'game'){
        Report-TweakProgress 'verifying' '' $payload.ids.Count $payload.ids.Count
        $result=@{ok=$true;report=@($script:report);noChanges=$true}
      }
      else {
        $state=New-ApplyState $previousState $payload $entries
        # Persist all original values before the first write. This journal also survives termination.
        Save-State $state
        try {
          # A single tweak can contain multiple writes. They are contiguous
          # in the plan. Count it only after the last write was verified.
          if($script:progressWriter){
            $completed=$payload.ids.Count - @($entries.id | Select-Object -Unique).Count
            $applyingId=$null
          }
          foreach($entry in $entries){
            if($script:progressWriter -and $entry.id -ne $applyingId){
              if($applyingId){$completed++}
              $applyingId=$entry.id
              Report-TweakProgress 'applying' $applyingId $completed $payload.ids.Count
            }
            if($entry.undoGame){
              if($entry.kind -eq 'process'){Restore-Entry $entry}
              else{
                if(!(Same-Registry (Get-Registry $entry.path $entry.name) $entry.before)){throw 'Настройка игры изменилась во время применения.'}
                Write-Registry $entry.path $entry.name $entry.after
                if(!(Same-Registry (Get-Registry $entry.path $entry.name) $entry.after)){throw 'Не удалось вернуть настройку игры.'}
              }
              Note $entry.id 'restored' 'Исходная настройка игры восстановлена.'
              continue
            }
            if($entry.kind -eq 'registry'){
              if($registry.ContainsKey($entry.id) -and $registry[$entry.id][0].autorun){
                if((Get-OptionalStartup $registry[$entry.id][0]) -ne 'enabled' -or !(Same-Registry (Get-Registry $entry.path $entry.name) $entry.before)){throw 'Запись автозагрузки изменилась.'}
              }
              Write-Registry $entry.path $entry.name $entry.after
              if(!(Same-Registry (Get-Registry $entry.path $entry.name) $entry.after)){throw 'Registry verification failed'}
            } elseif($entry.kind -eq 'process'){
              try{
                $changed=Set-GamePriority $entry.processId $entry.started $entry.gamePath 'High'
                if(!$changed){Note $entry.id 'skipped' 'Игра уже завершилась. Сохранённый приоритет действует для следующих запусков.';continue}
              }catch{Note $entry.id 'skipped' 'Игра или античит не разрешили изменить текущий приоритет. Перезапустите игру для проверки сохранённого правила.';continue}
            } elseif($entry.kind -eq 'service'){
              Set-Service -Name $entry.name -StartupType Disabled
              $service=Get-Service -Name $entry.name
              if($service.Status -ne 'Stopped'){Stop-Service -Name $entry.name; (Get-Service $entry.name).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(15))}
              $verified=Service-State $entry.name
              if($verified.start -ne 4 -or $verified.running){throw 'Service verification failed'}
              $entry['after']=$verified
            } else {
              if((Active-Plan) -ne $entry.before){throw 'Windows сменила схему до начала операции. Повторите выбор.'}
              if($entry.legacyName -and $entry.after -eq $managedPlan){
                if(!(Legacy-Performance)){throw 'Имя схемы изменилось. Повторите выбор.'}
                Rename-Performance $false
              }
              if($entry.managed -eq $true){
                $adaptive=$entry.after -eq $adaptivePlan
                $planName=if($adaptive){'GTM PC Adaptive'}else{'GTM PC Performance'}
                Invoke-PowerCfg /duplicatescheme $entry.before $entry.after | Out-Null
                if($LASTEXITCODE -ne 0){throw 'Не удалось создать план. Выберите один из доступных планов Windows.'}
                $entry.creating=$false
                Save-State $state
                Invoke-PowerCfg /changename $entry.after $planName | Out-Null
                if($LASTEXITCODE -ne 0){throw 'Не удалось присвоить имя плану GTM PC.'}
                # Only modify AC settings of a new clone. Adaptive inherits PCIe and all DC values.
                $cpuGroup='54533251-82be-4824-96c1-47b60b740d00'
                $settings=@(
                  @{sub=$cpuGroup;setting='893dee8e-2bef-41e0-89c6-b55d0929964c';value=$(if($adaptive){5}else{100})},
                  @{sub=$cpuGroup;setting='bc5038f7-23e0-4960-96da-33abaf5935ec';value=100},
                  @{sub=$cpuGroup;setting='be337238-0d82-4146-a960-4f3749d470c7';value=$(if($adaptive){1}else{2})}
                )
                if(!$adaptive){$settings+=@{sub='501a4d13-42af-4429-9fd1-a8218c268e20';setting='ee12f906-d277-404b-b6da-e5fa1a576df5';value=0}}
                foreach($setting in $settings){
                  Invoke-PowerCfg /setacvalueindex $entry.after $setting.sub $setting.setting $setting.value | Out-Null
                  if($LASTEXITCODE -ne 0){throw 'Устройство не поддерживает один из параметров питания от сети.'}
                  $key="Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$($entry.after)\$($setting.sub)\$($setting.setting)"
                  if([int](Get-ItemPropertyValue -LiteralPath $key -Name ACSettingIndex) -ne $setting.value){throw 'Windows не подтвердила значение параметра питания.'}
                }
              }
              Invoke-PowerCfg /setactive $entry.after | Out-Null
              if($LASTEXITCODE -ne 0 -or (Active-Plan) -ne $entry.after){throw 'Windows не подтвердила переключение. Проверьте ограничения питания и другие программы управления питанием.'}
            }
            Note $entry.id 'applied' $(if($entry.restart){'Значение записано и проверено. Может понадобиться перезагрузка для применения настроек.'}else{'Применено, проверено. Исходное состояние сохранено.'})
          }
          Report-TweakProgress 'verifying' '' $payload.ids.Count $payload.ids.Count
          if($payload.scope -eq 'game'){Complete-GameEdit $state $payload}
          else{$state.phase='applied'; Save-State $state}
          $result=@{ok=$true;profile=$state.profile;report=@($script:report);noChanges=($entries.Count -eq 0)}
        } catch {
          $failure=$_.Exception.Message
          $restored=Undo-ApplyBatch $entries $previousState $state
          $result=@{ok=$false;restored=$restored;error=$failure;report=@($script:report)}
        }
      }
    }
  }
} catch { $result=@{ok=$false;error=$_.Exception.Message;report=@($script:report)} }
finally {Close-TweakProgress;if($locked){$mutex.ReleaseMutex()};if($mutex){$mutex.Dispose()}}
# Read the image catalog in the same UAC session. Package removal is a
# separate current-user operation. Failure here cannot invalidate a saved tweak.
if($result.ok -and ($Mode -eq 'provisioned' -or ($Mode -eq 'apply' -and $payload.checkProvisioned))){
  try {
    $result.provisioned=@(Get-AppxProvisionedPackage -Online -ErrorAction Stop -WarningAction SilentlyContinue |
      Where-Object {$_.DisplayName -in $payload.checkProvisioned -and $_.PackageName -like '*_8wekyb3d8bbwe'} |
      ForEach-Object {$_.DisplayName})
  }catch{$result.provisioned=$null}
}
try {
  $json=$result | ConvertTo-Json -Depth 20 -Compress
  if($ResultPath){[IO.File]::WriteAllText($ResultPath,$json,[Text.UTF8Encoding]::new($false))}else{Write-Output $json}
} catch {
  # Only after the independent, protected undo journal was committed.
  if($ResultPath -and $result.ok -and $Mode -eq 'apply' -and !$payload.scope){
    if($result.noChanges){exit 32}
    exit 31
  }
  throw
}
