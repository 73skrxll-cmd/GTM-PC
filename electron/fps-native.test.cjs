const {test}=require('node:test'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const pwsh=process.platform==='win32'?require('./windows-powershell.cjs').windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('production collector compiles; parses real CSV fields, filters processes and selects one swapchain',{skip:!pwsh},()=>{
 const source=path.join(__dirname,'fps-native.cs').replaceAll("'","''");
 const command=`$ErrorActionPreference='Stop';Add-Type -Path '${source}';$c=[GTMFpsCollector]::new([string[]]@('cs2.exe'),[string[]]@('cs2'),[string[]]@('Counter-Strike 2'));$c.Feed('Application,ProcessID,SwapChainAddress,Runtime,msBetweenPresents');$c.Feed('chrome.exe,999999,0x1,DXGI,10');$c.Feed('cs2.exe,999999,0x1,DXGI,1000');1..100|ForEach-Object{$c.Feed('cs2.exe,999999,0x1,DXGI,10')};1..3|ForEach-Object{$c.Feed('cs2.exe,999999,0x2,DXGI,50')};$c.Feed('cs2.exe,999999,0x1,DXGI,NaN');$c.Feed('cs2.exe,999999,0x1,DXGI,0.02');$c.Feed('cs2.exe,999999,0x1,DXGI,0.085');$rows=@($c.Snapshot($true));if($rows.Count -ne 1 -or $rows[0].count -ne 100 -or $rows[0].sumMs -ne 1000 -or !$rows[0].partialEnd -or $c.InvalidRows -ne 3 -or $rows[0].rejected -ne 2 -or $null -ne $rows[0].PSObject.Properties['peakFps']){throw 'Incorrect native aggregation'};$c.Dispose();$tokens=$null;$errors=$null;[Management.Automation.Language.Parser]::ParseFile('${path.join(__dirname,'fps-worker.ps1').replaceAll("'","''")}',[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){throw ($errors|Out-String)};'Native aggregation and worker syntax OK'`;
 const output=execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',timeout:45000});assert.match(output,/Native aggregation and worker syntax OK/);
});
test('official pinned PresentMon can start and stop a uniquely named Windows ETW capture',{skip:process.platform!=='win32'||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1'},()=>{
 const spec=require('../shared/presentmon.json'),binary=path.join(__dirname,'../assets/presentmon/PresentMon.exe');assert.equal(crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex'),spec.sha256);
 const session='GTMPC-FPS-'+crypto.randomUUID().replaceAll('-','');
 try{execFileSync(binary,['--session_name',session,'--process_name','gtm-ci-no-game.exe','--timed','1','--terminate_after_timed','--output_stdout','--v1_metrics','--qpc_time','--no_track_gpu','--no_track_input','--no_track_display','--no_console_stats'],{encoding:'utf8',timeout:20000,windowsHide:true})}
 finally{try{execFileSync(binary,['--session_name',session,'--terminate_existing_session','--no_console_stats'],{timeout:10000,windowsHide:true,stdio:'ignore'})}catch{}}
});
test('production Windows worker stops its own ETW session on stop and heartbeat expiry',{skip:process.platform!=='win32'||process.env.LAGOPHONE_WINDOWS_INTEGRATION!=='1',timeout:90000},async()=>{
 const fsp=require('node:fs/promises'),os=require('node:os'),{spawn}=require('node:child_process'),ps=require('./windows-powershell.cjs');
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 for(const mode of ['stop','heartbeat']){
  const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'gtm-fps-worker-test-'));
  const payload={directory,binary:path.join(__dirname,'../assets/presentmon/PresentMon.exe'),sessionName:'GTMPC-FPS-'+crypto.randomUUID().replaceAll('-',''),parentPid:process.pid,parentStartedAt:new Date(Date.now()-process.uptime()*1000).toISOString(),games:[{exe:'gtm-ci-no-game.exe',id:'ci-fixture',name:'CI fixture'}]};
  const heartbeat=path.join(directory,'heartbeat');await fsp.writeFile(heartbeat,'1');
  const timer=setInterval(()=>void fsp.writeFile(heartbeat,'1').catch(()=>{}),1000);
  const child=spawn(ps.windowsPowerShellExecutable(),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'fps-worker.ps1'),'-PayloadBase64',Buffer.from(JSON.stringify(payload)).toString('base64')],{windowsHide:true,env:ps.windowsPowerShellEnvironment(),stdio:'ignore'});
  let state;
  async function until(phase){for(let i=0;i<80;i++){try{state=JSON.parse(await fsp.readFile(path.join(directory,'state.json'),'utf8'));if(state.phase===phase)return;if(['error','needs-permission'].includes(state.phase))throw Error(JSON.stringify(state));}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e}await wait(200)}throw Error('Worker did not reach '+phase+': '+JSON.stringify(state))}
  try{await until('watching');assert.deepEqual(state.sessions,[]);
   clearInterval(timer);if(mode==='stop')await fsp.writeFile(path.join(directory,'stop'),'1');else await fsp.utimes(heartbeat,new Date(Date.now()-20000),new Date(Date.now()-20000));
   await until('stopped');for(let i=0;i<20&&child.exitCode===null;i++)await wait(100);assert.equal(child.exitCode,0,'Worker exits after '+mode);
   assert.throws(()=>execFileSync('logman.exe',['query',payload.sessionName,'-ets'],{windowsHide:true,stdio:'ignore'}),'Owned ETW session must be gone');
  }finally{clearInterval(timer);await fsp.writeFile(path.join(directory,'stop'),'1').catch(()=>{});if(child.exitCode===null){await wait(5000);if(child.exitCode===null)child.kill()}await fsp.rm(directory,{recursive:true,force:true})}
 }
});
test('production parent-process identity check works with a non-UTC local timezone',{skip:!pwsh},()=>{
 const validation=fs.readFileSync(path.join(__dirname,'fps-worker.ps1'),'utf8').split(/\r?\n/).find(line=>line.includes("throw 'Parent process changed'"));assert.ok(validation);
 const command=`$ErrorActionPreference='Stop';$parent=[Diagnostics.Process]::GetCurrentProcess();$p=[pscustomobject]@{parentStartedAt=$parent.StartTime.ToUniversalTime().ToString('o')};${validation};'Process identity OK'`;
 const output=execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',timeout:15000,env:{...process.env,TZ:'Europe/Minsk'}});assert.match(output,/Process identity OK/);
});

