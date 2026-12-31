param(
  [ValidateSet('scan','remove')][string]$Mode='scan',
  [string]$PayloadBase64
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$WarningPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8

# Single-user actions. Never use an uninstall string, wildcard, or package
# identity supplied by the renderer. Never remove the provisioned image.
$optional=@('Microsoft.Copilot','Microsoft.BingNews','Microsoft.BingWeather','Microsoft.Getstarted','Microsoft.WindowsFeedbackHub','Microsoft.MicrosoftSolitaireCollection','Microsoft.BingSports','Microsoft.BingFinance','Microsoft.BingTravel','Microsoft.BingFoodAndDrink','Microsoft.BingHealthAndFitness')
function Read-OptionalApps {
  foreach($app in (Get-AppxPackage -PackageTypeFilter Main -ErrorAction Stop)){
    if($app.Name -notin $optional -or $app.PackageFamilyName -ne ($app.Name+'_8wekyb3d8bbwe')){continue}
    if($app.IsFramework -or $app.IsResourcePackage -or $app.NonRemovable -or $app.IsDevelopmentMode){
      if($null -ne $script:protectedApps){[void]$script:protectedApps.Add($app.Name)}
      continue
    }
    if([string]$app.SignatureKind -notin @('Store','System') -or !$app.PackageFullName){continue}
    @{id=$app.Name;stamp=$app.PackageFullName}
  }
}

function Get-CloudState {
  # Only consider a per-user Microsoft installation with no signs of use.
  # A machine-wide installation can belong to another Windows account.
  try {
    $base=Join-Path $env:LOCALAPPDATA 'Microsoft\OneDrive'
    $uninstall='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\OneDriveSetup.exe'
    if(!(Test-Path -LiteralPath $uninstall)){
      if((Test-Path -LiteralPath (Join-Path $base 'OneDrive.exe')) -or
         (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'Microsoft OneDrive\OneDrive.exe'))){return @{status='protected';reason='shared'}}
      return @{status='absent'}
    }
    $protected=@{status='protected';reason='unknown'}
    if($env:OneDrive -or $env:OneDriveConsumer -or $env:OneDriveCommercial){return @{status='protected';reason='sync'}}
    if(@(Get-Process -ErrorAction Stop | Where-Object {$_.ProcessName -eq 'OneDrive'}).Count){return @{status='protected';reason='running'}}
    foreach($key in @('HKCU:\Software\Microsoft\OneDrive\Accounts','HKCU:\Software\SyncEngines\Providers\OneDrive')){
      if((Test-Path -LiteralPath $key) -and @(Get-ChildItem -LiteralPath $key).Count){return @{status='protected';reason='sync'}}
    }
    $cloud='HKCU:\Software\Microsoft\OneDrive'
    if(Test-Path -LiteralPath $cloud){
      $settings=Get-ItemProperty -LiteralPath $cloud
      if($settings.UserFolder -or $settings.UserEmail -or $settings.CID){return $protected}
    }
    $folders=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    foreach($pair in @(@('Desktop','Desktop'),@('Personal','Documents'),@('My Pictures','Pictures'))){
      $actual=[Environment]::ExpandEnvironmentVariables([string]$folders.($pair[0]))
      if($actual -ne (Join-Path $env:USERPROFILE $pair[1])){return @{status='protected';reason='folder'}}
      if((Test-Path -LiteralPath $actual) -and ((Get-Item -LiteralPath $actual -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){return $protected}
    }
    if(@(Get-ChildItem -LiteralPath $env:USERPROFILE -Directory -Force -Filter 'OneDrive*').Count){return $protected}
    $profiles=Join-Path $base 'settings'
    if((Test-Path -LiteralPath $profiles) -and @(Get-ChildItem -LiteralPath $profiles -Force | Where-Object {$_.Name -match '^(Personal|Business\d+)$'}).Count){return $protected}
    $sync='HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager'
    if((Test-Path -LiteralPath $sync) -and @(Get-ChildItem -LiteralPath $sync | Where-Object {$_.PSChildName -like 'OneDrive!*'}).Count){return $protected}
    # Refuse elevation, custom locations, unsigned binaries and changed installers.
    $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){return $protected}
    $entry=Get-ItemProperty -LiteralPath $uninstall
    if($entry.Publisher -ne 'Microsoft Corporation' -or $entry.DisplayVersion -notmatch '^\d+(\.\d+){2,3}$'){return $protected}
    foreach($dir in @('Update',$entry.DisplayVersion)){
      $file=Join-Path (Join-Path $base $dir) 'OneDriveSetup.exe'
      if($entry.UninstallString -ine ('"'+$file+'" /uninstall') -or !(Test-Path -LiteralPath $file -PathType Leaf)){continue}
      $signature=Get-AuthenticodeSignature -LiteralPath $file
      if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )CN=Microsoft Corporation(,|$)'){continue}
      if((Get-Item -LiteralPath $file).VersionInfo.OriginalFilename -ne 'OneDriveSetup.exe'){continue}
      return @{status='unused';file=$file;stamp=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash}
    }
    return $protected
  } catch {return @{status='protected'}}
}

function Remove-Optional($request) {
  $id=$request.id
  if($id -eq 'OneDrive'){
    $state=Get-CloudState
    if($state.status -ne 'unused' -or $state.stamp -cne $request.stamp){return 'changed'}
    $process=Start-Process -FilePath $state.file -ArgumentList '/uninstall' -PassThru -Wait
    if($process.ExitCode -ne 0 -or (Test-Path -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\OneDriveSetup.exe')){return 'failed'}
    return 'removed'
  }
  if($id -notin $optional){return 'changed'}
  $current=@(Read-OptionalApps | Where-Object {$_.id -eq $id})
  if($current.Count -ne 1 -or $current[0].stamp -cne $request.stamp){return 'changed'}
  Remove-AppxPackage -Package $current[0].stamp -ErrorAction Stop -Confirm:$false | Out-Null
  if(@(Get-AppxPackage -Name $id -ErrorAction Stop).Count){return 'failed'}
  return 'removed'
}

$build=[int](Get-CimInstance Win32_OperatingSystem -Property BuildNumber).BuildNumber
if($build -lt 10240){throw 'Unknown Windows version'}
if($Mode -eq 'scan'){
  $script:protectedApps=New-Object Collections.ArrayList
  $failed=$false
  try{$apps=@(Read-OptionalApps)}catch{$apps=@();$failed=$true}
  $drive=Get-CloudState
  if($drive.status -eq 'unused'){$apps+=@{id='OneDrive';stamp=$drive.stamp}}
  $edge=$false
  try {
    $edge=Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe'
    if(!$edge -and ${env:ProgramFiles(x86)}){$edge=Test-Path -LiteralPath (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe')}
  }catch{}
  @{build=$build;apps=$apps;cloud=$drive.status;cloudReason=$drive.reason;unavailable=$failed;edge=$edge;protectedApps=@($script:protectedApps)} | ConvertTo-Json -Depth 4 -Compress
}else{
  $request=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
  if($request.build -ne $build){throw 'Windows build changed'}
  $rows=@(foreach($row in $request.apps){
    try{$result=Remove-Optional $row}catch{$result='failed'}
    @{id=$row.id;status=$result}
  })
  ConvertTo-Json -InputObject $rows -Compress
}
