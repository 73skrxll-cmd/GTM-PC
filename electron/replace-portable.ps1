# Runs as the same user, outside the temporary Electron extraction directory.
# Never interpolate paths into a command line or launch an unverified download.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$exe=$env:GTM_UPDATE_EXE
$folder=$env:GTM_UPDATE_DIR
$new=[IO.Path]::Combine($folder,'new.exe')
$old=[IO.Path]::Combine($folder,'previous.exe')
$token=$env:GTM_UPDATE_TOKEN
$ack=[IO.Path]::Combine($folder,"ready-$token")
function Digest([string]$file) {
  $handle=[IO.File]::OpenRead($file)
  $sha=[Security.Cryptography.SHA256]::Create()
  try {return [BitConverter]::ToString($sha.ComputeHash($handle)).Replace('-','').ToLowerInvariant()}
  finally {$handle.Dispose();$sha.Dispose()}
}
function Start-Portable {
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.FileName=$exe
  $info.WorkingDirectory=[IO.Path]::GetDirectoryName($exe)
  $info.UseShellExecute=$false
  return [Diagnostics.Process]::Start($info)
}
function Clear-UpdateEnv {
  foreach($name in 'EXE','DIR','PID','PARENT','HASH','VERSION','TOKEN'){
    [Environment]::SetEnvironmentVariable("GTM_UPDATE_$name",$null)
  }
}
function Replace-Portable([string]$original,[string]$expected) {
  if((Digest $exe) -ne $original -or (Digest $new) -ne $expected){throw 'File changed'}
  [IO.File]::Replace($new,$exe,$old)
  if((Digest $exe) -ne $expected){throw 'Verification failed'}
}
function Restore-Portable([string]$original,[string]$expected) {
  if((Digest $old) -ne $original){throw 'Backup mismatch'}
  if([IO.File]::Exists($exe)){
    if((Digest $exe) -ne $expected){throw 'Target changed'}
    [IO.File]::Replace($old,$exe,$new)
  }else{[IO.File]::Move($old,$exe)}
}
$marker=[IO.Path]::Combine($folder,"preflight-$token")
$commit=[IO.Path]::Combine($folder,"commit-$token")
function Report([string]$status){[IO.File]::WriteAllText($marker,$status,[Text.Encoding]::ASCII)}
try {
  $main=[Diagnostics.Process]::GetProcessById([int]$env:GTM_UPDATE_PID)
  if($main.ProcessName -ne 'GTM PC'){throw 'Not GTM PC'}
  $null=$main.Handle
  $launcher=$null
  try{$launcher=[Diagnostics.Process]::GetProcessById([int]$env:GTM_UPDATE_PARENT)}catch{}
  if(!$launcher -or $launcher.MainModule.FileName -ne $exe){
    $process=Get-CimInstance Win32_Process -Filter ("ProcessId="+$main.Id) -Property ParentProcessId
    $launcher=[Diagnostics.Process]::GetProcessById([int]$process.ParentProcessId)
  }
  if($launcher.MainModule.FileName -ne $exe){throw 'Wrong launcher'}
  $null=$launcher.Handle
}catch{Report 'launcher';exit 11}
try{
  $expected=$env:GTM_UPDATE_HASH
  $original=Digest $exe
  if(![IO.File]::Exists($new) -or (Digest $new) -ne $expected){Report 'invalid';exit 12}
}catch{Report 'locked';exit 13}
Report 'ready'
$clock=[Diagnostics.Stopwatch]::StartNew()
while(![IO.File]::Exists($commit)){
  if($main.HasExited -or $clock.Elapsed.TotalSeconds -ge 15){exit 14}
  Start-Sleep -Milliseconds 80
}
[IO.File]::Delete($marker)
[IO.File]::Delete($commit)
if(!$main.WaitForExit(30000) -or !$launcher.WaitForExit(30000)){exit 2}
$next=$null
try {
  for($attempt=0;$attempt -lt 6;$attempt++){
    try {Replace-Portable $original $expected;break}
    catch [IO.IOException] {
      if($attempt -ge 5 -or [IO.File]::Exists($old)){throw}
      Start-Sleep -Milliseconds 600
    }
  }
  $next=Start-Portable
  $clock=[Diagnostics.Stopwatch]::StartNew()
  while($clock.Elapsed.TotalSeconds -lt 90){
    if([IO.File]::Exists($ack)){
      [IO.File]::Delete($ack)
      [IO.File]::Delete($old)
      [IO.Directory]::Delete($folder)
      exit 0
    }
    if($next.HasExited){throw 'New version did not start'}
    Start-Sleep -Milliseconds 250
  }
  # Do not stop a running application. Keep previous.exe for recovery.
  if(!$next.HasExited){exit 3}
  throw 'No confirmation'
} catch {
  if($next -and !$next.HasExited){exit 4}
  if([IO.File]::Exists($old)){Restore-Portable $original $expected}
  if((Digest $exe) -ne $original){exit 5}
  Clear-UpdateEnv
  $env:GTM_UPDATE_ROLLBACK='1'
  $null=Start-Portable
  if([IO.File]::Exists($new)){[IO.File]::Delete($new)}
  [IO.Directory]::Delete($folder)
  exit 1
}
