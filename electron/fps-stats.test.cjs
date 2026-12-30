const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {metrics,cleanSession,publicSession,weekFor,createFpsStore}=require('./fps-stats.cjs');
const {detectGames,createFpsController}=require('./fps-controller.cjs');
const games=require('./fps-games.cjs');
function row(changes={}){return {id:'session-1',gameId:'fortnite',name:'Fortnite',startedAt:'2026-11-10T12:00:10Z',captureStartedAt:'2026-11-10T12:00:02Z',gameStartedAt:'2026-11-10T12:00:00Z',lastAt:'2026-11-10T12:10:00Z',endedAt:'2026-11-10T12:10:05Z',count:100,sumMs:1090,minMs:10,histogram:{100:99,1000:1},alive:false,...changes}}
test('FPS derives only from frame times: weighted average, slowest 1%',()=>{
 assert.deepEqual(metrics(row()),{average:100000/1090,low1:10,low01:null,frames:100});
 assert.equal(metrics(row({count:99})).low1,null);
 for(const value of [row({count:0}),row({minMs:0}),row({sumMs:NaN}),row({count:1.1})])assert.equal(metrics(value),null);
 assert.equal(metrics(row({histogram:{}})).low1,null);
});
test('duration uses actual game process lifetime; late or stopped captures are explicitly partial',()=>{
 const session=cleanSession(row());assert.equal(session.partialStart,false);
 assert.equal(publicSession(session).durationMs,605000);assert.equal(publicSession(session).partial,false);
 assert.equal(publicSession(cleanSession(row({captureStartedAt:'2026-11-10T12:03:00Z'}))).partial,true);
 assert.equal(publicSession(cleanSession(row({alive:true})),Date.parse('2026-11-10T12:11:00Z')).durationMs,660000);
 assert.equal(publicSession(cleanSession(row({gameStartedAt:null,partialEnd:true}))).partial,true);
 assert.equal(cleanSession(row({lastAt:'2026-11-01T00:00:00Z'})),null);
});
test('seven day history has gaps and averages by frame count/time, never imaginary zero-FPS days',()=>{
 const sessions=[cleanSession(row()),cleanSession(row({id:'session-2',count:100,sumMs:2000,minMs:20,histogram:{200:100}}))];
 const week=weekFor(sessions,'fortnite',new Date('2026-11-13T12:00:00Z'));assert.equal(week.length,7);
 const day=week.find(d=>d.date==='2026-11-10');assert.equal(day.average,200000/3090);assert.equal(day.sessions,2);assert.equal(day.durationMs,1210000);
 assert.equal(week.filter(d=>d.average===null).length,6);
});
test('store is empty at first launch; saves latest session plus history and marks interrupted collection',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-fps-test-')),file=()=>path.join(dir,'sessions.json');
 try{const store=createFpsStore(file);await store.load();assert.deepEqual(store.snapshot(),{games:[]});
 const now=new Date(),start=new Date(now-60000).toISOString();store.ingest([row({startedAt:start,gameStartedAt:start,lastAt:now.toISOString(),endedAt:null,alive:true})]);await store.save();
 const restored=createFpsStore(file);await restored.load();const game=restored.snapshot().games[0];assert.equal(game.name,'Fortnite');assert.equal(game.alive,false);assert.equal(game.partialEnd,true);assert.equal(game.frames,100);
 store.finish();assert.equal(store.snapshot().games[0].alive,false);
 assert.equal(JSON.stringify(store.snapshot()).includes('C:\\'),false);
 }finally{await fs.rm(dir,{recursive:true,force:true})}
});
test('game detection recognizes gameplay processes and ignores launchers, anti-cheat and other apps',()=>{
 const found=detectGames('"EpicGamesLauncher.exe","10","Console"\r\n"FortniteClient-Win64-Shipping.exe","123","Console"\r\n"chrome.exe","124","Console"\r\n"TslGame.exe","125","Console"',games);
 assert.deepEqual(found.map(g=>[g.name,g.pid]),[['Fortnite',123],['PUBG: BATTLEGROUNDS',125]]);
 assert.equal(detectGames('"EasyAntiCheat.exe","1"\n"cs2.exe","2"',games)[0].id,'cs2');
});
test('enabled collection waits for a recognized game, starts no capture in idle, disabled stops detection',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-fps-controller-'));let calls=0,spawns=0;
 const app={isPackaged:false,getPath:()=>dir};
 const controller=createFpsController({app,platform:'win32',detectInterval:20,runFile:(exe,args,opts,cb)=>{calls++;assert.ok(exe.endsWith('tasklist.exe'));cb(null,'"chrome.exe","12"')},spawnProcess:()=>{spawns++;throw Error('Capture started without a game')}});
 try{await controller.start();assert.equal((await controller.status()).enabled,true);assert.equal((await controller.status()).phase,'waiting-game');await new Promise(r=>setTimeout(r,70));assert.ok(calls>=2);assert.equal(spawns,0);
 await controller.setEnabled(false);const before=calls;await new Promise(r=>setTimeout(r,70));assert.equal(calls,before);assert.equal((await controller.status()).enabled,false);
 const restored=createFpsController({app,platform:'win32',runFile:()=>{throw Error('disabled detection')}});await restored.start();assert.equal((await restored.status()).enabled,false);await restored.stop();
 }finally{await controller.stop();await fs.rm(dir,{recursive:true,force:true})}
});
test('capture begins on recognized game only, stops at game exit, and resumes for a later session',{skip:!require('node:fs').existsSync(path.join(__dirname,'../assets/presentmon/PresentMon.exe'))},async()=>{
 const {EventEmitter}=require('node:events');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-fps-lifecycle-'));let running=false,spawns=0;const loops=[];
 const controller=createFpsController({app:{isPackaged:false,getPath:()=>dir},platform:'win32',detectInterval:20,runFile:(_exe,_args,_opts,cb)=>cb(null,running?'"cs2.exe","123"':'"EpicGamesLauncher.exe","12"'),spawnProcess:(_exe,args)=>{
  spawns++;const payload=JSON.parse(Buffer.from(args.at(-1),'base64').toString());const state=path.join(payload.directory,'state.json');
  const loop=setInterval(async()=>{try{const stop=await fs.readFile(path.join(payload.directory,'stop'),'utf8').then(()=>true,()=>false);await fs.writeFile(state,JSON.stringify({phase:stop?'stopped':'watching',sessions:[],updatedAt:new Date().toISOString()}));if(stop)clearInterval(loop)}catch{}},10);loops.push(loop);return new EventEmitter();
 }});
 const until=async condition=>{for(let i=0;i<100;i++){if(await condition())return;await new Promise(r=>setTimeout(r,20))}throw Error('Capture lifecycle timed out')};
 try{await controller.start();assert.equal(spawns,0);running=true;await until(()=>spawns===1);running=false;await until(async()=>((await controller.status()).phase==='waiting-game'));assert.equal(spawns,1);running=true;await until(()=>spawns===2);await controller.setEnabled(false);assert.equal((await controller.status()).enabled,false);const count=spawns;await new Promise(r=>setTimeout(r,60));assert.equal(spawns,count);
 }finally{await controller.stop();for(const loop of loops)clearInterval(loop);await fs.rm(dir,{recursive:true,force:true})}
});
test('new and old sessions expose no peak fields and reject corrupted intervals',()=>{
 for(const oldPeak of [99999,Infinity,-5,null,NaN,105.3]){
  const saved=cleanSession(row({peakFps:oldPeak,peakKind:'second',rejected:4}));
  const view=publicSession(saved);
  assert.equal(view.rejected,4);
  for(const name of ['maximum','peakFps','peakKind','minMs']){
    assert.ok(!Object.hasOwn(saved,name));assert.ok(!Object.hasOwn(view,name));
  }
  assert.deepEqual(cleanSession(JSON.parse(JSON.stringify(saved))),saved);
 }
 assert.equal(metrics(row({sumMs:1})),null);
 assert.deepEqual(metrics(row({minMs:undefined})),metrics(row()));
});
test('legacy 50,000 FPS spike is removed from the mean, weekly average and histogram',()=>{
 const bad=row({count:101,minMs:.02,sumMs:1090.02,histogram:{1:1,100:99,1000:1}});
 assert.deepEqual(metrics(bad),metrics(row()));
 const session=cleanSession(bad);
 assert.equal(session.rejected,1);
 assert.deepEqual(session.histogram,{100:99,1000:1});
 assert.deepEqual(cleanSession(session),session);
 assert.equal(weekFor([session],'fortnite',new Date('2026-11-13T10:00:00Z')).find(d=>d.sessions).average,100000/1090);
 assert.equal(metrics(row({minMs:.03,sumMs:3,histogram:{1:100}})),null);
 assert.equal(metrics(row({minMs:.03,sumMs:3,histogram:{}})),null);
 assert.equal(metrics(row({minMs:.02,histogram:{1:1,2:2,5:4,60:93}})).average,1000/6);
 assert.equal(metrics(row({count:100,minMs:.5,sumMs:50,histogram:{5:100}})).average,2000);
});
test('0.1% low requires 1000 intervals and uses the slowest subset without a peak FPS',()=>{
 const sample=metrics(row({count:2000,sumMs:20340,histogram:{100:1980,200:18,800:1,1000:1}}));
 assert.equal(sample.low01,2000/180);
 assert.equal(sample.low1,20000/540);
 assert.equal(Object.hasOwn(sample,'maximum'),false);
 assert.equal(metrics(row({count:999,sumMs:9990,histogram:{100:999}})).low01,null);
});
test('FPS checks the installed build before probing games or launching PresentMon',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-fps-compat-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const app={getPath:()=>dir};
 const file=path.join(dir,'fps-settings.json'),saved=JSON.stringify({enabled:true,custom:[]});
 await fs.writeFile(file,saved);
 for(const windowsBuild of [10240,14393,15063,19045,22000,26100,NaN]){
  let polls=0,workers=0;
  const controller=createFpsController({app,platform:'win32',windowsBuild,runFile:(_exe,_args,_opts,cb)=>{
   polls++;cb(null,'"chrome.exe","12"');
  },spawnProcess:()=>{workers++;throw Error('No game should be running')}});
  try{
   await controller.start();
   const state=await controller.status(),expected=windowsBuild>=15063;
   assert.equal(state.supported,expected,String(windowsBuild));
   assert.equal(state.enabled,expected);
   assert.equal(state.phase,expected?'waiting-game':'unavailable');
   if(!expected){
    assert.match(state.message,/15063/);
    assert.equal((await controller.setEnabled(true)).enabled,false);
    assert.equal((await controller.addGame('Example.exe')).supported,false);
    assert.equal(await fs.readFile(file,'utf8'),saved);
   }
   assert.equal(polls,expected?1:0);
   assert.equal(workers,0);
  }finally{await controller.stop()}
 }
});

