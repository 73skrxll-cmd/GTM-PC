param(
  [Parameter(Mandatory=$true)][ValidateSet('scan','install')][string]$Mode,
  [string]$UpdateId,
  [int]$Revision
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')+[IO.Path]::PathSeparator+[IO.Path]::Combine($env:ProgramFiles,'WindowsPowerShell','Modules')
[Environment]::SetEnvironmentVariable('PSModuleAnalysisCachePath',$null,'Process')
[Console]::OutputEncoding=[Text.Encoding]::UTF8

# Hardware and instance IDs are only matched in this process. Do not send the
# instance path, serial number or account information to the renderer or logs.
function Get-DeviceIndex {
  $versions=@{};$dates=@{}
  try {
    foreach($row in @(Get-CimInstance Win32_PnPSignedDriver -Property DeviceID,DriverVersion,DriverDate)){
      if($row.DeviceID -and $row.DriverDate -is [datetime]){$dates[[string]$row.DeviceID]=$row.DriverDate.Date}
      if($row.DeviceID -and $row.DriverVersion){$versions[[string]$row.DeviceID]=[string]$row.DriverVersion}
    }
  } catch {}
  $index=@{}
  foreach($device in @(Get-CimInstance Win32_PnPEntity -Property DeviceID,Name,HardwareID,Present,ConfigManagerErrorCode)){
    if($device.Present -eq $false -or $device.ConfigManagerErrorCode -in @(22,45)){continue}
    foreach($hardware in @($device.HardwareID)){
      if(!$hardware){continue}
      $key=([string]$hardware).Trim()
      if(!$index.ContainsKey($key)){
        $index[$key]=@{name=[string]$device.Name;current=$versions[[string]$device.DeviceID];installedDate=$dates[[string]$device.DeviceID];missing=($device.ConfigManagerErrorCode -eq 28)}
      }
    }
  }
  return $index
}

function Get-DriverOffer($update,$devices) {
  # UpdateType.utDriver = 2. Restrict direct installs to routine device classes.
  if($update.Type -ne 2 -or $update.IsInstalled -ne $false -or $update.IsHidden -ne $false -or $update.IsBeta -eq $true -or $update.IsSuperseded -eq $true){return}
  $class=([string]$update.DriverClass).Trim()
  if($class -notin @('Display','Net','Bluetooth','Media','USB','System')){return}
  $title=([string]$update.Title).Trim()
  $hardware=([string]$update.DriverHardwareID).Trim()
  if(!$title -or !$hardware -or !$devices.ContainsKey($hardware)){return}
  if($class -eq 'System' -and $hardware -notmatch '^PCI\\VEN_'){return}
  if(($title+' '+$update.DriverModel+' '+$hardware) -match '(?i)firmware|bios|uefi|microcode|прошив|микропрограмм|микрокод|(?:^|\\)FW_'){return}
  $guid=[guid]::Empty
  if(![guid]::TryParseExact([string]$update.Identity.UpdateID,'D',[ref]$guid) -or $guid -eq [guid]::Empty){return}
  $number=[int]$update.Identity.RevisionNumber
  if($number -le 0){return}
  $reason=''
  if($update.EulaAccepted -ne $true){$reason='license'}
  elseif($update.InstallationBehavior.CanRequestUserInput -ne $false){$reason='interactive'}
  $device=$devices[$hardware]
  if([Environment]::Is64BitOperatingSystem -and $title -match '(?i)\b(?:x86|i386|32[ -]?bit)\b' -and $title -notmatch '(?i)\b(?:x64|amd64|arm64|64[ -]?bit)\b'){return}
  if(!$device.missing){
    if($device.installedDate -and $update.DriverVerDate -is [datetime] -and $update.DriverVerDate.Date -lt $device.installedDate){return}
    if($device.current -and $title -match '(?<![\d.])(\d+\.\d+\.\d+\.\d+)(?![\d.])'){
      $offered=[version]'0.0';$installed=[version]'0.0'
      if([version]::TryParse($Matches[1],[ref]$offered) -and [version]::TryParse($device.current,[ref]$installed) -and $offered -le $installed){return}
    }
  }
  $date=$null
  if($update.DriverVerDate -is [datetime]){$date=$update.DriverVerDate.ToString('yyyy-MM-dd')}
  return @{
    id=$guid.ToString('D');revision=$number;title=$title;class=$class;device=$device.name
    provider=[string]$update.DriverProvider;date=$date;current=$device.current
    missing=[bool]$device.missing;blocked=$reason
  }
}

function Find-DriverUpdates($session,$id,$revision){
  $searcher=$session.CreateUpdateSearcher()
  # Keep the Windows-configured service, including managed Windows Update policy.
  $searcher.Online=$true
  $query="IsInstalled=0 and IsHidden=0 and Type='Driver'"
  if($id){
    if($id -notmatch '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' -or $revision -lt 1){throw 'Invalid update identity'}
    $query+=" and UpdateID='$id' and RevisionNumber=$revision"
  }
  $result=$searcher.Search($query)
  if($result.ResultCode -ne 2){throw 'Driver search did not complete'}
  if(!$result.Updates.Count){return}
  $devices=Get-DeviceIndex
  for($i=0;$i -lt $result.Updates.Count;$i++){
    $update=$result.Updates.Item($i)
    $offer=Get-DriverOffer $update $devices
    if(!$offer -or ($id -and ($offer.id -ne $id -or $offer.revision -ne $revision))){continue}
    [pscustomobject]@{offer=$offer;update=$update}
  }
}

function New-DriverCollection {
  $collection=New-Object -ComObject Microsoft.Update.UpdateColl
  return ,$collection
}

function Install-DriverUpdate($session,$id,$number) {
  # Recheck the approved revision against current PnP and Windows Update data
  # under elevation. A stale, hidden or reissued package is never substituted.
  $candidates=@(Find-DriverUpdates $session $id $number)
  if($candidates.Count -ne 1){return 20}
  $candidate=$candidates[0]
  if($candidate.offer.blocked){return 21}
  $installer=$session.CreateUpdateInstaller()
  if($installer.IsBusy){return 25}
  if($installer.RebootRequiredBeforeInstallation){return 22}
  $updates=New-DriverCollection
  [void]$updates.Add($candidate.update)
  if($updates.Count -ne 1){return 21}
  if(!$candidate.update.IsDownloaded){
    $downloader=$session.CreateUpdateDownloader()
    $downloader.Updates=$updates
    $download=$downloader.Download()
    if($download.ResultCode -ne 2 -or $download.GetUpdateResult(0).ResultCode -ne 2 -or !$candidate.update.IsDownloaded){return 23}
  }
  $installer.AllowSourcePrompts=$false
  $installer.ForceQuiet=$true
  $installer.Updates=$updates
  $installed=$installer.Install()
  $single=$installed.GetUpdateResult(0)
  if($installed.ResultCode -ne 2 -or $single.ResultCode -ne 2){return 24}
  if($installed.RebootRequired -or $single.RebootRequired){return 10}
  return 0
}

try {
  $session=New-Object -ComObject Microsoft.Update.Session
  $session.ClientApplicationID='GTM PC'
  if($Mode -eq 'scan'){
    $offers=@(Find-DriverUpdates $session $null 0 | ForEach-Object {$_.offer})
    @{ok=$true;updates=$offers} | ConvertTo-Json -Compress -Depth 5
    exit 0
  }
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  $principal=[Security.Principal.WindowsPrincipal]::new($identity)
  if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 21}
  if(!$UpdateId -or $Revision -lt 1){exit 20}
  $code=Install-DriverUpdate $session $UpdateId $Revision
  exit ([int]$code)
} catch {
  if($Mode -eq 'scan'){'{"ok":false,"updates":[]}';exit 0}
  exit 26
}
