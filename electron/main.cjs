const { windowsPowerShellEnvironment, windowsPowerShellExecutable,workerArgs} = require('./windows-powershell.cjs');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { execFile } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { apps, links } = require('./policy.cjs');
require('./branding.cjs').configureBranding(app);
const {windowChromeOptions,applyWindowTheme}=require('./window-chrome.cjs');
// A duplicate instance must not initialize a renderer, watchers or profile IO.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  startApplication();
}

function startApplication() {
const reads=new AbortController();
const readSignal=reads.signal;
let win;
const appDialogs=require('./app-dialogs.cjs').createAppDialogs({ipcMain,getWindow:()=>win});
const {createDiagnostics,createPeakTracker}=require('./diagnostics.cjs');
const peaks=createPeakTracker();
const sensors=require('./telemetry.cjs').createTelemetry({app,signal:readSignal});
const {createCpuMonitor}=require('./cpu-monitor.cjs');
const monitor=createCpuMonitor({app,signal:readSignal});
async function readSensors(mode){
 if((mode!=='cpu'&&mode!=='load')||!monitor.active())return sensors.read(mode);
 const [telemetry,direct]=await Promise.allSettled([sensors.read(mode),monitor.sample()]);
 const temp=direct.status==='fulfilled'?direct.value:null;
 if(telemetry.status==='rejected'&&!temp)throw telemetry.reason;
 const data=telemetry.status==='fulfilled'?telemetry.value:require('./telemetry.cjs').snapshot({},mode);
 return temp?{...data,cpu:{...data.cpu,...temp}}:data;
}
const gameLoad=require('./game-load.cjs').createGameLoad({read:readSensors,signal:readSignal});
const fps=require('./fps-controller.cjs').createFpsController({app,onMemory:peaks.ingest,gameLoad});
const trusted=event=>!!win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame;

ipcMain.handle('fps:status',event=>{if(!trusted(event))throw Error('Недоступное окно.');return fps.status()});
ipcMain.handle('fps:enabled',(event,enabled)=>{if(!trusted(event))throw Error('Недоступное окно.');return fps.setEnabled(enabled)});
ipcMain.handle('fps:add-game',async event=>{if(!trusted(event))throw Error('Недоступное окно.');const choice=await dialog.showOpenDialog(win,{title:'Выберите EXE игры для статистики FPS',properties:['openFile'],filters:[{name:'Игра',extensions:['exe']}]});if(choice.canceled)return fps.status();const location=choice.filePaths[0];if(!(await fs.promises.stat(location)).isFile())throw Error('Файл недоступен.');return fps.addGame(location)});
ipcMain.handle('window:shown',event=>{
  if(!trusted(event))throw Error('Недоступное окно.');
  if(win.isVisible())return;
  return new Promise(resolve=>win.once('show',()=>resolve()));
});
ipcMain.handle('window:theme',(event,theme)=>{if(process.platform!=='win32'||!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)return;applyWindowTheme(win,theme)});
const system=require('./hardware-state.cjs').createHardwareReader({read:()=>query('hardware.ps1')});
const activities=require('./activity.cjs').createActivityStore(()=>path.join(app.getPath('userData'),'activity.json'));
const restart=require('./restart-ipc.cjs').createWindowsRestart({inspect:()=>optimizer.status(),dialogs:appDialogs});
const optimizer = require('./optimizer-ipc.cjs').registerOptimizer(() => win,activities,restart,appDialogs,readSignal,{trusted,system,fps,recordChange,beforeChange:()=>diagnostics.beforeChange()});
restart.register(()=>win,optimizer);
const diagnostics=createDiagnostics({app,ipcMain,dialog,shell,system,trusted,readSignal,optimizer,fps,activities,peaks,getWindow:()=>win});
require('./driver-updates.cjs').registerDriverUpdates({
  app,ipcMain,shell,trusted,optimizer,activities,readSignal,recordChange,confirm:options=>appDialogs.showMessageBox(win,options)
});
ipcMain.handle('activity:list',()=>activities.list());
ipcMain.handle('activity:clear',()=>activities.clear());
function powershell(script,signal) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32') return Promise.reject(new Error('Системные функции доступны только в Windows.'));
  const encoded = Buffer.from("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => execFile(windowsPowerShellExecutable(), [...workerArgs,'-EncodedCommand', encoded], { env: windowsPowerShellEnvironment(), signal, windowsHide: true, timeout: 120000, maxBuffer: 4*1024*1024 }, (err, out) => err ? reject(new Error('Windows не выполнила действие. Проверьте права доступа и доступность системного компонента.')) : resolve(out.trim())));
}
function query(name){
  const script=fs.readFileSync(path.join(__dirname,name),'utf8').replace(/^\uFEFF/,'');
  return powershell(script,readSignal).then(JSON.parse);
}
const history=require('./system-history.cjs').createSystemHistory({
  file:()=>path.join(app.getPath('userData'),'system-history.json'),
  signal:readSignal,read:()=>query('inventory.ps1')
});
let baselineRequested=false;
async function readHardware(event){
  if(!trusted(event))throw Error('Недоступное окно.');
  const result=await system(true);
  if(result.readState!=='error'&&!readSignal.aborted){
    if(result.bootAt)await fps.observeBoot(result.bootAt).catch(()=>{});
    void history.refresh(baselineRequested?'refresh':'startup');
    baselineRequested=true;
  }
  return result;
}
async function recordChange(change,paths){
  const tasks=[history.changed(change)];
  if(change.effect!=='none')tasks.push(fps.markChange(paths,change.effect));
  await Promise.allSettled(tasks);
}
let pendingDownload=null;
const {registerUpdater,acknowledgeUpdate}=require('./portable-update.cjs');
const updater=registerUpdater({app,ipcMain,trusted,readSignal,optimizer,
  busy:()=>!!pendingDownload||!lifecycle.isOpen(),quit:()=>app.quit()});
const lifecycle=require('./app-lifecycle.cjs').attachLifecycle({
  app,fps,reads,
  pendingIO:()=>Promise.allSettled([pendingDownload?.saving,history.flush(),updater.stop(),optimizer.stopGamePower(),diagnostics.pendingSave()]),
  restoringPower:()=>optimizer.gamePowerActive(),
  isMutating:()=>optimizer.isMutating(),
  notifyBusy:()=>void appDialogs.showMessageBox(win,{
    type:'info',message:'Дождитесь завершения операции Windows.',
    detail:'Не закрывайте приложение, пока Windows применяет изменения.'
  }),
  reopen:()=>{
    if(updater.closing())return;
    // Only on a second launch requested during the shutdown of this instance.
    // The temporary NSIS extraction directory disappears on exit.
    const portable=app.isPackaged&&process.env.PORTABLE_EXECUTABLE_FILE;
    if(portable)app.relaunch({execPath:portable,args:[]});
    else app.relaunch();
  }
});
app.whenReady().then(async () => {
  if(process.argv.includes('--lagophone-after-restart')){try{if(await restart.startup()){app.quit();return}}catch{ /* The UI offers a retry if Windows could not be inspected. */ }}
  if(!lifecycle.isOpen())return;
  win = new BrowserWindow({ ...windowChromeOptions(process.platform), show:false, width: 1440, height: 960, minWidth: 960, minHeight: 680, backgroundColor: '#050505', icon:path.join(__dirname,'../assets/brand.png'), title: 'GTM PC', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname,'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required' } });
  lifecycle.attach(win);
  win.once('ready-to-show',()=>{
    if(!lifecycle.isOpen())return;
    void acknowledgeUpdate(app).catch(()=>{});
    if(process.env.GTM_UPDATE_ROLLBACK==='1')dialog.showErrorBox('GTM PC','Обновление не запустилось. Открыта предыдущая версия.');
    for(const key of Object.keys(process.env))if(key.startsWith('GTM_UPDATE_'))delete process.env[key];
  });
  win.once('ready-to-show',()=>{if(lifecycle.isOpen())void Promise.resolve(optimizer.startGamePower()).catch(()=>{})});
  void win.loadFile(path.join(__dirname,'../dist/index.html')).catch(()=>{
    if(!lifecycle.isOpen())return;
    dialog.showErrorBox('GTM PC','Не удалось открыть интерфейс. Загрузите сборку заново.');
    app.quit();
  });
  // Update only an existing, consented RunOnce target; do not delay the window.
  if(!process.argv.includes('--lagophone-after-restart'))void restart.refreshStartup().catch(()=>{});
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
});
ipcMain.handle('system',readHardware);

