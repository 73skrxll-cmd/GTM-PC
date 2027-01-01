const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {compare,createSystemHistory}=require('./system-history.cjs');
const {createHardwareReader}=require('./hardware-state.cjs');
const {confirmedChange,saveReport}=require('./change-effects.cjs');
const {createFpsStore}=require('./fps-stats.cjs');
test('every desktop module parses before packaging',async()=>{
 const {Script}=require('node:vm');
 const {wrap}=require('node:module');
 for(const name of await fs.readdir(__dirname)){
   if(!name.endsWith('.cjs')||name.endsWith('.test.cjs'))continue;
   const source=await fs.readFile(path.join(__dirname,name),'utf8');
   new Script(wrap(source),{filename:name});
 }
});
async function sandbox(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-stage-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return name=>path.join(dir,name);
}
test('real readings, partial provider failure, no implicit demo, previous values only for display',async()=>{
 let time=10,data={demo:false,cpu:'Real CPU',gpu:['AMD'],memory:[{configuredSpeed:3200}],version:'11',unavailable:[]};
 const system=createHardwareReader({read:async()=>{if(!data)throw Error('offline');return data},now:()=>time++});
 assert.equal((await system()).readState,'ready');
 data={demo:false,cpu:'Real CPU',gpu:[],version:'11',unavailable:['gpu','memory']};
 const partial=await system(true);
 assert.equal(partial.readState,'partial');
 assert.equal(partial.cpu,'Real CPU');
 assert.deepEqual(partial.previous.gpu,{text:'AMD',at:10});
 assert.equal(partial.previous.memory.text,'3200');
 assert.deepEqual(partial.gpu,[]);
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 assert.ok(!buildDriverCatalog(partial,'11').some(c=>c.id==='gpu'));
 assert.ok(!buildDriverCatalog({...partial,deviceConflict:true,board:'B450',vendor:'ASRock'},'11').some(c=>c.id==='chipset'));
 for(data of [null,{demo:true}]){
   const bad=await system(true);
   assert.equal(bad.readState,'error');assert.equal(bad.demo,false);
   assert.equal(bad.cpu,undefined);assert.equal(bad.previous.cpu.text,'Real CPU');
   assert.deepEqual(buildDriverCatalog(bad,'11'),[]);
 }
});
const baseline={schema:1,snapshots:{},events:[]};
const initial={apps:[{name:'Editor',version:'1',path:'private-path'},{name:'Editor',version:'2'}],
  startup:[],updates:[{name:'KB1234'}],graphics:[{name:'Video card',version:'5.0'}],
  power:[{name:'scheme',version:'00000000-0000-0000-0000-000000000001'}]};
