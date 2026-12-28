const {test}=require('node:test');
const assert=require('node:assert/strict');
const {apps,links,actions,validateAction}=require('./policy.cjs');
test('system actions reject mismatched Windows and untrusted identifiers',()=>{
  assert.throws(()=>validateAction('temp','11','10'));
  assert.throws(()=>validateAction('temp','12','12'));
  assert.throws(()=>validateAction('toString','11','11'));
  assert.throws(()=>validateAction('temp; Remove-Item C:','11','11'));
  for(const id of Object.keys(actions)) for(const version of ['10','11']) assert.equal(validateAction(id,version,version),actions[id]);
});
test('every visible app has a direct HTTPS installer with a fixed local filename',()=>{
  for(const app of Object.values(apps)) {
    assert.equal(new URL(app.url).protocol,'https:');
    assert.equal(new URL(app.page).protocol,'https:');
    assert.match(app.file,/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(exe|msixbundle)$/);
    if(app.sha256)assert.match(app.sha256,/^[a-f0-9]{64}$/);
  }
  for(const id of ['vlc','memreduct','nanazip','qbittorrent'])assert.ok(apps[id].sha256);
  for(const url of Object.values(links)) assert.equal(new URL(url).protocol,'https:');
});

test('the catalogue targets the official Epic Preview build and keeps only visible apps',()=>{
  assert.deepEqual(Object.keys(apps).sort(),['discord','epic','firefox','memreduct','nanazip','qbittorrent','steam','vlc']);
  assert.equal(apps.epic.page,'https://launcher.epicgames.com/');
  assert.equal(apps.epic.url,'https://launcher-public-service-prod06.ol.epicgames.com/launcher/api/installer/download/EpicGamesLauncherSetup-x86_64.exe');
  assert.equal(apps.epic.category,'Игры');
  assert.equal(apps.epic.file,'EpicGamesLauncherSetup.exe');
  const {checkInstallerResponse}=require('./app-installer.cjs');
  const res={body:{},ok:true,status:200,url:'https://content-download-egs.distro.on.epicgames.com/Builds/EGLv2/0.139.0%2Bg4a988bb/Windows/EpicGamesLauncherSetup.exe'};
  assert.doesNotThrow(()=>checkInstallerResponse('epic',res));
  assert.doesNotThrow(()=>checkInstallerResponse('epic',{...res,url:apps.epic.url}));
  for(const url of ['https://example.org/setup.exe',res.url.replace('EGLv2','UnrealEngineLauncher'),res.url.replace('https:','http:')]){
    assert.throws(()=>checkInstallerResponse('epic',{...res,url}));
  }
});
test('only the Preview installation gets the installed badge, regardless of record order',()=>{
  const {matchInstalled}=require('./installed-apps.cjs');
  const unrelated=[{name:'Epic Games Launcher',version:'1.3.210.0'},{name:'Epic Online Services'},{name:'Microsoft Visual Studio Code (User)'},{name:'Epic Games Launcher Updater',version:'0.139.0'}];
  assert.deepEqual(matchInstalled(unrelated),{});
  for(const name of ['Epic Games Launcher Preview','Epic Games Launcher (Preview)','Epic Games Launcher']){
    const preview={name,version:'0.139.0'};
    for(const rows of [[...unrelated,preview],[preview,...unrelated]])assert.equal(matchInstalled(rows).epic.version,preview.version);
  }
  assert.equal(matchInstalled([{name:'Epic Games Launcher',version:'P 0.139.0'}]).epic.source,'registry');
});
test('installer writes handle split headers and reject redirects to HTML or truncated files',async t=>{
  const {saveInstaller}=require('./app-installer.cjs');
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-installer-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const destination=path.join(dir,apps.epic.file),events=[];
  const data=Buffer.alloc(90);data.write('MZ');
  const ac=new AbortController();
  const run=(buffer,length=buffer.length)=>{
    const response=new Response(new ReadableStream({start(c){c.enqueue(buffer.subarray(0,1));c.enqueue(buffer.subarray(1));c.close()}}),{headers:{'content-length':String(length)}});
    Object.defineProperty(response,'url',{value:apps.epic.url});
    return saveInstaller({id:'epic',response,destination,progress:x=>events.push(x),signal:ac.signal});
  };
  await run(data);
  assert.deepEqual(await fs.readFile(destination),data);
  assert.deepEqual(events.at(-1),{id:'epic',bytes:data.length,percent:100});
  await assert.rejects(run(Buffer.from('<html>')),/тип файла/);
  await assert.rejects(run(data,100),/прервалась/);
  ac.abort();
  await assert.rejects(run(data),{name:'AbortError'});
  assert.deepEqual(await fs.readFile(destination),data);
  assert.deepEqual(await fs.readdir(dir),[apps.epic.file]);
});
test('redirects must be valid before a network request leaves the main process',async()=>{
  const {requestInstaller}=require('./app-installer.cjs');
  const signal=new AbortController().signal;
  for(const location of ['http://discord.com/x','https://discord.com.untrusted.example/x','https://user@discord.com/x','https://discord.com:7777/bin']){
    const calls=[];
    await assert.rejects(requestInstaller('discord',signal,async(url,params)=>{
      assert.equal(params.redirect,'manual');assert.equal(params.credentials,'omit');
      calls.push(url);return new Response(null,{status:302,headers:{location}});
    }));
    assert.deepEqual(calls,[apps.discord.url]);
  }
  await assert.rejects(requestInstaller('__proto__',signal,()=>assert.fail('Unrecognized id')));
  const location='https://stable.dl2.discordapp.net/bin.exe';
  const calls=[];
  const result=await requestInstaller('discord',signal,async url=>{
    calls.push(url);return calls.length===1?new Response(null,{status:302,headers:{location}}):new Response('done');
  });
  assert.equal(await result.text(),'done');assert.deepEqual(calls,[apps.discord.url,location]);
});
test('NanaZip is a checked MSIX bundle, failed validation never overwrites existing files',async t=>{
  const {saveInstaller}=require('./app-installer.cjs');
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gtm-package-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const destination=path.join(dir,apps.nanazip.file);
  await fs.writeFile(destination,'previous file');
  const run=(data,opts={})=>{
    const response=new Response(new ReadableStream({start(c){
      for(const byte of data)c.enqueue(Uint8Array.of(byte));
      c.close();
    }}),{status:opts.status||200});
    Object.defineProperty(response,'url',{value:apps.nanazip.url});
    return saveInstaller({id:'nanazip',response,destination,progress:()=>{},signal:AbortSignal.timeout(10000),...opts});
  };
  const data=Buffer.alloc(100);data.set([80,75,3,4]);
  await assert.rejects(run(data,{status:206}),/полный/);
  await assert.rejects(run(data,{destination:destination+'.exe'}),/расширением/);
  await assert.rejects(run(Buffer.from('MZ')),/тип файла/);
  await assert.rejects(run(data),/SHA-256/);
  const controller=new AbortController();
  await assert.rejects(run(data,{signal:controller.signal,progress:()=>controller.abort()}),{name:'AbortError'});
  assert.equal(await fs.readFile(destination,'utf8'),'previous file');
  assert.deepEqual(await fs.readdir(dir),[apps.nanazip.file]);
});
