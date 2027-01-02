const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createNvidia, nativeSource} = require('./nvidia-profile.cjs');
const game = {id:'cs2',gamePath:"D:\\Игры\\Player's (test)\\cs2.exe"};
const other = {id:'custom-'+'0'.repeat(32),gamePath:'D:\\other\\cs2.exe'};
const available = {State:'available',Name:'Counter-Strike 2',Scope:'A'.repeat(64),Applications:['cs2.exe']};
const max = {...available,State:'max'};

async function apply(service, target=game) {
  return service.apply(target,await service.prepare(target));
}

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
  assert.equal((await apply(service)).state,'active');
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
  await assert.rejects(apply(service), /worker exited/);
  assert.equal((await restart().inspect(game)).state,'pending');
  await restart().restore(game);
  assert.equal(calls[3].created,true);
  assert.equal(calls[3].name,calls[1].name);
  assert.equal(await service.managed(game),false);
});

test('ambiguous profiles, external overrides and invalid EXE cannot be changed', async t => {
  const {service,calls} = await fixture(t,[max,{State:'external'},{State:'conflict'}]);
  for(let i=0;i<3;i++)await assert.rejects(apply(service), /NVIDIA|драйвер/);
  await assert.rejects(apply(service,{...game,gamePath:'C:\\..\\game.exe'}), /EXE/);
  await assert.rejects(apply(service,{...game,id:'bad'}), /EXE/);
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','inspect','inspect']);
});

test('failed save attempts rollback, pre-save failure leaves no journal', async t => {
  const {service,calls} = await fixture(t,[available,{State:'error',Saving:true},available,available,{State:'error',Saving:false}]);
  await assert.rejects(apply(service), /подтвердить/);
  assert.equal(await service.managed(game),false);
  await assert.rejects(apply(service), /не принял/);
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','apply','restore','inspect','apply']);
});

