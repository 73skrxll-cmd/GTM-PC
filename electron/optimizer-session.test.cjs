const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createOptimizerSession}=require('./optimizer-session.cjs');
const {progressReader,withTweakProgress}=require('./optimizer-progress.cjs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}};
test('only a live operation owns the lock; phases and completion are tracked',async()=>{
 const s=createOptimizerSession(()=>1234),gate=deferred();
 const task=s.exclusive('restore',async phase=>{phase('confirmation');await gate.promise;phase('windows');return 'done'});
 assert.equal(s.isRunning(),true);assert.deepEqual(s.current(),{mode:'restore',phase:'confirmation',startedAt:1234});
 await assert.rejects(s.exclusive('apply',async()=>{}),/Уже выполняется/);
 const copy=s.current();copy.phase='fake';assert.equal(s.current().phase,'confirmation');
 gate.resolve();assert.equal(await task,'done');assert.equal(s.isRunning(),false);assert.equal(s.current(),null);
});
test('failure and cancellation release the live lock without deleting backup data',async()=>{
 const s=createOptimizerSession();
 await assert.rejects(s.exclusive('apply',async()=>{throw new Error('cancelled UAC')}),/cancelled UAC/);
 assert.equal(s.isRunning(),false);
 assert.deepEqual(await s.exclusive('restore',async()=>({cancelled:true})),{cancelled:true});assert.equal(s.isRunning(),false);
});
test('concurrent inspections share one read; a failed read can be retried',async()=>{
 const s=createOptimizerSession(),gate=deferred();let reads=0;
 const one=s.inspect(async()=>{reads++;return gate.promise}),two=s.inspect(()=>{reads++;});
 assert.equal(one,two);await Promise.resolve();assert.equal(reads,1);gate.reject(new Error('audit timeout'));
 await Promise.all([assert.rejects(one,/audit timeout/),assert.rejects(two,/audit timeout/)]);
 assert.equal(await s.inspect(async()=>{reads++;return 'recovered'}),'recovered');assert.equal(reads,2);
});
test('a saved journal is distinct from running work and never locks draft controls',async()=>{
 const {optimizationView}=await import('../shared/optimization-view.mjs');
 for(const needsRecovery of [true,false]){
  const view=optimizationView({status:{ok:true,active:true,needsRecovery,running:false}});
  assert.equal(view.controlsLocked,false);assert.equal(view.canApply,!needsRecovery);assert.equal(view.canRestore,true);
  assert.equal(view.mode,needsRecovery?'recovery':'applied');
 }
 const live=optimizationView({status:{ok:true,active:true,running:true}});assert.equal(live.controlsLocked,true);assert.equal(live.canRestore,false);
});
test('failed audit with stale running flag permits drafts and retry, never unverified apply',async()=>{
 const {optimizationView,withTimeout}=await import('../shared/optimization-view.mjs');
 const failed=optimizationView({status:{ok:true,active:true,running:true},error:'IPC failed'});
 assert.equal(failed.mode,'error');assert.equal(failed.controlsLocked,false);assert.equal(failed.canApply,false);assert.equal(failed.canRestore,true);
 await assert.rejects(withTimeout(new Promise(()=>{}),10,'timeout'),/timeout/);
 assert.equal(await withTimeout(Promise.resolve('ok'),1000,'timeout'),'ok');
 const checking=optimizationView({status:null});assert.equal(checking.controlsLocked,false);assert.equal(checking.canApply,false);
});
test('progress only sends ordered phases, selected ids and valid counters',()=>{
 const events=[],accept=progressReader(['capture','game-mode'],event=>events.push(event));
 for(const line of [
  'done||2|2','preparing|unknown|0|2','preparing|capture|0|1','preparing|capture|-1|2',
  'preparing|capture|0|2|unexpected','preparing|capture|0|2','preparing|capture|0|2',
  'applying|capture|1|2','preparing|game-mode|1|2','applying|capture|0|2',
  'applying|capture|2|2','verifying|game-mode|2|2','verifying||1|2','verifying||2|2',
  'rolling-back|capture|0|3','rolling-back|capture|0|1','rolling-back|game-mode|1|2'
 ])accept(line);
 assert.deepEqual(events,[
  {phase:'preparing',id:'capture',completed:0,total:2},
  {phase:'applying',id:'capture',completed:1,total:2},
  {phase:'verifying',completed:2,total:2},
  {phase:'rolling-back',id:'capture',completed:0,total:1}
 ]);
});
test('progress streams while the worker runs and drains the last complete records',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-progress-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const output=path.join(directory,'result.json'),file=output+'.progress';
 const events=[],first=deferred();
 const code=await withTweakProgress(output,['capture','game-mode'],event=>{
  events.push(event);first.resolve();
 },async()=>{
  await fs.writeFile(file,'preparing|capture|0|2\npreparing|game-');
  const timeout=setTimeout(()=>first.reject(Error('No live progress')),4000);
  try{await first.promise}finally{clearTimeout(timeout)}
  assert.equal(events.length,1);
  await fs.appendFile(file,'mode|1|2\napplying|game-mode|1|2\nverifying||2|2\nrolling-back|game-mode|0|1');
  return 0;
 });
 assert.equal(code,0);
 assert.deepEqual(events,[
  {phase:'preparing',id:'capture',completed:0,total:2},
  {phase:'preparing',id:'game-mode',completed:1,total:2},
  {phase:'applying',id:'game-mode',completed:1,total:2},
  {phase:'verifying',completed:2,total:2}
 ]);
});
test('missing progress, interrupted workers and renderer shutdown preserve worker outcome',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-progress-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const output=path.join(directory,'result.json');
 let attempts=0;
 const run=worker=>withTweakProgress(output,['capture'],()=>{attempts++;throw Error('Closed')},worker);
 assert.equal(await run(async()=>27),27);
 assert.equal(attempts,0);
 await assert.rejects(run(async()=>{
  await fs.writeFile(output+'.progress','applying|capture|0|1\n');
  throw Error('Worker interrupted');
 }),/Worker interrupted/);
 assert.equal(attempts,1);
});
