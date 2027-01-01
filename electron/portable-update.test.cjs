const test=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),os=require('node:os'),path=require('node:path'),fs=require('node:fs/promises');
const {newer,selectRelease,statement,download,fetchRelease,registerUpdater}=require('./portable-update.cjs');
const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
const binary=Buffer.alloc(1024*1024,23);
const sha=crypto.createHash('sha256').update(binary).digest('hex');
function signed(version){
 const msg=statement(version,binary.length,sha);
 return {draft:false,tag_name:'v'+version,body:'description\r\n'+msg+' '+crypto.sign(null,Buffer.from(msg),privateKey).toString('base64')+'\r\n',prerelease:version.includes('-')};
}
test('numeric versions, channel filtering, verified release not arbitrary URLs',()=>{
 assert.ok(newer('0.28.0-beta.10','0.28.0-beta.9'));
 assert.ok(newer('0.28.0','0.28.0-beta.28'));
 assert.ok(!newer('0.28.0-beta.10','0.28.0'));
 assert.ok(!newer('1.0.0/evil','0.28.0'));
 const current='0.28.0-beta.5',next=signed('0.28.0-beta.6');
 assert.equal(selectRelease([next],'0.27.0',publicKey),null);
 assert.equal(selectRelease([next],next.tag_name.slice(1),publicKey),null);
 const chosen=selectRelease([{...signed('4.0.0'),draft:true},next,signed('0.28.0-beta.10')],current,publicKey);
 assert.equal(chosen.version,'0.28.0-beta.10');
 assert.equal(chosen.url,'https://media.githubusercontent.com/media/73skrxll-cmd/GTM-PC/v0.28.0-beta.10/GTM-PC-0.28.0-beta.10-x64.exe');
 for(const bad of [{body:''},{tag_name:'v1.0.0'},{body:next.body.replace(sha,'0'.repeat(64))},{body:next.body.repeat(2)}]){
  assert.throws(()=>selectRelease([{...next,...bad}],current,publicKey),/Подпись/);
 }
 assert.throws(()=>selectRelease([next],current),/Подпись/);
});
test('bounded downloads reject redirects, corruption, short data and cancellation; no overwrite',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-download-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const release=selectRelease([signed('1.0.0')],'0.1.0',publicKey);
 const controller=new AbortController(),progress=[];
 async function run(id,bytes,status=200){
   return download(release,path.join(dir,id),controller.signal,n=>progress.push(n),async(url,params)=>{
     assert.equal(params.redirect,'error');assert.equal(url,release.url);
     return new Response(bytes,{status});
   });
 }
 await run('ok',new ReadableStream({start(c){c.enqueue(binary.subarray(0,1234));c.enqueue(binary.subarray(1234));c.close()}}));
 assert.equal(progress.at(-1),100);assert.deepEqual(await fs.readFile(path.join(dir,'ok')),binary);
 await assert.rejects(run('ok',binary),{code:'EEXIST'});
 await assert.rejects(run('short',binary.subarray(0,-1)),/SHA/);
 await assert.rejects(run('bad',Buffer.alloc(binary.length)),/SHA/);
 await assert.rejects(run('large',Buffer.alloc(binary.length+1)),/Размер/);
 await assert.rejects(run('redirect',binary,302),/недоступна/);
 controller.abort();await assert.rejects(run('cancelled',binary),{name:'AbortError'});
 await assert.rejects(fetchRelease('1.0.0',undefined,async()=>new Response('[]',{status:403})),/ограничил/);
});
test('update IPC requires trusted frame and rejects renderer requests to supply executable, path or URL',async()=>{
 let handle;
 const app={isPackaged:false};
 registerUpdater({app,ipcMain:{handle:(_,fn)=>{handle=fn}},trusted:e=>e===1,readSignal:new AbortController().signal});
 assert.throws(()=>handle(2,'status'),/окно/);
 assert.equal(handle(1,{url:'https://example.org'}).phase,'unsupported');
});
const {windowsPowerShellExecutable,windowsPowerShellEnvironment}=require('./windows-powershell.cjs');
const pwsh=process.platform==='win32'?windowsPowerShellExecutable():process.env.GTM_TEST_PWSH;
test('production replacement and rollback preserve the old file, refuse tampering and support spaces',{skip:!pwsh},async t=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-replace-'));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const worker=await fs.readFile(path.join(__dirname,'replace-portable.ps1'),'utf8');
 const definitions=worker.replace(/^\uFEFF/,'').split('$launcher=Get-Process')[0];
 const fixture=definitions+`
 [IO.File]::WriteAllText($exe,'previous')
 [IO.File]::WriteAllText($new,'next')
 $original=Digest $exe
 $expected=Digest $new
 Replace-Portable $original $expected
 if((Digest $exe) -ne $expected -or (Digest $old) -ne $original){throw 'bad swap'}
 Restore-Portable $original $expected
 if((Digest $exe) -ne $original -or (Digest $new) -ne $expected){throw 'bad recovery'}
 [IO.File]::WriteAllText($new,'corrupt')
 $blocked=$false
 try {Replace-Portable $original $expected} catch {$blocked=$true}
 if(!$blocked -or (Digest $exe) -ne $original){throw 'tampered'}
 [Console]::WriteLine('PASS')
 `;
 const env={...(process.platform==='win32'?windowsPowerShellEnvironment():process.env),
   GTM_UPDATE_EXE:path.join(folder,'GTM PC.exe'),GTM_UPDATE_DIR:folder};
 const result=require('node:child_process').execFileSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(fixture,'utf16le').toString('base64')],{env,timeout:30000,encoding:'utf8'});
 assert.match(result,/PASS/);
});
