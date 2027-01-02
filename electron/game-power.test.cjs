'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createGamePower,listPlans}=require('./game-power.cjs');
const {createOptimizerSession}=require('./optimizer-session.cjs');
const {buildPlan,catalog}=require('./optimization.cjs');
const a='381b4222-f694-41f0-9685-ff5bb260df2e',b='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c',c='1d8dd762-b401-4812-97d3-1884236debc2';
const savedGames=[{id:'cs2',gamePath:'D:\\Games\\cs2.exe'},{id:'dota2',gamePath:'D:\\Games\\dota2.exe'}];
async function setup(t,version='11'){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-game-power-'));
  t.after(()=>fs.rm(directory,{force:true,recursive:true}));
  const state={current:a,ac:true,running:[],answers:1,changes:[],plans:[a,b,c]};
  const device={
    ac:()=>state.ac,current:async()=>state.current,
    running:async games=>games.filter(game=>state.running.includes(game.id)),
    list:async()=>state.plans.map(guid=>({guid,name:guid})),
    advanced:async()=>({epp:true,boost:false}),
    activate:async guid=>{
      const record=JSON.parse(await fs.readFile(path.join(directory,'game-power-pending.json'),'utf8'));
      assert.ok(record.after===guid||record.before===guid);
      if(!state.plans.includes(guid))throw Error('Missing plan');
      state.changes.push(guid);
      state.current=guid;
    }
  };
  const make=()=>createGamePower({directory,platform:'win32',device,session:createOptimizerSession(),
    gameState:async()=>({windows:{version},savedGames}),interval:0,confirm:async()=>({response:state.answers})});
  const power=make();
  return {state,device,power,make,bind:(id='cs2',guid=b)=>power.action('bind',id,version,guid)};
}

test('Installed schemes are parsed independently of locale and active mark',()=>{
  assert.deepEqual(listPlans('Схема: '+a+'  (Основной) *\nScheme: '+b.toUpperCase()+' (Gaming (AC))\ninvalid'),[
    {guid:a,name:'Основной'},{guid:b,name:'Gaming (AC)'}]);
});

for(const version of ['10','11'])test('Windows '+version+' — AC only, shared session and restore on last exit',async t=>{
  const {state,power,bind}=await setup(t,version);
  await bind();await bind('dota2',c);
  state.ac=false;state.running=['cs2'];await power.tick();
  assert.equal(state.current,a);
  state.ac=true;await power.tick();assert.equal(state.current,b);
  state.running.push('dota2');await power.tick();
  state.running=['dota2'];await power.tick();assert.equal(state.current,b);
  state.running=[];await power.tick();assert.equal(state.current,a);
  assert.deepEqual(state.changes,[b,a]);assert.equal(power.active(),false);
  state.running=['cs2'];await power.tick();
  state.ac=false;await power.tick();assert.equal(state.current,a);
  state.ac=true;await power.tick();await power.stop();assert.equal(state.current,a);
});

test('Preserve manual changes, suppress reactivation until the end of the session',async t=>{
  const {state,power,bind}=await setup(t);
  await bind();state.running=['cs2'];await power.tick();
  state.current=c;await power.tick();await power.tick();
  assert.equal(power.active(),false);assert.equal(state.current,c);
  state.running=[];await power.tick();state.running=['cs2'];await power.tick();
  await power.remove(savedGames[0]);assert.deepEqual(state.changes,[b,b,c]);
});

test('Crash recovery is explicit and rechecks the current plan before restoring',async t=>{
  const {state,power,bind,make}=await setup(t);
  await bind();state.running=['cs2'];await power.tick();
  const next=make();
  assert.equal((await next.action('status',null,'11')).recovery,true);
  await next.tick();assert.equal(state.current,b);
  await next.action('recover',null,'11');assert.equal(state.current,a);
  state.running=[];await next.tick();state.running=['cs2'];await next.tick();assert.equal(state.current,b);
  const retry=make();await retry.start();state.current=c;
  await retry.action('recover',null,'11');assert.equal(state.current,c);
});

test('Confirmations, scheme allowlist, version, id and missing original plan',async t=>{
  const {state,power,bind}=await setup(t);
  await assert.rejects(bind('cs2','/setactive'));
  await assert.rejects(bind('cs2','00000000-0000-0000-0000-000000000000'));
  await assert.rejects(bind('missing'));await assert.rejects(power.action('bind','cs2','10',a));
  state.answers=0;assert.equal((await bind()).selected,undefined);
  state.answers=1;await bind();state.running=['cs2'];await power.tick();
  state.plans=[b];state.running=[];await power.tick();
  assert.equal((await power.action('status',null,'11')).recovery,true);
  await power.action('keep',null,'11');assert.equal(power.active(),false);assert.equal(state.current,b);
});

test('Observation is available only for an explicitly selected EXE. Each game rule is independent',()=>{
  const base={scope:'game',profile:'basic',game:'cs2',power:'keep',sysmain:false,
    uses:Object.fromEntries(catalog.features.map(row=>[row.id,true])),selected:[]};
  const location=savedGames[0].gamePath;
  for(const selected of [[],['game-gpu'],['game-priority'],['game-fullscreen']]){
    const plan=buildPlan({...base,selected},'11','11',location,22631);
    assert.deepEqual(plan.ids,selected);assert.equal(plan.gamePath,location);
  }
  assert.throws(()=>buildPlan(base,'11','11',null,22631));
  assert.throws(()=>buildPlan({...base,selected:['game-gpu']},'10','10',location,15063));
  assert.throws(()=>buildPlan({...base,scope:undefined,game:'none'},'10','10',null,19045));
});
