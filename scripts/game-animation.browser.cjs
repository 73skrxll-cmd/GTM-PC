// Real Chromium checks with a controlled native bridge. Native Windows application
// and rollback tests run separately in electron/optimization.windows.test.cjs.
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os'),path=require('node:path'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const output=process.env.GTM_TEST_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'gtm-animation-'));
fs.mkdirSync(output,{recursive:true});
const port=Number(process.env.GTM_TEST_PORT||5179),debugPort=9300+Math.floor(Math.random()*300);
const origin='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:root,stdio:['ignore',fs.openSync(path.join(output,'vite.log'),'w'),'inherit']});
// The output directory can outlive a runner. Never reuse Chromium's process
// singleton lock or cached application data from an earlier machine.
const browserProfile=fs.mkdtempSync(path.join(os.tmpdir(),'gtm-ui-profile-'));
const browser=spawn(process.env.CHROMIUM_BIN||'chromium',['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-first-run','--disable-background-networking','--remote-debugging-port='+debugPort,'--user-data-dir='+browserProfile,'about:blank'],{stdio:['ignore','ignore',fs.openSync(path.join(output,'chromium.log'),'w')]});
browser.once('close',()=>fs.rm(browserProfile,{force:true,recursive:true,maxRetries:3},()=>{}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let ws,launchError;browser.on('error',error=>{launchError=error});
const deadline=setTimeout(()=>{console.error('UI validation timed out; output: '+output);browser.kill('SIGKILL');server.kill();process.exit(1)},300000);
(async()=>{
 for(let i=0;i<100;i++){if(launchError)throw launchError;try{if((await fetch(origin)).ok)break}catch{}await delay(100)}
 let pages;
 for(let i=0;i<75;i++){
  if(launchError)throw launchError;
  if(browser.exitCode!==null)break;
  try{pages=await (await fetch('http://127.0.0.1:'+debugPort+'/json')).json();if(pages.some(page=>page.type==='page'))break}catch{}
  await delay(200);
 }
 assert.ok(pages?.some(page=>page.type==='page'),'Chromium debugging page; exit='+browser.exitCode+'; '+fs.readFileSync(path.join(output,'chromium.log'),'utf8').slice(-6000));
 ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
 let seq=0;const pending=new Map();
 ws.onmessage=e=>{const msg=JSON.parse(e.data);if(msg.method==='Runtime.exceptionThrown')console.error('Browser exception:',JSON.stringify(msg.params.exceptionDetails));if(msg.id){const [resolve,reject]=pending.get(msg.id);pending.delete(msg.id);msg.error?reject(new Error(JSON.stringify(msg.error))):resolve(msg.result)}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,[resolve,reject]);ws.send(JSON.stringify({id,method,params}))});
 const evaluate=async expression=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value};
 const waitFor=async(expression,label,attempts=100)=>{
  for(let i=0;i<attempts;i++){
   try{if(await evaluate(expression))return}catch(error){if(!/context|navigat/i.test(String(error)))throw error}
   await delay(100);
  }
  throw Error(label+' did not become ready: '+await evaluate(`document.body.innerText.slice(0,2500)`));
 };
 const click=async text=>{
  const operation=`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)return false;b.click();return true})()`;
  await waitFor(operation,'Button '+text);await delay(400);
 };
 await send('Page.enable');await send('Runtime.enable');await send('Emulation.setFocusEmulationEnabled',{enabled:true});
 const hardware={demo:false,architecture:'x64',deviceType:'desktop',version:'11',build:'26100',cpu:'AMD Ryzen 5 5600X',gpu:['NVIDIA GeForce RTX 3060'],gpuDrivers:[{name:'NVIDIA GeForce RTX 3060',version:'580.0'}],board:'B550',vendor:'ASRock',network:[{name:'Realtek PCIe GbE'}],audio:[{name:'Realtek Audio'}],ram:32,disks:[]};
 hardware.slots=2;
 hardware.memory=Array.from({length:2},()=>({manufacturer:'Kingston',partNumber:'KF432C16',capacityGiB:16,configuredSpeed:2666,speed:3200}));
 const {buildDriverCatalog}=await import(pathToFileURL(path.join(root,'shared/drivers.mjs')).href);
 const categories=buildDriverCatalog(hardware,'11');
 const securityFixture={supported:true,checkedAt:'2026-11-06T10:30:00Z',firmware:'uefi',secureBoot:{enabled:true,source:'firmware',issue:null},tpm:{present:true,version:'2.0',enabled:true,ready:true,lockedOut:false,source:'tbs'}};
 const empty={ok:true,active:false,remaining:0,checks:[],savedGames:[],appliedTargets:[],windows:{version:'11',build:26100}};
 await send('Page.addScriptToEvaluateOnNewDocument',{source:`
 window.__cues=[];window.__burstStarts=[];HTMLMediaElement.prototype.play=async function(){
  window.__cues.push(this.src);
  if(this.src.includes('/selection.')||this.src.includes('/mismatch.'))window.__burstStarts.push(document.querySelector('.os-selection-overlay')?.dataset.stage);
 };
 window.__fps={enabled:true,supported:true,phase:'waiting-game',message:'',version:'2.6.0',games:[],runningGames:[]};window.__fpsToggles=[];window.__game=JSON.parse(sessionStorage.getItem('game-test')||'null')||${JSON.stringify(empty)};window.__paths={cs2:'C:/Games/cs2.exe',dota2:'D:/Dota/dota2.exe',deadlock:'D:/Deadlock/DeadlockClient.exe',fortnite:'C:/Games/FortniteClient.exe'};window.__requests=[];window.__dialogReplies=[];window.__security=${JSON.stringify(securityFixture)};window.__securityCalls=0;window.__recoveryOpened=0;window.__testHardware=${JSON.stringify(hardware)};
 if(!sessionStorage.getItem('theme-migration-checked')){localStorage.setItem('lagophone-theme','purple');sessionStorage.setItem('theme-migration-checked','1')}
 window.__testSettings=async()=>{document.querySelector('[aria-label="Общие настройки"]').click();await new Promise(r=>setTimeout(r,70))};window.__testCloseSettings=async()=>{document.querySelector('[aria-label="Закрыть общие настройки"]').click();await new Promise(r=>setTimeout(r,70))};window.__testTheme=async theme=>{await window.__testSettings();const select=document.querySelector('[aria-label="Цветовая тема"]');select.value=theme;select.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,70));await window.__testCloseSettings()};window.__testToggleEffects=async()=>{await window.__testSettings();document.querySelector('[aria-label="Анимации приложения"]').click();await new Promise(r=>setTimeout(r,70));await window.__testCloseSettings()}
 window.__updates=[];window.__reads=[];
 window.__release=sessionStorage.getItem('mock-release');
 window.__state={phase:'idle'};
 window.__changeUpdate=next=>{window.__state=next;window.__updateListener?.(next);return next};
 window.__thermal={cpu:{mhz:4500,temp:59,load:95,peak:98,source:'LibreHardwareMonitor'},gpu:[{name:'Dedicated GPU',temp:66,load:48}],ram:52,disks:[{number:1,busy:96,queue:0}]};
 window.lagophone={updateApp:async action=>{
   window.__updates.push(action);
   if(action==='status')return window.__state;
   const version=window.__release||'0.29.0-beta.3',size=113246208;
   if(action==='check'&&!window.__release&&document.querySelector('.workspace'))return window.__changeUpdate({phase:'current'});
   if(action==='check'&&window.__release==='error')return window.__changeUpdate({phase:'error',message:'Отключена сеть'});
   if(action==='download'&&window.__release)return window.__changeUpdate({phase:'downloading',version,size,percent:45});
   return window.__changeUpdate({phase:({check:'available',download:'ready',cancel:'available',install:'installing'})[action],version,size});
 },onAppUpdate:fn=>{window.__updateListener=fn;return()=>{window.__updateListener=null}},
 telemetry:async mode=>{
   window.__reads.push(mode);
   if(mode==='storage')return {at:Date.now(),disks:[{name:'SSD',number:0,type:'SSD',grade:'excellent',reason:'OK'},{name:'HDD',number:1,type:'HDD',grade:'poor',reason:'SMART'}]};
   return {at:Date.now(),...window.__thermal}
 },fpsStatus:async()=>JSON.parse(JSON.stringify(window.__fps)),setFpsEnabled:async enabled=>{window.__fpsToggles.push(enabled);window.__fps.enabled=enabled;return JSON.parse(JSON.stringify(window.__fps))},addFpsGame:async()=>{window.__fpsAdded=true;return JSON.parse(JSON.stringify(window.__fps))},windowChrome:sessionStorage.getItem('test-window-chrome')==='true',setWindowTheme:async theme=>{window.__windowTheme=theme},onAppDialog:callback=>{window.__dialogListener=callback;return()=>{window.__dialogListener=null}},respondAppDialog:async(id,response)=>{if(window.__dialogReplyError){window.__dialogReplyError=false;throw Error('IPC unavailable')}window.__dialogReplies.push({id,response});window.__dialogListener({closed:id});return true},system:async()=>JSON.parse(JSON.stringify(window.__testHardware)),securityStatus:async()=>{window.__securityCalls++;if(window.__securityError)throw Error('Access denied');return JSON.parse(JSON.stringify(window.__security))},openRecoverySettings:async()=>{window.__recoveryOpened++},onProgress:()=>()=>{},activities:async()=>({items:window.__activityItems||[],warning:''}),restartStatus:async()=>({pending:false}),optimizationStatus:async()=>({ok:true,active:true,needsRecovery:true,remaining:1,checks:[],windows:{version:'11',build:26100}}),powerOptimizationStatus:async()=>({...${JSON.stringify(empty)},power:'381b4222-f694-41f0-9685-ff5bb260df2e',plans:{balanced:true,lagophone:true}}),gameOptimizationStatus:async()=>{window.__inspections=(window.__inspections||0)+1;return structuredClone(window.__game)},
 diagnostics:async(mode,option)=>{
  if(mode==='overview')return {at:Date.now(),displays:[{label:'Primary',primary:true,width:1920,height:1080,hz:60,rates:[60,144],higher:144},{label:'Backup',width:1280,height:720,hz:null,rates:[]}],memory:{mode:'auto',volumes:[]},link:{kind:'wifi',mbps:300},peak:null};
  if(mode==='network'){window.__network=option;return {router:{address:'gateway',received:0},remote:{address:'public',received:10,median:18,jitter:2,loss:0}}}
  if(mode==='background'){
   const proc={name:'discord',instances:2,ram:590,cpu:8.1,pid:901,sustained:true,startup:true};
   return {seconds:30,cpu:[proc],ram:[proc],indexer:0.1,idle:true,at:1};
  }
  if(mode==='extras')return {downloads:1,restart:false,rgb:['iCUE','OpenRGB']};
  return null;
 },
 inspectProcess:async()=>({status:'Valid',publisher:'Test signature'}),
 settingsPage:async(route,version)=>{window.__page=[route,version]},
 supportReport:async(action,option)=>{window.__report=[action,option];return action==='preview'?{id:'sample',text:'GTM PC · preview'}:{saved:true}},
 gameDriver:async(action,id,version)=>{
   (window.__driverActions??=[]).push([action,id,version]);
   if(action==='apply'&&window.__cancelProfile)return {cancelled:true};
   const row=window.__game.savedGames.find(item=>item.id===id);
   if(action==='inspect'&&window.__driverConflict==='partial')return {managed:true,state:'conflict',message:'Не удалось прочитать все файлы профиля. Код NVAPI -7. Проверено 2 из 7. Изменения заблокированы. Запись для отката сохранена.'};
   if(action==='inspect'&&window.__driverConflict)return {managed:false,state:'conflict',message:'Драйвер нашёл несколько совпадений для этого EXE.'};
   if(action!=='inspect')row.driverManaged=action==='apply';
   return {profileName:'Counter-Strike 2',applications:['cs2.exe','cs2_launcher.exe'],managed:!!row.driverManaged,state:row.driverManaged?'active':'available',message:row.driverManaged?'Максимальная производительность NVIDIA включена. Перезапустите игру.':'Удерживает высокие частоты видеокарты в игре. Могут вырасти нагрев и расход энергии.'};
 },
 gameTool:async(action,id,version)=>{window.__lastTool=[action,id,version]},
 chooseOtherGame:async()=>{
   const id=window.__choice;if(!id)return null;
   const gamePath=window.__paths[id]||'E:/My Games/FirstGame.exe';
   window.__paths[id]=gamePath;
   return {id,name:gamePath.split('/').at(-1).replace('.exe',''),gamePath,existing:window.__game.savedGames.some(row=>row.id===id)};
 },
 removeGame:async id=>{
   const game=window.__game.savedGames.find(row=>row.id===id);
   window.__removed=id;
   window.__game={...window.__game,savedGames:window.__game.savedGames.filter(row=>row.id!==id),appliedTargets:window.__game.appliedTargets.filter(row=>row.gamePath!==game.gamePath)};
   sessionStorage.setItem('game-test',JSON.stringify(window.__game));
   return {ok:true,report:[]};
 },
 optimize:async input=>{window.__requests.push(input);window.__game={...window.__game,running:true,operation:{mode:'apply',phase:'windows'}};return new Promise((resolve,reject)=>window.__finish=()=>{if(window.__outcome){window.__game={...window.__game,running:false,operation:null};if(window.__outcome==='throw'){reject(Error('native test failure'));return}resolve({ok:window.__outcome==='cancelled',cancelled:window.__outcome==='cancelled',report:[],error:window.__outcome==='error'?'Native operation failed':undefined});return}const gamePath=window.__paths[input.game];window.__game={...window.__game,active:true,running:false,operation:null,savedGames:[...window.__game.savedGames.filter(g=>g.id!==input.game),{id:input.game,gamePath}],appliedTargets:[...window.__game.appliedTargets.filter(t=>t.gamePath!==gamePath),...input.selected.map(id=>({id,gamePath,enabled:true}))]};sessionStorage.setItem('game-test',JSON.stringify(window.__game));resolve({ok:true,report:[{id:'game-priority',status:'applied',message:'High verified'}]})})},
 driverUpdates:async()=>({ok:true,updates:[{id:'00000000-0000-0000-0000-000000000001',revision:7,title:'Realtek - Net - 11.77.0.1',device:'Realtek PCIe GbE',missing:true,blocked:''}]}),
 installDriver:async(version,id,revision)=>{window.__driverChoice={version,id,revision};return {ok:true,cancelled:true,message:'Установка отменена.'}},
 driverSettings:async()=>{window.__driverSettings=true},
 download:async id=>{(window.__downloads??=[]).push(id);return 'Сохранение отменено.'},
 installedApps:async()=>({ok:true,apps:{discord:{name:'Discord',version:'1.0',source:'registry'},'nvidia-app':{name:'NVIDIA App',version:'11.0',source:'registry'}}}),driverCatalog:async()=>(${JSON.stringify(categories)}),open:async id=>{window.__opened=id},openDriver:async id=>{window.__openedDriver=id}};
 `});
 await send('Storage.clearDataForOrigin',{origin,storageTypes:'local_storage'});
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 await send('Page.navigate',{url:origin+'/'});
 if(!process.env.GTM_TEST_FIRST_ONLY){
 const choiceShot=async name=>fs.writeFileSync(path.join(output,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
 // On first launch the Windows picker is mounted behind a single, finite introduction.
 await waitFor(`document.querySelector('.brand-intro')?.dataset.phase==='light'&&!!document.querySelector('.welcome')`,'First-launch light over the Windows picker');
 const introStart=await evaluate(`performance.now()`);
 await waitFor(`document.querySelector('.brand-intro')?.dataset.phase==='flight'&&document.querySelector('.brand-intro').checkVisibility({opacityProperty:true,visibilityProperty:true})`,'Visible flight phase');
 await waitFor(`document.querySelector('.brand-intro')?.dataset.phase==='settled'`,'GTM artwork settles');
 const brandPixels=await evaluate(`(()=>{
  const canvas=document.querySelector('.brand-intro canvas');
  const bytes=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  let white=0,blue=0;
  for(let i=0;i<bytes.length;i+=20){
   if(bytes[i]>170&&bytes[i+1]>170&&bytes[i+2]>170)white++;
   if(bytes[i]<60&&bytes[i+1]<150&&bytes[i+2]>180)blue++;
  }return {white,blue}
 })()`);
 assert.ok(brandPixels.white>1200&&brandPixels.blue>30,'Bright wordmark and blue exhaust in the settled frame');
 await choiceShot('flight-g-identity');
 await waitFor(`!document.querySelector('.brand-intro')`,'Introduction dismisses automatically');
 const introDuration=await evaluate(`performance.now()`)-introStart;
 assert.ok(introDuration>=3000&&introDuration<6000,'Introduction duration in ms: '+introDuration);
 await waitFor(`(()=>{
  const b=document.querySelector('.welcome [aria-label="Общие настройки"]');
  if(!b||b.disabled||b.closest('[inert]'))return false;
  const r=b.getBoundingClientRect();
  return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
 })()`,'Welcome controls accept input after the introduction');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 await delay(60);
 // A real mouse should light the button before any click, including on an SVG.
 const hoverPos=await evaluate(`(()=>{const b=document.querySelector('.welcome .general-settings-button'),r=b.getBoundingClientRect();return {x:r.x+r.width*.27,y:r.y+r.height*.5,w:r.width}})()`);
 const moveMouse=(x,y)=>send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,pointerType:'mouse'});
 await moveMouse(hoverPos.x,hoverPos.y);
 await waitFor(`(()=>{const b=document.querySelector('.welcome [data-sheen]');return b&&parseFloat(b.style.getPropertyValue('--sheen-x'))<40&&getComputedStyle(b,'::after').backgroundImage.includes('radial-gradient')&&!b.dataset.pressing})()`,'Glass at left of pointer target');
 await moveMouse(hoverPos.x+hoverPos.w*.45,hoverPos.y);
 await waitFor(`parseFloat(document.querySelector('.welcome [data-sheen]')?.style.getPropertyValue('--sheen-x'))>60`,'Light follows cursor over icon');
 await moveMouse(1,1);
 await waitFor(`!document.querySelector('[data-sheen]')`,'Reflection clears on leave');
 await evaluate(`(()=>{
  const b=document.querySelector('.welcome .general-settings-button');
  const r=b.getBoundingClientRect();
  window.__touch=(type,dx=0)=>b.dispatchEvent(new PointerEvent(type,{bubbles:true,isPrimary:true,pointerType:'touch',pointerId:45,buttons:type==='pointerup'?0:1,clientX:r.x+r.width/2+dx,clientY:r.y+r.height/2}));
  window.__touch('pointerdown');
 })()`);
 await waitFor("parseFloat(getComputedStyle(document.querySelector('.welcome .general-settings-button')).scale)>1.08",'Grow on press');
 await evaluate("window.__touch('pointermove',90)");
 await waitFor("parseFloat(getComputedStyle(document.querySelector('.welcome .general-settings-button')).translate)>4",'Button follows drag');
 assert.ok(await evaluate("getComputedStyle(document.querySelector('.welcome .general-settings-button'),'::after').backgroundImage.includes('radial-gradient')"));
 await evaluate("window.__touch('pointercancel')");
 await waitFor("!document.querySelector('[data-pressing]')",'Button returns after cancellation');
 await evaluate("window.__touch('pointerdown');window.__touch('pointerup')");
 await waitFor("parseFloat(getComputedStyle(document.querySelector('.welcome .general-settings-button')).scale)>1.03",'Quick press remains visible');
 await evaluate("window.__touch('pointerdown');window.__touch('pointerup')");
 assert.ok(await evaluate("parseFloat(getComputedStyle(document.querySelector('.welcome .general-settings-button')).scale)<1"),'Another rapid press immediately restarts compression');
 await waitFor("parseFloat(getComputedStyle(document.querySelector('.welcome .general-settings-button')).scale)>1.03",'Repeated click rebounds');
 await waitFor("!document.querySelector('[data-pressing]')",'Spring settles');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 console.log('PASS elastic press, pointer tracking, highlight, cancellation and release');
 await evaluate(`document.body.offsetHeight;document.fonts.ready.then(()=>true)`);
 assert.equal(await evaluate(`document.body.textContent.includes('PC UTILITY')`),false);
 assert.ok(await evaluate(`!!document.querySelector('.welcome-emblem')`),await evaluate(`document.body.innerText.slice(0,2500)`));
 assert.equal(await evaluate(`document.documentElement.dataset.theme`),'black','Legacy colour themes migrate to black');
 await evaluate(`document.querySelector('[aria-label="Общие настройки"]').click()`);await waitFor(`!!document.querySelector('.general-settings')`,'General settings on welcome');
 assert.deepEqual(await evaluate(`[...document.querySelector('[aria-label="Цветовая тема"]').options].map(option=>option.value)`),['black','white']);
 assert.equal(await evaluate(`window.__cues.length`),1,'A single sound at startup');
 assert.ok(await evaluate(`document.querySelector('[aria-label="Звуковые эффекты"]').checked`));
 assert.equal(await evaluate(`document.querySelectorAll('.general-settings input[type="range"]').length`),0);
 await evaluate(`document.querySelector('[aria-label="Звуковые эффекты"]').click()`);
 assert.equal(await evaluate(`localStorage.getItem('gtm-sounds')`),'off');
 for(const label of ['Проверить','Скачать','Обновить и перезапустить']){
  await waitFor(`document.querySelector('.app-update button')?.textContent===${JSON.stringify(label)}`,'Update '+label);
  await evaluate(`document.querySelector('.app-update button').click()`);
 }
 await waitFor(`document.querySelector('.app-update button')?.disabled`,'Prevent duplicate portable handoff');
 assert.deepEqual(await evaluate('window.__updates.slice(-4)'),['status','check','download','install']);
 assert.equal(await evaluate(`document.querySelectorAll('.theme-control,.effects-toggle').length`),0,'One general settings button replaces the old icons');
 await evaluate(`document.querySelector('[aria-label="Закрыть общие настройки"]').click()`);

 assert.ok((await evaluate(`document.body.textContent`)).includes('GTM PC'));
 assert.equal(await evaluate(`document.querySelector('.brand-motto').textContent.trim().toLowerCase()`),'get the most of pc');
 await send('Page.bringToFront');await send('Emulation.setFocusEmulationEnabled',{enabled:true});await evaluate(`window.dispatchEvent(new Event('focus'))`);
 const checkQuietBackground=async()=>{
  assert.equal(await evaluate(`document.querySelectorAll('.theme-atmosphere,.ambient-stars,.shooting-star,.snowfall').length`),0,'The new workspace does not mount a weather animation');
  assert.ok(await evaluate(`[document.documentElement,document.body,document.querySelector('#root')].every(e=>e.getAnimations().every(a=>a.effect.getTiming().iterations!==Infinity))`),'No continuous animation on the page background');
 };
 const checkMark=async(selector,minSize,maxSize)=>{
  const image=JSON.stringify(selector+' img.brand-mark');
  await waitFor(`document.querySelector(${image})?.complete&&document.querySelector(${image}).naturalWidth>0`,'Loaded mark in '+selector);
  const mark=await evaluate(`(()=>{
   const el=document.querySelector(${image}),r=el.getBoundingClientRect();
   return{source:el.currentSrc,width:r.width,height:r.height,visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true})}
  })()`);
  assert.equal(new URL(mark.source).pathname,'/assets/flight-g.svg','GTM mark in '+selector);
  assert.ok(mark.visible&&mark.width>=minSize&&mark.width<=maxSize&&Math.abs(mark.width-mark.height)<2,'Visible square mark in '+selector+' at '+mark.width+'×'+mark.height);
  return mark.source;
 };
 const checkArtwork=async container=>{
  const image=JSON.stringify(container+' .gtm-artwork img, '+container+' img.gtm-artwork');
  await waitFor(`document.querySelector(${image})?.complete&&document.querySelector(${image}).naturalWidth>0`,'Loaded GTM artwork in '+container);
  const artwork=await evaluate(`(()=>{
   const el=document.querySelector(${image}),r=el.getBoundingClientRect();
   return{source:el.currentSrc,visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
    width:Math.min(innerWidth,r.right)-Math.max(0,r.left),height:Math.min(innerHeight,r.bottom)-Math.max(0,r.top)};
  })()`);
  assert.equal(new URL(artwork.source).pathname,'/assets/flight-g.svg','GTM artwork in '+container);
  assert.ok(artwork.visible&&artwork.width>180&&artwork.height>80,'Visible GTM artwork in '+container+': '+JSON.stringify(artwork));
 };
 const checkWelcomeArtwork=async()=>{
  await waitFor(`Number(getComputedStyle(document.querySelector('.welcome')).opacity)>.99`,'Welcome visible');
  const source=await checkMark('.welcome-emblem',36,80);
  await checkArtwork('.welcome');
  await checkQuietBackground();
  return source;
 };
 const brandSource=await checkWelcomeArtwork();
 fs.writeFileSync(path.join(output,'welcome.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
 await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});
 assert.ok(await evaluate(`(()=>{
  const cards=[...document.querySelectorAll('.os-card')];
  return cards.length===2&&cards.every(card=>{
   const r=card.getBoundingClientRect();
   return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&card.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })&&document.documentElement.scrollWidth<=document.documentElement.clientWidth;
 })()`),'Both OS cards are visible and unobstructed in the minimum window');
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 // Verify the requested order using actual positions, opacity and rendered screens.
 const key=async(name,code,modifiers=0)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:code,modifiers,...(name==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:code,modifiers})};
 const checkFpsStatistics=async prefix=>{
  await waitFor(`!!document.querySelector('.fps-statistics')`,'Real FPS statistics');
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Режим оценки FPS"]')`),false,'No calculator modes');
  for(const component of ['cpu','gpu','ram','board','storage','os']){await evaluate(`document.querySelector('[data-component="${component}"]').click()`);await waitFor(`document.activeElement.id==='hardware-details'`,'Hardware details');}
  await evaluate(`document.querySelector('.fps-statistics').scrollIntoView({block:'center'})`);await choiceShot(prefix);
  if(!await evaluate(`window.__fps.games.length`)){
   assert.ok(await evaluate(`document.querySelector('.fps-empty').textContent.includes('Пока не запущено ни одной игры')`));
   assert.equal(await evaluate(`document.querySelectorAll('.fps-session-card').length`),0,'No fabricated sessions before a game');
   await evaluate(`window.__fps.runningGames=[{id:'fortnite',name:'Fortnite',pid:123}];window.__fps.phase='watching';window.dispatchEvent(new Event('focus'))`);await waitFor(`document.querySelector('.fps-empty').textContent.includes('Игра обнаружена')`,'Recognized game waits for real frames');
   const today=new Date(),week=Array.from({length:7},(_,i)=>{const date=new Date(today);date.setDate(date.getDate()-6+i);return{date:date.toISOString().slice(0,10),average:[null,80,90,null,null,110,100][i],sessions:[0,1,1,0,0,1,1][i],durationMs:3600000}});
   await evaluate(`window.__fps.games=[{id:'fixture-session',gameId:'fortnite',name:'Fortnite',startedAt:new Date().toISOString(),lastAt:new Date().toISOString(),endedAt:null,alive:true,partial:false,partialEnd:false,durationMs:3900000,recordedMs:3890000,average:100,low1:65,low01:42,maximum:180,frames:10000,week:${JSON.stringify(week)}}];window.dispatchEvent(new Event('focus'))`);
   await waitFor(`document.querySelectorAll('.fps-session-card').length===1`,'Actual measured fixture session');
  }
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.fps-session-card dd')].map(x=>x.textContent)`),['100','65','42']);
  assert.ok(!/Макс/i.test(await evaluate(`document.querySelector('.fps-statistics').textContent`)),'No maximum FPS shown for old history');
  assert.ok(await evaluate(`document.querySelector('.fps-duration').textContent.includes('1 ч 5 мин')`));
  if(!await evaluate(`document.querySelector('.fps-week')`))await evaluate(`document.querySelector('.fps-session-summary .button').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.fps-week circle').length`),4);assert.equal(await evaluate(`document.querySelectorAll('.fps-week polyline').length`),2,'Missing days break the line');await choiceShot(prefix+'-weekly');
  assert.ok(await evaluate(`!!document.querySelector('.fps-logo')&&!document.querySelector('.fps-statistics select,.benchmark,.fps-compare-toggle')`));
  await evaluate(`(()=>{const g=window.__fps.games[0];g.focused=false;
    const run=(average,low1,low01)=>({average,low1,low01,ms:60000,startedAt:new Date().toISOString()});
    g.comparison={changedAt:Date.now(),before:run(80,68,34),after:run(100,54.4,34),elapsed:60000,requiredMs:60000};
    window.dispatchEvent(new Event('focus'))})()`);
  await waitFor(`!!document.querySelector('.fps-comparison .fps-delta')`,'Results appear without manual start or selections');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.fps-comparison .fps-delta')].map(e=>e.textContent)`),['+25%','−20%','0%']);
  assert.ok(await evaluate(`document.querySelector('.fps-session-top').textContent.includes('На паузе')`));
  assert.ok(await evaluate(`[...document.querySelectorAll('.fps-session-card,.fps-comparison')].every(node=>node.scrollWidth<=node.clientWidth)`),'FPS comparison fits');
  await choiceShot(prefix+'-comparison');
  await evaluate(`window.__testSettings()`);await choiceShot(prefix+'-settings');
  await evaluate(`document.querySelector('[aria-label="Собирать статистику FPS"]').click()`);await waitFor(`!document.querySelector('.fps-statistics')`,'Disabling fully hides statistics');assert.equal(await evaluate(`window.__fps.enabled`),false);
  await evaluate(`document.querySelector('[aria-label="Собирать статистику FPS"]').click()`);await waitFor(`!!document.querySelector('.fps-statistics')`,'History restored after enabling');await evaluate(`window.__testCloseSettings()`);
  await evaluate(`document.querySelector('.fps-stats-tools button').click()`);await waitFor(`window.__fpsAdded===true`,'Unknown game EXE picker bridge');
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`),'FPS statistics fits');
 };
 const checkNavigation=async active=>{
  const nav=await evaluate(`(()=>{
   const buttons=[...document.querySelectorAll('aside nav button')];
   return{
    current:buttons.filter(b=>b.getAttribute('aria-current')==='page').map(b=>b.textContent.trim()),
    featured:buttons.filter(b=>b.matches('.tweaks-featured')).map(b=>({
     title:b.textContent.trim(),active:b.classList.contains('active'),
     animated:b.getAnimations({subtree:true}).some(a=>a.effect.getTiming().iterations===Infinity),
     gradients:[null,'::before','::after'].some(p=>getComputedStyle(b,p).backgroundImage.includes('gradient('))
    }))
   }
  })()`);
  assert.deepEqual(nav.current,[active],'One current sidebar destination');
  assert.deepEqual(nav.featured.map(b=>b.title),['Твики']);
  for(const item of nav.featured){
   assert.equal(item.active,item.title===active,'Current state on '+item.title);
   assert.ok(!item.animated&&!item.gradients,'No perpetual glow or gradient on '+item.title);
  }
 };
 const checkEffects=async enabled=>{
  await waitFor(`document.querySelector('.app-shell').dataset.transitions==='${enabled}'&&localStorage.getItem('lagophone-effects')==='${enabled?'on':'off'}'`,'Application effects saved and applied: '+enabled);
  await checkQuietBackground();
 };
 const checkTweakGuide=async()=>{
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await checkNavigation('Система');
  await waitFor(`document.querySelector('.pc-studio')?.dataset.animate==='true'&&getComputedStyle(document.querySelector('.studio-fan-blades')).animationName==='studio-fan-spin'`,'Application motion remains available on a tweaked Windows desktop');
  assert.ok(await evaluate("['5600X','RTX 3060'].every(s=>document.querySelector('.pc-studio[data-device=desktop] .device-display')?.textContent.includes(s))"));
  // A fresh guidance schedule is tested independently of time spent in preceding checks.
  await evaluate(`sessionStorage.setItem('gtm-tweaks-guide-v2',JSON.stringify({shown:0,last:0,visited:false}))`);
  await click('Твики');await checkNavigation('Твики');await choiceShot('tweaks-active');
  await click('Система');await checkNavigation('Система');
  const guide='aside nav button.tweaks-featured.tweak-guide';
  await waitFor(`!!document.querySelector('${guide}')`,'Short tip appears on the Tweaks button',130);
  assert.ok(await evaluate(`(()=>{
   const b=document.querySelector('${guide}'),r=b.getBoundingClientRect();
   return !b.disabled&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))&&!document.querySelector('.tweak-guide-hand');
  })()`),'The guide leaves the button clickable without an overlay');
  await checkNavigation('Система');await choiceShot('tweaks-guide');
  await waitFor(`!document.querySelector('${guide}')`,'Temporary tip clears',60);
  assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem('gtm-tweaks-guide-v2')).shown`),1,'A single guide appearance is recorded');
  await evaluate(`window.__testToggleEffects()`);await checkEffects(false);
  assert.equal(await evaluate(`document.querySelector('.pc-studio').dataset.animate`),'false');
  assert.equal(await evaluate(`!!document.querySelector('${guide}')`),false);
  await evaluate(`window.__testToggleEffects()`);await checkEffects(true);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 };
 const checkSystemSecurity=async prefix=>{
  await evaluate(`document.querySelector('[data-component=ram]').click()`);
  await waitFor(`document.querySelectorAll('#hardware-details .memory-speeds tbody tr').length===2`,'Details for both memory modules');
  assert.ok(await evaluate(`document.querySelector('[data-component=ram]').textContent.includes('2666 МТ/с')`),'Card uses configured memory speed');
  assert.ok(await evaluate(`[...document.querySelectorAll('.memory-speeds tbody tr')].every(row=>row.cells[0].textContent.includes('KF432C16')&&row.cells[1].textContent.includes('2666 МТ/с')&&row.cells[2].textContent.includes('3200 МТ/с'))`),'Display rated and configured rates separately');
  assert.ok(await evaluate(`!!document.querySelector('#hardware-details .memory-advice')`),'Check firmware when modules run below the reported speed');
  assert.ok(await evaluate(`document.querySelector('#hardware-details').scrollWidth<=document.querySelector('#hardware-details').clientWidth`),'RAM module table fits');
  await choiceShot(prefix+'-memory');
  const refresh=async value=>{await evaluate(`window.__security=${JSON.stringify(value)};document.querySelector('.system-security .section-heading button').click()`);await waitFor(`document.querySelector('.system-security').getAttribute('aria-busy')==='false'`,'Security read completes')};
  await waitFor(`document.querySelector('[data-security="tpm"]>strong')?.textContent==='TPM 2.0 готов'`,'Security status after mounting');
  assert.equal(await evaluate(`document.querySelector('[data-security="secure-boot"]>strong').textContent`),'Включён');
  await evaluate(`document.querySelector('.system-security').scrollIntoView({block:'center'})`);await choiceShot(prefix);
  await refresh({...securityFixture,secureBoot:{enabled:false,source:'firmware'},tpm:{present:true,version:'1.2',ready:true,source:'cim'}});
  assert.equal(await evaluate(`document.querySelector('[data-security="secure-boot"]>strong').textContent`),'Выключен');assert.equal(await evaluate(`document.querySelector('[data-security="tpm"]>strong').textContent`),'Обнаружен TPM 1.2');
  await refresh({...securityFixture,firmware:'legacy'});assert.equal(await evaluate(`document.querySelector('[data-security="secure-boot"]>strong').textContent`),'Нужен режим UEFI');
  await refresh({...securityFixture,secureBoot:{enabled:true,source:'windows-boot',issue:'access'},tpm:{present:true,version:'2.0',ready:null,source:'tbs'}});
  assert.ok(await evaluate(`document.querySelector('[data-security="secure-boot"]').textContent.includes('при последней загрузке')`));assert.equal(await evaluate(`document.querySelector('[data-security="tpm"]').dataset.state`),'unknown','Detection alone does not confirm readiness');
  await refresh({...securityFixture,tpm:{...securityFixture.tpm,lockedOut:true}});assert.equal(await evaluate(`document.querySelector('[data-security="tpm"]>strong').textContent`),'TPM 2.0 заблокирован');
  await refresh({...securityFixture,tpm:{present:false,version:null,ready:null,source:'tbs'}});assert.equal(await evaluate(`document.querySelector('[data-security="tpm"]>strong').textContent`),'Не обнаружен');assert.ok(await evaluate(`document.querySelector('[data-security="tpm"]').textContent.includes('отключён в UEFI или отсутствовать')`));
  await evaluate(`window.__securityError=true;document.querySelector('.system-security .section-heading button').click()`);await waitFor(`document.querySelector('.security-check-status').textContent.includes('Не удалось')`,'Unreadable security state');
  assert.equal(await evaluate(`document.querySelector('[data-security="secure-boot"]>strong').textContent`),'Нет данных');assert.equal(await evaluate(`document.querySelector('[data-security="tpm"]>strong').textContent`),'Нет данных','Access failures never report disabled or absent TPM');
  await evaluate(`window.__securityError=false`);await refresh(securityFixture);
  const before=await evaluate(`window.__securityCalls`);await evaluate(`window.dispatchEvent(new Event('focus'))`);await waitFor(`window.__securityCalls>${before}`,'Security refresh after focus');
  await evaluate(`document.querySelector('.security-help').open=true;document.querySelector('.security-help button').click()`);assert.ok(await evaluate(`window.__recoveryOpened>0`));assert.ok(await evaluate(`document.querySelector('.security-help').textContent.includes('Перезагрузка автоматически не запускается')`));
  await evaluate(`document.querySelector('.security-help').open=false`);
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`),'Security section fits the window');
 };
 const checkThemedDialogs=async(prefix,long=false)=>{
  await waitFor(`typeof window.__dialogListener==='function'`,'Dialog subscription');
  const request={id:prefix,type:'warning',title:'Применить профиль?',message:'Изменений: 2',detail:'Исходные значения будут сохранены до изменений. Windows запросит права администратора. При ошибке программа попытается выполнить откат; результат будет показан в отчёте.',items:[{title:'Высокая производительность GPU для игры',detail:''},{title:'Высокий приоритет CPU для игры',detail:'Фоновые программы могут реагировать медленнее. Игра или античит могут изменить приоритет обратно.'}],buttons:['Отмена','Применить'],cancelId:0,defaultId:0};
  if(long)request.items=Array.from({length:40},(_,i)=>({title:'Изменение '+(i+1),detail:request.items[1].detail}));
  const show=async extra=>{await evaluate(`document.querySelector('.os-selector').focus();window.__dialogListener(${JSON.stringify({...request,...extra})})`);await waitFor(`!!document.querySelector('.app-dialog')&&Number(getComputedStyle(document.querySelector('.app-dialog')).opacity)>.99`,'Themed app confirmation')};
  await show();
  assert.equal(await evaluate(`document.activeElement.dataset.response`),'0','Cancel is initially focused');
  assert.equal(await evaluate(`document.getElementById('root').inert`),true,'Underlying app cannot receive input');
  assert.equal(await evaluate(`document.querySelector('.app-dialog').getAttribute('role')`),'alertdialog');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.app-dialog')).backgroundColor===getComputedStyle(document.querySelector('.hardware-card')).backgroundColor`),true,'Dialog follows the app surface colour');
  assert.equal(await checkMark('.app-dialog-brand',14,64),brandSource,'Native dialog uses the welcome mark');
  const fit=await evaluate(`(()=>{const m=document.querySelector('.app-dialog').getBoundingClientRect(),footer=document.querySelector('.app-dialog-actions').getBoundingClientRect(),body=document.querySelector('.app-dialog-content');return{top:m.top,bottom:m.bottom,right:m.right,height:innerHeight,width:innerWidth,footer:footer.bottom,scrolls:body.scrollHeight>body.clientHeight}})()`);
  assert.ok(fit.top>=34&&fit.bottom<=fit.height&&fit.right<=fit.width&&fit.footer<=fit.height,'Dialog and actions fit: '+JSON.stringify(fit));if(long)assert.equal(fit.scrolls,true,'Long change list scrolls above the visible actions');
  await choiceShot(prefix);
  await key('Tab',9,8);await key('Tab',9,8);await key('Tab',9);assert.equal(await evaluate(`document.activeElement.closest('.app-dialog')!==null`),true,'Tab and Shift+Tab remain in the modal');
  await evaluate(`document.querySelector('.app-dialog [data-response="0"]').focus()`);await key('Enter',13);await waitFor(`!document.querySelector('.app-dialog')`,'Enter cancels by default');
  assert.equal(await evaluate(`window.__dialogReplies.at(-1).response`),0);
  assert.equal(await evaluate(`document.getElementById('root').inert`),false);assert.equal(await evaluate(`document.activeElement.classList.contains('os-selector')`),true,'Focus returns to its opener');
  const before=await evaluate(`window.__dialogReplies.length`);
  await show({id:prefix+'-apply'});await evaluate(`(()=>{window.__dialogListener({closed:'old-request'});const button=document.querySelector('.app-dialog [data-response="1"]');button.click();button.click()})()`);await waitFor(`!document.querySelector('.app-dialog')`,'Confirmed dialog closes');
  assert.equal(await evaluate(`window.__dialogReplies.length`),before+1,'Repeated clicks submit exactly one answer');assert.equal(await evaluate(`window.__dialogReplies.at(-1).response`),1);
  await show({id:prefix+'-escape'});await key('Escape',27);await waitFor(`!document.querySelector('.app-dialog')`,'Escape cancels');assert.equal(await evaluate(`window.__dialogReplies.at(-1).response`),0);
  await show({id:prefix+'-restore',type:'question',title:'Восстановить исходные настройки?',message:'',items:[],buttons:['Отмена','Восстановить']});await evaluate(`document.querySelector('.app-dialog-close').click()`);await waitFor(`!document.querySelector('.app-dialog')`,'Close cancels recovery');assert.equal(await evaluate(`window.__dialogReplies.at(-1).response`),0);
  await show({id:prefix+'-info',type:'info',title:'Дождитесь завершения оптимизации или отката.',items:[],message:'',buttons:['Понятно']});assert.equal(await evaluate(`document.querySelectorAll('.app-dialog-actions button').length`),1);await evaluate(`document.querySelector('.app-dialog-actions button').click()`);await waitFor(`!document.querySelector('.app-dialog')`,'Information closes');
  await show({id:prefix+'-retry'});await evaluate(`window.__dialogReplyError=true;document.querySelector('.app-dialog [data-response="1"]').click()`);await waitFor(`!!document.querySelector('.app-dialog-error')&&!document.querySelector('.app-dialog [data-response="0"]').disabled`,'Reply failure permits a safe retry');await evaluate(`document.querySelector('.app-dialog [data-response="0"]').click()`);await waitFor(`!document.querySelector('.app-dialog')`,'Retry cancel');
 };
 const selectWindows=async(index,prefix)=>{
  await waitFor(`!!document.querySelector('.welcome')&&Number(getComputedStyle(document.querySelector('.welcome')).opacity)>.95`,'Visible OS cards');
  const selected=index===0?'10':'11',mismatch=selected!==hardware.version;
  const audioBefore=await evaluate(`({muted:localStorage.getItem('gtm-sounds')==='off',count:window.__cues.length,bursts:window.__burstStarts.length})`);
  assert.equal(await evaluate(`!!document.querySelector('.brand-intro')`),false,'The introduction must not replay when switching Windows versions: '+prefix);
  const started=Date.now();
  const initial=await evaluate(`(async()=>{const card=document.querySelectorAll('.os-card')[${index}],logo=card.querySelector('.windows-logo'),source=logo.getBoundingClientRect();card.click();${index===0?"document.querySelectorAll('.os-card')[1].click();":''}await new Promise(requestAnimationFrame);const moving=document.querySelector('.os-choice-mark').getBoundingClientRect();return{source:{x:source.x+source.width/2,y:source.y+source.height/2,width:source.width},moving:{x:moving.x+moving.width/2,y:moving.y+moving.height/2,width:moving.width},center:{x:innerWidth/2,y:innerHeight/2}}})()`);
  const distance=p=>Math.hypot(p.x-initial.center.x,p.y-initial.center.y);
  assert.ok(Math.hypot(initial.moving.x-initial.source.x,initial.moving.y-initial.source.y)<22,'Logo starts in the chosen card: '+JSON.stringify(initial));
  assert.ok(Math.abs(initial.moving.width-initial.source.width)<12,'Logo initially retains the card size');
  assert.ok(await evaluate(`!!document.querySelector('.os-selection-overlay[data-stage=travel] canvas.os-confirm-burst')`),'The gathering canvas is mounted during travel');
  assert.equal(await evaluate(`document.querySelector('.os-selection-overlay').dataset.mismatch`),String(mismatch),'Colour follows the installed OS');
  assert.equal(await evaluate(`window.__cues.length`),audioBefore.count,'No sound during travel');
  assert.equal(await evaluate(`document.querySelector('.os-selection-overlay').dataset.version`),index===0?'10':'11','Repeated clicks cannot replace the selected system');
  assert.equal(await evaluate(`Number(getComputedStyle(document.querySelector('.os-choice-caption')).opacity)`),0,'Name is hidden during travel');assert.equal(await evaluate(`document.querySelector('.welcome').inert`),true,'Keyboard input cannot change a pending selection');
  await waitFor(`(()=>{const b=document.querySelector('.os-choice-mark').getBoundingClientRect();return Math.hypot(b.x+b.width/2-${initial.center.x},b.y+b.height/2-${initial.center.y})<${distance(initial.moving)-20}})()`,'Visible travel toward centre',30);const moving=await evaluate(`(()=>{const b=document.querySelector('.os-choice-mark').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  assert.ok(distance(moving)<distance(initial.moving)-20,'The chosen logo actually travels toward the centre');await choiceShot(prefix+'-travel');
  // During travel, isolated bright points far from the centre distinguish the
  // incoming trails from the soft central glow. Check the burst separately.
  const painted=travel=>`(()=>{
   const overlay=document.querySelector('.os-selection-overlay');
   const c=overlay?.querySelector('canvas.os-confirm-burst');
   if(!c?.width||!c.height||!(${travel}?overlay.dataset.stage==='travel':['title','hold'].includes(overlay.dataset.stage)))return false;
   const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
   let lit=0,around=0,opposite=0;
   for(let i=0;i<pixels.length;i+=${travel?12:52}){
    if(pixels[i+3]<=35)continue;
    const red=pixels[i]>pixels[i+1]+45&&pixels[i]>pixels[i+2]+25;
    const green=pixels[i+1]>pixels[i]+45&&pixels[i+1]>pixels[i+2]+12;
    if(${mismatch}?green:red)opposite++;
    if(${mismatch}?red:green){
     lit++;
     if(Math.abs((i/4)%c.width-c.width/2)>.24*c.width&&pixels[i+3]>75)around++;
    }
   }
   return lit>${travel?12:60}&&around>1&&opposite===0;
  })()`;
  const colour=mismatch?'red':'green';
  await waitFor(painted(true),'Incoming '+colour+' particles before the logo arrives',14);
  if(!mismatch)assert.equal(await evaluate(`window.__cues.length`),audioBefore.count,'Green cue waits for arrival');
  await choiceShot(prefix+'-gather');
  await waitFor(painted(false),'Wide '+colour+' burst after the logo arrives',30);
  await waitFor(`['title','hold'].includes(document.querySelector('.os-selection-overlay')?.dataset.stage)&&Number(getComputedStyle(document.querySelector('.os-choice-caption')).opacity)>.95`,'Readable system name after arrival');
  const centered=await evaluate(`(()=>{const b=document.querySelector('.os-choice-mark .windows-logo').getBoundingClientRect(),label=document.querySelector('.os-choice-caption b').getBoundingClientRect();return{x:b.x+b.width/2-innerWidth/2,y:b.y+b.height/2-innerHeight/2,caption:label.x+label.width/2-(b.x+b.width/2)}})()`);
  assert.ok(Math.abs(centered.x)<2&&Math.abs(centered.y)<2,'Visible logo finishes at the screen centre: '+JSON.stringify(centered));assert.ok(Math.abs(centered.caption)<1,'Visible logo and label share the same axis: '+JSON.stringify(centered));
  assert.equal(await evaluate(`document.querySelector('.os-choice-caption b').textContent`),index===0?'Windows 10':'Windows 11');
  assert.equal(await evaluate(`document.querySelector('.os-choice-caption .os-mismatch-note')?.textContent??null`),mismatch?'Установлена Windows '+hardware.version:null,'Only a mismatched choice names the installed system');
  if(mismatch)assert.ok(await evaluate(`document.querySelector('.os-mismatch-note').checkVisibility({opacityProperty:true,visibilityProperty:true})`),'The warning is visible');
  assert.equal(await evaluate(`!!document.querySelector('.app-shell')`),false,'The name is shown before the workspace');await choiceShot(prefix+'-title');
  await waitFor(`document.querySelector('.os-selection-overlay')?.dataset.stage==='reveal'&&!!document.querySelector('.app-shell')`,'Workspace crossfade begins',190);
  assert.equal(await evaluate(`!!document.querySelector('.os-confirm-burst')`),false,'The celebration releases its canvas before the workspace fades in');
  const revealing=await evaluate(`(async()=>{const app=document.querySelector('.app-shell'),page=document.querySelector('main').dataset.page,inert=app.inert;let opacity=Number(getComputedStyle(app).opacity);for(let i=0;i<60&&opacity===0;i++){await new Promise(requestAnimationFrame);opacity=Number(getComputedStyle(app).opacity)}return{page,inert,opacity}})()`);
  assert.equal(revealing.page,'system','Every explicit OS selection opens System');assert.equal(revealing.inert,true,'Workspace input stays blocked until the logo disappears');
  assert.ok(revealing.opacity>0&&revealing.opacity<.99,'Workspace fades in gradually; opacity='+revealing.opacity);assert.equal(await evaluate(`Number(getComputedStyle(document.querySelector('.os-selection-overlay')).opacity)`),1,'Windows logo remains visible during the workspace fade');await choiceShot(prefix+'-workspace');
  await waitFor(`document.querySelector('.os-selection-overlay')?.dataset.stage==='dismiss'`,'Logo dismissal after workspace reveal');
  assert.ok(await evaluate(`Number(getComputedStyle(document.querySelector('.app-shell')).opacity)>.99`),'Workspace is visible before logo dismissal');
  const disappearing=await evaluate(`(async()=>{for(let i=0;i<60;i++){const overlay=document.querySelector('.os-selection-overlay');if(!overlay)return null;const opacity=Number(getComputedStyle(overlay).opacity);if(opacity>0&&opacity<1)return opacity;await new Promise(requestAnimationFrame)}return null})()`);assert.ok(disappearing>0&&disappearing<1,'Logo fades out separately');await choiceShot(prefix+'-dismiss');
  await waitFor(`!document.querySelector('.os-selection-overlay')`,'Selection animation completes');assert.ok(Date.now()-started>=4700,'Allow for the incoming particles and full glow decay');
  assert.equal(await evaluate(`localStorage.getItem('lagophone-windows-version')`),index===0?'10':'11');await delay(120);
  const selectionCues=await evaluate(`window.__cues.slice(${audioBefore.count}).map(src=>new URL(src).pathname.split('/').pop())`);
  assert.deepEqual(selectionCues,audioBefore.muted?[]:[mismatch?'mismatch.wav':'selection.wav'],'The Windows choice plays only the matching cue and respects mute');
  assert.deepEqual(await evaluate(`window.__burstStarts.slice(${audioBefore.bursts})`),audioBefore.muted?[]:[mismatch?'travel':'title'],'Red swells during travel, green plays on arrival');
  assert.ok(await evaluate(`Number(getComputedStyle(document.querySelector('.app-shell')).opacity)>.99`),'Completing the overlay does not restart the workspace fade');
  assert.equal(await evaluate(`document.querySelector('.os-selector').disabled`),false);assert.equal(await evaluate(`document.querySelector('.app-shell').inert`),false);
 };
 const checkDriverRecommendations=async prefix=>{
  await click('Драйверы');
  await waitFor(`!!document.querySelector('.driver-recommendations .driver-download-list>li')`,'Driver recommendations');
  if(await evaluate(`document.querySelector('.os-selector').textContent.includes('11')`)){
  await waitFor(`!!document.querySelector('.driver-offer button')`,'Hardware matched by Windows Update');
  assert.ok(await evaluate(`document.querySelector('.driver-devices b').textContent.includes('подобраны конкретно для вашего ПК')`));
  assert.ok(await evaluate(`!document.querySelector('.driver-extras').open&&!document.querySelector('.driver-browser').textContent.includes('x86')`));
  assert.ok(await evaluate(`!document.querySelector('.driver-recommendations').textContent.includes('Visual C++')`));
  await choiceShot(prefix+'-windows');
  await evaluate(`document.querySelector('.driver-offer button').click()`);
  await waitFor(`document.querySelector('.driver-result')?.textContent.includes('отменена')`,'Manual driver confirmation');
  assert.deepEqual(await evaluate(`window.__driverChoice`),{version:'11',id:'00000000-0000-0000-0000-000000000001',revision:7});
  }else{
   assert.equal(await evaluate(`!!document.querySelector('.driver-windows')`),false,'Mismatched OS cannot install drivers');
   assert.ok(await evaluate(`document.querySelector('.driver-recommendations').textContent.includes('Windows 11')`),'Catalog always uses the installed OS');
  }
  const rows=await evaluate(`[...document.querySelectorAll('.driver-recommendations .driver-download-list>li')].map(e=>({url:e.dataset.url,step:Number(e.querySelector('.driver-step').textContent),title:e.querySelector('h3').textContent,scope:e.querySelector('.driver-scope').textContent}))`);
  assert.equal(new Set(rows.map(r=>r.url)).size,rows.length,'No repeated download destinations');
  assert.deepEqual(rows.map(r=>r.step),rows.map((_,i)=>i+1),'Sequential installation order');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.driver-recommendations .driver-diagram')].map(e=>e.dataset.componentKind).slice(0,3)`),['chipset','board','gpu']);
  const oem=rows.filter(r=>r.url.includes('asrock.com'));assert.equal(oem.length,1);assert.ok(oem[0].scope.includes('LAN')&&oem[0].scope.includes('Звук'),'One board page covers related components');
  assert.equal(rows.filter(r=>r.scope.includes('Видеокарта')).length,1,'One recommended GPU source');
  assert.ok(rows[0].url.includes('/am4/b550.html'),'Chipset recommended first');
  assert.ok(await evaluate(`!document.querySelector('.driver-category,.driver-modal')`),'No duplicate category download dialogs');
  await evaluate(`document.querySelector('.driver-download-list button').click()`);await delay(60);
  assert.equal(await evaluate(`window.__openedDriver`),'chipset:amd-chipset-b550','Download resolves through the native allowlist');
  await evaluate(`document.querySelector('.driver-recommendations').scrollIntoView({block:'start'})`);await choiceShot(prefix);
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`),'Recommendations fit the window');
 };
 await selectWindows(0,'windows-10');
 assert.equal(await checkMark('aside .brand',20,80),brandSource,'Sidebar uses the welcome mark');
 // The overview must never present an incomplete audit as a score.
 const meter='main>.system-start';
 await waitFor(`!!document.querySelector('${meter}.needs-recovery')`,'Recovery state on the system overview');
 await checkArtwork(meter);
 assert.equal(await evaluate(`!!document.querySelector('${meter} progress')`),false);
 await click('Перейти к восстановлению');
 assert.equal(await evaluate(`document.querySelector('main').dataset.page`),'tweaks');
 assert.equal(await evaluate(`window.__requests.length`),0,'Opening the recovery page cannot apply changes');
 await click('Система');
 await checkFpsStatistics('black-performance');await checkTweakGuide();
 if(process.env.GTM_TEST_FPS_ONLY){await evaluate(`(async()=>{await window.__testTheme('white')})()`);await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});await checkFpsStatistics('white-minimum-performance');console.log('PASS: actual FPS session statistics, empty first launch, game detection status, average/1% low/max, duration, seven-day graph gaps, general settings, collection disable, static navigation and temporary guidance');return;}

 await checkDriverRecommendations('black-driver-recommendations');await click('Система');
 await checkSystemSecurity('black-system-security');
 if(process.env.GTM_TEST_SECURITY_ONLY){await evaluate(`(async()=>{await window.__testTheme('white')})()`);await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});await checkSystemSecurity('white-minimum-system-security');console.log('PASS: functional hardware cards, sourced FPS ranges and cautious limitation hints; temporary in-place Tweaks guide; Secure Boot and TPM 2.0, legacy and cached sources, TPM 1.2, lockout, readiness unknown, read errors, refresh, recovery settings and both themes');return;}

 await checkThemedDialogs('black-app-dialog');
 if(process.env.GTM_TEST_DIALOGS_ONLY){
  await evaluate(`(async()=>{await window.__testTheme('white')})()`);await delay(250);
  await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});
  await checkThemedDialogs('white-minimum-app-dialog',true);
  console.log('PASS: themed native confirmations, both themes, safe default, Enter/Escape/close, focus trap and restore, one answer per click, stale close, reply failure and long-list minimum window');return;
 }

 // Changing an incompatible choice directly from System must not stall the sequence.
 await evaluate(`document.querySelector('.warning button').click()`);
 await waitFor(`document.querySelector('.os-selection-overlay')?.dataset.stage==='hold'`,'Compatibility choice title');
 assert.ok(await evaluate(`Number(getComputedStyle(document.querySelector('.app-shell')).opacity)<.01`),'Old workspace fades out before the new choice');
 await waitFor(`document.querySelector('.os-selection-overlay')?.dataset.stage==='reveal'`,'Compatibility workspace reveal');
 await waitFor(`!document.querySelector('.os-selection-overlay')`,'Compatibility sequence finishes');
 assert.equal(await evaluate(`localStorage.getItem('lagophone-windows-version')`),'11');
 assert.ok(await evaluate(`Number(getComputedStyle(document.querySelector('.app-shell')).opacity)>.99`));
 await evaluate(`document.querySelector('.os-selector').click()`);await waitFor(`!!document.querySelector('.welcome')`,'Return to OS choice');
 await selectWindows(1,'windows-11');
 // Disabled Windows motion must not compress the explicit in-app sequence.
 await evaluate(`document.querySelector('.os-selector').click()`);await waitFor(`!!document.querySelector('.welcome')`,'Motion preference choice');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await delay(80);
 // A missing CSS completion event must not leave the whole UI inert.
 await evaluate(`window.__missedEnds=0;window.__dropEnd=e=>{
  if(e.target.closest('.os-selection-overlay,.app-shell')){window.__missedEnds++;e.stopImmediatePropagation()}
 };document.addEventListener('animationend',window.__dropEnd,true)`);
 await selectWindows(1,'windows-11-system-motion-off');
 assert.ok(await evaluate(`window.__missedEnds>=3`),'Travel, caption and dismissal events were suppressed');
 await evaluate(`document.removeEventListener('animationend',window.__dropEnd,true);delete window.__dropEnd;delete window.__missedEnds`);
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});await delay(80);
 if(process.env.GTM_TEST_OS_ONLY){
  await evaluate(`(async()=>{await __testSettings();document.querySelector('[aria-label="Звуковые эффекты"]').click();await __testCloseSettings()})()`);
  assert.equal(await evaluate(`localStorage.getItem('gtm-sounds')`),'on','Exercise both OS sounds after testing mute');
  await evaluate(`(async()=>{await window.__testTheme('white');document.querySelector('.os-selector').click()})()`);
  await waitFor(`!!document.querySelector('.welcome')`,'Light choice');
  await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});
  await selectWindows(1,'windows-11-light-minimum');
  await evaluate(`document.querySelector('.os-selector').click()`);
  await selectWindows(0,'windows-10-light-minimum');
  await checkDriverRecommendations('white-minimum-driver-recommendations');
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`),'Choice fits the minimum window');
  console.log('PASS: OS choice, particle gathering and aligned cues, matching and mismatched colours, captions, audio, mute, travel, title, reveal and dismissal, reduced motion and minimum window');return;
 }
 await click('Система');
 await waitFor("!!document.querySelector('.pc-check-tabs i')",'Recommendation for monitor');
 await evaluate("document.querySelectorAll('.pc-check-tabs button')[1].click()");
 await waitFor("document.querySelector('.pc-check').textContent.includes('144 Гц')&&document.querySelector('.pc-check').textContent.includes('частота неизвестна')",'Separate monitor modes');
 assert.equal(await evaluate("window.__network"),undefined);
 await evaluate("document.querySelectorAll('.pc-check-tabs button')[2].click()");
 await waitFor("!!document.querySelector('.pc-network button:not(:disabled)')",'Network panel');
 await evaluate("document.querySelector('.pc-network button').click()");
 await waitFor("window.__network==='cloudflare'&&document.querySelector('.pc-network').textContent.includes('18 мс')&&document.querySelector('.pc-network').textContent.includes('ICMP')",'Network response and unavailable gateway');
 await evaluate("document.querySelectorAll('.pc-check-tabs button')[2].click();document.querySelector('.activity-wrap button').click()");
 await waitFor("!!document.querySelector('.diag-report-link')",'Support report entry');
 await evaluate("document.querySelector('.diag-report-link').click()");
 await waitFor("!!document.querySelector('.pc-report[open] .primary')",'Support report dialog');
 await evaluate("document.querySelector('.pc-report .primary').click()");
 await waitFor("document.querySelector('.pc-report pre')?.textContent.includes('preview')",'Preview before saving');
 await evaluate("document.querySelectorAll('.pc-report .primary')[1].click()");
 await waitFor("document.querySelector('.pc-report').textContent.includes('Отчёт сохранён')",'Report saved');
 assert.deepEqual(await evaluate('window.__report'),['save','sample']);
 await key('Escape',27);await waitFor("!document.querySelector('.pc-report')",'Report dismissed');
 await checkDriverRecommendations('black-driver-windows-11');
 const shot=choiceShot;
 await click('Оптимизация игр');await checkNavigation('Оптимизация игр');
 await waitFor(`!!document.querySelector('.library-empty')`,'Empty game library');
 await shot('library-empty');
 await evaluate("document.querySelector('.pc-drawer:not(.pc-extras) summary').click()");
 await evaluate("document.querySelector('.pc-drawer:not(.pc-extras) button').click()");
 await waitFor("Array.from(document.querySelectorAll('.process-row summary')).map(e=>e.textContent).join('|').includes('discord590 МБ|discord8,1%')",'Background memory and CPU');
 await evaluate("document.querySelector('.process-row summary').click();document.querySelector('.process-row .process-actions button').click()");
 await waitFor("document.querySelector('.process-row [role=status]')?.textContent.includes('Test signature')",'Process signature result');
 await evaluate("document.querySelector('.pc-drawer:not(.pc-extras) summary').click()");
 const gameCount=()=>evaluate(`document.querySelectorAll('.library-game').length`);
 const applyGame=async(action,id,outcome='')=>{
   const before=await evaluate(`window.__requests.length`);
   await evaluate(`window.__finish=null;window.__choice=${JSON.stringify(id)};window.__outcome=${JSON.stringify(outcome)}`);
   await click(action);
   if(action==='Добавить игру'){
     await waitFor(`!!document.querySelector('.game-profile-editor [data-save-profile]')`,'Choose per-game settings');
     await evaluate(`document.querySelector('.game-profile-editor [data-save-profile]').click()`);
   }
   await waitFor(`typeof window.__finish==='function'`,'Native game confirmation');
   assert.equal(await evaluate(`window.__requests.length`),before+1);
   const request=await evaluate(`window.__requests.at(-1)`);
   assert.equal(request.scope,'game');assert.equal(request.power,'keep');assert.equal(request.game,id);
   assert.deepEqual(request.selected,['game-gpu','game-fullscreen','game-priority']);
   assert.ok(await evaluate(`document.querySelector('.library-toolbar .primary').disabled`),'No duplicate apply during confirmation');
   await evaluate(`window.__finish()`);
   await waitFor(`!document.querySelector('.library-toolbar .primary').disabled`,'Library refreshes after confirmation');
 };
 await applyGame('Добавить игру','cs2','cancelled');assert.equal(await gameCount(),0,'Cancellation does not save a game');
 await applyGame('Добавить игру','cs2','error');assert.equal(await gameCount(),0,'Failure does not save a game');
 await applyGame('Добавить игру','cs2','throw');assert.equal(await gameCount(),0,'IPC errors do not save a game');
 await applyGame('Добавить игру','cs2');assert.equal(await gameCount(),1);
 const firstCount=await evaluate(`window.__requests.length`);
 await click('Добавить игру');assert.equal(await gameCount(),1,'Identical path does not create duplicates');
 assert.equal(await evaluate(`window.__requests.length`),firstCount,'Duplicates do not prompt for elevation');
 await applyGame('Добавить игру','dota2');
 const customId='custom-'+('a'.repeat(32));
 await applyGame('Добавить игру',customId);
 assert.equal(await gameCount(),3);
 assert.equal(await evaluate(`document.querySelectorAll('.library-game [data-ready="true"]').length`),3);
 await shot('library-three');
 const csDriver='[data-game-id=cs2] .game-driver';
 await evaluate(`document.querySelector('${csDriver} .driver-toggle').click()`);
 await waitFor(`!!document.querySelector('${csDriver} .driver-actions .button')`,'NVIDIA inspection');
 assert.deepEqual(await evaluate('window.__driverActions'),[['inspect','cs2','11']]);
 assert.match(await evaluate(`document.querySelector('${csDriver} h4').textContent`),/Counter-Strike 2/);
 assert.match(await evaluate(`document.querySelector('${csDriver} .driver-scope summary').textContent`),/всех записей профиля \(2\)/);
 await shot('nvidia-opt-in');
 await evaluate(`document.querySelector('${csDriver} .driver-scope summary').click()`);
 assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${csDriver} .driver-scope[open] li'),li=>li.innerText)`),['cs2.exe','cs2_launcher.exe']);
 await shot('nvidia-shared');
 await evaluate('window.__cancelProfile=true');
 await click('Макс. производительность');
 assert.equal(await evaluate(`!!document.querySelector('${csDriver} .driver-toggle [aria-label]')`),false);
 await evaluate('window.__cancelProfile=false');
 await click('Макс. производительность');
 await waitFor(`!!document.querySelector('${csDriver} .driver-toggle [aria-label]')`,'Confirmed NVIDIA profile');
 await click('Вернуть настройки NVIDIA');
 assert.deepEqual(await evaluate('window.__driverActions.at(-1)'),['restore','cs2','11']);
 await evaluate(`window.__driverConflict=true;document.querySelector('${csDriver} .driver-toggle').click()`);
 await waitFor(`!document.querySelector('${csDriver} .driver-options')`,'Closed NVIDIA profile');
 await evaluate(`document.querySelector('${csDriver} .driver-toggle').click()`);
 await waitFor(`document.querySelector('${csDriver}').textContent.includes('Программные настройки')`,'Manual NVIDIA instructions');
 assert.equal(await evaluate(`document.querySelector('${csDriver}').textContent.includes('Макс. производительность')`),false);
 assert.equal(await evaluate(`!!document.querySelector('${csDriver} .driver-scope')`),false);
 await click('Скопировать путь');
 assert.deepEqual(await evaluate('window.__lastTool'),['copy','cs2','11']);
 assert.match(await evaluate(`document.querySelector('${csDriver}').innerText`),/Путь скопирован/);
 await shot('nvidia-conflict');
 await evaluate("window.__driverConflict='partial'");
 await click('Проверить ещё раз');
 await waitFor(`document.querySelector('${csDriver}').textContent.includes('Проверено 2 из 7')`,'Incomplete profile diagnostic');
 assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${csDriver} .driver-actions button'), b=>b.innerText.trim())`),['Скопировать путь','Проверить ещё раз']);
 await shot('nvidia-partial');
 await evaluate('window.__driverConflict=false');
 await click('Проверить ещё раз');
 await waitFor(`document.querySelector('${csDriver}').textContent.includes('Макс. производительность')`,'NVIDIA profile available after recheck');
 await evaluate(`document.querySelector('${csDriver} .driver-toggle').click()`);
 assert.ok(await evaluate(`!document.querySelector('.game-settings')&&!document.body.textContent.includes('Radeon Anti-Lag')&&!document.body.textContent.includes('Отметьте, что включили')`));
 await evaluate(`document.querySelector('[data-game-id=cs2] .steam-launch summary').click()`);
 assert.ok(await evaluate(`document.querySelector('[data-game-id=cs2] .steam-launch code').textContent==='-fullscreen +fps_max 0'`));
 await evaluate(`document.querySelector('[data-game-id=cs2] .steam-launch input').click()`);
 assert.equal(await evaluate(`document.querySelector('[data-game-id=cs2] .steam-launch code').textContent`),'-fullscreen +fps_max 0 +fps_max_ui 60');
 assert.ok(await evaluate(`!document.querySelector('[data-game-id^=custom] .steam-launch')`));
 await evaluate(`document.querySelector('.process-check summary').click();document.querySelector('.process-check .pc-between button').click()`);
 await waitFor(`!!document.querySelector('.process-row')`,'CPU and RAM results');
 await evaluate(`document.querySelector('.process-row summary').click();document.querySelector('.process-actions button').click()`);
 await waitFor(`document.querySelector('.process-check').textContent.includes('Test signature')`,'Signature response');
 await evaluate(`document.querySelector('.process-check summary').click()`);
 await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});
 assert.ok(await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`),'Library fits the minimum desktop window');
 await shot('library-minimum');
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 await evaluate(`window.__game.appliedTargets[0].enabled=false;window.dispatchEvent(new Event('focus'))`);
 await waitFor(`!!document.querySelector('[data-game-id=cs2] .library-repair')`,'Detect changed GPU preferences');
 await applyGame('Восстановить профиль','cs2');
 assert.equal(await gameCount(),3,'Repair keeps all saved games');
 await evaluate(`window.__game.savedGames.find(item=>item.id.startsWith('custom-')).available=false;window.dispatchEvent(new Event('focus'))`);
 await waitFor(`!!document.querySelector('.library-missing')`,'Missing EXE');
 const inspections=await evaluate(`window.__inspections`);
 await evaluate(`document.querySelector('.library-game:has(.library-missing) .library-remove').click()`);
 await waitFor(`document.querySelectorAll('.library-game').length===2`,'Removal only affects a single game');
 assert.equal(await evaluate(`window.__removed`),customId);
 assert.equal(await evaluate(`window.__inspections`),inspections,'No second Windows scan on successful game removal');
 assert.equal(await evaluate(`document.querySelectorAll('.library-game [data-ready="true"]').length`),2);
 assert.deepEqual(await evaluate(`window.__cues.slice(1)`),[],'No success or failure cues while muted');
 // Reconfirm the difference between selecting, inspecting and applying.
 await evaluate(`window.lagophone.optimizationStatus=async()=>({ok:true,active:false,needsRecovery:false,remaining:0,checks:[{id:'game-mode',enabled:true}],windows:{version:'11',build:26100}})`);
 await click('Твики');
 await waitFor(`document.querySelector('.tw-select-profile')?.disabled===false&&document.querySelector('[data-step="game-mode"] input')?.disabled`,'Loaded current system settings');
 const twCount=await evaluate(`document.querySelectorAll('.tw-library .tw-option').length`);
 assert.ok(twCount>100);
 const previousApplies=await evaluate(`window.__requests.length`);
 await evaluate(`window.scrollTo(0,0)`);await delay(240);await shot('black-tweak-library');
 const chooseProfiles=async()=>{
  await evaluate(`document.querySelector('.tw-select-profile').click()`);
  await waitFor(`document.querySelector('dialog.tw-dialog[open]')?.querySelectorAll('.tw-preset').length===3`,'Three readable profile options');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.tw-preset strong')].map(e=>e.textContent)`),['Базовый','Средний','Глубокий']);
 };
 await chooseProfiles();await shot('black-tweak-profiles');
 let lastCount=0;
 for(const id of ['basic','balanced','deep']){
  await evaluate(`document.querySelector('.tw-preset[data-profile="${id}"]').click()`);
  await waitFor(`!!document.querySelector('dialog[open] .tw-review-scroll')`,'Independent editable preview');
  const ids=await evaluate(`[...document.querySelectorAll('.tw-review-scroll .tw-option')].map(e=>e.dataset.step)`);
  assert.ok(ids.length>lastCount,'Each profile adds work');lastCount=ids.length;
  assert.ok(!ids.some(key=>['game-mode','spooler','bluetooth','sysmain','search','hags','power','game-gpu'].includes(key)));
  assert.equal(ids.includes('capture'),id==='deep');
  await evaluate(`document.querySelector('.tw-review-scroll label').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.tw-review-scroll input:checked').length`),ids.length-1);
  if(id==='deep')await shot('black-tweak-review');
  await evaluate(`document.querySelector('.tw-review-actions .secondary').click()`);
  await waitFor(`!!document.querySelector('dialog[open] .tw-preset')`,'Back to profile choice');
 }
 await key('Escape',27);await waitFor(`!document.querySelector('dialog.tw-dialog[open]')`,'Escape closes previews');
 assert.equal(await evaluate(`window.__requests.length`),previousApplies,'No mutation from profile choice');
 {
  // Favorites don't select an action. Filters compose with the full library.
  const facet=async name=>{
   await evaluate(`document.querySelector('.tw-facets [data-facet="${name}"]').click()`);
   await waitFor(`!!document.querySelector('.tw-facets [data-facet="${name}"][aria-pressed=true]')`,'Tweak filter '+name);
  };
  await evaluate(`document.querySelector('.tw-card:has([data-step=transparency]) .tw-star').click()`);
  await waitFor(`JSON.parse(localStorage.getItem('gtm.tweaks.favorites')||'[]').includes('transparency')`,'Favorites persisted');
  await facet('favorites');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.tw-library .tw-option')].map(e=>e.dataset.step)`),['transparency']);
  assert.equal(await evaluate(`!!document.querySelector('.tw-tray')`),false);
  await evaluate(`document.querySelector('.tw-library .tw-star').click()`);
  await waitFor(`!!document.querySelector('.tw-empty')`,'Removing the last favorite');
  await facet('applied');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.tw-library .tw-option')].map(e=>e.dataset.step)`),['game-mode']);
  assert.equal(await evaluate(`!!document.querySelector('.tw-undo')`),false,'Do not undo Windows defaults without an actual journal');
  await facet('available');
  assert.equal(await evaluate(`document.querySelectorAll('.tw-library .tw-option').length`),twCount-1);
  await facet('restart');
  assert.ok(await evaluate(`!!document.querySelector('.tw-library [data-step=hags]')&&!document.querySelector('.tw-library [data-step=transparency]')`));
  await facet('all');
  // A checkpoint is a distinct, optional job. Never apply on failure or on success.
  await evaluate(`window.__points=[];window.lagophone.createRestorePoint=(...args)=>new Promise(resolve=>{window.__points.push(args);window.__finishPoint=resolve})`);
  await chooseProfiles();
  await evaluate(`document.querySelector('.tw-preset[data-profile=balanced]').click()`);
  await waitFor(`!!document.querySelector('.tw-checkpoint button:not(:disabled)')`,'Checkpoint offered before applying');
  await evaluate(`document.querySelector('.tw-checkpoint button').click()`);
  await waitFor(`document.querySelector('.tw-apply').disabled&&document.querySelector('.tw-checkpoint button').disabled`,'No concurrent application');
  await key('Escape',27);
  assert.ok(await evaluate(`!!document.querySelector('dialog.tw-dialog[open]')`));
  await evaluate(`window.__finishPoint({ok:false,error:'Защита отключена.',report:[]})`);
  await waitFor(`document.querySelector('.tw-checkpoint').textContent.includes('Защита отключена')&&!document.querySelector('.tw-checkpoint button').disabled`,'Failure shown with retry');
  await evaluate(`document.querySelector('.tw-checkpoint button').click()`);
  await waitFor(`window.__points.length===2`,'Checkpoint retried');
  await evaluate(`window.__finishPoint({ok:true,checkpoint:'GTM PC · Средний · 19.07.2026',report:[]})`);
  await waitFor(`document.querySelector('.tw-checkpoint').textContent.includes('GTM PC · Средний · 19.07.2026')&&!document.querySelector('.tw-checkpoint button')`,'Only a verified point is confirmed');
  assert.deepEqual(await evaluate(`window.__points`),[['balanced','11'],['balanced','11']]);
  assert.equal(await evaluate(`window.__requests.length`),previousApplies);
  await key('Escape',27);await waitFor(`!document.querySelector('dialog.tw-dialog[open]')`,'Review closed');
  await evaluate(`delete window.lagophone.createRestorePoint;delete window.__finishPoint;delete window.__points`);
 }
 const findTweak=async text=>{
  await evaluate(`(()=>{const e=document.querySelector('[aria-label="Поиск твиков"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await delay(65);
 };
 const setTweakCategory=async name=>{
  await evaluate(`(()=>{const e=document.querySelector('[aria-label="Категория твиков"]');e.focus({preventScroll:true});e.value=${JSON.stringify(name)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await delay(65);
 };
 // Filtering from the middle of a long list must show its first match,
 // even when the new list is still several screens tall.
 await evaluate(`document.querySelectorAll('.tw-library .tw-option')[60].scrollIntoView()`);
 await setTweakCategory('Проводник');
 assert.ok(await evaluate(`document.activeElement===document.querySelector('.tw-categories select')&&
   document.querySelectorAll('.tw-group').length===1&&document.querySelector('.tw-group h3').textContent==='Проводник'&&
   document.querySelector('.tw-group').getBoundingClientRect().top>=document.querySelector('.tw-toolbar').getBoundingClientRect().bottom-1`));
 await setTweakCategory('');
 await evaluate(`document.querySelectorAll('.tw-library .tw-option')[60].scrollIntoView()`);
 await findTweak('windows');
 assert.ok(await evaluate(`document.querySelector('.tw-group').getBoundingClientRect().top>=document.querySelector('.tw-toolbar').getBoundingClientRect().bottom-1`));
 await findTweak('unmatched_12345');
 assert.ok(await evaluate(`!!document.querySelector('.tw-empty')&&!document.querySelector('.tw-library .tw-option')`));
 for(const [text,id] of [['блютуз','bluetooth'],['принтер','spooler']]){
  await findTweak(text);
  await evaluate(`document.querySelector('.tw-library [data-step="${id}"]').click()`);
 }
 await evaluate(`document.querySelector('[aria-label="Очистить поиск твиков"]').click()`);
 await waitFor(`document.querySelectorAll('.tw-library .tw-option').length===${twCount}`,'All entries accessible again');
 await evaluate(`document.querySelector('.tw-review-selection').click()`);
 await waitFor(`!!document.querySelector('.tw-consent input')`,'Extra confirmation for physical devices');
 assert.equal(await evaluate(`document.querySelector('.tw-apply').disabled`),true);
 assert.ok(await evaluate(`document.querySelector('.tw-review-scroll').textContent.includes('PDF')&&document.querySelector('.tw-review-scroll').textContent.includes('Bluetooth')`));
 await shot('black-manual-device-warning');
 await evaluate(`document.querySelector('.tw-consent input').click()`);
 await waitFor(`document.querySelector('.tw-apply')?.disabled===false`,'Reviewed actions can proceed');
 // Keep the worker pending between real progress events. No system change or reboot.
 {
  await evaluate(`(()=>{
   const api=window.lagophone;
   const saved={...api},listeners=new Set();
   const job=window.__twJob={saved,listeners,calls:0,now:0,later:0,pending:false,
    emit:event=>listeners.forEach(callback=>callback(event))};
   api.onOptimizationProgress=callback=>{listeners.add(callback);return ()=>listeners.delete(callback)};
   api.optimize=input=>new Promise(resolve=>{
    job.calls++;job.input=input;
    job.finish=extra=>{
     job.finish=null;
     const result={ok:true,report:input.selected.map(id=>({id,status:'applied',message:'OK'})),...extra};
     job.pending=!!result.restart?.required;
     resolve(result);
    };
   });
   api.restartStatus=async()=>({pending:job.pending,offer:job.pending,scheduled:job.pending});
   api.restartNow=async()=>{job.now++;return {ok:true,cancelled:true}};
   api.restartLater=async()=>{job.later++;job.pending=false;return {ok:true}};
  })()`);
  const progress='.tw-progress[role="dialog"]';
  const phase=async name=>waitFor(`!!document.querySelector('${progress}[data-phase="${name}"]')`,'Tweak status '+name);
  const percent=async()=>Number(await evaluate(`document.querySelector('${progress} [role="progressbar"][aria-valuenow]')?.getAttribute('aria-valuenow')`));
  const emit=async event=>{
   await evaluate(`window.__twJob.emit(${JSON.stringify(event)})`);
   await phase(event.phase);
   assert.ok(await percent()<100,'Only a successful worker result can reach 100%');
   assert.equal(await evaluate(`!!document.querySelector('.tw-progress-restart')`),false);
  };
  const applySelection=async()=>{
   await waitFor(`document.querySelector('dialog[open] .tw-apply')?.disabled===false`,'Review ready to submit');
   await evaluate(`document.querySelector('dialog[open] .tw-apply').click()`);
   await phase('waiting');
   await waitFor(`typeof window.__twJob.finish==='function'&&window.__twJob.listeners.size===1`,'One progress subscriber per application');
   assert.equal(await percent(),0);
   assert.equal(await evaluate(`!!document.querySelector('dialog.tw-dialog[open],.tw-progress-restart')`),false);
   return evaluate('window.__twJob.input');
  };
  const dismissProgress=async()=>{
   await waitFor(`document.querySelector('.tw-progress-later')?.disabled===false`,'Dismiss completed operation');
   await evaluate(`document.querySelector('.tw-progress-later').click()`);
   await waitFor(`!document.querySelector('.tw-progress,.restart-modal')&&!window.__twJob.listeners.size&&!document.querySelector('.tw-select-profile').disabled`,'No stale progress or duplicate restart prompt');
  };
  const applyPreset=async()=>{
   await chooseProfiles();
   await evaluate(`document.querySelector('.tw-preset[data-profile=balanced]').click()`);
   return applySelection();
  };
  const plan=await applySelection();
  assert.deepEqual(plan.selected.sort(),['bluetooth','spooler']);
  assert.equal(plan.uses.printer,false);assert.equal(plan.uses.bluetooth,false);assert.equal(plan.uses.recording,true);
  assert.equal(plan.power,'keep');assert.equal(plan.game,'none');
  await emit({phase:'preparing',completed:0,total:2});
  await emit({phase:'applying',id:'bluetooth',completed:1,total:2});
  assert.ok(await evaluate(`document.querySelector('.tw-progress').textContent.includes('Bluetooth')`));
  await evaluate('window.__twJob.finish({})');
  await phase('success');
  assert.equal(await percent(),100);
  assert.equal(await evaluate(`!!document.querySelector('.tw-progress-restart,.tw-tray')`),false,'No restart without a pending request, selection clears');
  await dismissProgress();

  const preset=await applyPreset();
  assert.equal(preset.profile,'balanced');
  const total=preset.selected.length,completed=Math.floor(total/2),id=preset.selected[completed];
  assert.ok(total>2&&!preset.selected.includes('game-mode'));
  await emit({phase:'preparing',completed:0,total});
  await emit({phase:'applying',id,completed,total});
  const step=require('../shared/optimization.json').steps.find(s=>s.id===id);
  await waitFor(`(()=>{const s=document.querySelector('.tw-progress').textContent;return /Средний/i.test(s)&&${JSON.stringify([step.label,step.name].filter(Boolean))}.some(label=>s.includes(label))})()`,'Profile and current tweak name');
  assert.ok(await percent()>0);
  await key('Escape',27);await phase('applying');
  await delay(350);await shot('black-tweak-progress');
  await emit({phase:'verifying',completed:total,total});
  await evaluate(`window.__twJob.finish({restart:{required:true,scheduled:true,warning:''}})`);
  await phase('success');
  await waitFor(`document.querySelector('.tw-progress-restart')?.disabled===false`,'Restart available after verified changes');
  assert.equal(await percent(),100);
  assert.ok(await evaluate(`document.querySelector('.tw-progress-restart').textContent.includes('Перезагрузить компьютер')`));
  assert.equal(await evaluate(`!!document.querySelector('.restart-modal')||window.__twJob.now!==0`),false,'One final dialog, no automatic restart');
  await delay(350);await shot('black-tweak-complete');
  await evaluate(`document.querySelector('.tw-progress-restart').click()`);
  await waitFor(`window.__twJob.now===1&&document.querySelector('.tw-progress-restart')?.disabled===false`,'Cancelled restart leaves result available');
  await dismissProgress();
  assert.equal(await evaluate('window.__twJob.later'),1);

  await applyPreset();
  await emit({phase:'applying',id,completed,total});
  await emit({phase:'rolling-back',id,completed:0,total:completed});
  await evaluate(`window.__twJob.finish({ok:false,restored:true,error:'Ошибка записи',report:[{id:${JSON.stringify(id)},status:'restored',message:'Возвращено'}]})`);
  await phase('error');
  assert.equal(await evaluate(`!!document.querySelector('.tw-progress-restart,[role="progressbar"][aria-valuenow="100"]')`),false,'No restart or success after rollback');
  await dismissProgress();
  await applyPreset();
  await evaluate('window.__twJob.finish({cancelled:true,report:[]})');
  await phase('cancelled');
  assert.equal(await evaluate(`!!document.querySelector('.tw-progress-restart')`),false);
  await dismissProgress();
  assert.deepEqual(await evaluate('([window.__twJob.calls,window.__twJob.now,window.__twJob.later])'),[4,1,1]);
  await evaluate(`window.lagophone=window.__twJob.saved;delete window.__twJob`);
 }
 {
  // Separate an external change from a parameter managed by a second action.
  await evaluate(`(()=>{
    const api=window.lagophone;
    window.__priorTweakStatus=api.optimizationStatus;window.__undoRequests=[];
    const row=(id,conflict=false,related=[])=>({id,items:[{name:id,current:conflict?'3':'0',before:'1',conflict,original:false}],conflict,related});
    let records=[row('transparency'),row('animations'),row('capture',true),row('game-mode',false,['animations'])];
    api.optimizationStatus=async()=>({ok:true,active:true,needsRecovery:false,remaining:records.length,
     checks:records.map(r=>({id:r.id,enabled:!r.conflict})),windows:{version:'11',build:26100},tweakRecords:records});
    api.restoreTweak=async(id,version)=>{
      window.__undoRequests.push([id,version]);records=records.filter(r=>r.id!==id);
      return {ok:true,restored:true,report:[{id,status:'restored',message:'OK'}]};
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await waitFor(`document.querySelectorAll('.tw-undo').length===4`,'Rollback details loaded');
  await evaluate(`document.querySelector('[data-facet=applied]').click()`);
  await waitFor(`document.querySelectorAll('.tw-library .tw-option').length===4`,'Changed and shared settings stay visible');
  assert.equal(await evaluate(`document.querySelectorAll('.tw-undo-body button:disabled').length`),2);
  assert.ok(await evaluate(`document.querySelector('.tw-card:has([data-step=capture]) .tw-undo').textContent.includes('Изменено вне')`));
  await evaluate(`document.querySelector('.tw-card:has([data-step=transparency]) summary').click()`);
  assert.ok(await evaluate(`document.querySelector('.tw-undo[open]').textContent.includes('Было 1 · Сейчас 0')`));
  await evaluate(`document.querySelector('.tw-undo[open] button').click()`);
  await waitFor(`!document.querySelector('.tw-library [data-step=transparency]')&&document.querySelectorAll('.tw-undo').length===3`,'Undo only the selected journal entry');
  assert.deepEqual(await evaluate(`window.__undoRequests`),[['transparency','11']]);
  await evaluate(`document.querySelector('[data-facet=all]').click();window.lagophone.optimizationStatus=window.__priorTweakStatus;
    delete window.__priorTweakStatus;delete window.__undoRequests;delete window.lagophone.restoreTweak;window.dispatchEvent(new Event('focus'))`);
  await waitFor(`!document.querySelector('.tw-undo')&&document.querySelectorAll('.tw-library .tw-option').length===${twCount}`,'Restore original fixture');
 }
 assert.equal(await evaluate(`document.querySelector('.power-first').textContent.includes('агрессивн')`),false);
 assert.equal(await evaluate(`[...document.querySelectorAll('.power-first option')].some(option=>option.textContent==='GTM PC Performance')`),true);
 // White theme, desktop chrome and empty end-of-page spacing.
 await evaluate(`(async()=>{await window.__testTheme('white');sessionStorage.setItem('test-window-chrome','true')})()`);await delay(150);
 const beforeWhiteReload=await evaluate(`performance.timeOrigin`);await send('Page.reload');await waitFor(`performance.timeOrigin!==${beforeWhiteReload}&&!!document.querySelector('.app-shell')&&document.documentElement.dataset.theme==='white'&&document.documentElement.dataset.desktop==='true'&&window.__windowTheme==='white'`,'White desktop view');
 await waitFor(`!!document.querySelector('.brand-intro')`,'New launch with saved settings');
 await key('Escape',27);await waitFor(`!document.querySelector('.brand-intro')`,'Escape skips the intro');
 assert.deepEqual(await evaluate(`window.__cues`),[],'Mute survives restart');
 await evaluate(`(async()=>{await __testSettings();document.querySelector('[aria-label="Звуковые эффекты"]').click();await __testCloseSettings()})()`);
 assert.equal(await evaluate(`window.__cues.length`),1,'Turning effects back on plays one sound');
 assert.equal(await evaluate(`document.documentElement.dataset.theme`),'white','White theme survives restart');
 assert.equal(await evaluate(`document.documentElement.dataset.desktop`),'true');
 assert.equal(await evaluate(`document.querySelector('.desktop-titlebar').getBoundingClientRect().height`),34);
 assert.equal(await evaluate(`document.querySelector('.desktop-titlebar').textContent`),'');assert.equal(await evaluate(`document.querySelector('.desktop-titlebar').children.length`),0);
 assert.equal(await evaluate(`getComputedStyle(document.querySelector('.desktop-titlebar')).getPropertyValue('-webkit-app-region')`),'drag');
 assert.equal(await evaluate(`window.__windowTheme`),'white','Native controls receive the selected theme');
 await checkQuietBackground();
 assert.equal(await checkMark('aside .brand',20,80),brandSource,'Light desktop retains the same mark');
 await evaluate(`window.scrollTo({top:0,behavior:'instant'})`);
 await waitFor(`(()=>{const e=document.querySelector('.os-selector'),b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))})()`,'Windows selector visible and interactive');
 const arrow=await evaluate(`(()=>{const b=document.querySelector('.os-selector').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2,width:b.width}})()`);
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:20,y:40});await waitFor(`getComputedStyle(document.querySelector('.os-chevron')).opacity==='0'`,'OS arrow hidden');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:arrow.x,y:arrow.y});await waitFor(`getComputedStyle(document.querySelector('.os-chevron')).opacity==='1'`,'OS arrow on hover');assert.equal(await evaluate(`document.querySelector('.os-selector').getBoundingClientRect().width`),arrow.width,'Hover does not resize the OS button');
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:20,y:40});await waitFor(`getComputedStyle(document.querySelector('.os-chevron')).opacity==='0'`,'OS arrow hides again');

 await click('Система');await evaluate(`window.scrollTo({top:document.body.scrollHeight,behavior:'instant'})`);await delay(100);
 const footer=await evaluate(`(()=>{const end=document.querySelector('.workspace-end').getBoundingClientRect(),cards=document.querySelector('.bottom-cards').getBoundingClientRect();return{space:end.bottom-cards.bottom,text:document.querySelector('.workspace-end').textContent}})()`);
 assert.ok(footer.space>=60&&footer.space<=90,JSON.stringify(footer));assert.equal(footer.text,'');
 const contrasts=await evaluate(`(()=>{const linear=c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4,lum=rgb=>rgb.slice(0,3).map(x=>linear(x/255)).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0),rgb=s=>s.match(/[0-9.]+/g).map(Number);return ['.hardware-card h3','.hardware-detail>span','.safe-card p'].map(selector=>{const e=document.querySelector(selector),c=getComputedStyle(e).color,bg=getComputedStyle(e.closest('.hardware-card,.safe-card')).backgroundColor,a=lum(rgb(c)),b=lum(rgb(bg));return{selector,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}})})()`);
 for(const value of contrasts)assert.ok(value.ratio>=4.5,'White theme text contrast: '+JSON.stringify(value));
 assert.equal(await evaluate(`getComputedStyle(document.documentElement,'::-webkit-scrollbar-button').display`),'none');
 assert.ok(await evaluate(`['.pc-studio','.hardware-card','aside'].every(selector=>getComputedStyle(document.querySelector(selector)).backgroundImage==='none')`),'Plain system panels and sidebar');await shot('white-system-footer');await checkFpsStatistics('white-performance');await checkSystemSecurity('white-system-security');await checkThemedDialogs('white-app-dialog');await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});await checkThemedDialogs('white-minimum-app-dialog',true);await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 await click('Полезные приложения');assert.ok(await evaluate(`getComputedStyle(document.querySelector('.application-card')).backgroundImage==='none'`));await waitFor(`Array.from(document.querySelectorAll('.app-logo img')).every(img=>img.complete&&img.naturalWidth>0)`,'Local application icons');
 const appIds=Object.keys(require('../shared/applications.json'));
 assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.application-card'),a=>a.dataset.app)`),appIds);
 assert.equal(await evaluate(`document.querySelectorAll('.application-card .app-website').length`),appIds.length);
 assert.ok(await evaluate(`document.querySelector('.application-card[data-app=discord]').innerText.includes('Скачать повторно')`));
 for(const id of appIds){
   await evaluate(`document.querySelector('.application-card[data-app="${id}"] .primary-subtle').click()`);
   await waitFor(`window.__downloads?.at(-1)==='${id}'&&!document.querySelector('.application-card .primary-subtle:disabled')`,'Direct download '+id);
 }
 assert.deepEqual(await evaluate(`window.__downloads`),appIds);
 await evaluate(`document.querySelector('.application-card[data-app=epic] .app-website').click()`);
 assert.equal(await evaluate('window.__opened'),'epic');
 await shot('white-apps');await checkDriverRecommendations('white-driver-recommendations');assert.ok(await evaluate(`getComputedStyle(document.querySelector('.driver-recommendations .driver-download-list>li')).backgroundImage==='none'`));await shot('white-drivers');
 await click('Твики');assert.ok(await evaluate(`['.power-first','.tw-option'].every(selector=>getComputedStyle(document.querySelector(selector)).backgroundImage==='none')`));await shot('ivory-tweaks');
 await click('Оптимизация игр');await checkNavigation('Оптимизация игр');await checkEffects(true);
 await waitFor(`document.querySelectorAll('.library-game').length===2`,'Game profiles survive reload');
 assert.equal(await evaluate(`window.__requests.length`),0,'Startup never applies profiles or triggers UAC');
 await shot('library-restored');
 const lightSurface=await evaluate(`getComputedStyle(document.querySelector('aside')).backgroundColor`);
 await evaluate(`window.dispatchEvent(new Event('blur'))`);await checkQuietBackground();
 await evaluate(`window.dispatchEvent(new Event('focus'))`);await checkEffects(true);
 await evaluate(`window.__testToggleEffects()`);await checkEffects(false);
 await evaluate(`window.__testTheme('black')`);await checkEffects(false);
 assert.equal(await evaluate(`document.documentElement.dataset.theme`),'black');
 assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('aside')).backgroundColor`),lightSurface,'The sidebar follows the selected theme');
 await evaluate(`window.__testToggleEffects()`);await checkEffects(true);
 await evaluate(`window.__activityItems=[
 {id:'game',kind:'apply',title:'Настройка Dota 2',detail:'Done',status:'success',at:'2026-11-01T10:00:00Z',target:{page:'gaming',game:'dota2'}},
 {id:'legacy',kind:'apply',title:'Игровые настройки применены',detail:'Legacy entry',status:'success',at:'2026-11-01T09:00:00Z'},
 {id:'power',kind:'power',title:'Изменён план питания',detail:'Done',status:'success',at:'2026-11-01T08:00:00Z',target:{page:'tweaks',section:'power'}},
 {id:'tools',kind:'windows',title:'Выполнено действие Windows',detail:'Done',status:'success',at:'2026-11-01T07:00:00Z'},
 {id:'download',kind:'download',title:'Скачан установщик',detail:'Done',status:'success',at:'2026-11-01T06:00:00Z'}];window.__actions=[];window.lagophone.action=async(id,version)=>{window.__actions.push({id,version});return 'Opened once'}`);
 const requests=await evaluate(`window.__requests.length`);
 const visit=async title=>{
  await evaluate(`window.scrollTo(0,0);document.querySelector('[aria-label^="Недавние действия"]').click()`);await waitFor(`document.querySelectorAll('.activity-go').length===5`,'History destinations');
  await evaluate(`(()=>{const row=[...document.querySelectorAll('.activity-list article')].find(e=>e.querySelector('h4').textContent===${JSON.stringify(title)});row.querySelector('.activity-go').click()})()`);await delay(250);assert.equal(await evaluate(`!!document.querySelector('.activity-panel')`),false);
 };
 await visit('Настройка Dota 2');await waitFor(`document.activeElement?.dataset.gameId==='dota2'`,'History focuses a saved game');assert.equal(await evaluate(`document.querySelector('main').dataset.page`),'gaming');
 await evaluate(`document.querySelector('.os-selector').focus()`);
 await visit('Настройка Dota 2');
 await waitFor(`document.activeElement?.dataset.gameId==='dota2'`,'Repeated activity navigation can focus the same game');
 await visit('Игровые настройки применены');assert.equal(await evaluate(`document.querySelector('main').dataset.page`),'gaming');
 await visit('Изменён план питания');assert.equal(await evaluate(`document.querySelector('main').dataset.page`),'tweaks');assert.ok(await evaluate(`(()=>{const e=document.querySelector('.power-first').getBoundingClientRect();return e.top>34&&e.bottom<innerHeight})()`),'Power notification scrolls to its section');
 await visit('Выполнено действие Windows');assert.equal(await evaluate(`document.querySelector('.manual-tools').open`),true);
 await evaluate(`document.querySelector('[data-action-id="apps"] button').click()`);await waitFor(`!!document.querySelector('#action-title')`,'Styled action confirmation');assert.equal(await evaluate(`window.__actions.length`),0);await evaluate(`document.querySelector('[aria-labelledby="action-title"] .primary').click()`);await waitFor(`window.__actions.length===1&&!document.querySelector('#action-title')`,'Single confirmed action');assert.equal(await evaluate(`window.__actions[0].id`),'apps');
 await visit('Скачан установщик');assert.equal(await evaluate(`document.querySelector('main').dataset.page`),'apps');assert.equal(await evaluate(`window.__requests.length`),requests,'History navigation never reapplies settings');assert.equal(await evaluate(`window.__actions.length`),1,'History navigation does not repeat system actions');
 await evaluate(`window.scrollTo(0,0);document.querySelector('[aria-label^="Недавние действия"]').click()`);await waitFor(`!!document.querySelector('.activity-go')`,'History screenshot');await shot('notifications-with-navigation');
 await evaluate(`(async()=>{await window.__testTheme('white');document.querySelector('.os-selector').click()})()`);await waitFor(`!!document.querySelector('.welcome')`,'Light welcome');assert.ok(await evaluate(`getComputedStyle(document.querySelector('.os-card')).backgroundImage==='none'`));assert.equal(await checkWelcomeArtwork(),brandSource,'Light welcome uses the same GTM mark');await shot('ivory-welcome');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});await delay(80);
 await selectWindows(0,'windows-10-light');
 await evaluate(`document.querySelector('.os-selector').click()`);
 await selectWindows(1,'windows-11-light');await click('Система');await evaluate(`window.scrollTo(0,0)`);await checkArtwork(meter);await shot('ivory-system');
 await click('Оптимизация игр');await shot('ivory-games');

 // Navigation and bridge contain only the remaining sections.
 assert.deepEqual(await evaluate(`[...document.querySelectorAll('aside nav button')].map(b=>b.textContent.trim())`),['Система','Апгрейд системы','Твики','Драйверы','Оптимизация игр','Полезные приложения']);
 assert.equal(await evaluate(`Object.keys(window.lagophone).some(key=>key.startsWith('gamePing'))`),false);
 // A Windows profile with animations disabled must still see the launch sequence.
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 const restartOrigin=await evaluate(`localStorage.setItem('lagophone-effects','off');performance.timeOrigin`);
 await send('Page.reload');
 await waitFor(`performance.timeOrigin!==${restartOrigin}&&!!document.querySelector('.app-shell')&&document.querySelector('.brand-intro')?.dataset.phase==='flight'`,'Jet flies on every launch with saved Windows and motion disabled');
 await evaluate(`document.querySelector('.brand-intro').click()`);
 await waitFor(`!document.querySelector('.brand-intro')&&!document.querySelector('.app-shell').inert`,'Click skips the repeated launch');
 assert.equal(await evaluate(`window.__cues.length`),1);
 await send('Page.addScriptToEvaluateOnNewDocument',{source:`
   Object.assign(window.__testHardware,{deviceType:'laptop',version:'10',build:'19045',gpu:['AMD Radeon RX 6600'],gpuVendors:['VEN_1002']});
   const windows={version:'10',build:19045};
   window.__game.windows=windows;
   window.lagophone.optimizationStatus=async()=>({ok:true,active:false,remaining:0,checks:[],windows});
   window.lagophone.powerOptimizationStatus=async()=>({ok:true,active:false,remaining:0,checks:[],windows,plans:{adaptive:true}});
   localStorage.setItem('lagophone-windows-version','10');
 `});
 const rerun=await evaluate('performance.timeOrigin');
 await send('Page.reload');
 await waitFor(`performance.timeOrigin!==${rerun}&&!!document.querySelector('.app-shell')&&!!document.querySelector('.brand-intro')`,'Windows 10 startup');
 await evaluate(`document.querySelector('.brand-intro').click()`);
 await waitFor(`!document.querySelector('.brand-intro')&&document.querySelector('[data-component=gpu]')?.textContent.includes('6600')`,'Radeon laptop');
 assert.ok(await evaluate("document.querySelector('.pc-studio[data-device=laptop] .device-display')?.textContent.includes('RX 6600')&&!!document.querySelector('.notebook-base')&&!document.querySelector('.case-fan')"));
 await click('Оптимизация игр');
 await waitFor(`!!document.querySelector('[data-game-id=cs2] .driver-toggle:not(:disabled)')`,'Windows 10 game profile');
 await evaluate(`document.querySelector('[data-game-id=cs2] .driver-toggle').click()`);
 assert.equal(await evaluate(`document.querySelectorAll('.game-settings').length`),0);
 await click('Скопировать путь');
 assert.deepEqual(await evaluate('window.__lastTool'),['copy','cs2','10']);
 await click('AMD Software');
 assert.deepEqual(await evaluate('window.__lastTool'),['amd','cs2','10']);
 await shot('windows-10-radeon');
 await click('Твики');
 await waitFor(`!!document.querySelector('.tw-select-profile:not(:disabled)')&&!!document.querySelector('[data-step="activity-sync"]')`,'Windows 10 tweak library');
 assert.equal(await evaluate(`!!document.querySelector('[data-step="taskbar-left"]')`),false);
 await chooseProfiles();
 assert.match(await evaluate(`document.querySelector('[data-profile=balanced]').textContent`),/новости/);
 await shot('windows-10-profiles');
 } else {
   await send('Page.addScriptToEvaluateOnNewDocument',{source:`
     Object.assign(window.__testHardware,{version:'10',build:'19045'});
   `});
 }
 // The entry screen is gated by a separate local flag, independent of OS
 // preference and intro animation. Run the new bridge in a fresh profile.
 await send('Page.addScriptToEvaluateOnNewDocument',{source:`
   localStorage.setItem('lagophone-effects','off');
   if(!sessionStorage.getItem('first-tested')){
     localStorage.setItem('lagophone-windows-version','11');
     localStorage.removeItem('gtm-first-run-seen');
     sessionStorage.setItem('first-tested','1')
   }
   window.__firstApplied=[];window.__reviews=[];
   window.lagophone.firstRunReview=async version=>{
     window.__reviews.push(version);
     if(version!=='10')throw Error('Выберите установленную версию Windows.');
     const options=[
       {id:'Microsoft.Copilot',group:'widgets',label:'Microsoft Copilot',remove:true},
       {id:'widgets',group:'widgets',label:'Отключить «Новости и интересы»',remove:false},
       {id:'game-background',group:'clips',label:'Фоновая запись клипов',remove:false}
     ].map(o=>({...o,state:'ready',reason:''}));
     window.__firstRows=[...options,
       {id:'OneDrive',group:'drive',label:'OneDrive',state:'protected',reason:'Есть признаки синхронизации'},
       {id:'Microsoft.BingNews',group:'apps',label:'Новости',state:'absent',reason:'Не установлено'},
       ...['ads','startup','effects'].map(group=>({id:group,group,label:group,state:'done',reason:'Уже настроено'}))];
     return {token:'preview',options,rows:window.__firstRows,build:19045,cloud:'protected',unavailable:false}
   };
   window.lagophone.onFirstRunProgress=listener=>{window.__frprogress=listener;return ()=>{window.__frprogress=null}};
   window.lagophone.firstRunApply=async(token,ids)=>{
     window.__firstApplied.push([token,ids]);
     window.__frprogress({percent:47,label:'Проверяем настройки'});
     return new Promise(resolve=>{window.__frfinish=resolve});
   };
 `});
 async function relaunchFirst(){
   const stamp=await evaluate('performance.timeOrigin');
   await send('Page.reload');
   await waitFor(`performance.timeOrigin!==${stamp}&&!!document.querySelector('.brand-intro')`,'First-run intro');
   await evaluate("document.querySelector('.brand-intro').click()");
   await waitFor("!document.querySelector('.brand-intro')",'Intro dismissed');
 }
 await send('Emulation.setDeviceMetricsOverride',{width:960,height:680,deviceScaleFactor:1,mobile:false});
 await relaunchFirst();
 await waitFor("document.querySelector('.os-card[data-detected=true]')?.textContent.includes('10')",'Windows picker before setup');
 assert.deepEqual(await evaluate('window.__reviews'),[]);
 await evaluate("document.querySelector('.os-card[data-detected=false]').click()");
 await waitFor("!!document.querySelector('.welcome [role=alert]')&&!document.querySelector('.first-run')",'Wrong Windows stays at picker');
 assert.deepEqual(await evaluate('window.__reviews'),[]);
 await evaluate("document.querySelector('.os-card[data-detected=true]').click()");
 await waitFor("!!document.querySelector('.first-run .fr-go:not(:disabled)')",'One-click first launch');
 assert.deepEqual(await evaluate('window.__reviews'),['10']);
 assert.equal(await evaluate("document.querySelectorAll('.fr-checks details').length"),7);
 assert.ok(await evaluate("document.querySelector('.first-run').textContent.includes('Microsoft Copilot')&&document.querySelector('.first-run').textContent.includes('OneDrive')"));
 assert.ok(await evaluate("document.querySelector('.fr-go').getBoundingClientRect().bottom<innerHeight&&document.documentElement.scrollWidth<=innerWidth"));
 await evaluate("document.querySelector('.fr-x').click()");
 await waitFor("!!document.querySelector('.fr-reopen')&&!document.querySelector('.first-run')",'Dismiss without mutation');
 assert.deepEqual(await evaluate('window.__firstApplied'),[]);
 await relaunchFirst();
 await waitFor("!!document.querySelector('.fr-reopen')&&!document.querySelector('.first-run')",'Do not show on restart');
 await click('Первый запуск');
 await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
 await waitFor("!!document.querySelector('.fr-reopen')",'Dismiss via Escape');
 await click('Первый запуск');
 await click('Пропустить');
 assert.deepEqual(await evaluate('window.__firstApplied'),[]);
 await click('Первый запуск');
 await evaluate("document.querySelector('.fr-review summary').click();document.querySelector('.fr-options input').click()");
 await waitFor("!document.querySelector('.fr-review>p')?.textContent.includes('Microsoft Copilot')&&document.querySelectorAll('.fr-options input:checked').length===2",'Exclude optional application');
 await evaluate("document.querySelector('.fr-go').click();document.querySelector('.fr-go')?.click()");
 await waitFor("document.querySelector('.fr-process [role=progressbar]')?.ariaValueNow==='47'&&document.querySelector('.fr-x').disabled",'Progress and lock');
 assert.deepEqual(await evaluate('window.__firstApplied'),[['preview',['widgets','game-background']]]);
 await evaluate(`window.__frfinish({cancelled:false,applied:['Новости'],removed:[],skipped:[],notes:[],incomplete:false,
  rows:window.__firstRows.map((row,i)=>i===0?{...row,state:'excluded',reason:'Исключено из списка'}:i===1?{...row,state:'changed',reason:'Применено и проверено'}:i===2?{...row,state:'done',reason:'Уже настроено'}:row)})`);
 await waitFor("document.querySelector('.fr-process [role=progressbar]')?.ariaValueNow==='100'&&document.querySelectorAll('.fr-done summary').length===7",'Verified 100 percent result');
 assert.ok(await evaluate(`document.querySelector('.fr-done [data-group=widgets] summary').innerText.includes('Изменено — 1')&&
   document.querySelector('.fr-done [data-group=drive] summary').innerText.includes('синхронизации')&&
   document.querySelector('.fr-done [data-group=clips] summary').innerText.includes('Уже настроено')&&
   document.querySelector('.fr-done [data-group=apps] summary').innerText.includes('приложений нет')`));
 await click('Перейти в «Систему»');
 await relaunchFirst();
 await waitFor("!!document.querySelector('.fr-reopen')&&!document.querySelector('.first-run')",'Dismissal after completion');
 // The same native stream drives the compact button, non-modal banner and settings.
 await evaluate("sessionStorage.setItem('mock-release','0.29.0-beta.7');window.scrollTo(0,0)");
 await relaunchFirst();
 await waitFor("document.querySelector('.update-notice')?.innerText.includes('0.29.0-beta.7')",'Automatic update announcement');
 assert.deepEqual(await evaluate('window.__updates.filter(a=>a!=="status")'),['check']);
 assert.ok(await evaluate(`(()=>{
   const box=document.querySelector('.update-notice').getBoundingClientRect();
   const main=document.querySelector('main').getBoundingClientRect();
   return box.bottom<=main.top && box.left>0 && box.right<=innerWidth && !document.querySelector('.general-settings')&&
     document.activeElement?.closest('.update-notice')===null && !document.querySelector('.app-shell').inert;
 })()`),'Visible without overlay or focus capture');
 await evaluate("document.querySelector('.update-notice .secondary').click()");
 await waitFor("!document.querySelector('.update-notice')&&document.querySelector('.update-trigger').dataset.highlight==='true'",'Postpone only the banner');
 await relaunchFirst();
 await waitFor("document.querySelector('.update-trigger')?.dataset.highlight==='true'",'Retain badge across launches');
 assert.equal(await evaluate("!!document.querySelector('.update-notice')"),false);
 await evaluate("document.querySelector('.update-trigger').click()");
 await waitFor("!!document.querySelector('.update-notice .primary')",'Reopen postponed update');
 await evaluate("document.querySelector('.update-notice .primary').click()");
 await waitFor("document.querySelector('.update-notice progress')?.value===45",'Inline progress');
 await evaluate("document.querySelector('.update-close').click()");
 await waitFor("document.querySelector('.update-trigger').innerText.includes('45')",'Collapsed progress');
 await evaluate("window.__testSettings()");
 assert.equal(await evaluate("document.querySelector('.app-update progress').value"),45);
 await evaluate("document.querySelector('.app-update button').click();window.__testCloseSettings()");
 await waitFor("window.__state.phase==='available'",'Cancel across views');
 await evaluate("sessionStorage.setItem('mock-release','0.29.0-beta.8')");
 await relaunchFirst();
 await waitFor("document.querySelector('.update-notice')?.innerText.includes('0.29.0-beta.8')",'New release after postponement');
 await evaluate("document.querySelector('.update-close').click()");
 assert.ok(await evaluate(`['aside .brand-glint','.system-start .brand-glint'].every(s=>getComputedStyle(document.querySelector(s)).maskImage.includes('flight-g'))`),'Both highlights use the mark silhouette');
 await evaluate(`window.scrollTo(0,0);document.querySelector('[data-component=cpu]').click()`);

 await waitFor("document.querySelector('#hardware-details')?.innerText.includes('4,5 ГГц')",'Actual clock');
 assert.ok(await evaluate("document.querySelector('#hardware-details').innerText.includes('59 °C')&&!document.querySelector('#hardware-details').innerText.includes('кадров')"));
 assert.ok(await evaluate("!document.querySelector('.load-toggle,.sensor-chart,.game-measure,.update-trigger .lucide-chevron-down')"));
 await evaluate(`window.__cpuCalls=0;window.lagophone.offerTemperature=async()=>{window.__cpuCalls++;window.__thermal.cpu.temp=62;return 'Датчик подключён.'};
 window.__thermal.cpu.temp=null;window.__thermal.cpu.driver=false;document.dispatchEvent(new Event('visibilitychange'))`);
 await waitFor("window.__cpuCalls===1&&document.querySelector('#hardware-details')?.innerText.includes('62 °C')",'Connect after bundled setup');
 await evaluate("window.__cpuCalls=0");
 await evaluate("window.__thermal.cpu.temp=null;window.__thermal.cpu.driver=false;window.lagophone.enableTemperature=async()=>{window.__thermal.cpu.temp=63;window.__cpuCalls=(window.__cpuCalls||0)+1;return 'Датчик подключён.'}");
 await waitFor("!!document.querySelector('.cpu-connect button')",'Offer built-in CPU reader');
 assert.equal(await evaluate('window.__cpuCalls||0'),0);
 await evaluate("document.querySelector('.cpu-connect button').click()");
 await waitFor("document.querySelector('#hardware-details')?.innerText.includes('63 °C')",'Connected CPU');
 assert.equal(await evaluate('window.__cpuCalls'),1);
 await evaluate("document.querySelector('[data-component=gpu]').click()");
 await waitFor("document.querySelector('#hardware-details').innerText.includes('66 °C')&&!document.querySelector('#hardware-details').innerText.includes('ГГц')",'Separate GPU temperature');
 await evaluate("document.querySelector('[data-component=storage]').click()");
 await waitFor("document.querySelectorAll('.sensor-disk').length===2",'Every disk');
 assert.deepEqual(await evaluate("[...document.querySelectorAll('.sensor-disk b')].map(b=>b.innerText)"),['Отличное','Плохое']);
 assert.ok(await evaluate("!document.querySelector('#hardware-details').innerText.includes('%')&&document.documentElement.scrollWidth<=document.documentElement.clientWidth"));
 await evaluate(`(()=>{
  document.querySelector('.sensor-heading button').click();
  Object.assign(window.__testHardware,{deviceType:'laptop',slots:1,memorySlots:2,memory:[{kind:26,form:12,capacityGiB:8,configuredSpeed:3200}],ram:8,volumes:[{drive:'C:',size:240,free:2,system:true}]});
  window.lagophone.telemetry=async mode=>({at:Date.now(),disks:[{name:'SSD',grade:'normal'}]});
  document.querySelector('[aria-label="Обновить данные"]').click();
 })()`);
 await click('Апгрейд системы');
 await waitFor("document.querySelector('.upgrade [data-tip=ram]')?.innerText.includes('8 ГБ DDR4 SO-DIMM')",'One verified slot on a laptop');
 assert.ok(await evaluate("!!document.querySelector('[data-tip=space]')&&!document.querySelector('.game-measure,.sensor-chart,.load-toggle')"));
 await evaluate(`(()=>{
  const gpu={name:'NVIDIA GeForce RTX 3060',load:99};
  window.__fps.enabled=true;
  window.__fps.measurement={phase:'complete',name:'Test Game',activeMs:60000,samples:Array.from({length:30},(_,i)=>({fps:i<6?48:122,ms:2000,at:Date.now()+i*2000,point:{cpu:{load:35,peak:70},gpu:[{...gpu,load:i<6?99:55}],ram:52,disks:[]}}))};
  window.dispatchEvent(new Event('focus'));
 })()`);
 await waitFor("!!document.querySelector('[data-tip=settings]')",'Mobile GPU remains in place');
 assert.ok(await evaluate("!document.querySelector('[data-tip=graphics],[data-tip=processor]')"));
 await evaluate("Object.assign(window.__testHardware,{deviceType:'desktop',board:'B550',gpu:['NVIDIA GeForce RTX 3060']});document.querySelector('[aria-label=\"Обновить данные\"]').click()");
 await waitFor("!!document.querySelector('[data-tip=graphics]')",'Desktop supports conditional GPU advice');
 assert.ok(await evaluate("!document.querySelector('.upgrade').innerText.includes('%')&&document.documentElement.scrollWidth<=document.documentElement.clientWidth"));
 console.log('PASS automatic upgrade advice, mobile exclusions, free space and CPU consent');
 await evaluate("sessionStorage.setItem('mock-release','error')");
 await relaunchFirst();
 await waitFor("window.__state.phase==='error'",'Background check offline');
 assert.equal(await evaluate("!!document.querySelector('.update-notice')"),false);
 await evaluate("document.querySelector('.update-trigger').click()");
 await waitFor("document.querySelector('.update-notice')?.innerText.includes('Отключена сеть')",'Manual check explains offline status');
 console.log('PASS: nonblocking update announcement, resume, shared progress and CPU temperature');
 console.log('PASS: first run, close, Esc, skip, reopen, exclusions, double click, progress and reload');
 console.log('PASS: intro, artwork, quiet sounds, navigation, persistent game profiles, targeted repair and removal, FPS, driver recommendations, tweaks, activity, themes and OS selection');
})().catch(e=>{console.error(e);if(process.env.GITHUB_ACTIONS)console.log('::error title=Browser assertion details::'+String(e.stack||e).replaceAll('%','%25').replaceAll('\r','%0D').replaceAll('\n','%0A'));process.exitCode=1}).finally(()=>{clearTimeout(deadline);ws?.close();browser.kill('SIGKILL');server.kill();console.log('Browser snapshots: '+output)});