test('only an unavailable driver allows explicitly detaching a recovery record', async t => {
  const offline={State:'error',Code:-6};
  const {service}=await fixture(t,[available,max,offline,offline,max,offline]);
  await apply(service);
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
  await apply(service);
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
  await assert.rejects(apply(service), /драйвер/i);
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

test('multi-EXE membership survives restart and is pinned on both apply and rollback',async t=>{
  const shared={...available,Applications:['cs2.exe','csgos2.exe'],Scope:'B'.repeat(64)};
  const enabled={...shared,State:'max'};
  const {service,calls,restart}=await fixture(t,[shared,shared,enabled,enabled,shared]);
  const view=await service.inspect(game);
  assert.equal(view.state,'available');
  assert.equal(view.profileName,shared.Name);
  assert.deepEqual(view.applications,shared.Applications);
  assert.equal(view.scope,undefined);
  const plan=await service.prepare(game);
  assert.deepEqual(plan.applications,shared.Applications);
  assert.equal((await service.apply(game,plan)).state,'active');
  assert.equal((await restart().inspect(game)).state,'active');
  assert.deepEqual((await restart().recovery(game)).applications,shared.Applications);
  assert.equal((await restart().restore(game)).state,'available');
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','inspect','apply','inspect','restore']);
  for(const request of [calls[2],calls[4]]) assert.equal(request.scope,shared.Scope);
});

test('scope mismatch before save leaves no ownership or rollback of another application',async t=>{
  const {service,calls}=await fixture(t,[available,{State:'error',Code:-1001,Saving:false}]);
  const plan=await service.prepare(game);
  await assert.rejects(service.apply(other,plan),/изменился/);
  await assert.rejects(service.apply(game),/изменился/);
  await assert.rejects(service.apply(game,plan),/после проверки/);
  assert.equal(await service.managed(game),false);
  assert.deepEqual(calls.map(c=>c.mode),['inspect','apply']);
});

test('changed membership with the same count is not considered owned',async t=>{
  const previous={...available,Applications:['cs2.exe','other.exe']};
  const replaced={...max,Applications:['cs2.exe','changed.exe'],Scope:'B'.repeat(64)};
  const {service,calls}=await fixture(t,[previous,{...previous,State:'max'},replaced,{State:'changed'}]);
  await apply(service);
  assert.equal((await service.inspect(game)).state,'pending');
  assert.equal((await service.restore(game)).state,'external');
  assert.equal(calls.at(-1).scope,previous.Scope);
  assert.equal(await service.managed(game),false);
});

test('v1 journal retains single-EXE recovery and cannot authorize a shared profile',async t=>{
  const {root,service,restart,calls}=await fixture(t,[available,max,max,{...max,Applications:['cs2.exe','other.exe']},{State:'changed'}]);
  await apply(service);
  const dir=path.join(root,'nvidia-profiles'), file=path.join(dir,(await fs.readdir(dir))[0]);
  const {key,name,created}=JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file,JSON.stringify({version:1,key,name,created}));
  assert.equal((await restart().inspect(game)).state,'active');
  assert.equal((await restart().inspect(game)).state,'pending');
  assert.equal((await restart().restore(game)).state,'external');
  assert.equal(calls.at(-1).scope,'');
});

test('blocked profiles have distinct reasons and an inherited maximum is explained',async t=>{
  const causes=['ambiguous','global','path','incomplete','special','large'];
  const {service}=await fixture(t,[...causes.map(Reason=>({State:'conflict',Reason})),{State:'external',Reason:'alreadyMax'}]);
  const messages=new Set();
  for(const cause of causes){
    const row=await service.inspect(game);
    assert.equal(row.state,'conflict',cause);
    messages.add(row.message);
  }
  assert.equal(messages.size,causes.length);
  assert.match((await service.inspect(game)).message,/уже выбрана/);
});

test('missing or unsafe membership is never approved',async t=>{
  const {service}=await fixture(t,[{...available,Scope:null}, {...available,Applications:[]},
    {...available,Applications:['cs2.exe','D:\\test.exe']}, {...available,Applications:['cs2.exe','other\n.exe']}]);
  for(let i=0;i<4;i++)await assert.rejects(service.prepare(game),/проверить/);
  assert.equal(await service.managed(game),false);
});

test('incomplete NVIDIA lists explain the problem and never permit a change',async t=>{
  const partial={State:'conflict',Reason:'incomplete',Name:'Fortnite',Expected:7,Received:2,Issue:'api',Code:-7};
  const {service,calls}=await fixture(t,[partial,partial,...['count','blank','duplicate','identifier','empty','name']
    .map(Issue=>({...partial,Issue,Code:0}))]);
  const view=await service.inspect(game);
  assert.equal(view.state,'conflict');
  assert.match(view.message,/2 из 7/);
  assert.match(view.message,/NVAPI -7/);
  assert.equal(view.applications,undefined);
  await assert.rejects(apply(service),/2 из 7/);
  const messages=new Set();
  for(let i=0;i<6;i++)messages.add((await service.inspect(game)).message);
  assert.equal(messages.size,6);
  assert.ok(calls.every(request=>request.mode==='inspect'));
  assert.equal(await service.managed(game),false);
});

test('a failed reread retains the NVIDIA recovery record until the full profile is readable',async t=>{
  const partial={State:'conflict',Reason:'incomplete',Name:available.Name,Expected:2,Received:1,Issue:'api',Code:-7};
  const {service,restart}=await fixture(t,[available,max,partial,{...partial,State:'error',Saving:false},max,available]);
  await apply(service);
  const view=await restart().inspect(game);
  assert.equal(view.managed,true);
  assert.equal(view.state,'conflict');
  assert.match(view.message,/1 из 2/);
  await assert.rejects(service.restore(game),/1 из 2/);
  assert.equal(await service.managed(game),true);
  assert.equal((await restart().inspect(game)).state,'active');
  assert.equal((await restart().restore(game)).state,'available');
  assert.equal(await service.managed(game),false);
});