test('scene boundaries use QPC Present timestamps, skip menu/loading and retain the independent session',{skip:!pwsh},()=>{
 const source=path.join(__dirname,'fps-native.cs').replaceAll("'","''");
 const command=`$ErrorActionPreference='Stop'
 Add-Type -Path '${source}'
 $c=[GTMFpsCollector]::new([string[]]@('cs2.exe'),[string[]]@('cs2'),[string[]]@('Counter-Strike 2'))
 $c.Feed('Application,ProcessID,SwapChainAddress,msBetweenPresents,QPCTime')
 $c.Feed('cs2.exe,999999,0x1,10,1')
 $c.Feed('cs2.exe,999999,0x1,10,2')
 $session=$c.Snapshot($false)[0]
 $tick=[Diagnostics.Stopwatch]::Frequency
 $now=[Diagnostics.Stopwatch]::GetTimestamp()
 $start=[long](([datetime]::UtcNow.Ticks-621355968000000000L)/10000)+10000
 if($c.BeginScene('bad','another',$start,60)){throw 'Invalid target'}
 if($c.BeginScene('bad',$session.id,$start,90)){throw 'Invalid duration'}
 if(!$c.BeginScene('demo',$session.id,$start,60)){throw 'Cannot prepare benchmark'}
 # Reading the test-only bounds avoids any dependence on CI scheduling jitter.
 $bounds=[GTMFpsCollector].GetField('scene',[Reflection.BindingFlags]'Instance,NonPublic').GetValue($c)
 $base=$bounds.Start
 if($base -le $now -or $bounds.End-$base -ne 60*$tick){throw 'Wrong timing'}
 $c.Feed('cs2.exe,999999,0x1,30000,'+($base-$tick))
 $c.Feed('cs2.exe,999999,0x1,1000,'+($base+$tick/2))
 $c.Feed('cs2.exe,999999,0x1,0.02,'+($base+$tick))
 for($i=1;$i -le 6000;$i++){$c.Feed('cs2.exe,999999,0x1,10,'+($base+$i*$tick/100))}
 $c.Feed('cs2.exe,999999,0x1,9999,'+($base+70*$tick))
 $c.Feed('cs2.exe,999998,0x1,500,'+($base+$tick))
 $c.Feed('cs2.exe,999998,0x1,500,'+($base+2*$tick))
 $c.Feed('cs2.exe,999999,0x2,20,'+($base+$tick))
 $c.Feed('cs2.exe,999999,0x2,20,'+($base+2*$tick))
 $r=$c.SceneSnapshot()
 if($r.id -ne 'demo' -or $r.count -ne 6000 -or $r.sumMs -ne 60000 -or $r.rejected -ne 1 -or $r.done){throw 'Scene included unrelated data'}
 if($c.Snapshot($true)[0].count -ne 6004){throw 'Lost session data'}
 $c.CancelScene()
 if($null -ne $c.SceneSnapshot()){throw 'Scene still active'}
 if([Environment]::OSVersion.Platform -eq 'Win32NT'){
   $memory=[GTMFpsCollector]::MemorySample()
   if($memory.limit -le 0 -or $memory.used -le 0 -or $memory.available -lt 0){throw 'Invalid memory sample'}
 }
 $c.Dispose()
 'Timed intervals OK'`;
 const output=execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{timeout:30000,encoding:'utf8'});
 assert.match(output,/Timed intervals OK/);
});

