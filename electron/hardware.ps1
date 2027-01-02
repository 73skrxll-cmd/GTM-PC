# Return only short vendor codes. PnP instance paths can contain serials.
function Vendor-Code($id) {
  $match=[regex]::Match([string]$id,'(?i)(?:VEN|VID)_[a-f0-9]{4}')
  if($match.Success){return $match.Value.ToUpperInvariant()}
}
$ErrorActionPreference='Stop'
$WarningPreference='SilentlyContinue'
$unavailable=@{}
function Read-Source($key,[scriptblock]$read) {
  # Buffer the whole result: partial output followed by a provider error is unsafe.
  try { $rows=@(& $read); return $rows }
  catch { $unavailable[$key]=$true }
}
$os=Read-Source 'os' { Get-CimInstance Win32_OperatingSystem }
$cpu=Read-Source 'cpu' { Get-CimInstance Win32_Processor | Select-Object -First 1 }
$pc=Read-Source 'computer' { Get-CimInstance Win32_ComputerSystem }
$types=@(Read-Source 'enclosure' {
  Get-CimInstance Win32_SystemEnclosure -Property ChassisTypes |
    ForEach-Object {$_.ChassisTypes} | Where-Object {$_ -gt 2 -and $_ -ne 12}
})
# A docking station, a UPS and the current power source do not identify a laptop.
function Get-DeviceType {
  $model=[string]$pc.Model
  if($model -match 'Virtual Machine|VMware|VirtualBox|KVM|QEMU|Parallels Virtual'){return 'unknown'}
  $mobile=$types | Where-Object {$_ -in @(8,9,10,14,31,32)}
  $fixed=$types | Where-Object {$_ -in @(3,4,5,6,7,13,15,16,24,35)}
  $aio=13 -in $types -or $model -match '\b(all[ -]?in[ -]?one|aio)\b'
  $mini=35 -in $types -or $model -match '\b(mini[ -]?pc|nuc[0-9][a-z0-9]*|nuc|minisforum|beelink)\b'
  $portable=$mobile -or $pc.PCSystemType -eq 2 -or $model -match '\b(laptop|notebook|thinkpad|elitebook|probook|macbook|vivobook|zenbook)\b'
  $stationary=$fixed -or $pc.PCSystemType -in @(1,3) -or $aio -or $mini -or $model -match '\b(desktop|tower)\b'
  if(($portable -and $stationary) -or ($aio -and $mini)){
    $script:deviceConflict=$true
    return 'unknown'
  }
  if($types.Count -and !$mobile -and !$fixed){return 'unknown'}
  if($portable){return 'laptop'}
  if($aio){return 'all-in-one'}
  if($mini){return 'mini-pc'}
  if($stationary){return 'desktop'}
  return 'unknown'
}
$deviceConflict=$false
$deviceType=Get-DeviceType
$board=Read-Source 'board' { Get-CimInstance Win32_BaseBoard | Select-Object -First 1 }
$bios=$null
try{$bios=(Get-CimInstance Win32_BIOS -Property SMBIOSBIOSVersion | Select-Object -First 1).SMBIOSBIOSVersion}catch{}
$architecture=if(![Environment]::Is64BitOperatingSystem){'x86'}elseif($cpu.Architecture -eq 12){'arm64'}elseif($cpu.Architecture -eq 9){'x64'}else{'unknown'}
$controllers=@(Read-Source 'gpu' { Get-CimInstance Win32_VideoController })
$ram=@(Read-Source 'memory' { Get-CimInstance Win32_PhysicalMemory -Property Manufacturer,PartNumber,Capacity,ConfiguredClockSpeed,Speed,FormFactor,SMBIOSMemoryType,DataWidth,TotalWidth })
$memorySlots=$null
$limitGB=$null
try{
 $arrays=@(Get-CimInstance Win32_PhysicalMemoryArray | Where-Object {$_.Use -eq 3})
 if($arrays.Count -eq 1){
  $memorySlots=[int]$arrays[0].MemoryDevices
  $maxKB=if($arrays[0].MaxCapacityEx -gt 0){$arrays[0].MaxCapacityEx}else{$arrays[0].MaxCapacity}
  if($maxKB -gt 0 -and $maxKB -lt 2147483648){$limitGB=[math]::Floor($maxKB/1MB)}
 }
}catch{}
$volumes=@(Read-Source 'volumes' {
 Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -Property DeviceID,Size,FreeSpace | ForEach-Object {
  if($_.DeviceID -match '^[A-Z]:$' -and $_.Size -gt 0 -and $null -ne $_.FreeSpace){
   @{drive=$_.DeviceID;size=[math]::Round($_.Size/1GB,2);free=[math]::Round($_.FreeSpace/1GB,2);system=$_.DeviceID -eq $env:SystemDrive}
  }
 }
})
$disk=@()
try {
  $disk=@(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {
    @{name=$_.FriendlyName;manufacturer=$_.Manufacturer;type=[string]$_.MediaType;size=$(if($_.Size){[math]::Round($_.Size/1GB)})}
  })
} catch {}
if(!$disk.Count){
  $disk=@(Read-Source 'disks' { Get-CimInstance Win32_DiskDrive | ForEach-Object {
    @{name=$_.Model;manufacturer=$_.Manufacturer;type='';size=$(if($_.Size){[math]::Round($_.Size/1GB)})}
  } })
}
$pnp=@(Read-Source 'pnp' { Get-CimInstance Win32_PnPEntity -Property PNPClass,Name,PNPDeviceID,CompatibleID,ConfigManagerErrorCode,Present |
  Where-Object {$_.Present -ne $false -and $_.ConfigManagerErrorCode -notin @(22,45)} })
