const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createNvidia, nativeSource} = require('./nvidia-profile.cjs');
const game = {id:'cs2',gamePath:"D:\\Игры\\Player's (test)\\cs2.exe"};
const other = {id:'custom-'+'0'.repeat(32),gamePath:'D:\\other\\cs2.exe'};
const available = {State:'available',Name:'Counter-Strike 2'};
const max = {...available,State:'max'};

async function fixture(t, rows) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gtm-nvidia-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const calls = [];
  const execute = async (input, signal) => {
    calls.push(input);
    signal?.throwIfAborted();
    assert.equal(input.path, game.gamePath);
    const next = rows.shift();
    assert.ok(next, 'unexpected driver operation');
    return typeof next === 'function' ? next(input) : next;
  };
  return {root, calls, service:createNvidia(root, execute), restart:()=>createNvidia(root, execute)};
}

test('existing profile can be restored across restarts without changing other copies', async t => {
  const {service, calls, restart} = await fixture(t,[available, max, max, available]);
  assert.equal((await service.apply(game)).state,'active');
  assert.equal(await service.managed(other),false);
  assert.equal(await service.managed(game),true);
  assert.equal((await restart().inspect(game)).state,'active');
  assert.equal((await restart().restore(game)).state,'available');
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','apply','inspect','restore']);
  assert.equal(calls[3].name,available.Name);
  assert.equal(calls[3].created,false);
});

test('record saved before write, new profile name reused on interrupted session', async t => {
  const {service, calls, restart} = await fixture(t, [
    {State:'missing'}, async input=>{
      assert.equal(await service.managed(game),true);
      assert.match(input.name,/^GTM PC [0-9a-f-]{36}$/);
      throw Error('worker exited');
    }, {State:'missing'}, {State:'changed'}
  ]);
  await assert.rejects(service.apply(game), /worker exited/);
  assert.equal((await restart().inspect(game)).state,'pending');
  await restart().restore(game);
  assert.equal(calls[3].created,true);
  assert.equal(calls[3].name,calls[1].name);
  assert.equal(await service.managed(game),false);
});

test('shared profiles, external overrides and invalid EXE cannot be changed', async t => {
  const {service,calls} = await fixture(t,[max,{State:'external'},{State:'conflict'}]);
  for(let i=0;i<3;i++)await assert.rejects(service.apply(game), /NVIDIA|драйвер/);
  await assert.rejects(service.apply({...game,gamePath:'C:\\..\\game.exe'}), /EXE/);
  await assert.rejects(service.apply({...game,id:'bad'}), /EXE/);
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','inspect','inspect']);
});

test('failed save attempts rollback, pre-save failure leaves no journal', async t => {
  const {service,calls} = await fixture(t,[available,{State:'error',Saving:true},available,available,{State:'error',Saving:false}]);
  await assert.rejects(service.apply(game), /подтвердить/);
  assert.equal(await service.managed(game),false);
  await assert.rejects(service.apply(game), /не принял/);
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','apply','restore','inspect','apply']);
});

test('only an unavailable driver allows explicitly detaching a recovery record', async t => {
  const offline={State:'error',Code:-6};
  const {service}=await fixture(t,[available,max,offline,offline,max,offline]);
  await service.apply(game);
  assert.deepEqual((await service.inspect(game)).managed,true);
  await assert.rejects(service.restore(game), /недоступен/);
  await assert.rejects(service.forget(game), /недоступном/);
  assert.equal(await service.managed(game),true);
  await service.forget(game);
  assert.equal(await service.managed(game),false);
});

test('abort propagates and damaged recovery metadata cannot trigger a write', async t => {
  const {service,root,calls}=await fixture(t,[available,max]);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(service.inspect(game, ctrl.signal),{name:'AbortError'});
  await service.apply(game);
  const dir=path.join(root,'nvidia-profiles');
  await fs.writeFile(path.join(dir,(await fs.readdir(dir))[0]),'{"created":true}');
  await assert.rejects(service.restore(game), /повреждена/);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','inspect','apply']);
});

test('Windows NVIDIA source resolves outside packaged ASAR and inside the development folder',()=>{
  const base="D:\\Игры\\GTM's Tools\\resources";
  const expected=base+'\\app.asar.unpacked\\electron\\nvidia-native.cs';
  assert.equal(nativeSource(base+'\\app.asar\\electron'), expected);
  assert.equal(nativeSource((base+'\\app.asar\\electron').replaceAll('\\','/')),expected);
  assert.equal(nativeSource(base+'\\app.asar.unpacked\\electron'),expected);
  assert.equal(nativeSource(base+'\\electron'),base+'\\electron\\nvidia-native.cs');
  assert.ok(require('../package.json').build.asarUnpack.includes('electron/nvidia-native.cs'));
});

test('obsolete driver cannot persist a setting with unsupported profile ABI',async t=>{
  const unsupported={State:'error',Code:-9};
  const {service,calls}=await fixture(t,[unsupported,unsupported]);
  assert.equal((await service.inspect(game)).state,'unsupported');
  await assert.rejects(service.apply(game), /драйвер/i);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','inspect']);
  assert.equal(await service.managed(game),false);
});

const pwsh = process.platform==='win32' ? require('./windows-powershell.cjs').windowsPowerShellExecutable() : process.env.GTM_TEST_PWSH;
test('native NVAPI structures compile and have the expected V1/V4 sizes',{skip:!pwsh},()=>{
  const native=path.join(__dirname,'nvidia-native.cs').replaceAll("'","''");
  const script=`$ErrorActionPreference='Stop'; Add-Type -Path '${native}'; if(![GtmNvidia]::LayoutValid()){throw 'ABI mismatch'}`;
  execFileSync(pwsh,['-NoProfile','-NonInteractive','-Command',script],{timeout:30000,windowsHide:true});
});

test('Windows read-only worker handles a system without NVIDIA hardware',{skip:process.platform!=='win32'},async t=>{
  const {root}=await fixture(t,[]);
  const status=await createNvidia(root).inspect({...game,gamePath:"C:\\GTM's test\\gtm-ci-test.exe"});
  assert.ok(['unsupported','available','external','conflict'].includes(status.state));
  assert.equal(status.managed,false);
});
