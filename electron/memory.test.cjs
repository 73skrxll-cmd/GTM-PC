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
   'Win32_PhysicalMemory' {
    @{Manufacturer='A';PartNumber='A1';Capacity=16GB;Speed=3200;ConfiguredClockSpeed=2666;SerialNumber='private-serial'}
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
 assert.deepEqual(system.memory,[
  {manufacturer:'A',partNumber:'A1',configuredSpeed:2666,speed:3200,capacityGiB:16},
  {manufacturer:'B',partNumber:'B1',configuredSpeed:2666,speed:2666,capacityGiB:8}
 ]);
});
