const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {attachLifecycle}=require('./app-lifecycle.cjs');
const {createFpsController}=require('./fps-controller.cjs');

const event=()=>({prevented:false,preventDefault(){this.prevented=true}});
const flush=()=>new Promise(resolve=>setImmediate(()=>setImmediate(resolve)));

function harness({stop=async()=>{},capturing=false,nativeStuck=false,pendingIO}={}) {
  const calls=[],timers=new Map(),reads=new AbortController();
  const app=new EventEmitter(),win=new EventEmitter();
  let destroyed=false,busy=false;
  app.quit=()=>{
    const e=event(); app.emit('before-quit',e);
    if (!e.prevented) {calls.push('quit');if(!nativeStuck)app.emit('quit')}
    return e;
  };
  app.exit=code=>{calls.push('exit '+code);app.emit('quit')};
  app.releaseSingleInstanceLock=()=>calls.push('unlock');
  win.isMinimized=()=>true;
  win.restore=()=>calls.push('restore');
  win.focus=()=>calls.push('focus');
  win.show=()=>calls.push('show');
  win.isDestroyed=()=>destroyed;
  win.destroy=()=>{
    assert.equal(destroyed,false);
    destroyed=true;
    win.emit('closed');
    app.emit('window-all-closed');
  };
  win.close=()=>{
    const e=event();win.emit('close',e);
    if (!e.prevented&&!destroyed)win.destroy();
    return e;
  };
  const fps={isCapturing:()=>capturing,start:async()=>calls.push('start'),stop:()=>{calls.push('stop');return stop()}};
  const lifecycle=attachLifecycle({
    app,fps,reads,pendingIO,isMutating:()=>busy,notifyBusy:()=>calls.push('warn'),reopen:()=>calls.push('reopen'),
    schedule:(fn,delay)=>{timers.set(fn,delay);return fn},cancel:fn=>timers.delete(fn),
  });
  const fire=delay=>{
    for(const [fn,time] of timers)if(time===delay){timers.delete(fn);fn();return}
    assert.fail('No active timer for '+delay);
  };
  lifecycle.attach(win);
  return {app,win,reads,calls,timers,fire,lifecycle,setBusy:value=>busy=value};
}
test('immediate close cancels delayed work, even if a stale timer fires or ready arrives late',async()=>{
  for (const shown of [false,true]) {
    const {app,win,reads,calls,timers,lifecycle}=harness();
    if(shown)win.emit('ready-to-show');
    const stale=[...timers.keys()][0];
    win.close();win.emit('ready-to-show');stale?.();
    app.emit('window-all-closed');
    assert.equal(reads.signal.aborted,true);
    assert.equal(lifecycle.isOpen(),false);
    await flush();
    assert.deepEqual(calls,shown?['show','stop','unlock','quit']:['stop','unlock','quit']);
    assert.equal(timers.size,0);
  }
});
test('second launch focuses the window, or relaunches exactly once while closing',async()=>{
  let complete;
  const {app,win,calls,fire}=harness({stop:()=>new Promise(resolve=>complete=resolve)});
  win.emit('ready-to-show');fire(4500);app.emit('second-instance');
  assert.deepEqual(calls,['show','start','restore','focus']);
  win.close();app.emit('second-instance');app.emit('second-instance');
  assert.equal(app.quit().prevented,true);
  complete();await flush();
  assert.deepEqual(calls.slice(4),['stop','unlock','reopen','quit']);
});
test('never interrupt a driver or settings change, including an explicit app quit',async()=>{
  const {win,app,setBusy,reads,calls,timers}=harness();
  win.emit('ready-to-show');setBusy(true);
  assert.ok(win.close().prevented);assert.ok(app.quit().prevented);
  assert.equal(reads.signal.aborted,false);
  assert.equal(timers.size,1);
  assert.deepEqual(calls,['show','warn','warn']);
  setBusy(false);win.close();await flush();
  assert.deepEqual(calls.slice(-3),['stop','unlock','quit']);
});
test('explicit quit drains once, even on a failed FPS stop',async()=>{
  for (const stop of [()=>{throw Error('early error')},async()=>{throw Error('save error')}]) {
    const {app,win,calls,timers}=harness({stop});
    assert.ok(app.quit().prevented);
    assert.ok(win.isDestroyed());
    await flush();
    assert.deepEqual(calls,['stop','unlock','quit']);
    assert.equal(timers.size,0);
  }
});
test('a stuck collector and a stuck native quit cannot keep the launcher alive indefinitely',async()=>{
  for(const capturing of [false,true]){
    let complete;
    const {win,calls,timers,fire}=harness({stop:()=>new Promise(resolve=>complete=resolve),capturing,nativeStuck:true});
    win.close();fire(capturing?10500:1500);
    assert.deepEqual(calls,['stop','unlock','quit']);
    fire(1500);complete();await flush();
    assert.deepEqual(calls,['stop','unlock','quit','exit 0']);
    assert.equal(timers.size,0);
  }
});
test('closing before startup does not read or rewrite FPS history, even on a late start',async()=>{
  let access=0;
  const controller=createFpsController({
    app:{getPath:()=>{access++;throw Error('unexpected IO')}},
    platform:'win32',runFile:()=>{access++;throw Error('unexpected subprocess')},
  });
  const first=controller.stop();
  assert.equal(controller.stop(),first);
  await first;await controller.start();
  assert.equal(access,0);
});
test('a pending task list read is cancelled before waiting for the capture queue',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-close-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let ready,canceled=false;
  const reading=new Promise(resolve=>ready=resolve);
  const controller=createFpsController({
    app:{getPath:()=>dir},platform:'win32',
    runFile:(_name,_args,{signal},callback)=>{
      signal.addEventListener('abort',()=>{canceled=true;callback(Error('aborted'))},{once:true});
      ready();
    }
  });
  const starting=controller.start();
  await reading;
  await Promise.all([starting,controller.stop()]);
  assert.equal(canceled,true);
  assert.deepEqual(await fs.readdir(dir),[]);
});
test('close allows in-flight installer cleanup without blocking a future launch',async()=>{
  let finish;
  const {win,reads,calls}=harness({pendingIO:()=>new Promise(resolve=>finish=resolve)});
  win.close();await flush();
  assert.ok(reads.signal.aborted);
  assert.deepEqual(calls,['stop']);
  finish();await flush();
  assert.deepEqual(calls,['stop','unlock','quit']);
});
