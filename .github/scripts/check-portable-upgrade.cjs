// End-to-end diagnostic for the published Beta 5 on a disposable GitHub runner.
// No application switches for test mode. Exercise the same signed public feed as the user.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function run(){
 if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.platform!=='win32')throw Error('Requires disposable Windows runner');
 const old='0.28.0-beta.5';
 const folder=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'GTM Проверка '));
 const exe=path.join(folder,'GTM-PC-'+old+'-x64.exe');
 const url='https://media.githubusercontent.com/media/73skrxll-cmd/GTM-PC/v'+old+'/'+path.basename(exe);
 const response=await fetch(url,{signal:AbortSignal.timeout(60000)});
 if(!response.ok)throw Error('Release unavailable '+response.status);
 fs.writeFileSync(exe,Buffer.from(await response.arrayBuffer()),{flag:'wx'});
 if(sha(exe)!=='bf7a47eee9f3e68832b7b9bc87e456057ff7b50608666c7fc99260e08e44f19e')throw Error('Unexpected published EXE');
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
   const state=await evalUI("[document.querySelector('.app-update button')?.textContent,document.querySelector('.app-update small')?.textContent]");
   if(state?.[0]&&state[0]!==last){
    console.log('BETA5 settings',...state);
    last=state[0];
    if(['Проверить','Скачать','Обновить и перезапустить'].includes(last)){
     if(i>10&&last==='Проверить')break;
     await click('.app-update button');
    }
   }
   await wait(250);
  }
  if(child.exitCode===null&&ws.readyState===1){
   console.log('BETA5 final status',await evalUI("document.querySelector('.app-update')?.innerText"));
   throw Error('No restart');
  }
  for(let i=0;i<220;i++){
   await wait(400);
   if(child.exitCode!==null&&fs.existsSync(exe)&&!fs.readdirSync(folder).some(v=>v.startsWith('.gtm-update-')))break;
  }
  console.log('BETA5 after restart',sha(exe),child.exitCode,fs.readdirSync(folder).length);
  if(sha(exe)==='bf7a47eee9f3e68832b7b9bc87e456057ff7b50608666c7fc99260e08e44f19e')throw Error('Still running Beta 5');
 }finally{
  if(ws?.readyState===1&&evalUI)await evalUI('window.close()').catch(()=>{});
  ws?.close();
 }
}
run().catch(e=>{console.error('BETA5 diagnostic',e.message);process.exitCode=1});
