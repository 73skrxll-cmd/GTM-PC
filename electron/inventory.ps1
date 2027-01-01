# Read-only, independent sources. A failed query must not look like an empty list.
$ErrorActionPreference='Stop'
$WarningPreference='SilentlyContinue'
$ProgressPreference='SilentlyContinue'
$groups=@{}
function Read-Inventory($name,[scriptblock]$read) {
  try {
    $rows=@(& $read)
    $groups[$name]=$rows
  } catch {}
}
Read-Inventory 'apps' {
  foreach($root in @('HKLM:\SOFTWARE','HKLM:\SOFTWARE\WOW6432Node','HKCU:\SOFTWARE')){
    $key=$root+'\Microsoft\Windows\CurrentVersion\Uninstall'
    if(Test-Path -LiteralPath $key){
      foreach($app in (Get-ChildItem -LiteralPath $key)){
        $name=$app.GetValue('DisplayName')
        if($name -and $app.GetValue('SystemComponent') -ne 1){
          @{name=[string]$name;version=[string]$app.GetValue('DisplayVersion')}
        }
      }
    }
  }
}
Read-Inventory 'startup' {
  foreach($entry in (Get-CimInstance Win32_StartupCommand -Property Name)){
    if($entry.Name){@{name=$entry.Name}}
  }
}
Read-Inventory 'updates' {
  foreach($fix in (Get-CimInstance Win32_QuickFixEngineering -Property HotFixID)){
    if($fix.HotFixID -match '^KB[0-9]+$'){@{name=$fix.HotFixID}}
  }
}
Read-Inventory 'graphics' {
  foreach($gpu in (Get-CimInstance Win32_VideoController -Property Name,DriverVersion)){
    if(!$gpu.Name -or !$gpu.DriverVersion){throw 'Incomplete video information'}
    @{name=$gpu.Name;version=$gpu.DriverVersion}
  }
}
Read-Inventory 'power' {
  $plan=Get-CimInstance -Namespace root\cimv2\power -ClassName Win32_PowerPlan -Filter 'IsActive=True' -Property InstanceID
  if($plan.InstanceID -match '\{([0-9a-f-]{36})\}'){@{name='scheme';version=$Matches[1].ToLowerInvariant()}}
}
$groups | ConvertTo-Json -Depth 4 -Compress
