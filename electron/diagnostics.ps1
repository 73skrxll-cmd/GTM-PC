param(
  [ValidateSet('overview','network','background','extras','baseline','location','signature')][string]$Mode,
  [ValidateSet('cloudflare','google')][string]$Target='cloudflare',
  [int]$ProcessId=0,[string]$StartTicks=''
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$WarningPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
function Get-Link {
  try {
    $route=Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' |
      Where-Object { $_.NextHop -ne '0.0.0.0' -and $_.State -ne 'Invalid' } |
      Sort-Object -Property @{Expression={[int]$_.RouteMetric+[int]$_.InterfaceMetric}} | Select-Object -First 1
    if(!$route){return}
    $nic=[Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
      Where-Object { $_.OperationalStatus -eq 'Up' -and $_.Supports([Net.NetworkInformation.NetworkInterfaceComponent]::IPv4) -and $_.GetIPProperties().GetIPv4Properties().Index -eq $route.InterfaceIndex } |
      Select-Object -First 1
    $rate=if($nic -and $nic.Speed -gt 0){[math]::Round($nic.Speed/1000000,1)}
    $kind=if(!$nic){'unknown'}elseif($nic.NetworkInterfaceType -eq 'Wireless80211'){'wifi'}elseif($nic.NetworkInterfaceType -eq 'Ethernet'){'ethernet'}else{'other'}
    return @{gateway=$route.NextHop;kind=$kind;mbps=$rate;connected=$true}
  } catch {return $null}
}
function Read-Memory {
  $row=@{mode='unknown';volumes=@()}
  try {
    $memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -Property CommittedBytes,CommitLimit,AvailableBytes
    if($memory.CommitLimit){$row.used=$memory.CommittedBytes;$row.limit=$memory.CommitLimit;$row.available=$memory.AvailableBytes}
  }catch{}
  try {
    $auto=(Get-CimInstance Win32_ComputerSystem -Property AutomaticManagedPagefile).AutomaticManagedPagefile
    $files=@(Get-CimInstance Win32_PageFileUsage)
    $configs=@(Get-CimInstance Win32_PageFileSetting)
    if($auto -eq $true){$row.mode='auto'}
    elseif($auto -eq $false){
      if($configs.Count -gt 0){$row.mode='manual'}
      elseif($files.Count -eq 0){$row.mode='off'}
    }
    $volumes=@(($files+$configs) | ForEach-Object {if($_.Name -match '^([A-Za-z]:)\\'){$Matches[1]}} | Sort-Object -Unique)
    foreach($letter in $volumes){
      $free=$null
      try{$free=[IO.DriveInfo]::new($letter).AvailableFreeSpace}catch{}
      $row.volumes+=@{drive=$letter;free=$free}
    }
  }catch{}
  return $row
}
function Read-Endpoints($type) {
  $root='HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\'+$type
  try {
    $active=@(Get-ChildItem -LiteralPath $root | Where-Object {($_.GetValue('DeviceState') -band 1) -eq 1} | ForEach-Object {$_.PSChildName} | Sort-Object)
    # No device identifiers or friendly names leave this worker.
    $hash=[Security.Cryptography.SHA256]::Create()
    try {return @{count=$active.Count;digest=[Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes(($active -join ','))))}}
    finally {$hash.Dispose()}
  }catch{return $null}
}
function Read-Launchers {
  $steam=$null;$epic=$null
  try {
    $steamPath=(Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam' -ErrorAction SilentlyContinue).SteamExe
    if(!$steamPath){$steamPath=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Steam\steam.exe'}
    $steam=[IO.File]::Exists($steamPath)
  }catch{}
  try {
    $epic=$false
    foreach($root in @([Environment]::GetFolderPath('ProgramFilesX86'),$env:ProgramFiles)){
      foreach($bit in 'Win32','Win64'){
        if([IO.File]::Exists((Join-Path $root ('Epic Games\Launcher\Portal\Binaries\'+$bit+'\EpicGamesLauncher.exe')))){$epic=$true}
      }
    }
  }catch{$epic=$null}
  return @{steam=$steam;epic=$epic}
}
function Read-Restart {
  try {
    return ((Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or
      (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'))
  }catch{return $null}
}
function Read-Baseline {
  $link=Get-Link
  if($link){$link.Remove('gateway')}
  return @{link=$link;render=(Read-Endpoints 'Render');capture=(Read-Endpoints 'Capture');launchers=(Read-Launchers)}
}
function Read-Overview {
  $displays=@()
  try {Add-Type -Path (Join-Path $PSScriptRoot 'displays.cs');$displays=@([GtmDisplays]::Read())}catch{}
  $plan=$null
  try {$plan=(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes').ActivePowerScheme}catch{}
  $overview=Read-Baseline
  $overview.displays=$displays
  $overview.memory=Read-Memory
  $overview.restart=Read-Restart
  $overview.power=$plan
  return $overview
}
function Test-Latency([string]$address) {
  if(!$address){return}
  $ip=[Net.IPAddress]::Parse($address)
  $ping=[Net.NetworkInformation.Ping]::new()
  try {
    $times=@()
    for($i=0;$i -lt 10;$i++){
      $ms=$null
      try {
        $reply=$ping.Send($ip,700)
        if($reply.Status -eq 'Success'){$ms=$reply.RoundtripTime}
      }catch{}
      $times+=,$ms
      if($i -lt 9){Start-Sleep -Milliseconds 125}
    }
    return @{address=$address;times=$times}
  }finally{$ping.Dispose()}
}
function Read-Network {
  $link=Get-Link
  $remote=if($Target -eq 'google'){'8.8.8.8'}else{'1.1.1.1'}
  return @{link=$link;router=(Test-Latency $link.gateway);remote=(Test-Latency $remote)}
}
function Process-Sample {
  $out=@{}
  foreach($p in (Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property Name,IDProcess,PercentProcessorTime,WorkingSetPrivate,ElapsedTime)){
    if($p.IDProcess -le 4 -or $p.IDProcess -eq $PID -or $null -eq $p.WorkingSetPrivate){continue}
    $key=([string]$p.IDProcess)+'-'+$p.ElapsedTime
    $out[$key]=@{name=($p.Name -replace '#\d+$','');pid=[int]$p.IDProcess;cpu=[double]$p.PercentProcessorTime;ram=[double]$p.WorkingSetPrivate}
  }
  return $out
}
function Read-Background {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GtmIdle {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Size, Last; }
 [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info input);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle,out uint pid);
 public static long Milliseconds(){
   Info i=new Info(); i.Size=8;
   if(!GetLastInputInfo(ref i))return -1;
   return unchecked((uint)Environment.TickCount-i.Last);
 }
 public static uint Foreground(){
   uint id; GetWindowThreadProcessId(GetForegroundWindow(),out id);return id;
 }
}
'@
  $initial=Process-Sample
  $timer=[Diagnostics.Stopwatch]::StartNew()
  $sum=@{};$foreground=@{};$last=0.0;$idleSamples=0;$samples=0
  $foreground[[int][GtmIdle]::Foreground()]=$true
  while($timer.Elapsed.TotalSeconds -lt 30){
    Start-Sleep -Milliseconds ([math]::Max(50,[math]::Min(3000,30000-[int]$timer.ElapsedMilliseconds)))
    $sample=Process-Sample
    $elapsed=$timer.Elapsed.TotalSeconds
    $seconds=$elapsed-$last
    if($seconds -lt 0.5){break}
    $last=$elapsed
    $foreground[[int][GtmIdle]::Foreground()]=$true
    $idle=[GtmIdle]::Milliseconds() -ge ([math]::Max(5000,$seconds*1000))
    if($idle){$idleSamples++}
    $samples++
    $groups=@{}
    foreach($key in $sample.Keys){
      $row=$sample[$key];$name=$row.name
      if(!$initial.ContainsKey($key)){continue}
      if(!$groups.ContainsKey($name)){$groups[$name]=@{cpu=0.0;ram=0.0;members=@()}}
      $group=$groups[$name]
      $group.cpu+=[math]::Max(0.0,($row.cpu-$initial[$key].cpu))/10000000/$seconds/[Environment]::ProcessorCount*100
      $group.ram+=$row.ram
      $group.members+=@($row)
    }
    foreach($name in $groups.Keys){
      $g=$groups[$name]
      if(!$sum.ContainsKey($name)){$sum[$name]=@{name=$name;cpu=0.0;ram=0.0;high=0;seen=0;pids=@();members=@()}}
      $item=$sum[$name]
      $item.cpu+=$g.cpu*$seconds
      $item.ram+=$g.ram*$seconds
      if($idle -and $g.cpu -ge 5){$item.high++}
      $item.seen++
      $item.pids+=@($g.members.pid)
      $item.members=$g.members
    }
    $initial=$sample
  }
  $apps=@()
  foreach($item in $sum.Values){
    if(@($item.pids | Where-Object {$foreground.ContainsKey($_)}).Count){continue}
    $lead=$item.members | Sort-Object ram -Descending | Select-Object -First 1
    $started=$null
    try{
      $proc=Get-Process -Id $lead.pid -ErrorAction Stop
      if($proc.ProcessName -ne $item.name){continue}
      $started=$proc.StartTime.ToUniversalTime().Ticks.ToString()
    }catch{continue}
    $apps+=@(@{name=$item.name;pid=$lead.pid;started=$started;instances=$item.members.Count;high=$item.high;seen=$item.seen;
        cpu=[math]::Round($item.cpu/$last,1);ram=[math]::Round($item.ram/$last/1MB,0)})
  }
  return @{seconds=[math]::Round($timer.Elapsed.TotalSeconds);idle=$idleSamples;samples=$samples;apps=$apps}
}
function Read-ProcessDetails {
  $proc=Get-Process -Id $ProcessId -ErrorAction Stop
  if($proc.StartTime.ToUniversalTime().Ticks.ToString() -cne $StartTicks){throw 'Process changed'}
  $file=$proc.Path
  if(!$file -or $file -notmatch '^[A-Za-z]:\\.*\.exe$' -or [IO.Path]::GetFileNameWithoutExtension($file) -ne $proc.ProcessName){throw 'Unavailable'}
  if(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($file))).DriveType -ne 'Fixed'){throw 'Not local'}
  $status='Unknown';$publisher=''
  if($Mode -eq 'signature'){
    try{
      $signature=Get-AuthenticodeSignature -LiteralPath $file
      $status=[string]$signature.Status
      if($signature.SignerCertificate){$publisher=$signature.SignerCertificate.GetNameInfo('SimpleName',$false)}
    }catch{}
  }
  return @{file=$file;name=$proc.ProcessName;status=$status;publisher=$publisher}
}
function Read-Extras {
  $downloading=$null;$rgb=@()
  try {$downloading=@(Get-DeliveryOptimizationStatus | Where-Object {$_.Status -eq 'Downloading'}).Count}catch{}
  try {$rgb=@(Get-Process | Where-Object {$_.ProcessName -in @('iCUE','SignalRgb','OpenRGB','LightingService','MysticLight','lghub','Razer Synapse')} | ForEach-Object {$_.ProcessName} | Sort-Object -Unique)}catch{}
  return @{downloads=$downloading;restart=(Read-Restart);rgb=$rgb}
}
$result=switch($Mode){
 'overview'{Read-Overview}
 'baseline'{Read-Baseline}
 'network'{Read-Network}
 'background'{Read-Background}
 'location'{Read-ProcessDetails}
 'signature'{Read-ProcessDetails}
 'extras'{Read-Extras}
}
$result | ConvertTo-Json -Depth 7 -Compress
