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
const fps=require('./fps-controller.cjs').createFpsController({app});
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
const activities=require('./activity.cjs').createActivityStore(()=>path.join(app.getPath('userData'),'activity.json'));
const restart=require('./restart-ipc.cjs').createWindowsRestart({inspect:()=>optimizer.status(),dialogs:appDialogs});
const optimizer = require('./optimizer-ipc.cjs').registerOptimizer(() => win,activities,restart,appDialogs,readSignal);
restart.register(()=>win,optimizer);
require('./driver-updates.cjs').registerDriverUpdates({
  app,ipcMain,shell,trusted,optimizer,activities,readSignal,confirm:options=>appDialogs.showMessageBox(win,options)
});
ipcMain.handle('activity:list',()=>activities.list());
ipcMain.handle('activity:clear',()=>activities.clear());
function powershell(script,signal) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32') return Promise.reject(new Error('Системные функции доступны только в Windows.'));
  const encoded = Buffer.from("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => execFile(windowsPowerShellExecutable(), [...workerArgs,'-EncodedCommand', encoded], { env: windowsPowerShellEnvironment(), signal, windowsHide: true, timeout: 120000, maxBuffer: 4*1024*1024 }, (err, out) => err ? reject(new Error('Windows не выполнила действие. Проверьте права доступа и доступность системного компонента.')) : resolve(out.trim())));
}
let knownHardware=null,readingHardware=null,hardwareTime=0;
async function system(refresh=false) {
  if(process.platform!=='win32')return {demo:true};
  if(readingHardware)return readingHardware;
  if(!refresh&&knownHardware&&Date.now()-hardwareTime<120000)return knownHardware;
  const script=fs.readFileSync(path.join(__dirname,'hardware.ps1'),'utf8').replace(/^\uFEFF/,'');
  readingHardware=powershell(script,readSignal).then(raw=>{
    knownHardware=JSON.parse(raw);
    hardwareTime=Date.now();
    return knownHardware;
  }).finally(()=>{readingHardware=null});
  return readingHardware;
}
const lifecycle=require('./app-lifecycle.cjs').attachLifecycle({
  app,fps,reads,
  isMutating:()=>optimizer.isMutating(),
  notifyBusy:()=>void appDialogs.showMessageBox(win,{
    type:'info',message:'Дождитесь завершения операции Windows.',
    detail:'Не закрывайте приложение, пока Windows применяет изменения.'
  }),
  reopen:()=>{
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
ipcMain.handle('system', () => system(true));
const security=require('./security.cjs').createSecurityService({app,shell,readSignal});
ipcMain.handle('security:status',event=>{if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Недоступное окно.');return security.inspect()});
ipcMain.handle('security:recovery',event=>{if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Недоступное окно.');return security.openRecovery()});
ipcMain.handle('apps:installed',()=>require('./installed-apps.cjs').inspectInstalled(readSignal));
const executeWindowsAction=require('./windows-actions.cjs').createWindowsActions({isRunning:()=>optimizer.isRunning(),system,run:powershell,activities});
ipcMain.handle('action',(_,id,version)=>executeWindowsAction(id,version));
ipcMain.handle('open', async (_, id) => {
  const url = Object.hasOwn(links,id) ? links[id] : Object.hasOwn(apps,id) ? apps[id].page : null;
  if (!url) throw new Error('Неизвестная ссылка');
  await shell.openExternal(url);
});
const downloading = new Set();
ipcMain.handle('download', async (_, id) => {
  if (!Object.hasOwn(apps,id) || !apps[id].url) throw new Error('Прямая загрузка недоступна');
  if (downloading.has(id)) throw new Error('Загрузка уже выполняется');
  const item = apps[id];
  const choice = await dialog.showSaveDialog(win, { title:'Сохранить установщик', defaultPath:path.join(app.getPath('downloads'),item.file) });
  if (choice.canceled || !choice.filePath) return 'Сохранение отменено.';
  downloading.add(id);
  const partial = choice.filePath+'.lagophone-part';
  let created = false;
  try {
    const { net } = require('electron');
    const response = await net.fetch(item.url, { signal: AbortSignal.timeout(300000) });
    if(!response.ok || !response.body) throw new Error('Сервер загрузки недоступен');
    const total=Number(response.headers.get('content-length'));
    const file=await fs.promises.open(partial,'wx');
    created = true;
    let bytes=0;
    try { for await (const chunk of response.body) { await file.write(chunk); bytes+=chunk.length; if(!win.isDestroyed()) win.webContents.send('download-progress',{id,percent:total?Math.round(bytes/total*100):null,bytes}); } } finally {await file.close();}
    await fs.promises.rename(partial,choice.filePath);
    shell.showItemInFolder(choice.filePath);
    await activities.add([{target:{page:'apps'},kind:'download',status:'success',title:'Скачан установщик '+item.file,detail:'Установщик сохранён. Автоматическая установка не запускалась.'}]);
    return 'Установщик сохранён. Перед запуском проверьте издателя в свойствах файла. Автоматическая установка не выполняется.';
  } catch(e) { if(created) await fs.promises.unlink(partial).catch(()=>{}); throw new Error('Не удалось сохранить установщик: '+e.message); }
  finally { downloading.delete(id); }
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
