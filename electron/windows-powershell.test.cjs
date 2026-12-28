const {test}=require('node:test');
const assert=require('node:assert/strict');
const {windowsPowerShellEnvironment,windowsPowerShellExecutable}=require('./windows-powershell.cjs');

test('isolates Windows PowerShell from an inherited PowerShell 7 module path and cache',()=>{
 const inherited={SystemRoot:'D:\\Windows',ProgramFiles:'D:\\Program Files',PSModulePath:'D:\\Program Files\\PowerShell\\7\\Modules',PSModuleAnalysisCachePath:'D:\\pwsh7-cache',HTTPS_PROXY:'proxy-fixture',GH_TOKEN:'fixture-only'};
 const original={...inherited};
 const result=windowsPowerShellEnvironment(inherited);
 assert.equal(result.PSModulePath,'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules;D:\\Program Files\\WindowsPowerShell\\Modules');
 assert.equal(result.PSModuleAnalysisCachePath,undefined);
 assert.equal(result.HTTPS_PROXY,inherited.HTTPS_PROXY);
 assert.equal(result.GH_TOKEN,inherited.GH_TOKEN);
 assert.deepEqual(inherited,original,'Do not change the parent process environment');
});
test('handles Windows environment variable casing without retaining duplicate module paths',()=>{
 const result=windowsPowerShellEnvironment({SYSTEMROOT:'E:\\Windows',PROGRAMFILES:'E:\\Programs',psmodulepath:'bad',PsModulePath:'also-bad',psmoduleanalysiscachepath:'bad-cache',PATH:'unchanged'});
 assert.deepEqual(Object.keys(result).filter(k=>k.toLowerCase()==='psmodulepath'),['PSModulePath']);
 assert.equal(result.PSModulePath,'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules;E:\\Programs\\WindowsPowerShell\\Modules');
 assert.equal(result.PATH,'unchanged');
 assert.equal(Object.keys(result).some(k=>k.toLowerCase()==='psmoduleanalysiscachepath'),false);
});
test('uses the explicit system Windows PowerShell executable instead of PATH',()=>{
 assert.equal(windowsPowerShellExecutable({SystemRoot:'D:\\Windows',PATH:'malicious-fixture'}),'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 assert.equal(windowsPowerShellExecutable({systemroot:'E:\\Windows'}),'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 assert.equal(windowsPowerShellExecutable({}),'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});
test('worker windows stay hidden, elevation still uses Windows UAC and preserves cancellation',async()=>{
 const {workerArgs,elevatedWorker}=require('./windows-powershell.cjs');
 assert.ok(Object.isFrozen(workerArgs));
 assert.deepEqual(workerArgs.slice(-2),['-WindowStyle','Hidden']);
 const body="& 'C:\\Игры\\GTM PC\\действие.ps1' -Mode 'restore'";
 const run=(file,args,options,callback)=>{
  assert.equal(file,windowsPowerShellExecutable());
  assert.equal(options.windowsHide,true);
  assert.deepEqual(args.slice(0,workerArgs.length),workerArgs);
  const command=args.at(-1);
  assert.match(command,/-Verb RunAs -WindowStyle Hidden -Wait/);
  assert.match(command,/-WindowStyle Hidden -ExecutionPolicy/);
  assert.equal(Buffer.from(command.match(/-EncodedCommand ([\w+/=]+)/)[1],'base64').toString('utf16le'),body);
  assert.equal(command.includes(body),false);
  callback(null,'27\r\n');
 };
 assert.equal(await elevatedWorker(body,run),27);
 await assert.rejects(elevatedWorker(body,(_f,_a,_o,done)=>done(null,'')),/Windows/);
});
test('all packaged production PowerShell launchers use the noninteractive hidden options',()=>{
 const fs=require('node:fs'),path=require('node:path');
 for(const name of fs.readdirSync(__dirname).filter(n=>n.endsWith('.cjs')&&!n.endsWith('.test.cjs'))){
  const source=fs.readFileSync(path.join(__dirname,name),'utf8');
  if(!source.includes('windowsPowerShellExecutable('))continue;
  assert.ok(source.includes('...workerArgs'),name);
  assert.match(source,/windowsHide:\s*true/,name);
 }
});