test('foreground time excludes minimized and unfocused frames, preserves real 30 FPS and splits after changes',{skip:!pwsh},()=>{
 const command=`$ErrorActionPreference='Stop'
 Add-Type -Path './electron/fps-native.cs'
 $c=[GTMFpsCollector]::new([string[]]@('fortnite.exe'),[string[]]@('fortnite'),[string[]]@('Fortnite'))
 $c.Feed('Application,ProcessID,SwapChainAddress,msBetweenPresents,QPCTime')
 $tick=[Diagnostics.Stopwatch]::Frequency
 $n=[Diagnostics.Stopwatch]::GetTimestamp()
 function at($ms){return [long]($n+$ms*$tick/1000)}
 function frame($ms,$delta){$c.Feed('fortnite.exe,999999,0x1,'+$delta+','+(at $ms))}
 $c.ObserveWindow((at 0),999999,$true,$false)
 $c.ObserveWindow((at 100),999999,$true,$false)
 $c.ObserveWindow((at 120),999999,$true,$true)
 $c.ObserveWindow((at 200),999999,$true,$true)
 $c.ObserveWindow((at 220),222,$true,$false)
 $c.ObserveWindow((at 320),222,$true,$false)
 $c.ObserveWindow((at 340),999999,$true,$false)
 $c.ObserveWindow((at 460),999999,$true,$false)
 frame 20 10; frame 30 10; frame 70 10
 frame 160 33.333; frame 195 33.333; frame 280 33.333
 frame 350 280
 frame 380 33.333; frame 420 33.333
 $c.Feed('fortnite.exe,999999,0x1,33.333,invalid')
 $r=$c.Snapshot($false)[0]
 if($r.count -ne 4 -or [math]::Abs($r.sumMs-86.666) -gt .001 -or !$r.focused){throw 'Wrong focus intervals'}
 $c.ObserveWindow((at 470),999999,$false,$false)
 if($c.Snapshot($false)[0].focused){throw 'Hidden game still active'}
 $c.Split('fortnite')
 if($c.Snapshot($false)[0].alive){throw 'Old session was not sealed'}
 $c.Dispose()
 'Foreground OK'`;
 assert.match(execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:30000}),/Foreground OK/);
});
