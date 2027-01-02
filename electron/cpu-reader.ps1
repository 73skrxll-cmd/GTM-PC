# Only the fixed, packaged script and pinned, verified assembly bytes run here.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function Get-CpuTemperature($sensors) {
  $temps=@($sensors | Where-Object {
    [string]$_.SensorType -eq 'Temperature' -and $null -ne $_.Value -and $_.Value -ge 1 -and $_.Value -le 135
  })
  foreach($label in 'CPU Package','Core (Tdie)','Core (Tctl/Tdie)','CPU (Tctl/Tdie)','CPU Die (average)','Core Max','CPU Core Max','CCDs Max (Tdie)','CCDs Average (Tdie)','Core Average','CPU Cores'){
    $found=@($temps | Where-Object { $_.Name -eq $label })
    if($found.Count -eq 1){return @{value=[Math]::Round([double]$found[0].Value,1);sensor=$label}}
  }
  $cores=@($temps|Where-Object {$_.Name -match '^(?:(?:CPU |P-|E-)?Core #?\d+|CCD\d+ \(Tdie\))$'})
  if($cores.Count){
    $max=($cores|Measure-Object -Property Value -Maximum).Maximum
    return @{value=[Math]::Round([double]$max,1);sensor='Core Max'}
  }
}
function Open-CpuMonitor($root,$manifest){
  # Load from verified byte arrays, with no assembly lookup in writable directories.
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Reflection;
public static class GtmCpuLibraries {
    static readonly Dictionary<string, Assembly> loaded = new Dictionary<string, Assembly>();
    static GtmCpuLibraries() {
        AppDomain.CurrentDomain.AssemblyResolve += (s,e) => {
            Assembly a;
            return loaded.TryGetValue(e.Name,out a) ? a : null;
        };
    }
    public static void Register(byte[] bytes) {
        Assembly a = Assembly.Load(bytes);
        loaded[a.FullName] = a;
    }
}
'@
  foreach($file in $manifest.PSObject.Properties){
    $bytes=[IO.File]::ReadAllBytes([IO.Path]::Combine($root,$file.Name))
    $digest=[Security.Cryptography.SHA256]::Create()
    try{$hash=[BitConverter]::ToString($digest.ComputeHash($bytes)).Replace('-','')}finally{$digest.Dispose()}
    if($hash -ne $file.Value){throw 'Invalid CPU library'}
    [GtmCpuLibraries]::Register($bytes)
  }
  $computer=[LibreHardwareMonitor.Hardware.Computer]::new()
  $computer.IsCpuEnabled=$true
  $computer.Open()
  return $computer
}
# Only the fixed, signed installer shipped with this build may run. Keep the
# file locked against modification through startup and check its actual exit code.
function Install-CpuDriver($root,$sha){
  $file=[IO.Path]::Combine($root,'PawnIO_setup.exe')
  $handle=[IO.File]::OpenRead($file)
  try{
    if((Get-FileHash -InputStream $handle -Algorithm SHA256).Hash -ne $sha -or
       (Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'Valid'){throw 'Invalid installer'}
    $setup=Start-Process -FilePath $file -ArgumentList '-install','-silent' -PassThru -Wait
    return $setup.ExitCode
  }finally{$handle.Dispose()}
}
function Send-CpuReading($pipeName,$owner,$root,$manifest,$setupHash){
  $parent=[Diagnostics.Process]::GetProcessById($owner)
  $null=$parent.Handle
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$pipeName,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous,[Security.Principal.TokenImpersonationLevel]::Identification)
  $computer=$null
  try{
    $pipe.Connect(5000)
    $writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false))
    $writer.AutoFlush=$true
    if($setupHash){
      try{$exitCode=Install-CpuDriver $root $setupHash}
      catch{$writer.WriteLine('{"error":"signature"}');return}
      if($exitCode -eq 3010){$writer.WriteLine('{"error":"reboot"}');return}
      if($exitCode -ne 0){$writer.WriteLine('{"error":"setup"}');return}
      $writer.WriteLine('{"installed":true}')
    }
    try{$computer=Open-CpuMonitor $root $manifest}
    catch{$writer.WriteLine('{"error":"library"}');return}
    $devices=@($computer.Hardware | Where-Object { [string]$_.HardwareType -eq 'Cpu' })
    if($devices.Count -ne 1){$writer.WriteLine('{"error":"package"}');return}
    while(!$parent.HasExited -and $pipe.IsConnected){
      # Only a one-byte "sample" request. EOF, timeout or parent exit ends the worker.
      $buffer=New-Object byte[] 1
      $read=$pipe.ReadAsync($buffer,0,1)
      # Do not keep polling a sensor in the background. EOF or owner exit
      # closes the approved session even after long periods on another tab.
      while(!$read.Wait(30000)){if($parent.HasExited){return}}
      if($read.Result -ne 1 -or $buffer[0] -ne 1 -or $parent.HasExited){break}
      $devices[0].Update()
      $t=Get-CpuTemperature ($devices[0].Sensors)
      if(!$t){
        Start-Sleep -Milliseconds 250
        $devices[0].Update()
        $t=Get-CpuTemperature ($devices[0].Sensors)
      }
      if(!$t){$t=@{value=$null}}
      $writer.WriteLine(($t|ConvertTo-Json -Compress))
    }
  }finally{
    if($computer){$computer.Close()}
    $pipe.Dispose()
    $parent.Dispose()
  }
}