test('scene test validates game, counts only its own interval, restores across restarts and can flag a bad run',async t=>{
 const {createBenchmark}=require('./fps-benchmark.cjs');
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-scene-'));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const file=()=>path.join(folder,'tests.json');
 const now=Date.now();
 const bench=createBenchmark(file,()=>now);
 const game={id:'cs2',name:'CS2',pid:42};
 const session={id:'a'.repeat(32),pid:42,gameId:game.id,name:'CS2',alive:true,lastAt:new Date(now).toISOString()};
 const capture={watching:true,directory:folder,sessions:[session],runningGames:[game]};
 const config={action:'start',gameId:game.id,scene:'Dust 2',profile:'До',seconds:60,context:{driver:'driver',power:'plan',graphics:'1440p',settings:['game-mode','game-mode','D:\\Games\\game.exe']}};
 for(const changes of [{gameId:'dota2'},{seconds:90},{scene:' '},{profile:'x'}])await assert.rejects(bench.request({...config,...changes},capture));
 for(const changes of [{watching:false},{sessions:[]},{sessions:[session,session]},{runningGames:[]},{runningGames:[game,{...game,pid:44}]}])await assert.rejects(bench.request(config,{...capture,...changes}));
 const {active}=await bench.request(config,capture);
 assert.equal(Date.parse(active.startedAt),now+10000);
 assert.deepEqual(active.context.settings,['game-mode']);
 const payload=JSON.parse(await fs.readFile(path.join(folder,'scene.json'),'utf8'));
 assert.deepEqual(payload,{sessionId:session.id,id:active.id,seconds:60,start:now+10000});
 await assert.rejects(bench.request(config,capture));
 await assert.rejects(bench.request({action:'clear'},capture));
 const snapshot={phase:'watching',sessions:[session],scene:{id:active.id,done:true,count:6000,sumMs:60000,histogram:{100:6000}}};
 await bench.observe({...snapshot,scene:{...snapshot.scene,id:'old'}});
 assert.equal(bench.snapshot().runs.length,0);
 await bench.observe(snapshot);await bench.observe(snapshot);
 assert.equal(bench.snapshot().active,null);
 await assert.rejects(fs.stat(path.join(folder,'scene.json')),{code:'ENOENT'});
 const restored=createBenchmark(file,()=>now);
 await restored.load();
 const [item]=restored.snapshot().runs;
 assert.equal(item.average,100);assert.equal(item.low01,100);assert.equal(item.low1,100);
 assert.equal(item.reason,'');assert.equal(item.id,active.id);
 await assert.rejects(restored.request({action:'discard',id:item.id,reason:''},capture));
 await restored.request({action:'discard',id:item.id,reason:'Сбой звука'},capture);
 await restored.request(config,capture);await restored.request({action:'cancel'},capture);
 await restored.request(config,capture);await restored.interrupt();
 assert.deepEqual(restored.snapshot().runs.map(r=>r.reason),['Сбор FPS прерван. Повторите тест.','Замер остановлен пользователем.','Сбой звука']);
 await restored.request({action:'clear'},capture);
 await restored.load();
 assert.equal(restored.snapshot().runs.length,0);
});

