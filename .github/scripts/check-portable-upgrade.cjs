// Build an isolated, lower-version portable from current code with its own
// disposable test signing key and two in-memory network responses. Everything
// from the Settings click to the new launcher uses the production code.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function run(){
 if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.platform!=='win32')throw Error('Requires disposable Windows runner');
 const folder=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'GTM Проверка '));
 const exe=path.join(folder,'GTM-PC-Test-x64.exe');
 const binary=path.resolve(process.argv[2]);
 const version=require('../../package.json').version;
 const hash=sha(binary);
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
 const message=require('../../electron/portable-update.cjs').statement(version,fs.statSync(binary).size,hash);
 const body=message+' '+crypto.sign(null,Buffer.from(message),privateKey).toString('base64');
 const fixture=path.join(folder,'app');
 fs.mkdirSync(fixture);
 for(const dir of ['electron','shared','dist','assets'])fs.cpSync(dir,path.join(fixture,dir),{recursive:true});
 const manifest=require('../../package.json');
 const build=structuredClone(manifest.build);
 delete build.directories;
 // No production signing key, test flags or debug entry point in the shipped app.
 fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:manifest.name,author:manifest.author,version:'0.0.1-beta.1',main:manifest.main,description:manifest.description}));
 fs.writeFileSync(path.join(fixture,'electron/update-public.pem.txt'),publicKey.export({type:'spki',format:'pem'}));
 const main=path.join(fixture,'electron/main.cjs');
 fs.writeFileSync(main,`globalThis.fetch=async url=>{
   if(url.startsWith('https://api.github.com/'))return Response.json([{draft:false,tag_name:'v'+${JSON.stringify(version)},prerelease:true,body:${JSON.stringify(body)}}]);
   if(url.endsWith('/GTM-PC-'+${JSON.stringify(version)}+'-x64.exe'))return new Response(require('node:stream').Readable.toWeb(require('node:fs').createReadStream(${JSON.stringify(binary)})));
   throw Error('Unexpected request');
 };\n`+fs.readFileSync(main,'utf8'));
 // Record unexpected exceptions only in the disposable test copy. Do not log
 // process environments, command lines or user directories.
 const report=path.join(folder,'preparation.txt');
 const updater=path.join(fixture,'electron/portable-update.cjs');
 const original=fs.readFileSync(updater,'utf8');
 const debug=original.replace("if(action==='install'&&!handedOff",`if(action==='install')require('node:fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify([error.name,error.code,error.message.slice(0,120),error.stack?.split('\\n').slice(1,4).map(s=>s.split(/[\\\\/]/).pop())]));if(action==='install'&&!handedOff`);
 if(original===debug)throw Error('Missing test diagnostics');
 fs.writeFileSync(updater,debug);
 const builder=require('electron-builder');
 const files=await builder.build({projectDir:fixture,targets:builder.Platform.WINDOWS.createTarget(['portable'],builder.Arch.x64),publish:'never',
  config:{...build,electronVersion:require('electron/package.json').version,compression:'store',directories:{output:path.join(folder,'out')}}});
 const file=files.find(v=>v.endsWith('.exe'));
 if(!file)throw Error('Missing test build');
 fs.copyFileSync(file,exe);
 if(sha(exe)===hash)throw Error('Two different builds required');
 const port=18000+crypto.randomInt(10000);
 const child=spawn(exe,['--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{stdio:'ignore',cwd:folder});
 let ws,evalUI,seq=0;
 try{
  for(let i=0;i<180;i++){
   await wait(300);
   const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json()).catch(()=>[]);
   const tab=pages.find(p=>p.type==='page'&&p.url.includes('app.asar')&&p.url.endsWith('index.html'));
   if(!tab)continue;
   ws=new WebSocket(tab.webSocketDebuggerUrl);
   await new Promise((ok,fail)=>{ws.onopen=ok;ws.onerror=fail});
   break;
  }
  if(!ws)throw Error('No GTM window');
  evalUI=expression=>new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>reject(Error('Renderer timed out')),5500);
   ws.onmessage=e=>{const msg=JSON.parse(e.data);if(msg.id===id){clearTimeout(timer);if(msg.result?.exceptionDetails)reject(Error('UI unavailable'));else resolve(msg.result?.result?.value)}};
   ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}));
  });
  const click=async selector=>{
   for(let i=0;i<160;i++){
    if(await evalUI(`(()=>{const b=document.querySelector('${selector}');if(!b||b.disabled||b.closest('[inert]'))return false;b.click();return true})()`))return;
    await wait(250);
   }
   throw Error('Missing button '+selector);
  };
  await click('.general-settings-button');
  let last;
  for(let i=0;i<600;i++){
   if(child.exitCode!==null||ws.readyState!==1)break;
   const state=await evalUI("[document.querySelector('.app-update button.button')?.textContent,document.querySelector('.app-update small')?.textContent]").catch(e=>{if(ws.readyState===1)throw e});
   if(state?.[0]==='Повторить установку'){console.log('Installer error',state[1],fs.existsSync(report)?fs.readFileSync(report,'utf8'):'');break}
   if(state?.[0]&&state[0]!==last){
    console.log('Upgrade settings',...state);
    last=state[0];
    if(['Проверить','Скачать','Обновить и перезапустить'].includes(last)){
     if(last==='Проверить'&&i>8)break;
     await click('.app-update button.button');
    }
   }
   await wait(250);
  }
  if(child.exitCode===null&&ws.readyState===1){
   console.log('Upgrade final status',await evalUI("document.querySelector('.app-update')?.innerText"));
   throw Error('No restart');
  }
  for(let i=0;i<220;i++){
   await wait(400);
   if(child.exitCode!==null&&fs.existsSync(exe)&&!fs.readdirSync(folder).some(v=>v.startsWith('.gtm-update-')))break;
  }
  const leftover=fs.readdirSync(folder).find(v=>v.startsWith('.gtm-update-'));
  console.log('Upgrade after restart',sha(exe)===hash?'new':'original',child.exitCode,
    leftover?fs.readdirSync(path.join(folder,leftover)).map(v=>v.split('-')[0]):'confirmed');
  if(sha(exe)!==hash||child.exitCode!==0||fs.readdirSync(folder).some(v=>v.startsWith('.gtm-update-')))throw Error('New binary did not confirm');
  console.log('PASS Settings button, signed download, restart and acknowledgement across different EXEs');
 }finally{
  if(ws?.readyState===1&&evalUI)await evalUI('window.close()').catch(()=>{});
  ws?.close();
 }
}
run().catch(e=>{console.error('Upgrade diagnostic',e.message);process.exitCode=1});
