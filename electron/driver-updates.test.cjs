const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createDriverUpdates,registerDriverUpdates}=require('./driver-updates.cjs');
const {createOptimizerSession}=require('./optimizer-session.cjs');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');
const offer={id:'11111111-2222-3333-4444-555555555555',revision:6,title:"Vendor 'Driver' - 2",device:'Network',class:'Net',missing:false,blocked:''};
function setup({response=1,exit=0,updates=[offer],raw}={}){
 let time=0;
 const calls=[],events=[],dialogs=[],optimizer=createOptimizerSession();
 const service=createDriverUpdates({
  worker:"D:\\GTM's папка\\driver-updates.ps1",platform:'win32',release:()=>'10.0.26100',now:()=>time,optimizer,
  confirm:async options=>{dialogs.push(options);assert.equal(optimizer.current().phase,'confirmation');return {response}},
  activities:{add:async rows=>events.push(...rows)},
  execute:(program,args,opts,done)=>{
   assert.equal(opts.windowsHide,true);assert.ok(args.includes('Hidden'));assert.equal(program,windowsPowerShellExecutable());
   calls.push(args);
   if(args.includes('-File')){
    assert.equal(args.at(-1),'scan');assert.equal(args.includes('install'),false);
    done(null,raw??JSON.stringify({ok:true,updates}));
   }else{
    assert.equal(optimizer.current().phase,'windows');
    assert.equal(opts.timeout,undefined);
    done(null,String(exit));
   }
  }
 });
 return {service,calls,events,dialogs,optimizer,advance:()=>{time+=300001},scan:()=>service.search('11'),install:()=>service.install('11',offer.id,offer.revision)};
}
test('scan is read only, shared between concurrent callers and limited to the real Windows version',async()=>{
 const data=setup({updates:[offer,offer,{...offer,id:'22222222-3333-4444-5555-666666666666',missing:true}]});
 assert.throws(()=>data.service.search('10'),/Windows/);
 const [first,second]=await Promise.all([data.scan(),data.scan()]);
 assert.equal(first.updates.length,2);
 assert.equal(first.updates[0].missing,true);
 assert.deepEqual(first,second);
 await data.scan();assert.equal(data.calls.length,1);assert.equal(data.dialogs.length,0);
 data.advance();await data.scan();assert.equal(data.calls.length,2);
 await data.service.search('11',true);assert.equal(data.calls.length,3);
});
test('untrusted titles never enter the command and installs require explicit approval of the cached revision',async()=>{
 const data=setup({exit:10});
 assert.equal((await data.install()).code,20);
 await data.scan();
 await assert.rejects(data.service.install('10',offer.id,offer.revision),/Windows/);
 assert.equal((await data.service.install('11',offer.id,7)).code,20);
 assert.equal((await data.service.install('11',offer.id+"'",6)).code,20);
 assert.equal(data.dialogs.length,0);
 const result=await data.install();
 assert.equal(result.ok,true);assert.equal(result.restart,true);
 assert.equal(data.dialogs.length,1);assert.equal(data.events.length,1);assert.equal(data.calls.length,2);
 const command=data.calls[1].at(-1);
 assert.match(command,/-Verb RunAs -WindowStyle Hidden/);
 const body=Buffer.from(command.match(/-EncodedCommand ([\w+/=]+)/)[1],'base64').toString('utf16le');
 assert.equal(body,"& 'D:\\GTM''s папка\\driver-updates.ps1' -Mode install -UpdateId '"+offer.id+"' -Revision 6; exit $LASTEXITCODE");
 assert.equal((await data.install()).code,20);
});
test('malformed or stale driver offers, pending licences and canceled requests do not start an installer',async()=>{
 for(const bad of [{class:'Firmware'},{blocked:'other'},{id:"x';exit"},{revision:0},{revision:2**40}]){
  const data=setup({updates:[{...offer,...bad}]});
  assert.equal((await data.scan()).ok,false);
  assert.equal((await data.install()).ok,false);assert.equal(data.calls.length,1);
 }
 for(const blocked of ['license','interactive']){
  const data=setup({updates:[{...offer,blocked}]});await data.scan();
  assert.equal((await data.install()).code,21);assert.equal(data.calls.length,1);assert.equal(data.dialogs.length,0);
 }
 const data=setup({response:0});await data.scan();assert.ok((await data.install()).cancelled);
 data.advance();assert.equal((await data.install()).code,20);assert.equal(data.calls.length,1);
 const broken=setup({raw:'bad'});assert.equal((await broken.scan()).ok,false);assert.equal((await broken.install()).ok,false);
});
test('a canceled UAC prompt, installation failure and double-click are distinct from success',async()=>{
 for(const code of [27,20,21,22,23,24,25,26,0]){
  const data=setup({exit:code});await data.scan();
  const job=data.install();
  await assert.rejects(data.install(),/операции/);
  const result=await job;
  assert.equal(Boolean(result.cancelled),code===27);
  assert.equal(result.ok,[0,27].includes(code));assert.equal(data.optimizer.isRunning(),false);
  assert.equal(data.calls.length,2);
 }
});
test('declining UAC allows a retry with new consent but never renews the offer',async()=>{
 const data=setup({exit:27});
 await data.scan();
 assert.ok((await data.install()).cancelled);
 assert.ok((await data.install()).cancelled);
 assert.equal(data.dialogs.length,2);
 assert.equal(data.events.length,0);
 data.advance();
 assert.equal((await data.install()).code,20);
 assert.equal(data.dialogs.length,2);
});
test('driver IPC rejects other windows and never opens a renderer-supplied settings URL',async()=>{
 const ipc={},opened=[];
 registerDriverUpdates({app:{isPackaged:false},ipcMain:{handle:(name,fn)=>ipc[name]=fn},shell:{openExternal:url=>opened.push(url)},trusted:event=>event===1});
 for(const fn of Object.values(ipc))assert.throws(()=>fn(2),/окно/);
 await ipc['drivers:settings'](1,'https://example.invalid');
 assert.match(opened[0],/^ms-settings:windowsupdate(-optionalupdates)?$/);
});
const pwsh=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('production Windows Update and hardware queries with isolated fixtures', {skip:!pwsh},()=>{
 const output=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'driver-updates.logic.tests.ps1')],{
  env:process.platform==='win32'?windowsPowerShellEnvironment():process.env,timeout:30000,encoding:'utf8'
 });
 assert.match(output,/PASS: WUA/);
});
test('Windows reads real hardware with no full PnP instance paths', {skip:process.platform!=='win32'},()=>{
 const output=execFileSync(pwsh,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'hardware.ps1')],{
  env:windowsPowerShellEnvironment(),timeout:90000,encoding:'utf8'
 });
 const data=JSON.parse(output.replace(/^\uFEFF/,''));
 assert.ok(['x86','x64','arm64','unknown'].includes(data.architecture));
 assert.ok(data.version==='10'||data.version==='11');
 for(const device of [...data.bluetooth,...data.network])if(device.hardwareId)assert.match(device.hardwareId,/^(VEN|VID)_[A-F0-9]{4}$/);
});