$missing=@($pnp | Where-Object {$_.ConfigManagerErrorCode -eq 28})
$gpuVendors=@(
  foreach($controller in $controllers){Vendor-Code $controller.PNPDeviceID}
  foreach($device in $missing){if($device.CompatibleID -match '^PCI\\CC_03'){Vendor-Code $device.PNPDeviceID}}
)
$network=@(
  Read-Source 'network' { Get-CimInstance Win32_NetworkAdapter | Where-Object {$_.PhysicalAdapter -and $_.PNPDeviceID -match '^(PCI|USB|SD|ACPI)\\'} |
    ForEach-Object {@{name=$_.Name;vendor=$_.Manufacturer;hardwareId=(Vendor-Code $_.PNPDeviceID)}} }
  foreach($device in $missing){
    if($device.CompatibleID -match '^PCI\\CC_02'){@{name=$device.Name;hardwareId=(Vendor-Code $device.PNPDeviceID)}}
  }
)
$build=0
[void][int]::TryParse([string]$os.BuildNumber,[ref]$build)
if($build -lt 10240){$unavailable.os=$true}
if(!$cpu.Name){$unavailable.cpu=$true}
if(!$pc.TotalPhysicalMemory){$unavailable.ram=$true}
if(!$board.Product){$unavailable.board=$true}
if(!$ram.Count){$unavailable.memory=$true}
if(!$disk.Count){$unavailable.disks=$true}
if(!$controllers.Count){$unavailable.gpu=$true}
$boot=$null
try { $boot=$os.LastBootUpTime.ToUniversalTime().ToString('o') }catch{}
@{
  demo=$false;version=$(if($build -ge 22000){'11'}elseif($build -ge 10240){'10'});os=$os.Caption;build=$os.BuildNumber;architecture=$architecture
  bios=$bios;cpu=$cpu.Name;cores=$cpu.NumberOfCores;threads=$cpu.NumberOfLogicalProcessors
  gpu=@($controllers | ForEach-Object {$_.Name});gpuVendors=@($gpuVendors | Select-Object -Unique)
  gpuDrivers=@($controllers | Where-Object {$_.DriverVersion -and $_.AdapterCompatibility -match 'NVIDIA|AMD|Advanced Micro|Intel' -and $_.InstalledDisplayDrivers -notmatch 'BasicDisplay'} |
    ForEach-Object {@{name=$_.Name;version=$_.DriverVersion}})
  board=$board.Product;vendor=$board.Manufacturer;boardVersion=$board.Version
  network=$network
  audio=@(Read-Source 'audio' { Get-CimInstance Win32_SoundDevice | ForEach-Object {@{name=$_.Name}} })
  bluetooth=@($pnp | Where-Object {$_.PNPClass -eq 'Bluetooth' -and $_.PNPDeviceID -like 'USB*'} | ForEach-Object {@{name=$_.Name;hardwareId=(Vendor-Code $_.PNPDeviceID)}})
  manufacturer=$pc.Manufacturer;model=$pc.Model;deviceType=$deviceType;deviceConflict=$deviceConflict
  ram=$(if($pc.TotalPhysicalMemory){[math]::Round($pc.TotalPhysicalMemory/1GB)});slots=$(if($ram.Count){$ram.Count})
  memory=@($ram | ForEach-Object {
    @{manufacturer=$_.Manufacturer;partNumber=$_.PartNumber;capacityGiB=$(if($_.Capacity){[math]::Round($_.Capacity/1GB,2)})
      configuredSpeed=$_.ConfiguredClockSpeed;speed=$_.Speed
      form=[int]$_.FormFactor;kind=[int]$_.SMBIOSMemoryType;ecc=($_.TotalWidth -gt $_.DataWidth -and $_.DataWidth -gt 0)}
  })
  memorySlots=$memorySlots;memoryLimitGB=$limitGB;volumes=$volumes;disks=$disk;bootAt=$boot
  uptime=$(if($boot){[math]::Floor(((Get-Date)-$os.LastBootUpTime).TotalHours)})
  unavailable=@($unavailable.Keys)
} | ConvertTo-Json -Depth 4 -Compress
