const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createGameTools,currentGame}=require('./game-tools.cjs');
const {createOptimizerSession}=require('./optimizer-session.cjs');

const game={id:'cs2',gamePath:"D:\\Игры\\Player's games\\cs2.exe"};
const duplicate={id:'custom-'+'0'.repeat(32),gamePath:'F:\\Steam\\CS2.EXE'};
const programFiles='F:\\Program Files';
const radeon=programFiles+'\\AMD\\CNext\\CNext\\RadeonSoftware.exe';

function fixture(version='10'){
  const session=createOptimizerSession();
  const readSignal=new AbortController().signal;
  const calls=[],events=[],prompts=[],opened=[],copies=[];
  const data={
    state:{ok:true,windows:{version},savedGames:[game]},
    hw:{version,build:version==='11'?'22621':'19045',gpuVendors:['VEN_10DE','VEN_1002']},
    managed:false,response:1,exists:true
  };
  const driver={
    managed:async row=>{assert.equal(row,game);return data.managed},
    prepare:async(row,signal)=>{
      assert.equal(row,game);
      assert.equal(signal,readSignal);
      assert.equal(session.current()?.phase,'checking');
      if(data.blocked)throw Error('Профиль недоступен');
      return data.prepared||{};
    },
    recovery:async()=>data.prepared||{}
  };
  for(const action of ['inspect','apply','restore','forget']){
    driver[action]=async (row,signal)=>{
      calls.push({action,row});
      if(action==='apply'&&data.prepared)assert.equal(signal,data.prepared);
      if(action==='inspect')assert.equal(signal,readSignal);
      else assert.equal(session.current()?.phase,'windows');
      if(data.failure)throw data.failure;
      return {state:data.outcome||'active',message:'Результат'};
    };
  }
  const tools=createGameTools({
    session,driver,readSignal,programFiles,
    gameState:async()=>data.state,
    system:async()=>data.hw,
    exists:async file=>{assert.ok(file===game.gamePath||file===radeon);return data.exists},
    confirm:async request=>{
      assert.equal(session.current()?.phase,'confirmation');
      prompts.push(request);
      data.onConfirm?.();
      return {response:data.response};
    },
    activities:{add:async rows=>events.push(...rows)},
    clipboard:{writeText:value=>copies.push(value)},
    shell:{openExternal:async url=>opened.push(url),openPath:async file=>{opened.push(file);return data.launchError||''}}
  });
  return {data,calls,events,prompts,opened,copies,session,...tools};
}

for(const version of ['10','11']){
  test('Windows '+version+' confirms the full driver scope for both apply and restore',async()=>{
    const f=fixture(version);
    f.data.prepared={profileName:'Counter-Strike 2',applications:['cs2.exe','csgos2.exe']};
    f.data.blocked=true;
    await assert.rejects(f.profile('apply',game.id,version),/недоступен/);
    assert.equal(f.prompts.length,0);
    f.data.blocked=false;
    f.data.response=0;
    assert.deepEqual(await f.profile('apply',game.id,version),{cancelled:true});
    assert.equal(f.calls.length,0);
    f.data.response=1;
    await f.profile('apply',game.id,version);
    f.data.managed=true;
    await f.profile('restore',game.id,version);
    assert.equal(f.prompts[1].buttons[1],'Включить для всего профиля');
    for(const prompt of f.prompts){
      assert.match(prompt.detail,/Counter-Strike 2/);
      assert.match(prompt.detail,/все файлы профиля \(2\)\ncs2\.exe\ncsgos2\.exe/);
      assert.equal(prompt.defaultId,0);
    }
  });

  test('Windows '+version+' uses only the saved EXE and confirms each NVIDIA change',async()=>{
    const f=fixture(version);
    await f.profile('inspect',game.id,version);
    assert.equal(f.prompts.length,0);
    await f.profile('apply',game.id,version);
    f.data.managed=true;
    await f.profile('restore',game.id,version);
    await f.profile('forget',game.id,version);
    assert.deepEqual(f.calls.map(c=>c.action),['inspect','apply','restore','forget']);
    for(const c of f.calls)assert.equal(c.row,game);
    assert.equal(f.prompts.length,3);
    for(const p of f.prompts){
      assert.equal(p.cancelId,0); assert.equal(p.defaultId,0);
      assert.ok(p.detail.startsWith(game.gamePath+'\n'));
    }
    assert.deepEqual(f.events.map(e=>e.status),['success','success','warning']);
    assert.deepEqual(f.events[0].target,{page:'gaming',game:game.id});
    assert.equal(f.session.isRunning(),false);
  });

  test('Windows '+version+' rejects mismatched system and invalid library IDs',async()=>{
    const f=fixture(version),wrong=version==='11'?'10':'11';
    for(const action of ['inspect','apply','restore','forget']){
      await assert.rejects(f.profile(action,game.id,wrong),/Windows/);
      await assert.rejects(f.profile(action,'C:\\unknown.exe',version),/не найдена/);
    }
    await assert.rejects(f.open('copy',game.id,wrong),/Windows/);
    await assert.rejects(f.open('startup',game.id,wrong),/Windows/);
    await assert.rejects(f.profile('unknown',game.id,version),/Неизвестное/);
    for(const savedGames of [[game,game],[{...game,gamePath:'C:\\..\\other.exe'}],[]])
      assert.throws(()=>currentGame({...f.data.state,savedGames},game.id,version),/не найдена/);
    assert.equal(f.calls.length+f.prompts.length+f.copies.length+f.opened.length,0);
  });

  test('Windows '+version+' restricts shell actions and copies trusted journal path',async()=>{
    const f=fixture(version);
    await f.open('startup',game.id,version);
    await f.open('amd','C:\\untrusted.exe',version);
    await f.open('copy',game.id,version);
    assert.deepEqual(f.copies,[game.gamePath]);
    assert.deepEqual(f.opened,['ms-settings:startupapps',radeon]);
    await assert.rejects(f.open('copy','C:\\untrusted.exe',version),/не найдена/);
    await assert.rejects(f.open('https://example.invalid',game.id,version),/недоступно/);
    f.data.hw={...f.data.hw,gpuVendors:[],cpu:'AMD Ryzen',gpu:['Intel Graphics']};
    await assert.rejects(f.open('amd',game.id,version),/недоступно/);
    await assert.rejects(f.profile('apply',game.id,version),/NVIDIA/);
    assert.equal(f.opened.length,2);
    assert.equal(f.calls.length,0);
  });
}

