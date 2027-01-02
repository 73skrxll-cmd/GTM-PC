const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');
const report=async memory=>(await import('../shared/memory.mjs')).memoryReport({memory});

test('memory summary uses every configured rate and compares each module only with its own speed',async()=>{
 const result=await report([
  {manufacturer:'Kingston  ',partNumber:'  KF432C16 ',capacityGiB:16,configuredSpeed:2666,speed:3200},
  {configuredSpeed:2666,speed:2667}
 ]);
 assert.equal(result.detail,'2666 МТ/с · 2 модуля');
 assert.ok(result.slower);
 assert.equal(result.modules[0].model,'Kingston KF432C16');
 assert.equal(result.modules[0].capacity,16);
 assert.deepEqual(result.modules.map(m=>m.slower),[true,false]);
 const mixed=await report([{configuredSpeed:2666,speed:2666},{configuredSpeed:3600,speed:3200}]);
 assert.match(mixed.detail,/Разные скорости/);
 assert.equal(mixed.slower,false);
});

test('unknown or incomplete speed never falls back to nominal or another module and never triggers BIOS advice',async()=>{
 const result=await report([{configuredSpeed:3200},{speed:3200}]);
 assert.doesNotMatch(result.detail,/3200/);
 assert.equal(result.slower,false);
 assert.equal(result.modules[1].configured,null);
 for(const invalid of [0,null,undefined,65535,4294967295,NaN,-1,'2400',2.4]){
  const missing=await report([{speed:invalid,configuredSpeed:invalid}]);
  assert.equal(missing.modules[0].configured,null);
  assert.equal(missing.modules[0].speed,null);
 }
 assert.deepEqual((await report()).modules,[]);
});

const pwsh=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('production hardware query returns per-module data without serial numbers', {skip:!pwsh},()=>{
 const script=`
 $ErrorActionPreference='Stop'
 function Get-PhysicalDisk {}
 function Get-CimInstance($ClassName,$Property) {
  switch($ClassName){
   'Win32_OperatingSystem' {@{BuildNumber=19045;LastBootUpTime=(Get-Date).AddHours(-1)}}
   'Win32_Processor' {@{Architecture=9}}
   'Win32_ComputerSystem' {@{TotalPhysicalMemory=24GB}}
   'Win32_PhysicalMemoryArray' {@{Use=3;MemoryDevices=4;MaxCapacityEx=67108864}}
   'Win32_LogicalDisk' {@{DeviceID='D:';Size=200GB;FreeSpace=10GB;VolumeSerialNumber='private-serial'}}
   'Win32_PhysicalMemory' {
    @{Manufacturer='A';PartNumber='A1';FormFactor=8;SMBIOSMemoryType=26;DataWidth=64;TotalWidth=64;Capacity=16GB;Speed=3200;ConfiguredClockSpeed=2666;SerialNumber='private-serial'}
    @{Manufacturer='B';PartNumber='B1';Capacity=8GB;Speed=2666;ConfiguredClockSpeed=2666;SerialNumber='private-serial'}
   }
  }
 }
 & '${path.join(__dirname,'hardware.ps1').replaceAll("'","''")}'
 `;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  env:process.platform==='win32'?windowsPowerShellEnvironment():process.env,timeout:30000,encoding:'utf8'
 });
 const system=JSON.parse(raw.replace(/^\uFEFF/,''));
 assert.doesNotMatch(raw,/private-serial/);
 assert.equal(system.slots,2);
 assert.equal(system.memorySlots,4);assert.equal(system.memoryLimitGB,64);
 assert.equal(system.volumes[0].free,10);assert.equal(system.volumes[0].size,200);assert.equal(system.volumes[0].drive,'D:');
 assert.deepEqual(system.memory,[
  {manufacturer:'A',partNumber:'A1',configuredSpeed:2666,speed:3200,capacityGiB:16,form:8,kind:26,ecc:false},
  {manufacturer:'B',partNumber:'B1',configuredSpeed:2666,speed:2666,capacityGiB:8,form:0,kind:0,ecc:false}
 ]);
});

test('Windows enclosure classification ignores power, docking stations and serials, with fallback on missing WMI', {skip:!pwsh},()=>{
 const script=`
 $ErrorActionPreference='Stop'
 function Get-PhysicalDisk {}
 function Get-CimInstance($ClassName,$Property) {
  switch($ClassName){
   'Win32_OperatingSystem' {@{BuildNumber=22631;LastBootUpTime=(Get-Date).AddHours(-1)}}
   'Win32_Processor' {@{Architecture=9}}
   'Win32_ComputerSystem' {@{TotalPhysicalMemory=8GB;PCSystemType=$fixture.pc;Model=$fixture.model}}
   'Win32_SystemEnclosure' {
      if($fixture.fail){throw 'Provider unavailable'}
      @{ChassisTypes=$fixture.types;SerialNumber='private-serial'}
   }
   'Win32_Battery' {@{BatteryStatus=2}}
  }
 }
 foreach($fixture in @(
   @{types=@(3);pc=2},@{types=@(12,10);pc=1},@{types=@(31)},@{types=@(32)},
   @{types=@(13)},@{types=@(35)},@{types=@(2);pc=2},@{pc=1;fail=1},@{pc=0},
   @{types=@(30);pc=2},@{types=@(9,7)},@{types=@(3);model='Virtual Machine'},
   @{types=@(3);pc=1;model='Computer All-in-One'},@{pc=1;model='NUC12WSKi7'},
   @{types=@(3);model='ThinkPad T14'},@{types=@(12,10);pc=2},@{types=@(3);pc=1},@{types=@(13,35)}
 )){
  & '${path.join(__dirname,'hardware.ps1').replaceAll("'","''")}'
 }
 `;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  env:process.platform==='win32'?windowsPowerShellEnvironment():process.env,timeout:30000,encoding:'utf8'
 });
 assert.doesNotMatch(raw,/private-serial/);
 assert.deepEqual(raw.trim().split(/\r?\n/).map(line=>JSON.parse(line).deviceType),[
  'unknown','unknown','laptop','laptop','all-in-one','mini-pc','laptop','desktop','unknown','unknown','unknown','unknown',
  'all-in-one','mini-pc','unknown','laptop','desktop','unknown'
 ]);
});
