# Return only short vendor codes. PnP instance paths can contain serials.
function Vendor-Code($id) {
  $match=[regex]::Match([string]$id,'(?i)(?:VEN|VID)_[a-f0-9]{4}')
  if($match.Success){return $match.Value.ToUpperInvariant()}
}
$os=Get-CimInstance Win32_OperatingSystem
$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1
$pc=Get-CimInstance Win32_ComputerSystem
# Prefer the SMBIOS enclosure over AC/battery status. A UPS also looks like a battery.
function Get-DeviceType($computer) {
  if($computer.Model -match 'Virtual Machine|VMware|VirtualBox|KVM|QEMU|Parallels Virtual'){return 'unknown'}
  $types=@()
  try {
    $types=@(Get-CimInstance Win32_SystemEnclosure -Property ChassisTypes -ErrorAction Stop |
      ForEach-Object {$_.ChassisTypes} | Where-Object {$_ -gt 2 -and $_ -ne 12}) # ignore docks
  } catch {}
  $mobile=$types | Where-Object {$_ -in @(8,9,10,14,31,32)}
  $desktop=$types | Where-Object {$_ -in @(3,4,5,6,7,13,15,16,24,35,36)}
  if($mobile -and $desktop){return 'unknown'}
  if($mobile){return 'laptop'}
  if($desktop){return 'desktop'}
  if(!$types.Count){
    if($computer.PCSystemType -eq 2){return 'laptop'}
    if($computer.PCSystemType -in @(1,3)){return 'desktop'}
  }
  return 'unknown'
}
$board=Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
$architecture=if(![Environment]::Is64BitOperatingSystem){'x86'}elseif($cpu.Architecture -eq 12){'arm64'}elseif($cpu.Architecture -eq 9){'x64'}else{'unknown'}
$controllers=@(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue)
$ram=@(Get-CimInstance Win32_PhysicalMemory -Property Manufacturer,PartNumber,Capacity,ConfiguredClockSpeed,Speed -ErrorAction SilentlyContinue)
$disk=@()
try {
  $disk=@(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {
    @{name=$_.FriendlyName;manufacturer=$_.Manufacturer;type=[string]$_.MediaType;size=[math]::Round($_.Size/1GB)}
  })
} catch {}
if(!$disk.Count){
  $disk=@(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue | ForEach-Object {
    @{name=$_.Model;manufacturer=$_.Manufacturer;type='';size=[math]::Round($_.Size/1GB)}
  })
}
$pnp=@(Get-CimInstance Win32_PnPEntity -Property PNPClass,Name,PNPDeviceID,CompatibleID,ConfigManagerErrorCode,Present -ErrorAction SilentlyContinue |
  Where-Object {$_.Present -ne $false -and $_.ConfigManagerErrorCode -notin @(22,45)})
$missing=@($pnp | Where-Object {$_.ConfigManagerErrorCode -eq 28})
$gpuVendors=@(
  foreach($controller in $controllers){Vendor-Code $controller.PNPDeviceID}
  foreach($device in $missing){if($device.CompatibleID -match '^PCI\\CC_03'){Vendor-Code $device.PNPDeviceID}}
)
$network=@(
  Get-CimInstance Win32_NetworkAdapter -ErrorAction SilentlyContinue | Where-Object {$_.PhysicalAdapter -and $_.PNPDeviceID -match '^(PCI|USB|SD|ACPI)\\'} |
    ForEach-Object {@{name=$_.Name;vendor=$_.Manufacturer;hardwareId=(Vendor-Code $_.PNPDeviceID)}}
  foreach($device in $missing){
    if($device.CompatibleID -match '^PCI\\CC_02'){@{name=$device.Name;hardwareId=(Vendor-Code $device.PNPDeviceID)}}
  }
)
@{
  demo=$false;version=$(if([int]$os.BuildNumber -ge 22000){'11'}else{'10'});os=$os.Caption;build=$os.BuildNumber;architecture=$architecture
  cpu=$cpu.Name;cores=$cpu.NumberOfCores;threads=$cpu.NumberOfLogicalProcessors
  gpu=@($controllers | ForEach-Object {$_.Name});gpuVendors=@($gpuVendors | Select-Object -Unique)
  gpuDrivers=@($controllers | Where-Object {$_.DriverVersion -and $_.AdapterCompatibility -match 'NVIDIA|AMD|Advanced Micro|Intel' -and $_.InstalledDisplayDrivers -notmatch 'BasicDisplay'} |
    ForEach-Object {@{name=$_.Name;version=$_.DriverVersion}})
  board=$board.Product;vendor=$board.Manufacturer;boardVersion=$board.Version
  network=$network
  audio=@(Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object {@{name=$_.Name}})
  bluetooth=@($pnp | Where-Object {$_.PNPClass -eq 'Bluetooth' -and $_.PNPDeviceID -like 'USB*'} | ForEach-Object {@{name=$_.Name;hardwareId=(Vendor-Code $_.PNPDeviceID)}})
  manufacturer=$pc.Manufacturer;model=$pc.Model;deviceType=(Get-DeviceType $pc)
  ram=[math]::Round($pc.TotalPhysicalMemory/1GB);slots=$ram.Count
  memory=@($ram | ForEach-Object {
    @{manufacturer=$_.Manufacturer;partNumber=$_.PartNumber;capacityGiB=[math]::Round($_.Capacity/1GB,2)
      configuredSpeed=$_.ConfiguredClockSpeed;speed=$_.Speed}
  })
  disks=$disk;uptime=[math]::Floor(((Get-Date)-$os.LastBootUpTime).TotalHours)
} | ConvertTo-Json -Depth 4 -Compress
