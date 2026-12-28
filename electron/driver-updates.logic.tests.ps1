# No actual Windows Update query, downloads, devices or privileges.
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'driver-updates.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors | Out-String)}
foreach($node in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){Invoke-Expression $node.Extent.Text}
function Assert($truth,$message){if(!$truth){throw $message}}
$hw='PCI\VEN_1234&DEV_5678'
$guid='11111111-2222-3333-4444-555555555555'
function Get-CimInstance($ClassName,$Property) {
  switch($ClassName){
    'Win32_PnPSignedDriver' {[pscustomobject]@{DeviceID='sample-instance';DriverVersion='1.2.3.4';DriverDate=[datetime]'2025-01-02'}}
    'Win32_PnPEntity' {
      [pscustomobject]@{DeviceID='sample-instance';HardwareID=@($hw);Name='Adapter';Present=$true;ConfigManagerErrorCode=0}
      [pscustomobject]@{DeviceID='absent';HardwareID=@('NO');Present=$false;ConfigManagerErrorCode=45}
      [pscustomobject]@{DeviceID='inactive';HardwareID=@('DISABLED');Present=$true;ConfigManagerErrorCode=22}
    }
  }
}
$index=Get-DeviceIndex
Assert ($index.Count -eq 1 -and $index[$hw].current -eq '1.2.3.4') 'Device match'
$update=@{
 Type=2; IsInstalled=$false; IsHidden=$false; IsBeta=$false; DriverClass='Net'; DriverHardwareID=$hw
 Title='Net - 1.2.3.5';DriverProvider='Vendor';DriverVerDate=[datetime]'2025-04-04'
 Identity=@{UpdateID=$guid;RevisionNumber=5};EulaAccepted=$true
 InstallationBehavior=@{CanRequestUserInput=$false};IsDownloaded=$true
}
$offer=Get-DriverOffer $update $index
Assert ($offer.device -eq 'Adapter' -and $offer.date -eq '2025-04-04') 'Driver match'
Assert (($offer | ConvertTo-Json) -notmatch 'sample-instance|VEN_1234') 'No hardware path in UI'
foreach($item in @(
 @{Type=1},@{IsHidden=$true},@{IsInstalled=$true},@{IsBeta=$true},@{IsSuperseded=$true},@{DriverClass='Firmware'},
 @{DriverHardwareID='PCI\VEN_1234'},@{Title='UEFI Firmware'},@{DriverVerDate=[datetime]'2024-12-01'},
 @{Title='Net - 1.2.3.3'},@{Title='Net - 1.2.3.4'},@{Identity=@{UpdateID='invalid';RevisionNumber=5}}
)){
 $test=$update.Clone()
 foreach($key in $item.Keys){$test[$key]=$item[$key]}
 Assert ($null -eq (Get-DriverOffer $test $index)) ('Unacceptable update offered: '+($item | ConvertTo-Json -Compress))
}
if([Environment]::Is64BitOperatingSystem){
 $test=$update.Clone();$test.Title='Net for Windows x86'
 Assert ($null -eq (Get-DriverOffer $test $index)) 'Wrong OS architecture'
}
$updates=[pscustomobject]@{Count=1}
$updates | Add-Member ScriptMethod Item {param($n) if($n -ne 0){throw 'Count'};return $script:update}
$searcher=[pscustomobject]@{Online=$false}
$searcher | Add-Member ScriptMethod Search {param($query) $script:query=$query;return @{ResultCode=2;Updates=$script:updates}}
$session=[pscustomobject]@{}
$session | Add-Member ScriptMethod CreateUpdateSearcher {return $script:searcher}
$found=@(Find-DriverUpdates $session $guid 5)
Assert ($found.Count -eq 1 -and $query.Contains("UpdateID='$guid' and RevisionNumber=5")) 'Exact revision'
Assert ((Install-DriverUpdate $session $guid 6) -eq 20) 'Revision changed'
$update.EulaAccepted=$false
Assert ((Install-DriverUpdate $session $guid 5) -eq 21) 'No EULA autoaccept'
$update.EulaAccepted=$true
$update.InstallationBehavior.CanRequestUserInput=$true
Assert ((Install-DriverUpdate $session $guid 5) -eq 21) 'Interactive driver rejected'
$update.InstallationBehavior.CanRequestUserInput=$false
function New-DriverCollection{return ,(New-Object System.Collections.ArrayList)}
$installer=[pscustomobject]@{IsBusy=$true;RebootRequiredBeforeInstallation=$false;AllowSourcePrompts=$true;ForceQuiet=$false;Updates=$null}
$session | Add-Member ScriptMethod CreateUpdateInstaller {return $script:installer}
Assert ((Install-DriverUpdate $session $guid 5) -eq 25) 'Busy'
$installer.IsBusy=$false;$installer.RebootRequiredBeforeInstallation=$true
Assert ((Install-DriverUpdate $session $guid 5) -eq 22) 'Pending reboot'
$installer.RebootRequiredBeforeInstallation=$false
$outcome=[pscustomobject]@{ResultCode=2;RebootRequired=$false}
$outcome | Add-Member ScriptMethod GetUpdateResult {param($i) return @{ResultCode=$script:individual;RebootRequired=$script:reboot}}
$individual=2;$reboot=$false
$installer | Add-Member ScriptMethod Install {if($this.Updates.Count -ne 1 -or $this.AllowSourcePrompts -or !$this.ForceQuiet){throw 'Installer options'};return $script:outcome}
Assert ((Install-DriverUpdate $session $guid 5) -eq 0) 'One approved update'
$reboot=$true
Assert ((Install-DriverUpdate $session $guid 5) -eq 10) 'Pass through reboot requirement'
$individual=4
Assert ((Install-DriverUpdate $session $guid 5) -eq 24) 'Individual failure'
$update.IsDownloaded=$false
$downloader=[pscustomobject]@{Updates=$null}
$downloader | Add-Member ScriptMethod Download {return $script:outcome}
$session | Add-Member ScriptMethod CreateUpdateDownloader {return $script:downloader}
Assert ((Install-DriverUpdate $session $guid 5) -eq 23) 'Download failure'

function Get-PhysicalDisk {throw 'No Storage provider'}
function Get-CimInstance($ClassName,$Property) {
 switch($ClassName){
  'Win32_OperatingSystem' {@{BuildNumber=19045;LastBootUpTime=(Get-Date).AddHours(-3)}}
  'Win32_Processor' {@{Architecture=9}}
  'Win32_PnPEntity' {
   @{Name='Unknown';PNPDeviceID='PCI\VEN_10DE&DEV_ABC0\private-instance';CompatibleID=@('PCI\CC_0300');ConfigManagerErrorCode=28;Present=$true}
   @{Name='Unknown network';PNPDeviceID='PCI\VEN_8086&DEV_1000\private-instance';CompatibleID=@('PCI\CC_0200');ConfigManagerErrorCode=28;Present=$true}
  }
  'Win32_DiskDrive' {@{Model='Storage';Size=256GB}}
 }
}
$json=& (Join-Path $PSScriptRoot 'hardware.ps1')
$hardware=$json | ConvertFrom-Json
Assert ($hardware.disks[0].name -eq 'Storage' -and $hardware.version -eq '10') 'Storage fallback'
Assert ($hardware.gpuVendors[0] -eq 'VEN_10DE' -and $hardware.network[0].hardwareId -eq 'VEN_8086') 'Bare graphics and network adapter'
Assert ($json -notmatch 'private-instance') 'No serials'
Write-Output 'PASS: WUA offers, revision guards, approval, install outcomes, hardware fallback'