ipcMain.handle('hardware:read',(event,mode)=>{
  if(!trusted(event)||process.platform!=='win32')throw Error('Доступно только в Windows.');
  return readSensors(mode);
});
let connectionTask=null,offered=false;
ipcMain.handle('hardware:temperature',(event,automatic=false)=>{
 if(!trusted(event)||process.platform!=='win32'||process.arch!=='x64'||readSignal.aborted||typeof automatic!=='boolean')throw Error('Недоступная проверка.');
 if(connectionTask)return connectionTask;
 if(automatic&&(offered||!app.isPackaged||!win.isFocused()))return '';
 if(optimizer.isRunning())return 'Завершите текущую операцию и повторите попытку.';
 offered=true;
 connectionTask=connectTemperature(automatic).finally(()=>{connectionTask=null});
 return connectionTask;
});
async function connectTemperature(automatic){
 if(monitor.active()){
  if(await monitor.sample())return 'Температура доступна.';
  monitor.close();
 }
 const {cpu}=await sensors.read('cpu').catch(()=>({cpu:{driver:null}}));
 if(cpu.temp)return 'Температура уже доступна.';
 if(automatic&&cpu.driver==null)return '';
 const install=cpu.driver===false;
 if(install){
  const sys=await system();
  if(sys.architecture!=='x64'||!(Number(sys.build)>=17763))return 'Драйверу нужна Windows 10 версии 1809 или новее на x64.';
 }
 if(readSignal.aborted||!win||win.isDestroyed()||(automatic&&!win.isFocused()))return '';
 if(install||automatic){
  const {response}=await appDialogs.showMessageBox(win,{
   title:'Подключить датчик температуры CPU?',
   message:install?'GTM PC установит драйвер PawnIO 2.2.0 из комплекта приложения и подключит датчик.':'Драйвер PawnIO уже установлен. GTM PC запросит доступ к датчику до закрытия приложения.',
   detail:install?'Дополнительная загрузка не нужна. Подтвердите запрос Windows. Драйвер останется в системе, его можно удалить в установленных приложениях.':'Подтвердите запрос Windows. Другие программы запускать не нужно.',
   buttons:['Не сейчас',install?'Установить и подключить':'Подключить'],cancelId:0,defaultId:0});
  if(response!==1||readSignal.aborted)return '';
 }
 if(readSignal.aborted)return '';
 try{
  // One Windows approval covers both the verified setup and the sensor session.
  const result=await optimizer.exclusive('sensor-setup',()=>monitor.start(install));
  const issue=monitor.issue();
  if(issue==='signature')return 'Не удалось проверить установщик PawnIO. Установка остановлена.';
  if(issue==='setup')return 'Windows не удалось установить PawnIO. Проверьте права администратора.';
  if(issue==='reboot')return 'PawnIO установлен. Для подключения датчика перезагрузите компьютер.';
  if(issue==='library')return 'Не удалось загрузить модуль CPU. Проверьте установку PawnIO и доступ к драйверу.';
  if(issue==='package')return 'Модуль не нашёл единственный поддерживаемый процессор.';
  return result?'Датчик подключён.':'Не удалось прочитать температуру CPU. Проверьте поддержку процессора и доступ к PawnIO.';
 }catch(error){
  if(error.message==='signature')return 'Файл PawnIO не прошёл проверку. Скачайте GTM PC заново.';
  return error.message==='cancelled'?'Доступ к датчику отменён.':'Не удалось открыть встроенный модуль температуры.';
 }
}
ipcMain.handle('system:history',event=>{
  if(!trusted(event))throw Error('Недоступное окно.');
  return history.summary();
});
const security=require('./security.cjs').createSecurityService({app,shell,readSignal});
ipcMain.handle('security:status',event=>{if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Недоступное окно.');return security.inspect()});
ipcMain.handle('security:recovery',event=>{if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Недоступное окно.');return security.openRecovery()});
ipcMain.handle('apps:installed',()=>require('./installed-apps.cjs').inspectInstalled(readSignal));
const executeWindowsAction=require('./windows-actions.cjs').createWindowsActions({isRunning:()=>optimizer.isRunning(),system,run:powershell,activities});
ipcMain.handle('action',(_,id,version)=>executeWindowsAction(id,version));
ipcMain.handle('open', async (event, id) => {
  if(!trusted(event)||typeof id!=='string')throw Error('Недоступное окно.');
  const url = Object.hasOwn(links,id) ? links[id] : Object.hasOwn(apps,id) ? apps[id].page : null;
  if (!url) throw new Error('Неизвестная ссылка');
  await shell.openExternal(url);
});
ipcMain.handle('download:cancel',(event,id)=>{
  if(!trusted(event)||typeof id!=='string')throw Error('Недоступное окно.');
  if(pendingDownload?.id===id)pendingDownload.controller.abort();
});
ipcMain.handle('download', async (event, id) => {
  if(!trusted(event)||typeof id!=='string')throw Error('Недоступное окно.');
  if(!Object.hasOwn(apps,id))throw Error('Неизвестный установщик.');
  if(pendingDownload)throw Error('Загрузка уже выполняется.');
  const item=apps[id];
  const job=pendingDownload={id,controller:new AbortController()};
  const cancelled='Сохранение отменено.';
  try {
    const choice=await dialog.showSaveDialog(win,{
      title:'Сохранить установщик · '+item.name,defaultPath:path.join(app.getPath('downloads'),item.file),
      filters:[{name:'Установщик '+item.name,extensions:[path.extname(item.file).slice(1)]}]
    });
    if(choice.canceled||!choice.filePath||job.controller.signal.aborted)return cancelled;
    const {requestInstaller,saveInstaller}=require('./app-installer.cjs');
    const signal=AbortSignal.any([readSignal,job.controller.signal,AbortSignal.timeout(600000)]);
    const progress=state=>{if(!win.isDestroyed())win.webContents.send('download-progress',state)};
    progress({id,bytes:0,percent:0});
    const response=await requestInstaller(id,signal);
    job.saving=saveInstaller({id,response,signal,destination:choice.filePath,progress});
    await job.saving;
    if(!readSignal.aborted)shell.showItemInFolder(choice.filePath);
    await activities.add([{target:{page:'apps'},kind:'download',status:'success',title:'Скачан установщик '+item.file,detail:'Установщик сохранён. Автоматическая установка не запускалась.'}]);
    return 'Установщик сохранён. Перед запуском проверьте издателя в свойствах файла.';
  } catch(e) {
    if(job.controller.signal.aborted||readSignal.aborted)return cancelled;
    if(e.name==='TimeoutError'||e.name==='TypeError')throw Error('Сервер загрузки недоступен. Проверьте подключение или откройте сайт издателя.');
    if(e.code==='ENOSPC')throw Error('На диске недостаточно места для установщика.');
    throw new Error('Не удалось сохранить установщик. '+e.message);
  } finally {pendingDownload=null}
});

ipcMain.handle('drivers:catalog', async (event, version) => {
  if(!trusted(event))throw Error('Недоступное окно.');
  const {buildDriverCatalog}=await import('../shared/drivers.mjs');
  return buildDriverCatalog(await system(),version);
});
ipcMain.handle('drivers:open', async (event, id, version) => {
  if(!trusted(event))throw Error('Недоступное окно.');
  const {buildDriverCatalog}=await import('../shared/drivers.mjs');
  const catalog=buildDriverCatalog(await system(),version);
  const link=catalog.flatMap(c=>c.links).find(l=>l.id===id);
  if(!link)throw new Error('Ссылка не соответствует обнаруженному оборудованию. Обновите сведения о системе.');
  await shell.openExternal(link.url);
});
}
