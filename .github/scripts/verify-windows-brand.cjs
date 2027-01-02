const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const metadata=require('../../package.json');
const executable=process.argv[2]||path.join('release','win-unpacked',metadata.build.productName+'.exe');
const iconFile=process.argv[3]||'assets/brand.ico',expectedName=process.argv[4]||metadata.build.productName;
const pe=fs.readFileSync(executable),ico=fs.readFileSync(iconFile),header=pe.readUInt32LE(0x3c);
assert.equal(pe.toString('ascii',header,header+4),'PE\0\0','Windows PE signature');
const optional=header+24,sectionTable=optional+pe.readUInt16LE(header+20),directory=optional+(pe.readUInt16LE(optional)===0x20b?112:96);
const sections=Array.from({length:pe.readUInt16LE(header+6)},(_,i)=>{const start=sectionTable+i*40;return {rva:pe.readUInt32LE(start+12),size:Math.max(pe.readUInt32LE(start+8),pe.readUInt32LE(start+16)),file:pe.readUInt32LE(start+20)}});
function offset(rva){const section=sections.find(section=>rva>=section.rva&&rva<section.rva+section.size);assert.ok(section,'Mapped PE resource address');return section.file+rva-section.rva}
const resources=offset(pe.readUInt32LE(directory+16));
const leaves=[];
function walk(relative,ids=[]){const start=resources+relative,count=pe.readUInt16LE(start+12)+pe.readUInt16LE(start+14);for(let i=0;i<count;i++){const entry=start+16+i*8,id=pe.readUInt32LE(entry),target=pe.readUInt32LE(entry+4);if(target&0x80000000)walk(target&0x7fffffff,[...ids,id]);else{const data=resources+target,begin=offset(pe.readUInt32LE(data)),length=pe.readUInt32LE(data+4);leaves.push({ids:[...ids,id],data:pe.subarray(begin,begin+length)})}}}
walk(0);
const images=leaves.filter(leaf=>leaf.ids[0]===3).map(leaf=>leaf.data);
assert.ok(images.length,'Embedded Windows icon resources');
for(let i=0;i<ico.readUInt16LE(4);i++){const entry=6+i*16,size=ico.readUInt32LE(entry+8),begin=ico.readUInt32LE(entry+12),frame=ico.subarray(begin,begin+size);assert.ok(images.some(image=>image.subarray(0,frame.length).equals(frame)),'Embedded app icon matches provided ICO frame '+i)}
const align=value=>(value+3)&~3,values={};
function versionBlock(buffer,start=0,limit=buffer.length){if(start+6>limit)return;const length=buffer.readUInt16LE(start);if(!length||start+length>limit)return;const end=start+length,valueLength=buffer.readUInt16LE(start+2),type=buffer.readUInt16LE(start+4);let cursor=start+6;while(cursor+1<end&&buffer.readUInt16LE(cursor)!==0)cursor+=2;const key=buffer.toString('utf16le',start+6,cursor);cursor=align(cursor+2);const bytes=type===1?valueLength*2:valueLength;if(type===1&&bytes)values[key]=buffer.toString('utf16le',cursor,cursor+bytes).replace(/\0+$/,'');cursor=align(cursor+bytes);while(cursor+6<=end){const childLength=buffer.readUInt16LE(cursor);if(!childLength)break;versionBlock(buffer,cursor,end);cursor=align(cursor+childLength)}}
for(const leaf of leaves.filter(leaf=>leaf.ids[0]===16))versionBlock(leaf.data);
assert.equal(values.ProductName,expectedName,'Product name embedded in the executable');
if(!process.argv[2]){const reader=path.join(path.dirname(executable),'resources','app.asar.unpacked','electron','security.ps1');assert.ok(fs.readFileSync(reader).equals(fs.readFileSync('electron/security.ps1')),'Production security reader is shipped outside ASAR for Windows PowerShell');}
console.log('Verified Windows product name and all app-icon resolutions:',expectedName);