test('no events on baseline, outage, partial recovery or reordered installs; rolling week and safe snapshots',()=>{
 const first=compare(baseline,initial,100,'startup');
 assert.deepEqual(first.missing,[]);
 assert.equal(first.next.events.length,0);
 assert.doesNotMatch(JSON.stringify(first),/private-path/);
 const second=compare(first.next,{...initial,apps:undefined,graphics:[],startup:[{name:'Messenger'}]},200,'action');
 assert.deepEqual(second.missing,['apps','graphics']);
 assert.equal(second.next.events.length,1);
 assert.equal(second.next.events[0].origin,'observed');
 assert.equal(second.next.snapshots.apps.at,100);
 const third=compare(second.next,{...initial,apps:initial.apps.toReversed()},300,'refresh');
 assert.equal(third.next.events.length,2);
 assert.equal(third.next.events[1].source,'startup');
 const aged=compare(third.next,initial,8*86400000,'refresh');
 assert.equal(aged.next.events.length,0);
 const delayed=compare(compare(baseline,{startup:[]},1,'startup').next,initial,2,'refresh');
 assert.equal(delayed.next.events.length,0);
});
test('action log, simultaneous scan, persisted baseline and failed read without false removal',async t=>{
 const location=await sandbox(t),file=()=>location('history.json');
 let inventory=initial;
 const options={file,read:async()=>inventory};
 const store=createSystemHistory(options);
 await store.refresh('startup');
 assert.equal((await store.summary()).changes,0);
 inventory={...initial,apps:[{name:'Editor',version:'3'}]};
 await Promise.all([store.changed({kind:'system',mode:'apply',effect:'game',ids:['game-mode','C:/private.exe']}),store.refresh()]);
 const summary=await store.summary();
 assert.equal(summary.changes,1);assert.equal(summary.actions,1);
 const saved=await fs.readFile(file(),'utf8');
 assert.doesNotMatch(saved,/private/);
 const again=createSystemHistory(options);
 await again.refresh('startup');
 assert.equal((await again.summary()).changes,1);
 inventory={};await again.refresh();assert.equal((await again.summary()).error,true);
 assert.equal((await again.summary()).actions,1);
});
test('failed report is independent from confirmed state; only changed ids set the gate',async t=>{
 const location=await sandbox(t);
 const result={ok:true,report:[{id:'menu-delay',status:'skipped'},{id:'game-mode',status:'applied'}]};
 await saveReport(location('absent/last.json'),'apply',result);
 assert.equal(result.ok,true);assert.equal(result.reportWarning,true);
 assert.equal(confirmedChange('apply',{},result).effect,'game');
 result.report[0].status='applied';
 assert.equal(confirmedChange('apply',{},result).effect,'reboot');
 assert.equal(confirmedChange('apply',{scope:'power'},{ok:true,report:[{id:'power',status:'applied'}]}).effect,'now');
 assert.equal(confirmedChange('restore',{}, {...result,ok:false}),null);
 assert.equal(confirmedChange('apply',{}, {...result,noChanges:true}),null);
});
const now=Date.now(),iso=ago=>new Date(now-ago).toISOString();
function minute(id,start,processStart=start){
 return {id,gameId:'cs2',name:'CS2',foregroundOnly:true,startedAt:iso(start),gameStartedAt:iso(processStart),
   captureStartedAt:iso(start),lastAt:iso(start-60000),count:6000,sumMs:60000,histogram:{100:6000},alive:false};
}
test('same process after a profile change never counts even with a new capture id; gate survives relaunch',async t=>{
 const location=await sandbox(t),file=()=>location('fps.json');
 const store=createFpsStore(file);
 store.ingest([minute('before',480000)]);
 store.mark(['cs2'],now-390000,'game');
 store.ingest([minute('split',350000,480000)]);
 await store.save();
 const next=createFpsStore(file);await next.load();
 const cmp=()=>next.snapshot().games[0].comparison;
 assert.equal(cmp().pending,'game');assert.equal(cmp().after,null);
 next.ingest([{...minute('unknown',230000),gameStartedAt:null}]);
 assert.equal(cmp().elapsed,0);
 next.ingest([minute('new',90000)]);
 assert.equal(cmp().pending,null);assert.equal(cmp().after.startedAt,iso(90000));
 assert.equal(cmp().before.average,100);
});
test('Windows reboot is required even if a game launches or a power change is made in the meantime',async t=>{
 const location=await sandbox(t),file=()=>location('fps.json');
 const store=createFpsStore(file);
 store.mark(['*'],now-460000,'reboot');
 store.mark(['*'],now-450000,'now');
 await store.save();
 const next=createFpsStore(file);await next.load();
 next.observeBoot(iso(600000));
 next.ingest([minute('early',400000)]);
 const cmp=()=>next.snapshot().games[0].comparison;
 assert.equal(cmp().pending,'reboot');assert.equal(cmp().elapsed,0);
 next.observeBoot(iso(200000));
 next.ingest([minute('late',100000)]);
 assert.equal(cmp().after.startedAt,iso(100000));
});
test('a committed tweak with an unavailable worker report is rechecked independently of progress',async()=>{
 const {recoverReport}=require('./change-effects.cjs');
 const res=await recoverReport(31,{ids:['verified','other']},async()=>({
  ok:true,tweakRecords:[{id:'verified'}],checks:[{id:'verified',enabled:true},{id:'other',enabled:true}]}));
 assert.equal(res.reportWarning,true);
 assert.equal(res.ok,true);
 assert.deepEqual(res.report.map(r=>r.id),['verified']);
 assert.equal((await recoverReport(32,{},async()=>{throw Error()})).noChanges,true);
 assert.equal((await recoverReport(31,{},async()=>{throw Error()})).report.length,0);
});
