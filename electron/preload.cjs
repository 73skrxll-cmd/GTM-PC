const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lagophone', {
  updateApp:action=>ipcRenderer.invoke('update:request',action),
  onAppUpdate:callback=>{
    const listener=(_,value)=>callback(value);
    ipcRenderer.on('update:state',listener);
    return ()=>ipcRenderer.removeListener('update:state',listener);
  },
  offerTemperature:()=>ipcRenderer.invoke('hardware:temperature',true),
  enableTemperature:()=>ipcRenderer.invoke('hardware:temperature'),
  telemetry:mode=>ipcRenderer.invoke('hardware:read',mode),
  systemHistory:()=>ipcRenderer.invoke('system:history'),
  whenWindowShown:()=>ipcRenderer.invoke('window:shown'),
  windowChrome: process.platform==='win32',
  gamePower:(action,id,version,guid)=>ipcRenderer.invoke('game-tools:power',action,id,version,guid),
  restoreTweak:(id,version)=>ipcRenderer.invoke('optimization:restore-tweak',id,version),
  createRestorePoint:(profile,version)=>ipcRenderer.invoke('optimization:checkpoint',profile,version),
  inspectProcess:(action,pid,at)=>ipcRenderer.invoke('diagnostics:process',action,pid,at),
  diagnostics:(mode,option)=>ipcRenderer.invoke('diagnostics:read',mode,option),
  settingsPage:(key,version)=>ipcRenderer.invoke('diagnostics:settings',key,version),
  supportReport:(action,option)=>ipcRenderer.invoke('diagnostics:report',action,option),
  fpsStatus:()=>ipcRenderer.invoke('fps:status'),
  setFpsEnabled:enabled=>ipcRenderer.invoke('fps:enabled',enabled),
  addFpsGame:()=>ipcRenderer.invoke('fps:add-game'),
  setWindowTheme: theme => ipcRenderer.invoke('window:theme',theme),
  respondAppDialog: (id,response) => ipcRenderer.invoke('app-dialog:respond',id,response),
  onAppDialog: callback => {
    const show=(_,value)=>callback(value),close=(_,id)=>callback({closed:id});
    ipcRenderer.on('app-dialog:show',show);
    ipcRenderer.on('app-dialog:closed',close);
    void ipcRenderer.invoke('app-dialog:ready',true).catch(()=>{});
    return () => {
      ipcRenderer.removeListener('app-dialog:show',show);
      ipcRenderer.removeListener('app-dialog:closed',close);
      void ipcRenderer.invoke('app-dialog:ready',false).catch(()=>{});
    };
  },
  restartAcknowledge: () => ipcRenderer.invoke('restart:acknowledge'),
  restartStatus: () => ipcRenderer.invoke('restart:status'),
  restartLater: () => ipcRenderer.invoke('restart:later'),
  restartNow: () => ipcRenderer.invoke('restart:now'),
  activities: () => ipcRenderer.invoke('activity:list'),
  clearActivities: () => ipcRenderer.invoke('activity:clear'),
  gameDriver: (action,id,version)=>ipcRenderer.invoke('game-tools:profile',action,id,version),
  gameTool: (action,id,version)=>ipcRenderer.invoke('game-tools:open',action,id,version),
  gameOptimizationStatus: () => ipcRenderer.invoke('optimization:game-status'),
  restoreGameOptimization: () => ipcRenderer.invoke('optimization:game-restore'),
  powerOptimizationStatus: () => ipcRenderer.invoke('optimization:power-status'),
  restorePowerOptimization: () => ipcRenderer.invoke('optimization:power-restore'),
  onOptimizationProgress: callback => {
    const listener = (_,progress) => callback(progress);
    ipcRenderer.on('optimization:progress',listener);
    return () => ipcRenderer.removeListener('optimization:progress',listener);
  },
  firstRunReview: version=>ipcRenderer.invoke('first-run:review',version),
  firstRunApply: (token,ids)=>ipcRenderer.invoke('first-run:apply',token,ids),
  onFirstRunProgress: callback=>{
    const listener=(_,value)=>callback(value);
    ipcRenderer.on('first-run:progress',listener);
    return ()=>ipcRenderer.removeListener('first-run:progress',listener);
  },
  optimizationStatus: () => ipcRenderer.invoke('optimization:status'),
  optimize: (input, version) => ipcRenderer.invoke('optimization:apply', input, version),
  restoreOptimization: () => ipcRenderer.invoke('optimization:restore'),
  chooseOtherGame: () => ipcRenderer.invoke('optimization:custom-game'),
  removeGame: id => ipcRenderer.invoke('optimization:game-remove', id),
  installedApps: () => ipcRenderer.invoke('apps:installed'),
  driverUpdates:(version,refresh)=>ipcRenderer.invoke('drivers:updates',version,refresh),
  installDriver:(version,id,revision)=>ipcRenderer.invoke('drivers:install',version,id,revision),
  driverSettings:()=>ipcRenderer.invoke('drivers:settings'),
  driverCatalog: version => ipcRenderer.invoke('drivers:catalog',version),
  openDriver: (id,version) => ipcRenderer.invoke('drivers:open',id,version),
  system: () => ipcRenderer.invoke('system'),
  securityStatus: () => ipcRenderer.invoke('security:status'),
  openRecoverySettings: () => ipcRenderer.invoke('security:recovery'),
  action: (id, version) => ipcRenderer.invoke('action', id, version),
  cancelDownload: id => ipcRenderer.invoke('download:cancel', id),
  download: id => ipcRenderer.invoke('download', id),
  open: id => ipcRenderer.invoke('open', id),
  onProgress: callback => {
    const listener = (_, value) => callback(value);
    ipcRenderer.on('download-progress', listener);
    return () => ipcRenderer.removeListener('download-progress', listener);
  }
});
