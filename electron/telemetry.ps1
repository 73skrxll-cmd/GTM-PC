param([switch]$Once)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$WarningPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$script:adapterLoaded=$null
$script:gpuNames=$null
$script:sensorCache=@{}
$script:totalMemory=$null
$script:processor=$null
function Read-Temperature([string]$kind) {
  # Only accept a CPU package / die or GPU core sensor. ACPI zones can be
  # motherboard or chassis sensors, and cannot be relabelled as CPU readings.
  $pattern=if($kind -eq 'cpu'){'^/(intelcpu|amdcpu)/[0-9]+/temperature/'}else{'^/gpu(nvidia|amd|intel)/[0-9]+/temperature/'}
  $names=if($kind -eq 'cpu'){@('CPU Package','Core (Tctl/Tdie)','CPU (Tctl/Tdie)','Core (Tdie)','CPU Die (average)')}else{@('GPU Core','GPU Temperature')}
  $providers=@('LibreHardwareMonitor','OpenHardwareMonitor')
  foreach($provider in $providers){
    try{
      if(!$script:sensorCache.ContainsKey($provider)){
        $script:sensorCache[$provider]=@(Get-CimInstance -Namespace ("root\"+$provider) -ClassName Sensor -Filter "SensorType='Temperature'" -Property Identifier,Name,Value -OperationTimeoutSec 2)
      }
      $items=@($script:sensorCache[$provider] | Where-Object { $_.Identifier -match $pattern -and $_.Value -ge 1 -and $_.Value -le 135 })
      if(!$items.Count){continue}
      foreach($name in $names){
        $selected=@($items|Where-Object {$_.Name -eq $name})
        if($selected.Count -eq 1){
          return @{temp=[math]::Round([double]$selected[0].Value,1);source=$provider}
        }
      }
    }catch{$script:sensorCache[$provider]=@()}
  }
}
function Read-Processor {
  $row=@{}
  try{
    if(!$script:processor){$script:processor=Get-CimInstance Win32_Processor -Property MaxClockSpeed,CurrentClockSpeed | Select-Object -First 1}
  }catch{}
  try{
    $all=@(Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Property Name,PercentProcessorTime,ProcessorFrequency,PercentProcessorPerformance)
    $avg=$all|Where-Object {$_.Name -eq '_Total'}|Select-Object -First 1
    $cores=@($all|Where-Object {$_.Name -match '^\d+,\d+$' -and $null -ne $_.PercentProcessorTime})
    if($null -ne $avg.PercentProcessorTime){$row.load=[int]$avg.PercentProcessorTime}
    if($cores.Count){$row.peak=[int]($cores|Measure-Object -Property PercentProcessorTime -Maximum).Maximum}
    if($avg.PercentProcessorPerformance -gt 0 -and $script:processor.MaxClockSpeed -gt 0){
      $row.mhz=[math]::Round(([double]$avg.PercentProcessorPerformance*$script:processor.MaxClockSpeed)/100)
      $row.estimated=$true
    }elseif($avg.ProcessorFrequency -gt 0){$row.mhz=[int]$avg.ProcessorFrequency}
  }catch{}
  if(!$row.mhz){
    try{
      $clock=Get-CimInstance Win32_Processor -Property CurrentClockSpeed|Select-Object -First 1
      if($clock.CurrentClockSpeed -gt 0){$row.mhz=[int]$clock.CurrentClockSpeed;$row.estimated=$true}
    }catch{}
  }
  try{
    $key=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO')
    if($key){
      try{$row.driver=([version]$key.GetValue('DisplayVersion') -ge [version]'2.0')}finally{$key.Dispose()}
    }else{$row.driver=$false}
  }catch{}
  $thermal=Read-Temperature 'cpu'
  if($thermal){$row.temp=$thermal.temp;$row.source=$thermal.source}
  return $row
}
function Read-Adapters {
  if($null -eq $script:adapterLoaded){
    try{Add-Type -Path (Join-Path $PSScriptRoot 'adapter-telemetry.cs');$script:adapterLoaded=$true}
    catch{$script:adapterLoaded=$false}
  }
  if(!$script:gpuNames){
    try{$script:gpuNames=@(Get-CimInstance Win32_VideoController -Property Name,PNPDeviceID|ForEach-Object{
      $id=[regex]::Match([string]$_.PNPDeviceID,'(?i)VEN_[A-F0-9]{4}&DEV_[A-F0-9]{4}').Value
      @{name=$_.Name;id=$id}
    })}catch{}
  }
  $devices=@()
  if($script:adapterLoaded){try{$devices=@([GtmAdapter]::Get())}catch{}}
  $engines=@()
  try{
    $engines=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D'" -Property Name,UtilizationPercentage)
    $engineRead=$true
  }catch{$engineRead=$false}
  foreach($gpu in $script:gpuNames){
    $row=@{name=$gpu.name}
    $match=@($devices|Where-Object {$_.Id -eq $gpu.id})
    if($gpu.id -and $match.Count -eq 1 -and @($script:gpuNames|Where-Object {$_.id -eq $gpu.id}).Count -eq 1){
      $device=$match[0]
      if($device.Tenths -gt 0 -and $device.Tenths -le 1350){$row.temp=$device.Tenths/10}
      if($engineRead){
        $loads=@{}
        foreach($engine in $engines){
          if($null -ne $engine.UtilizationPercentage -and $engine.Name -match ('_luid_'+$device.Luid+'_phys_0_eng_([0-9]+)_engtype_3D$')){
            $index=$Matches[1]
            $loads[$index]+=[double]$engine.UtilizationPercentage
          }
        }
        if($loads.Count){$row.load=[math]::Min(100.0,[double]($loads.Values|Measure-Object -Maximum).Maximum)}
      }
    }
    if(!$row.temp -and $script:gpuNames.Count -eq 1){
      $thermal=Read-Temperature 'gpu'
      if($thermal){$row.temp=$thermal.temp}
    }
    $row
  }
}
function Read-Drives {
  $physical=@();$legacy=@();$smart=@()
  try{$physical=@(Get-PhysicalDisk)}catch{}
  try{$legacy=@(Get-CimInstance Win32_DiskDrive -Property Model,Index,PNPDeviceID,Size)}catch{}
  try{$smart=@(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -Property InstanceName,PredictFailure -OperationTimeoutSec 3)}catch{}
  $drives=if($physical.Count){$physical}else{$legacy}
  foreach($drive in $drives){
    $disk=$null
    if($physical.Count){
      $row=@{name=$drive.FriendlyName;type=[string]$drive.MediaType;health=[string]$drive.HealthStatus}
      $status=@($drive.OperationalStatus|ForEach-Object {[string]$_})
      $row.failed=[bool]($status -match '^(Lost Communication|Non-Recoverable Error|Failed|Predictive Failure)$')
      $row.warning=[bool]($status -match '^(Degraded|Stressed|Error|Abnormal|Supporting Entity in Error)$')
      if([string]$drive.DeviceId -match '^\d+$'){
        $candidate=@($legacy|Where-Object {$_.Index -eq [int]$drive.DeviceId -and $_.Model -eq $drive.FriendlyName -and [math]::Abs([double]$_.Size-[double]$drive.Size) -lt 16MB})
        if($candidate.Count -eq 1){$disk=$candidate[0]}
      }
      try{
        $stats=$drive | Get-StorageReliabilityCounter -ErrorAction Stop
        if($null -ne $stats.Wear -and $row.type -eq 'SSD'){$row.wear=[double]$stats.Wear}
        $row.uncorrected=($stats.ReadErrorsUncorrected -gt 0 -or $stats.WriteErrorsUncorrected -gt 0)
      }catch{}
    }else{
      $row=@{name=$drive.Model};$disk=$drive
    }
    if($disk){
      $row.number=[int]$disk.Index
      if($disk.PNPDeviceID){
        $match=@($smart|Where-Object {$_.InstanceName -match ('^'+[regex]::Escape($disk.PNPDeviceID)+'(_[0-9]+)?$')})
        if($match.Count -eq 1 -and $null -ne $match[0].PredictFailure){$row.predict=[bool]$match[0].PredictFailure}
      }
    }
    $row
  }
}
function Read-Sample([string]$mode) {
  $result=@{mode=$mode}
  $script:sensorCache=@{}
  if($mode -in 'cpu','load'){try{$result.cpu=Read-Processor}catch{}}
  if($mode -in 'gpu','load'){try{$result.gpu=@(Read-Adapters)}catch{}}
  if($mode -eq 'storage'){try{$result.disks=@(Read-Drives)}catch{}}
  if($mode -eq 'load'){
    try{
      if(!$script:totalMemory){$script:totalMemory=(Get-CimInstance Win32_OperatingSystem -Property TotalVisibleMemorySize).TotalVisibleMemorySize*1KB}
      $memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -Property AvailableBytes
      if($script:totalMemory -gt 0 -and $null -ne $memory.AvailableBytes){
        $result.ram=[math]::Round(100*(1-([double]$memory.AvailableBytes/$script:totalMemory)),1)
      }
    }catch{}
    try{
      $result.disks=@(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Property Name,PercentIdleTime,CurrentDiskQueueLength | ForEach-Object {
        if($_.Name -match '^(\d+)(\s|$)' -and $null -ne $_.PercentIdleTime){
          @{number=[int]$Matches[1];busy=100-[math]::Min(100.0,[double]$_.PercentIdleTime);queue=$_.CurrentDiskQueueLength}
        }
      })
    }catch{}
  }
  return $result
}
if($Once){
  $reply=Read-Sample 'load'
  $reply.storage=@(Read-Drives)
  [Console]::WriteLine(($reply|ConvertTo-Json -Depth 6 -Compress))
}else{
  while($null -ne ($request=[Console]::ReadLine())){
    if($request -notin 'cpu','gpu','load','storage'){break}
    [Console]::WriteLine(((Read-Sample $request)|ConvertTo-Json -Depth 5 -Compress))
    [Console]::Out.Flush()
  }
}
