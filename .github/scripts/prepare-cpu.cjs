'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const unzip=require('unzipper');
const spec=require('../../shared/cpu-monitor.json');
const folder=path.join(__dirname,'../../assets/cpu-monitor');
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const read=name=>fs.readFile(path.join(folder,name)).catch(()=>Buffer.alloc(0));
async function get(url,expected){
 const response=await fetch(url,{signal:AbortSignal.timeout(60000)});
 if(!response.ok)throw Error('CPU dependency unavailable '+response.status);
 const bytes=Buffer.from(await response.arrayBuffer());
 if(hash(bytes)!==expected)throw Error('CPU dependency hash mismatch');
 return bytes;
}
async function prepare(){
 await fs.mkdir(folder,{recursive:true});
 const setup=require('../../shared/pawn-setup.json');
 if(hash(await read('PawnIO_setup.exe'))!==setup.sha256){
  await fs.writeFile(path.join(folder,'PawnIO_setup.exe'),await get(setup.url,setup.sha256));
 }
 const upstream='https://github.com/LibreHardwareMonitor/LibreHardwareMonitor';
 const raw='https://raw.githubusercontent.com/LibreHardwareMonitor/LibreHardwareMonitor/v0.9.6/';
 const files=Object.entries(spec);
 if(!(await Promise.all(files.map(async([n,sha])=>hash(await read(n))===sha))).every(Boolean)){
  const archive=await unzip.Open.buffer(await get(upstream+'/releases/download/v0.9.6/LibreHardwareMonitor.zip','086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001'));
  for(const [name,sha] of files){
   const b=await archive.files.find(e=>e.path===name).buffer();
   if(hash(b)!==sha)throw Error('Invalid '+name);
   await fs.writeFile(path.join(folder,name),b);
  }
 }
 for(const [file,url,expected] of [
  ['LICENSE.txt',raw+'LICENSE','1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5'],
  ['THIRD-PARTY-NOTICES.txt',raw+'THIRD-PARTY-NOTICES.txt','a60d5ee62f4d700caff38566f42874d554b8b530437c72804fb28b958cfbda9b'],
  ['DOTNET.txt','https://raw.githubusercontent.com/dotnet/runtime/v10.0.3/LICENSE.TXT','cfc21f5e8bd655ae997eec916138b707b1d290b83272c02a95c9f821b8c87310']
 ]){
  if(hash(await read(file))!==expected)await fs.writeFile(path.join(folder,file),await get(url,expected));
 }
 if(hash(await read('HIDSHARP.txt'))!=='b065e07179f06490c96bf946e73f821086b2f29efde395f092aea69a907eae16'){
  const archive=await unzip.Open.buffer(await get('https://api.nuget.org/v3-flatcontainer/hidsharp/2.6.4/hidsharp.2.6.4.nupkg','cf55d4b4d7b42dc1d8496b7b592ba00d1ecd48a70bc07bd8dabd3e9976d108e7'));
  const license=await archive.files.find(e=>e.path==='LICENSE.txt').buffer();
  if(hash(license)!=='b065e07179f06490c96bf946e73f821086b2f29efde395f092aea69a907eae16')throw Error('HIDSharp license mismatch');
  await fs.writeFile(path.join(folder,'HIDSHARP.txt'),license);
 }
 await fs.copyFile(path.join(__dirname,'../../shared/cpu-sources.txt'),path.join(folder,'SOURCES.txt'));
 console.log('Verified LibreHardwareMonitorLib 0.9.6 and CPU dependencies');
}
prepare().catch(e=>{console.error(e.message);process.exitCode=1});
