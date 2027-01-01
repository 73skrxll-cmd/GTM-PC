'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const sources=['apps','startup','updates','graphics','power'];
const week=7*86400000;
const clean=value=>typeof value==='string'&&!/[\/\\@:\x00-\x1f]|\bS-1-\d+-\d+|\b[\da-f]{32,}\b/i.test(value)
  ?value.trim().replace(/\s+/g,' ').slice(0,160):'';

// Keep only the display name and version. Multiple installations with the same
// name (e.g. side-by-side runtimes) have a stable, sorted set of versions.
function normalize(key,rows){
  if(!Array.isArray(rows)||rows.length>12000)return null;
  if(['apps','graphics','power'].includes(key)&&!rows.length)return null;
  const items=new Map();
  for(const row of rows){
    if(typeof row?.name!=='string')return null;
    const name=clean(row.name);
    if(!name||key==='updates'&&!/^KB\d+$/i.test(name))continue;
    const version=['startup','updates'].includes(key)?'':clean(row.version);
    if(key==='graphics'&&!version)return null;
    if(key==='power'&&(name!=='scheme'||!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(version)))return null;
    const id=name.toLowerCase();
    if(!items.has(id))items.set(id,{name,versions:new Set()});
    items.get(id).versions.add(version);
  }
  if(rows.length&&!items.size)return null;
  return Array.from(items.values(),({name,versions})=>({name,version:[...versions].sort().join(' · ').slice(0,300)}));
}

function compare(previous,inventory,at,trigger){
  const next={schema:1,snapshots:{...previous.snapshots},events:previous.events.filter(e=>e.at>=at-week)};
  const missing=[];
  for(const key of sources){
    const rows=normalize(key,inventory?.[key]);
    if(!rows){missing.push(key);continue}
    const prior=previous.snapshots[key];
    next.snapshots[key]={at,rows};
    // Each provider gets its own first reading, including after a partial scan.
    if(!prior)continue;
    const index=values=>new Map(values.map(row=>[row.name.toLowerCase(),row]));
    const before=index(prior.rows),after=index(rows);
    for(const id of new Set([...before.keys(),...after.keys()])){
      const a=before.get(id),b=after.get(id);
      if(a?.version===b?.version)continue;
      // The refresh trigger is not evidence that GTM PC made this change.
      next.events.push({at,since:prior.at,source:key,trigger,origin:'observed',
        name:(b||a).name,before:a?.version??null,after:b?.version??null});
    }
  }
  next.events=next.events.slice(-4000);
  return {next,missing};
}

function createSystemHistory({file,read,signal,now=Date.now}){
  let state,missing=sources,error=false,writing=Promise.resolve(),scan,requested;
  async function load(){
    if(state)return state;
    let data;
    try{data=JSON.parse(await fs.readFile(file(),'utf8'))}
    catch(e){if(e.code!=='ENOENT')throw e;data={schema:1,snapshots:{},events:[]}}
    if(data?.schema!==1||!Array.isArray(data.events)||!data.snapshots)throw Error('Unreadable history');
    return state=data;
  }
  function commit(update){
    const run=writing.then(async()=>{
      const next=update(await load());
      if(!next)return;
      const target=file(),tmp=target+'.'+randomUUID()+'.tmp';
      await fs.mkdir(path.dirname(target),{recursive:true});
      try{
        await fs.writeFile(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});
        await fs.rename(tmp,target);
        state=next;
      }finally{await fs.unlink(tmp).catch(()=>{})}
    });
    writing=run.catch(()=>{error=true});
    return writing;
  }
  function refresh(trigger='refresh'){
    if(signal?.aborted)return;
    requested=trigger;
    if(!scan)scan=(async()=>{
      while(requested&&!signal?.aborted){
        const reason=requested;requested=null;
        try{
          const data=await read();
          if(signal?.aborted)return;
          await commit(previous=>{
            const {next,missing:failed}=compare(previous,data,now(),reason);
            missing=failed;
            error=failed.length===sources.length;
            return error&&!Object.keys(previous.snapshots).length?null:next;
          });
        }catch{error=true;missing=sources}
      }
    })().finally(()=>{scan=null});
    return scan;
  }
  function changed({kind,mode,effect,ids=[]}){
    if(signal?.aborted)return;
    const at=now();
    const event={at,origin:'gtm',kind,mode,effect,ids:[...new Set(ids.filter(id=>/^[a-z0-9-]{1,60}$/.test(id)))]};
    // Save the confirmed operation independently of the slower CIM readings.
    const saved=commit(previous=>({...previous,events:[...previous.events.filter(e=>e.at>=at-week),event].slice(-4000)}));
    void refresh('action');
    return saved;
  }
  async function summary(){
    await scan;await writing;
    const dates=Object.values(state?.snapshots||{}).map(group=>group.at);
    return {checkedAt:dates.length?Math.max(...dates):null,missing,error,
      actions:state?.events.filter(e=>e.at>=now()-week&&e.origin==='gtm').length||0,
      changes:state?.events.filter(e=>e.at>=now()-week&&e.origin==='observed').length||0};
  }
  return {refresh,changed,summary,flush:()=>writing};
}
module.exports={compare,createSystemHistory};
