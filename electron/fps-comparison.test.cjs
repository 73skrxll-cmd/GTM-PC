const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createFpsStore}=require('./fps-stats.cjs');
const comparison=import('../shared/fps-comparison.mjs');

function sample(i,fields={}){
 const started=Date.UTC(2025,0,1,1,i);
 return {id:'sample-'+i,gameId:'cs2',alive:false,partialEnd:false,partial:false,
   startedAt:new Date(started).toISOString(),endedAt:new Date(started+45000).toISOString(),
   durationMs:45000,frames:5000,average:100,low1:60,low01:40,...fields};
}

test('recent session summaries stay separate by game, default to the last pair and preserve a manual selection',async()=>{
 const {completedSamples,comparisonPair}=await comparison;
 const rows=completedSamples('cs2',[sample(3),sample(1),sample(2),sample(1),sample(4,{gameId:'fortnite'})]);
 assert.deepEqual(rows,[sample(1),sample(2),sample(3)]);
 assert.deepEqual(comparisonPair(rows),{before:sample(2),after:sample(3)});
 assert.deepEqual(comparisonPair(rows,'sample-1','sample-2'),{before:sample(1),after:sample(2)});
 assert.deepEqual(comparisonPair(rows,'sample-1','sample-1'),{before:sample(1),after:sample(3)});
 assert.deepEqual(comparisonPair(rows,'expired','expired'),{before:sample(2),after:sample(3)});
 assert.deepEqual(comparisonPair(rows,'sample-3','sample-2'),{before:sample(2),after:sample(3)});
});

test('missing, corrupt, ongoing and interrupted captures cannot form a comparison',async()=>{
 const {completedSamples,comparisonPair,isEarlier}=await comparison;
 assert.deepEqual(completedSamples('cs2'),[]);
 const valid=sample(1,{partial:true});
 const rows=completedSamples('cs2',[valid,sample(2,{partialEnd:true}),sample(3,{alive:true}),
   sample(4,{endedAt:null}),sample(5,{startedAt:'invalid'}),sample(6,{frames:0}),
   sample(7,{average:0}),sample(8,{average:90000}),sample(9,{average:NaN}),null]);
 assert.deepEqual(rows,[valid]);
 assert.equal(comparisonPair(rows),null);
 assert.equal(comparisonPair([]),null);
 assert.equal(isEarlier(valid,sample(2,{gameId:'fortnite'})),false);
 const overlap=sample(2,{startedAt:new Date(Date.parse(valid.endedAt)-1000).toISOString()});
 assert.equal(comparisonPair([valid,overlap]),null);
 assert.equal(isEarlier(valid,{...overlap,startedAt:valid.endedAt}),true);
});

test('ES2022 comparison skips overlapping sessions without a newer Array.findLast method',async()=>{
 const {comparisonPair}=await comparison;
 const rows=[sample(1),sample(2,{endedAt:sample(3).endedAt}),sample(3)];
 Object.defineProperty(rows,'findLast',{value:undefined});
 assert.deepEqual(comparisonPair(rows),{before:sample(1),after:sample(3)});
});

test('delta uses original rates, keeps loss sign, and never divides by missing or invalid values',async()=>{
 const {compareRates}=await comparison;
 assert.deepEqual(compareRates(80,100),{change:20,percent:25});
 assert.deepEqual(compareRates(100,80),{change:-20,percent:-20});
 assert.deepEqual(compareRates(99,99),{change:0,percent:0});
 assert.deepEqual(compareRates(100,100.125),{change:.125,percent:.125});
 for(const value of [null,0,undefined,NaN,Infinity,-5,2001]){
   assert.equal(compareRates(value,120),null);
   assert.equal(compareRates(120,value),null);
 }
});

test('store exports up to 30 completed summaries per game in the last seven calendar days, even during live capture',()=>{
 const store=createFpsStore(()=>{throw Error('No file write expected')});
 const now=Date.now();
 function row(i,fields={}){
   const start=new Date(now-i*60000).toISOString(),end=new Date(now-i*60000+30000).toISOString();
   return {id:'game-'+i,gameId:'cs2',name:'CS2',startedAt:start,gameStartedAt:start,captureStartedAt:start,
     lastAt:end,endedAt:end,count:100,sumMs:1000,histogram:{100:100},alive:false,...fields};
 }
 const other={gameId:'dota',name:'Dota 2'};
 store.ingest([row(1,{alive:true,endedAt:null}),row(2,{partialEnd:true}),row(3,{endedAt:null}),
   ...Array.from({length:35},(_,i)=>row(4+i)),row(41,other),row(8*1440,other)]);
 const {games}=store.snapshot();
 assert.equal(games.length,2);
 assert.equal(games[0].alive,true);
 assert.equal(games[0].history.length,30);
 assert.equal(games[0].history.at(-1).id,'game-33');
 const first=games[0].history[0];
 assert.equal(first.id,'game-4');
 assert.equal(first.average,100);
 assert.equal(first.low1,100);
 assert.equal(first.low01,null);
 assert.equal('histogram' in first,false);
 assert.equal('gameStartedAt' in first,false);
 assert.deepEqual(games[1].history.map(row=>row.id),['game-41']);
 store.ingest([row(4,{sumMs:2000,histogram:{200:100}})]);
 assert.equal(store.snapshot().games[0].history[0].average,50);
 store.finish();
 assert.equal(store.snapshot().games[0].history[0].id,'game-4');
});

test('scene medians separate labels, controls, repeated conditions and excluded runs',async()=>{
 const {compareScene}=await import('../shared/benchmark.mjs');
 const context={driver:'x',power:'plan',graphics:'1080p',settings:['a','b']};
 const run=(average,profile='До',params={})=>({average,profile,scene:'Dust',seconds:60,gameId:'cs2',low1:60,low01:null,context,...params});
 const after=[101,102,108].map(n=>run(n,'После',{low01:n/2,context:{...context,driver:'y',graphics:'1440p'}}));
 const rows=[run(98),run(100),run(104,'До',{context:{...context,settings:['b','a']}}),run(999,'До',{reason:'bad'}),run(12,'До',{seconds:120}),run(11,'До',{gameId:'dota2'}),...after,run(190,'После'),run(170,'Вариант 2',{low01:65})];
 const groups=compareScene(rows,'cs2','Dust',60);
 assert.deepEqual(groups.map(g=>g.count),[3,3,1]);
 assert.equal(groups[0].average.median,100);assert.equal(groups[1].average.median,102);
 assert.equal(groups[1].average.result,'unclear');assert.equal(groups[1].average.percent,2);
 assert.equal(groups[1].excluded,1);assert.deepEqual(groups[1].changes,['видеодрайвер','графика']);
 assert.equal(groups[0].low01,null);assert.equal(groups[1].low01.percent,undefined);
 assert.equal(groups[2].average.result,undefined);
 assert.equal(compareScene(rows,'cs2','Dust',60,'low01')[0].profile,'Вариант 2');
 assert.deepEqual(compareScene(rows,'cs2','Mirage',60),[]);
});