test('missing frames or interrupted capture cannot count as a full minute',()=>{
 const {sceneMetrics}=require('./fps-benchmark.cjs');
 const scene={count:6000,sumMs:60000,histogram:{100:6000}};
 assert.equal(sceneMetrics(scene,60).average,100);
 assert.equal(sceneMetrics(scene,120),null);
 assert.equal(sceneMetrics({...scene,sumMs:65000},60),null);
 assert.equal(sceneMetrics({...scene,histogram:{}},60),null);
 assert.equal(sceneMetrics({...scene,count:1e6},60),null);
});

test('first minute of active play, no mixed frames at change, scoped comparison and persistence',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-auto-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=()=>path.join(dir,'fps-foreground.json');
 const store=createFpsStore(file),now=Date.now();
 const make=(id,age,ms=60000,rate=100,gameId='cs2')=>row({id,gameId,foregroundOnly:true,alive:true,focused:true,startedAt:new Date(now-age).toISOString(),
   lastAt:new Date(now-age+ms).toISOString(),endedAt:null,sumMs:ms,count:ms*rate/1000,histogram:{[Math.ceil(10000/rate)]:ms*rate/1000}});
 store.ingest([make('old',350000,30000),make('old',350000,30000)]);
 const check=(id='cs2',s=store)=>s.snapshot().games.find(g=>g.gameId===id).comparison;
 assert.equal(check().before,null);
 store.ingest([make('old',350000),make('dota',340000,70000,30,'dota2')]);
 assert.equal(check().before.average,100);
 assert.equal(check('dota2').before.average,30);
 store.mark(['cs2'],now-220000);
 store.ingest([make('old',350000,170000,50),make('next',210000,30000,125)]);
 assert.equal(check().elapsed,30000);
 assert.equal(check().after,null);
 assert.equal(check('dota2').changedAt,null);
 store.ingest([make('next',210000,60000,125)]);
 assert.equal(check().after.average,125);
 store.ingest([make('next',210000,90000,80)]);
 assert.equal(check().after.average,125);
 await store.save();
 const reloaded=createFpsStore(file);await reloaded.load();
 assert.equal(check('cs2',reloaded).before.average,100);
 assert.equal(check('cs2',reloaded).after.average,125);
 reloaded.mark(['*'],now-100000);
 assert.equal(check('cs2',reloaded).after,null);
 assert.equal(check('dota2',reloaded).before.average,30);
 reloaded.ingest([make('newgame',80000,60000,70,'pubg')]);
 assert.equal(check('pubg',reloaded).before,null);
 assert.equal(check('pubg',reloaded).after.average,70);
});
test('failed, cancelled, unchanged, skipped or rolled back operations cannot trigger an FPS comparison',()=>{
 const {changedSettings}=require('./fps-stats.cjs');
 const ok={ok:true,report:[{status:'applied'}]};
 for(const value of [null,{...ok,ok:false},{...ok,noChanges:true},{...ok,cancelled:true},{ok:true,report:[{status:'skipped'}]},{ok:false,restored:true,report:[{status:'restored'}]}])assert.equal(changedSettings(value),false);
 assert.equal(changedSettings(ok),true);assert.equal(changedSettings({ok:true,report:[{status:'restored'}]}),true);
});

test('game icon survives restart without storing the executable path or arbitrary URLs',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-icon-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=()=>path.join(dir,'fps-foreground.json'),store=createFpsStore(file);
 const icon='data:image/png;base64,iVBORw0KGgoAAA==';
 store.ingest([row({location:'C:\\Games\\Fortnite.exe',foregroundOnly:true})]);
 for(const value of ['file:///private.png','https://invalid.example/img','data:image/svg+xml;base64,aA==',icon.repeat(700)]){
   store.setIcon('fortnite',value);assert.equal(store.hasIcon('fortnite'),false);
 }
 store.setIcon('fortnite',icon);
 await store.save();
 assert.doesNotMatch(await fs.readFile(file(),'utf8'),/Fortnite\.exe/);
 const restored=createFpsStore(file);
 await restored.load();
 assert.equal(restored.snapshot().games[0].icon,icon);
});
