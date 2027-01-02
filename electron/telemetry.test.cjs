const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {execFileSync,spawn}=require('node:child_process');
const {diskCondition,snapshot,createTelemetry}=require('./telemetry.cjs');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const pwsh=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('SSD life tiers use remaining endurance, with safety warnings taking precedence. HDD has no wear percentage',()=>{
 const ssd={health:'Healthy',type:'SSD'};
 for(const [wear,grade] of [[0,'excellent'],[9,'excellent'],[10,'normal'],[79,'normal'],[80,'poor'],[94,'poor'],[95,'critical'],[100,'critical'],[106,'critical'],[null,'normal'],[-1,'normal']]){
  assert.equal(diskCondition({...ssd,wear}).grade,grade);
 }
 assert.equal(diskCondition({type:'HDD',wear:99,health:'Healthy'}).grade,'normal');
 assert.equal(diskCondition({type:'SSD',wear:0}).grade,'unknown');
 assert.equal(diskCondition({type:'HDD',predict:true}).grade,'critical');
 assert.equal(diskCondition({...ssd,wear:1,health:'Warning'}).grade,'poor');
 assert.equal(diskCondition({...ssd,uncorrected:true,wear:0}).grade,'poor');
 assert.equal(diskCondition({...ssd,wear:1,predict:true}).grade,'critical');
 assert.equal(diskCondition({}).grade,'unknown');
 const result=snapshot({disks:[{...ssd,wear:1,serial:'secret'},{type:'HDD',predict:true}]},'storage');
 assert.doesNotMatch(JSON.stringify(result),/secret|serial|wear|%/);
 assert.equal(result.disks.length,2);
});
test('unknowns never masquerade as zero, invented CPU temperature or an idle display adapter',()=>{
 const reading=snapshot({cpu:{temp:0,load:0,peak:98,mhz:0},gpu:[{name:'a',temp:6553.5,load:101},{name:'b',temp:72,load:0}],ram:null},'load');
 assert.deepEqual([reading.cpu.temp,reading.cpu.mhz,reading.cpu.load,reading.ram],[null,null,0,null]);
 assert.equal(reading.gpu[0].temp,null);assert.equal(reading.gpu[0].load,null);
 assert.equal(reading.gpu[1].temp,72);
 assert.equal(snapshot({},'cpu').cpu.load,null);
});
test('bottleneck labels and graphs use the same uninterrupted five samples. No diagnosis from one spike or a time gap',async()=>{
 const {assess}=await import('../shared/load-analysis.mjs');
 const sample=(values,step=3000)=>values.map((value,i)=>({at:100+i*step,value}));
 const high=sample([98,98,85,100,98]);
 assert.equal(assess(high).status,'pressure');
 assert.deepEqual(assess(high).values,high.map(p=>p.value));
 assert.equal(assess(high,90,false).status,'busy');
 assert.equal(assess(high,99).status,'observed');
 assert.equal(assess(sample([95,96,98,99,63])).status,'observed');
 assert.equal(assess(sample([35,48,42,37,96])).status,'observed');
 assert.equal(assess(sample([98,98,null,100,98])).status,'sampling');
 assert.equal(assess(sample([98,98,98,100,null])).status,'missing');
 assert.equal(assess(sample([98,98,98,100,99],12000)).status,'sampling');
 assert.equal(assess(sample([98,98,98,100,99],1000)).status,'sampling');
});
test('one pipe handles concurrent calls, only fixed commands, idle and shutdown both release the worker',async()=>{
 const controller=new AbortController(),workers=[];
 const reader=createTelemetry({app:{isPackaged:false},signal:controller.signal,idleMs:35,launch:(_cmd,args,opts)=>{
  assert.ok(opts.windowsHide);assert.ok(args.at(-1).endsWith('telemetry.ps1'));
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){this.killed=true}});
  child.stdin.on('data',chunk=>{
   const mode=chunk.toString().trim();
   if(mode==='gpu')return;
   setImmediate(()=>{child.stdout.write('{"mode":"');child.stdout.write(mode+'","cpu":{"mhz":4430}}\r\n')});
  });
  workers.push(child);return child;
 }});
 await assert.rejects(reader.read('arbitrary'),/проверка/);
 assert.equal(workers.length,0);
 const a=reader.read('cpu'),b=reader.read('cpu'),c=reader.read('storage');
 assert.equal(a,b);assert.equal((await a).cpu.mhz,4430);assert.deepEqual((await c).disks,[]);
 assert.equal(workers.length,1);
 await new Promise(resolve=>setTimeout(resolve,70));assert.ok(workers[0].killed);
 const stuck=reader.read('gpu');controller.abort();
 await assert.rejects(stuck,/ответили/);assert.ok(workers[1].killed);
});
const env=process.platform==='win32'?windowsPowerShellEnvironment():process.env;
test('production CPU, GPU and SMART readers with independent providers, unit conversion and no device paths',{skip:!pwsh},()=>{
 const fake=`
 $ErrorActionPreference='Stop'
 function Get-CimInstance($ClassName,$Namespace,$Property,$Filter,$OperationTimeoutSec){
   switch($ClassName){
     'Win32_Processor' {[pscustomobject]@{MaxClockSpeed=3600}}
     'Win32_PerfFormattedData_Counters_ProcessorInformation' {
       [pscustomobject]@{Name='_Total';PercentProcessorTime=63;PercentProcessorPerformance=125}
       [pscustomobject]@{Name='0,0';PercentProcessorTime=98}
     }
     'Sensor' {
       [pscustomobject]@{Identifier='/amdcpu/0/temperature/1';Name='Core (Tctl/Tdie)';Value=62}
       [pscustomobject]@{Identifier='/gpunvidia/0/temperature/1';Name='GPU Core';Value=51}
     }
     'Win32_OperatingSystem' {[pscustomobject]@{TotalVisibleMemorySize=16MB}}
     'Win32_PerfFormattedData_PerfOS_Memory' {[pscustomobject]@{AvailableBytes=4GB}}
     'Win32_VideoController' {[pscustomobject]@{Name='GPU';PNPDeviceID='private'}}
     'Win32_PerfFormattedData_PerfDisk_PhysicalDisk' {[pscustomobject]@{Name='0 C:';PercentIdleTime=12;CurrentDiskQueueLength=3}}
     'Win32_DiskDrive' {[pscustomobject]@{Model='Test HDD';Index=1;PNPDeviceID='private-drive';Size=200GB}}
     'MSStorageDriver_FailurePredictStatus' {[pscustomobject]@{InstanceName='private-drive_0';PredictFailure=$true}}
   }
 }
 function Get-PhysicalDisk {
   [pscustomobject]@{DeviceId='0';FriendlyName='Test SSD';MediaType='SSD';HealthStatus='Healthy'}
   [pscustomobject]@{DeviceId='1';FriendlyName='Test HDD';MediaType='HDD';HealthStatus='Healthy';Size=200GB}
 }
 function Get-StorageReliabilityCounter {process{if($_.DeviceId -eq '1'){throw 'denied'};[pscustomobject]@{Wear=7}}}
 Add-Type -Path '${path.join(__dirname,'adapter-telemetry.cs').replaceAll("'","''")}'
 & '${path.join(__dirname,'telemetry.ps1').replaceAll("'","''")}' -Once
 `;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(fake,'utf16le').toString('base64')],{timeout:30000,env,encoding:'utf8'});
 assert.doesNotMatch(raw,/private/);
 const data=JSON.parse(raw.replace(/^\uFEFF/,''));
 assert.equal(data.cpu.mhz,4500);assert.equal(data.cpu.temp,62);assert.equal(data.cpu.peak,98);
 assert.equal(data.gpu[0].temp,51);assert.equal(data.ram,75);assert.equal(data.disks[0].busy,88);
 assert.equal(diskCondition(data.storage[0]).grade,'excellent');
 assert.equal(diskCondition(data.storage[1]).grade,'critical');
});
test('production sampler starts, reads and stops with optional hardware counters',{skip:!pwsh,timeout:65000},async t=>{
 const controller=new AbortController();
 t.after(()=>controller.abort());
 const reader=createTelemetry({app:{isPackaged:false},signal:controller.signal,timeoutMs:30000,
  launch:(_path,args,opts)=>spawn(pwsh,process.platform==='win32'?args:args.filter(v=>!['-WindowStyle','Hidden'].includes(v)),{...opts,env})});
 const data=await reader.read('load');
 assert.ok(Number.isFinite(data.at));assert.ok(!data.cpu.temp||data.cpu.temp<=135);
 assert.ok(Array.isArray((await reader.read('storage')).disks));
});
test('game measurement is bracketed by matching foreground frames, independent of game switches and bounded to 60 seconds',async t=>{
 const controller=new AbortController();
 t.after(()=>controller.abort());
 let now=Date.now(),reads=0;
 const game=require('./game-load.cjs').createGameLoad({signal:controller.signal,now:()=>now,read:async mode=>{
  assert.equal(mode,'load');reads++;return {at:now+100};
 }});
 let n=0;
 async function feed(change={}){
  now+=2000;n++;
  const at=new Date(now).toISOString();
  game.observe({phase:'watching',updatedAt:at,sessions:[{id:'one',name:'Game',gameId:'test',alive:true,focused:true,foregroundOnly:true,
   span:'alpha',chainKey:'one',count:n*200,sumMs:n*2000,lastAt:at,...change}]});
  await new Promise(resolve=>setImmediate(resolve));
 }
 await feed();assert.equal(reads,0);
 game.begin();await feed({focused:false});assert.equal(reads,0);
 await feed();await feed();assert.equal(game.status().samples[0].fps,100);
 await feed({span:'beta'});await feed({chainKey:'two'});await feed({id:'another-game'});
 await feed({foregroundOnly:false});await feed({focused:false});await feed();
 assert.equal(game.status().activeMs,2000);
 for(let i=0;i<32;i++)await feed();
 assert.equal(game.status().activeMs,60000);
 assert.equal(game.status().phase,'complete');
 const last=reads;await feed();assert.equal(reads,last);
 game.begin();await feed();await feed({alive:false});
 assert.equal(game.status().phase,'partial');
 assert.equal(game.status().samples.length,0);
});
test('load correlations need repeated low-FPS intervals and a different pattern during normal play',async()=>{
 const {gameAnalysis}=await import('../shared/load-analysis.mjs');
 const make=n=>Array.from({length:16},(_,i)=>({fps:i<n?40:121,point:{cpu:{load:i<n?95:31,peak:99},ram:i===0?null:93,
  gpu:[{name:'Video',load:99}],disks:[{number:0,busy:100,queue:0}]}}));
 assert.deepEqual(gameAnalysis(make(1)).matches,[]);
 assert.deepEqual(gameAnalysis(make(3)).matches.map(m=>m.name),['Процессор']);
 const missing=make(3);missing[2].point.cpu.load=null;
 assert.deepEqual(gameAnalysis(missing).matches,[]);
 assert.equal(gameAnalysis([{fps:100,point:{disks:[]}},{fps:120,point:{disks:[]}}]).median,110);
});
test('upgrade advice covers full volumes, module shape and limits, soldered/nonreplaceable devices and repeated game dips',async()=>{
 const {recommendations}=await import('../shared/upgrade.mjs');
 const ram={kind:26,form:12,configuredSpeed:3200,capacityGiB:8};
 const system={deviceType:'laptop',memory:[ram],memorySlots:2,ram:8,slots:1,memoryLimitGB:32,board:'B550',cpu:'CPU',gpu:['NVIDIA GeForce GTX 1660 SUPER'],volumes:[{drive:'C:',size:220,free:2,system:true}]};
 const samples=Array.from({length:30},(_,i)=>({fps:i<6?45:126,point:{cpu:{load:40,peak:58,temp:60},gpu:[{name:system.gpu[0],load:i<6?99:55}],ram:59,disks:[]}}));
 const game={samples,phase:'complete',name:'Test'};
 const cards=(data={},measure=game,health)=>recommendations({...system,...data},measure,health).cards;
 const get=(id,data,measure,health)=>cards(data,measure,health).find(c=>c.id===id);
 assert.match(get('ram').title,/8 ГБ DDR4 SO-DIMM/);
 assert.equal(get('space').action,'storage');
 assert.ok(get('settings'));assert.ok(!get('graphics'));
 for(const patch of [{memorySlots:1},{memorySlots:undefined},{memoryLimitGB:8},{memory:[{...ram,form:14}]},{memory:[{...ram,kind:35}]},{memory:[{...ram,ecc:true}]},{deviceConflict:true}]){
  assert.doesNotMatch(get('ram',patch)?.title||'',/Добавьте/);
 }
 const desktop={deviceType:'desktop'};
 assert.ok(get('graphics',desktop));
 const rig={...desktop,board:'B450M-HDV R4.0'};
 assert.match(get('gpu-model',rig,null).reason,/6 ГБ/);
 assert.match(get('board',rig,null).reason,/4-контактный/);
 assert.ok(!get('gpu-model',rig,game));
 assert.ok(!get('board',{...rig,deviceType:'laptop'},null));
 assert.ok(!get('gpu-model',{...rig,deviceConflict:true},null));
 for(const deviceType of ['all-in-one','laptop','mini-pc','unknown'])assert.ok(!get('graphics',{deviceType}));
 assert.ok(!get('graphics',{...desktop,deviceConflict:true}));
 assert.ok(!get('graphics',{...desktop,board:''}));
 assert.ok(!get('graphics',desktop,{...game,phase:'partial'}));
 assert.ok(!get('graphics',desktop,{...game,samples:samples.map(s=>({...s,fps:120}))}));
 const bad=cards(desktop,game,{disks:[{name:'SSD',grade:'critical'}]});
 assert.equal(bad[0].id,'backup');assert.ok(!bad.some(c=>['space','graphics'].includes(c.id)));
 const cpu={...game,samples:samples.map((s,i)=>({...s,point:{...s.point,cpu:{load:i<6?99:60,peak:82},gpu:[{name:system.gpu[0],load:52}]}}))};
 assert.ok(!get('processor',system,cpu));assert.match(get('processor',desktop,cpu).check,/BIOS.*VRM/);
 assert.ok(!get('space',{volumes:[{drive:'C:',size:240,free:100}]}));
});
test('automatic analysis reads only active foreground games and stops after a minute or opt-out',async()=>{
 let time=Date.now(),count=0;
 const ctrl=new AbortController();
 const g=require('./game-load.cjs').createGameLoad({signal:ctrl.signal,now:()=>time,read:async()=>{count++;return {at:time+5}}});
 async function emit(focused,id='one'){
  time+=2000;
  const stamp=new Date(time).toISOString();
  g.auto({phase:'watching',updatedAt:stamp,sessions:[{alive:true,focused,id,gameId:id,foregroundOnly:true,chainKey:'a',span:'one',lastAt:stamp,count:Math.floor(time/10),sumMs:time}]});
  await new Promise(resolve=>setImmediate(resolve));
 }
 await emit(false);assert.equal(count,0);
 await emit(true);await emit(false);await emit(true);
 assert.equal(g.status().activeMs,0);
 for(let i=0;i<32;i++)await emit(true);
 assert.equal(g.status().phase,'complete');const done=count;
 await emit(true);assert.equal(count,done);
 await emit(true,'two');assert.equal(g.status().session,'two');assert.equal(g.status().activeMs,0);
 g.reset();assert.equal(g.status().phase,'idle');ctrl.abort();await emit(true);assert.equal(g.status().phase,'idle');
});
test('built-in CPU reader accepts only valid package/core values and uses a pinned library set',{skip:!pwsh},()=>{
 const {reading}=require('./cpu-monitor.cjs');
 for(const sensor of ['CPU Package','Core (Tctl/Tdie)','Core (Tdie)'])assert.equal(reading(JSON.stringify({sensor,value:66})).temp,66);
 for(const msg of ['','bad','{"sensor":"GPU Core","value":79}','{"sensor":"CPU Package","value":0}','{"sensor":"Core Max","value":155}'])assert.equal(reading(msg),null);
 const command=`$ErrorActionPreference='Stop'
 . '${path.join(__dirname,'cpu-reader.ps1').replaceAll("'","''")}'
 $src=@([pscustomobject]@{SensorType='Temperature';Name='GPU Core';Value=72},[pscustomobject]@{SensorType='Clock';Name='CPU Package';Value=70},[pscustomobject]@{SensorType='Temperature';Name='Core (Tdie)';Value=69})
 $val=Get-CpuTemperature $src
 if($val.value -ne 69){throw 'Mixed sensors'}
 if(Get-CpuTemperature ($src+$src)){throw 'Multiple packages'}
 $cores=@([pscustomobject]@{SensorType='Temperature';Name='CPU Core #1';Value=56},[pscustomobject]@{SensorType='Temperature';Name='CPU Core #2';Value=67},[pscustomobject]@{SensorType='Temperature';Name='Distance to TjMax';Value=89})
 if((Get-CpuTemperature $cores).value -ne 67){throw 'Wrong core selection'}
 [Console]::WriteLine('PASS')`;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{timeout:30000,env,encoding:'utf8'});
 assert.match(raw,/PASS/);
});
test('HWiNFO accepts only a fresh CPU sensor with a valid index and unit',{skip:!pwsh},()=>{
 const command=`$ErrorActionPreference='Stop'
 $tokens=$null;$errors=$null
 $ast=[Management.Automation.Language.Parser]::ParseFile('${path.join(__dirname,'telemetry.ps1').replaceAll("'","''")}',[ref]$tokens,[ref]$errors)
 $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Read-HwInfoTable'},$true)
 Invoke-Expression $fn.Extent.Text
 $map=[IO.MemoryMappedFiles.MemoryMappedFile]::CreateNew([NullString]::Value,1024)
 $v=$map.CreateViewAccessor()
 try{
  $v.Write(0,0x53695748);$v.Write(4,2);$v.Write(12,[DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
  $v.Write(20,44);$v.Write(24,264);$v.Write(28,1);$v.Write(32,308);$v.Write(36,316);$v.Write(40,1)
  $v.Write(308,1);$v.Write(312,0);$v.Write(592,[double]59.3)
  foreach($e in @{52='CPU [#0]';320='CPU Package';576='C'}.GetEnumerator()){
    $bytes=[Text.Encoding]::ASCII.GetBytes($e.Value)
    for($i=0;$i -lt $bytes.Length;$i++){$v.Write(($e.Key+$i),$bytes[$i])}
  }
  if((Read-HwInfoTable $v).temp -ne 59.3){throw 'Missing temperature'}
  $v.Write(312,1)
  if(Read-HwInfoTable $v){throw 'Out of bounds'}
  $v.Write(312,0);$v.Write(12,[long]0)
  if(Read-HwInfoTable $v){throw 'Stale'}
 }finally{$v.Dispose();$map.Dispose()}
 [Console]::WriteLine('PASS')`;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{timeout:30000,env,encoding:'utf8'});
 assert.match(raw,/PASS/);
});
test('bundled CPU setup checks the pinned bytes and signature, handles reboot and never installs in tests',{skip:!pwsh},()=>{
 const command=`$ErrorActionPreference='Stop'
 . '${path.join(__dirname,'cpu-reader.ps1').replaceAll("'","''")}'
 $dir=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
 $null=New-Item $dir -ItemType Directory
 $file=Join-Path $dir 'PawnIO_setup.exe'
 [IO.File]::WriteAllText($file,'non-executable fixture')
 $sha=(Get-FileHash -LiteralPath $file).Hash
 $script:trusted=$false;$script:calls=0
 function Get-AuthenticodeSignature($LiteralPath){
  if($LiteralPath -ne $file){throw 'Wrong target'}
  [pscustomobject]@{Status=$(if($script:trusted){'Valid'}else{'NotSigned'})}
 }
 function Start-Process($FilePath,$ArgumentList,[switch]$PassThru,[switch]$Wait){
  if($FilePath -ne $file -or ($ArgumentList -join ' ') -ne '-install -silent' -or !$Wait -or !$PassThru){throw 'Unexpected setup command'}
  $script:calls++;[pscustomobject]@{ExitCode=3010}
 }
 try{
  foreach($trustedFlag in $false,$true){
   $script:trusted=$trustedFlag
   $expected=if($trustedFlag){'incorrect'}else{$sha}
   try{Install-CpuDriver $dir $expected;throw 'Invalid installer accepted'}catch{if($_.Exception.Message -ne 'Invalid installer'){throw}}
  }
  if($script:calls -or (Install-CpuDriver $dir $sha) -ne 3010 -or $script:calls -ne 1){throw 'Invalid installer result'}
 }finally{Remove-Item -LiteralPath $file;Remove-Item -LiteralPath $dir}
 [Console]::WriteLine('PASS')`;
 const raw=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{timeout:30000,env,encoding:'utf8'});
 assert.match(raw,/PASS/);
});
