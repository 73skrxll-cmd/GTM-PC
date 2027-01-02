const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');
const {createDiagnostics,createPeakTracker,latency,rank,report,settingsUri,displays,baseline}=require('./diagnostics.cjs');

test('only recommend a real improvement for the particular output',()=>{
 const size={width:1920,height:1080};
 const [fast,standard,unknown]=displays([null,{width:0}, {...size,hz:60,primary:true,rates:[144,60,144,0,1,1e9]},
   {...size,hz:59,rates:[60]}, {...size,hz:1,rates:[120]}]);
 assert.deepEqual(fast.rates,[60,144]);assert.equal(fast.higher,144);assert.equal(fast.primary,true);
 assert.equal(standard.higher,null);assert.equal(unknown.hz,null);assert.equal(unknown.higher,null);
});
test('track peak pressure for one game session, including available physical memory at peak',()=>{
 const track=createPeakTracker(),game=[{pid:45,name:'Game'}];
 const high={limit:100,used:95,available:4},low={limit:200,used:100,available:10};
 track.ingest(low,[]);track.ingest({...high,limit:0},game);assert.equal(track.read(),null);
 track.ingest(high,game);track.ingest(low,game);track.ingest(null,[]);
 assert.equal(track.read().ratio,.95);assert.equal(track.read().available,4);
 track.ingest(low,game);assert.equal(track.read().ratio,.5);
 track.ingest(high,game);track.ingest(low,[{pid:98,name:'Next'}]);assert.deepEqual(track.read().games,['Next']);
});
test('network median includes zero, jitter follows time order and no replies means no data',()=>{
 assert.equal(latency(null),null);
 assert.deepEqual(latency({address:'gateway',times:[null,null]}),{address:'gateway',received:0});
 assert.deepEqual(latency({address:'gateway',times:[0,8,null,2,4]}),{address:'gateway',received:4,median:3,jitter:16/3,loss:20});
 assert.equal(latency({times:[0]}).jitter,null);
});
test('RAM and sustained CPU exclude games, GTM and brief activity, including custom executables',()=>{
 const apps=['dota2','FortniteClient-Win64-Shipping','ROB RUN','GTM PC','discord','SearchIndexer','MsMpEng','chrome']
   .map((name,i)=>({name,cpu:15-i,ram:100*i,high:i===4?6:1,seen:10,pid:100+i,started:'639000000000000000',instances:1}));
 const data={seconds:30,idle:8,samples:10,apps};
 const result=rank(data,['Rob Run.exe']);
 assert.deepEqual(result.cpu.map(p=>p.name),['discord','SearchIndexer','MsMpEng','chrome']);
 assert.equal(result.ram[0].name,'chrome');assert.equal(result.indexer,10);
 assert.deepEqual(result.cpu.filter(r=>r.sustained).map(r=>r.name),['discord']);
 assert.ok(!result.cpu.find(r=>r.name==='MsMpEng').startup);
 assert.ok(!rank({...data,idle:2},['Rob Run.exe']).cpu.some(r=>r.sustained));
});
test('only known settings pages on eligible builds',()=>{
 for(const key of ['constructor','__proto__','https://invalid','rgb'])assert.equal(settingsUri(key,19045),null);
 assert.equal(settingsUri('display',19045),'ms-settings:display-advanced');
 assert.equal(settingsUri('rgb',22631),'ms-settings:personalization-lighting');
 assert.equal(settingsUri('quiet',19045),'ms-settings:quiethours');
 assert.equal(settingsUri('quiet',26100),'ms-settings:notifications');
 assert.equal(settingsUri('quiet',15063),null);assert.equal(settingsUri('display',NaN),null);
});
const now={render:{count:1,digest:'private-device'},capture:{count:0,digest:'private-empty'},link:{kind:'wifi',gateway:'192.0.2.1'},launchers:{steam:true,epic:false}};
const hardware={build:19045,version:'10',name:'private-name',serial:'private-id'};
test('TXT allows recognized labels and metrics only, compares endpoint identities independently of key order',()=>{
 const previous=baseline({...now,render:{digest:'private-device',count:1},capture:{count:1,digest:'private-previous'}});
 const text=report({previous,now,hardware,version:'0.28.0',manual:'ok',
   opt:{ok:true,tweakRecords:[{id:'transparency',items:[{original:false,current:'private-path'}]}],
    last:{report:[{id:'private-id',status:'applied'},{id:'game-mode',status:'restored',message:'private-message'}]}},
   history:{items:[{kind:'apply',status:'success',detail:'private-detail'}]},
   fps:{games:[{name:'private-name',average:125,low1:66}],benchmark:{runs:[{scene:'private-scene',seconds:60,average:113}]}},
   peak:{games:['private-path'],ratio:.95}});
 assert.doesNotMatch(text,/private|192\.0\.2/);assert.match(text,/Вывод звука — Обнаружено/);
 assert.match(text,/Микрофон — Изменилось/);assert.match(text,/вручную — Работает/);
 assert.match(text,/Активные изменения/);assert.match(text,/Возвращено/);assert.match(text,/125\.0 \/ 66\.0/);assert.match(text,/113\.0/);
});
test('IPC enforces origin, target, version and preview identity, handles cancelled saves and closes safely',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-check-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const filePath=path.join(directory,'report.txt');
 const handlers={},calls=[],opened=[],control=new AbortController();
 let canceled=true,busy=false;
 const service=createDiagnostics({platform:'win32',app:{getPath:()=>directory,getVersion:()=>'0.28.0'},
   ipcMain:{handle:(name,fn)=>{handlers[name]=fn}},dialog:{showSaveDialog:async()=>({canceled,filePath})},
   getWindow:()=>null,shell:{openExternal:async url=>opened.push(url)},system:async()=>hardware,
   trusted:e=>e===1,readSignal:control.signal,optimizer:{isRunning:()=>busy,status:async()=>({ok:true})},
   fps:{status:async()=>({})},activities:{list:async()=>({})},peaks:createPeakTracker(),
   execute:(exe,args,opts,done)=>{calls.push(args[args.indexOf('-Mode')+1]);assert.equal(opts.windowsHide,true);done(null,JSON.stringify(now))}});
 const read=handlers['diagnostics:read'],action=handlers['diagnostics:report'],settings=handlers['diagnostics:settings'];
 assert.throws(()=>read(0,'overview'));await assert.rejects(read(1,'network','invalid'));await assert.rejects(read(1,'baseline'));
 await assert.rejects(settings(1,'display','11'));await assert.rejects(settings(1,'chrome','10'));assert.equal(opened.length,0);
 await settings(1,'quiet','10');assert.deepEqual(opened,['ms-settings:quiethours']);
 assert.equal(await service.beforeChange(),true);assert.deepEqual(calls,['baseline']);
 assert.doesNotMatch(await fs.readFile(path.join(directory,'diagnostic-before.json'),'utf8'),/192\.0\.2/);
 await Promise.all([read(1,'overview'),read(1,'overview')]);await read(1,'overview');
 assert.deepEqual(calls,['baseline','overview']);
 busy=true;await assert.rejects(action(1,'preview'));busy=false;
 const first=await action(1,'preview','ok');const second=await action(1,'preview','fail');
 await assert.rejects(action(1,'save',first.id));
 assert.deepEqual(await action(1,'save',second.id),{saved:false});await assert.rejects(fs.stat(filePath));
 canceled=false;assert.deepEqual(await action(1,'save',second.id),{saved:true});
 assert.equal(await fs.readFile(filePath,'utf8'),'\uFEFF'+second.text);
 control.abort();assert.throws(()=>read(1,'overview'));
});
const win=process.platform==='win32';
const pwsh=win?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
const worker=path.join(__dirname,'diagnostics.ps1');
const options={timeout:45000,encoding:'utf8',windowsHide:true,...(win?{env:windowsPowerShellEnvironment()}:{})};
test('diagnostic worker parses and display interop compiles',{skip:!pwsh},()=>{
 const code="$ErrorActionPreference='Stop'; $e=$null; $null=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path './electron/diagnostics.ps1'),[ref]$null,[ref]$e); if($e){throw $e[0]}; Add-Type -Path './electron/displays.cs'; if($env:OS -eq 'Windows_NT'){ $null=[GtmDisplays]::Read() }; 'checked'";
 assert.match(execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{...options,cwd:path.resolve(__dirname,'..')}),/checked/);
});
test('Windows read-only diagnostics run without network probes or system changes',{skip:!win},()=>{
 const run=mode=>JSON.parse(execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',worker,'-Mode',mode],options).replace(/^\uFEFF/,''));
 const result=run('overview');assert.ok(Array.isArray(result.displays));assert.ok(Array.isArray(result.memory.volumes));
 assert.equal(result.link?.gateway,undefined);assert.ok(Array.isArray(run('extras').rgb));
 const load=run('background');assert.ok(load.seconds>=30);assert.ok(Array.isArray(load.apps));
});

test('process details require a recent visible row and an exact executable, signature and shell actions are separate',async()=>{
 const handlers={},opened=[],requests=[];
 const proc={name:'discord',pid:42,started:'639000000000000000',instances:1,seen:9,high:8,cpu:8,ram:550};
 let file='C:\\Apps\\discord.exe';
 createDiagnostics({platform:'win32',app:{},ipcMain:{handle:(name,fn)=>handlers[name]=fn},
   shell:{showItemInFolder:value=>opened.push(value),openExternal:value=>opened.push(value)},
   system:async()=>({build:19045}),readSignal:new AbortController().signal,trusted:event=>event===1,
   fps:{gameNames:async()=>[]},execute:(program,args,opts,done)=>{
     const mode=args[args.indexOf('-Mode')+1];
     requests.push(mode);
     if(mode!=='background')assert.deepEqual(args.slice(-4),['-ProcessId','42','-StartTicks',proc.started]);
     done(null,JSON.stringify(mode==='background'?{apps:[proc],seconds:30,idle:8,samples:10}:{file,status:'Valid',publisher:'Test'}));
   }});
 const act=handlers['diagnostics:process'],data=await handlers['diagnostics:read'](1,'background');
 assert.throws(()=>act(0,'signature',42,data.at));
 for(const args of [['location',43,data.at],['run',42,data.at],['signature',42,1]])await assert.rejects(act(1,...args));
 assert.equal((await act(1,'signature',42,data.at)).status,'Valid');assert.deepEqual(opened,[]);
 await act(1,'location',42,data.at);await act(1,'startup',42,data.at);
 assert.deepEqual(opened,[file,'ms-settings:startupapps']);
 file='C:\\Apps\\different.exe';
 await assert.rejects(act(1,'location',42,data.at));assert.equal(opened.length,2);
});