if(!process.argv[2]){
 const crypto=require('node:crypto'),resources=path.join(path.dirname(executable),'resources');
 const spec=require('../../shared/presentmon.json');
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(resources,'presentmon','PresentMon.exe'))).digest('hex'),spec.sha256,'Official pinned PresentMon is included');
 for(const worker of ['first-run.ps1','diagnostics.ps1','displays.cs','telemetry.ps1','adapter-telemetry.cs','fps-worker.ps1','fps-native.cs','nvidia-native.cs','driver-updates.ps1','optimizer.ps1','registry-specs.json'])assert.ok(fs.readFileSync(path.join(resources,'app.asar.unpacked','electron',worker)).equals(fs.readFileSync(path.join('electron',worker))),worker+' is shipped outside ASAR');
 assert.ok(fs.readFileSync(path.join(resources,'presentmon','LICENSE.txt'),'utf8').includes('Permission is hereby granted'),'PresentMon MIT license included');
 console.log('Verified packaged PresentMon SHA-256, MIT license and Windows workers');
}

if(!process.argv[2]){
 const resources=path.join(path.dirname(executable),'resources');
 const components={...require('../../shared/cpu-monitor.json'),'PawnIO_setup.exe':require('../../shared/pawn-setup.json').sha256};
 for(const [name,sha] of Object.entries(components)){
   const bytes=fs.readFileSync(path.join(resources,'cpu-monitor',name));
   assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),sha,name);
 }
 for(const name of ['SOURCES','LICENSE','THIRD-PARTY-NOTICES','HIDSHARP','DOTNET'])assert.ok(fs.statSync(path.join(resources,'cpu-monitor',name+'.txt')).size>100);
 const asar=require('@electron/asar'),archive=path.join(resources,'app.asar');
 assert.ok(!fs.existsSync(path.join(resources,'blocking')),'Retired network tools must not ship');
 const names=asar.listPackage(archive).map(file=>file.replaceAll('\\','/'));
 assert.ok(!names.some(file=>/\/(?:blocking[.\/-]|aircraft\.png$)/i.test(file)),'No retired code or artwork inside ASAR');
 for(const name of ['brand.png','brand.ico','flight-g.svg']){
   const file='assets/'+name;
   assert.ok(fs.readFileSync(file).equals(asar.extractFile(archive,file)),file+' matches the master');
 }
 assert.ok(!names.some(file=>/\/(?:jet|gtm)(?:-[^/]+)?\.png$/i.test(file)), 'Retired 3D images are excluded');
 assert.ok(!names.some(file=>/^\/(?:dist\/)?assets\/(?:apps\/)?(?:vscode|wind)[.-]/i.test(file)),'Retired catalog and sound assets are excluded');
 for(const file of ['electron/cpu-reader.ps1','electron/cpu-monitor.cjs','electron/portable-update.cjs','electron/update-public.pem.txt','electron/replace-portable.ps1','electron/system-history.cjs','electron/inventory.ps1','electron/hardware-state.cjs','electron/first-run.cjs','shared/applications.json','electron/app-installer.cjs','electron/optimizer-progress.cjs','electron/optimizer-ipc.cjs','electron/diagnostics.cjs','electron/game-power.cjs','electron/fps-benchmark.cjs','shared/benchmark.mjs','electron/game-tools.cjs','electron/nvidia-profile.cjs','shared/power-plans.json','electron/preload.cjs']){
   assert.ok(fs.readFileSync(file).equals(asar.extractFile(archive,path.normalize(file))),file+' matches the tested catalog');
 }
 for(const sound of ['startup','tap','confirm','notification','error','selection','mismatch']){
   const files=names.filter(name=>name.startsWith('/dist/assets/'+sound+'-')&&name.endsWith('.wav'));
   assert.equal(files.length,1,'Expected one packaged '+sound+' cue');
   // ASAR splits nested directory names on the host's path separator.
   const entry=path.normalize(files[0].slice(1));
   assert.ok(fs.readFileSync('src/sounds/'+sound+'.wav').equals(asar.extractFile(archive,entry)),sound+' matches its WAV source');
 }
 console.log('Verified GTM marks, all seven local sounds and absence of retired components');
}
