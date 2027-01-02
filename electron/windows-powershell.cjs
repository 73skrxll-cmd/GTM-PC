const path = require('node:path');

// Windows PowerShell 5.1 must not inherit PowerShell 7's module search path.
// Preserve the rest of the environment, including injected authentication/proxy settings.
function windowsPowerShellEnvironment(inherited = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(inherited)) {
    if (!['psmodulepath', 'psmoduleanalysiscachepath'].includes(key.toLowerCase())) environment[key] = value;
  }
  const get = name => Object.entries(inherited).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const systemRoot = get('SystemRoot') || 'C:\\Windows';
  const programFiles = get('ProgramFiles') || 'C:\\Program Files';
  environment.PSModulePath = [
    path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'),
    path.win32.join(programFiles, 'WindowsPowerShell', 'Modules'),
  ].join(';');
  return environment;
}
function windowsPowerShellExecutable(inherited = process.env) {
  const root = Object.entries(inherited).find(([key]) => key.toLowerCase() === 'systemroot')?.[1] || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
// These options hide console windows only. The app still asks for explicit
// consent and Windows UAC stays visible for each privileged action.
const workerArgs=Object.freeze(['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden']);
module.exports = { windowsPowerShellEnvironment, windowsPowerShellExecutable, workerArgs };

// Keep file names (including Unicode and apostrophes) in the UTF-16 worker
// command. Only a fixed alphabet reaches the outer command line. Encoding the
// outer command again can exceed Windows' limit when a large profile is used.
function elevatedWorker(script,execute=require('node:child_process').execFile) {
  const encoded=Buffer.from(script,'utf16le').toString('base64');
  const args=workerArgs.join(' ')+' -ExecutionPolicy Bypass -EncodedCommand '+encoded;
  const launch=`$ErrorActionPreference='Stop'
try {
  $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '${args}'
  [Console]::WriteLine([int]$p.ExitCode)
} catch {
  if($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223){[Console]::WriteLine(27)}else{exit 1}
}`;
  if(launch.length>32000)throw new Error('Список изменений слишком длинный. Выберите меньше пунктов.');
  // Never kill a running install or rollback just because a timer elapsed.
  return new Promise((resolve,reject)=>execute(windowsPowerShellExecutable(),
    [...workerArgs,'-Command',launch],{windowsHide:true,env:windowsPowerShellEnvironment(),maxBuffer:65536},
    (error,stdout)=>{
      const code=String(stdout).trim();
      if(error||!/^\d{1,3}$/.test(code))return reject(new Error('Не удалось выполнить операцию Windows. Проверьте права администратора.'));
      resolve(Number(code));
    }));
}
module.exports.elevatedWorker=elevatedWorker;