test('Windows Settings links respect build support',async()=>{
  const win10=fixture();
  win10.data.hw.build=17133;
  await assert.rejects(win10.open('startup',game.id,'10'),/недоступно/);
  win10.data.hw.build=19045;
  await assert.rejects(win10.open('graphics',game.id,'10'),/недоступно/);
  assert.deepEqual(win10.opened,[]);
  const win11=fixture('11');
  win11.data.hw.build=22000;
  await assert.rejects(win11.open('graphics',game.id,'11'),/недоступно/);
  win11.data.hw.build=22621;
  await win11.open('graphics',game.id,'11');
  assert.deepEqual(win11.opened,['ms-settings:display-advancedgraphics']);
});

test('duplicate EXE blocks a new write but still permits restoring an owned profile',async()=>{
  const f=fixture();
  f.data.state.savedGames.push(duplicate);
  for(const action of ['inspect','apply'])await assert.rejects(f.profile(action,game.id,'10'),/несколько игр/);
  for(const action of ['restore','forget'])await assert.rejects(f.profile(action,game.id,'10'),/нет сохранённых/);
  f.data.managed=true;
  f.data.outcome='external';
  await f.profile('inspect',game.id,'10');
  await f.profile('restore',game.id,'10');
  assert.deepEqual(f.calls.map(c=>c.action),['inspect','restore']);
  assert.equal(f.events[0].status,'warning');
});

test('cancel, operation lock and pending recovery prevent game mutations',async()=>{
  const f=fixture();
  f.data.response=0; f.data.managed=true;
  for(const action of ['apply','restore','forget'])
    assert.deepEqual(await f.profile(action,game.id,'10'),{cancelled:true});
  await f.session.exclusive('restore',async()=>{
    await assert.rejects(f.profile('inspect',game.id,'10'),/Дождитесь/);
    await assert.rejects(f.profile('apply',game.id,'10'),/выполняется/);
  });
  f.data.state.needsRecovery=true;
  await assert.rejects(f.profile('apply',game.id,'10'),/восстановление/);
  assert.equal(f.calls.length+f.events.length,0);
  assert.equal(f.session.isRunning(),false);
});

test('path, file, duplicate and recovery status are rechecked after confirmation',async()=>{
  for(const change of [
    d=>{d.state.savedGames=[{...game,gamePath:'E:\\changed.exe'}]},
    d=>{d.state.savedGames.push(duplicate)},
    d=>{d.state.needsRecovery=true},
    d=>{d.exists=false},
    d=>{d.state.windows.version='11'}
  ]){
    const f=fixture();
    f.data.onConfirm=()=>change(f.data);
    await assert.rejects(f.profile('apply',game.id,'10'),/изменилась|несколько игр|недоступен|Windows/);
    assert.equal(f.prompts.length,1);
    assert.equal(f.calls.length,0);
    assert.equal(f.session.isRunning(),false);
  }
});

test('failed driver and AMD launches report errors without success activity',async()=>{
  const f=fixture('11');
  f.data.failure=Error('driver failed');
  await assert.rejects(f.profile('apply',game.id,'11'),/driver failed/);
  assert.deepEqual(f.events.map(e=>e.status),['error']);
  assert.equal(f.session.isRunning(),false);
  f.data.exists=false;
  await assert.rejects(f.open('amd',game.id,'11'),/AMD Software/);
  assert.equal(f.opened.length,0);
  f.data.exists=true; f.data.launchError='not installed';
  await assert.rejects(f.open('amd',game.id,'11'),/AMD Software/);
  assert.deepEqual(f.opened,[radeon]);
});
