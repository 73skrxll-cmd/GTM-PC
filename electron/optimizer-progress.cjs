'use strict';

const fs=require('node:fs/promises');

// This channel is advisory only. Every operation has a fresh private directory.
// The worker appends ASCII records, never paths, registry data or error text.
// Only the separate result file can complete a request or enable restart.
function progressReader(ids,send){
  const allowed=new Set(ids);
  const phases=['preparing','applying','verifying','rolling-back'];
  let phase=-1,count=-1,total=ids.length;
  return line=>{
    const fields=line.split('|');
    if(fields.length!==4)return;
    const [stage,id,done,size]=fields;
    const next=phases.indexOf(stage);
    if(next<0||next<phase||!/^\d+$/.test(done)||!/^\d+$/.test(size))return;
    const completed=Number(done),limit=Number(size);
    if(!limit||limit>ids.length||completed>limit)return;
    if(stage!=='rolling-back'&&limit!==ids.length)return;
    if(next===phase&&(limit!==total||completed<=count))return;
    if(stage==='verifying'){
      if(id||completed!==limit)return;
    }else if(!allowed.has(id)||completed===limit)return;
    phase=next;count=completed;total=limit;
    try{send({phase:stage,completed,total,...(id?{id}:{})})}catch{
      // A closing renderer must not interfere with an operation or rollback.
    }
  };
}

async function withTweakProgress(output,ids,send,run){
  const accept=progressReader(ids,send);
  // Bounded even if the temporary file is replaced or corrupted. Only advance
  // past complete records so a write interrupted mid-line is never displayed.
  const buffer=Buffer.alloc(64*1024);
  let offset=0,pending=null;
  async function drain(){
    if(offset===buffer.length)return;
    let file;
    try{
      file=await fs.open(output+'.progress',fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      if(!(await file.stat()).isFile())return;
      const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,offset);
      const end=offset+bytesRead;
      for(let pos=offset;pos<end;pos++){
        if(buffer[pos]!==10)continue;
        accept(buffer.toString('utf8',offset,pos).trimEnd());
        offset=pos+1;
      }
    }catch{
      // No file until UAC succeeds. Missing progress never changes the result.
    }finally{if(file)await file.close().catch(()=>{})}
  }
  const timer=setInterval(()=>{
    if(!pending)pending=drain().finally(()=>{pending=null});
  },75);
  timer.unref();
  try{return await run()}
  finally{
    clearInterval(timer);
    await pending;
    await drain(); // Include fast batches that finish within one poll.
  }
}

module.exports={progressReader,withTweakProgress};
