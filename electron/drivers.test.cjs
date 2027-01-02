const {test}=require('node:test');
const assert=require('node:assert/strict');
const system={cpu:'AMD Ryzen 5 5600X',gpu:['NVIDIA RTX 3060'],board:'B550 AORUS ELITE V2',vendor:'Gigabyte Technology',network:[{name:'Realtek PCIe GbE'}],disks:[{name:'Samsung SSD 970 EVO'}]};
test('driver catalog has separate categories and the chipset link matches the board instead of the GPU',async()=>{
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 const data=buildDriverCatalog(system,'11');
 assert.equal(data.length,7);
 const chip=data.find(c=>c.id==='chipset');assert.ok(chip.links.some(l=>l.url.includes('/am4/b550.html')));
 assert.ok(chip.links.some(l=>l.kind==='model'&&l.url.includes(encodeURIComponent(system.board))));
 assert.equal(data.find(c=>c.id==='network').links.some(l=>l.id.includes('intel-wifi')),false);
 assert.equal(data.find(c=>c.id==='bluetooth').links.some(l=>l.id.includes('intel-bluetooth')),false);
});
test('Intel network and Bluetooth links require actual matching adapters',async()=>{
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 const unknown=buildDriverCatalog({...system,cpu:'Intel i7'},'10');
 assert.equal(unknown.find(c=>c.id==='network').links.some(l=>l.id.includes('intel')),false);
 const known=buildDriverCatalog({...system,network:[{name:'Intel Wi-Fi',hardwareId:'PCI\\VEN_8086'}],bluetooth:[{name:'Intel Bluetooth',hardwareId:'USB\\VID_8087'}]},'10');
 assert.ok(known.find(c=>c.id==='network').links.some(l=>l.id.includes('intel-wifi')));
 assert.ok(known.find(c=>c.id==='bluetooth').links.some(l=>l.id.includes('intel-bluetooth')));
});
test('unknown board does not fabricate a chipset or revision; links remain HTTPS on official hosts',async()=>{
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 const data=buildDriverCatalog({cpu:'AMD Ryzen',board:'Unknown'},'11');
 assert.equal(data.find(c=>c.id==='chipset').links.some(l=>l.url.includes('/am4/')),false);
 assert.equal(data[0].boardRevision,null);
 for(const c of [...data,...buildDriverCatalog(system,'11')])for(const l of c.links){
  const u=new URL(l.url);assert.equal(u.protocol,'https:');assert.ok(/(nvidia\.com|amd\.com|intel\.com|gigabyte\.com|samsung\.com|aka\.ms|microsoft\.com)$/.test(u.hostname));
 }
 assert.throws(()=>buildDriverCatalog(system,'12'));
});
test('recommendations merge repeated board pages, use one GPU source and preserve distinct runtimes',async()=>{
 const {buildDriverCatalog,buildDriverRecommendations}=await import('../shared/drivers.mjs');
 const catalog=buildDriverCatalog({...system,audio:[{name:'Realtek Audio'}]},'10');
 const list=buildDriverRecommendations(catalog);
 assert.equal(new Set(list.map(r=>r.link.url)).size,list.length);
 assert.ok(list[0].link.url.includes('/am4/b550.html'),'Chipset comes first');
 const board=list.filter(r=>r.link.url.includes('gigabyte.com'));
 assert.equal(board.length,1);assert.deepEqual(board[0].categories,['LAN и Wi-Fi','Звук']);
 assert.equal(list.filter(r=>r.categories.includes('Видеокарта')).length,1);
 assert.ok(list.some(r=>r.link.id.endsWith(':vcredist-x64')));
 assert.ok(!list.some(r=>r.link.id.endsWith(':vcredist-x86')));
 assert.equal(list.find(r=>r.link.id.endsWith(':directx-runtime')).optional,true);
 assert.equal(list.some(r=>r.categories.includes('Bluetooth')),false,'No Bluetooth download without an adapter');
 assert.equal(list.filter(r=>r.categories.includes('Накопители / NVMe / RAID')).length,1,'Only detected Samsung utility, not a generic RAID driver');
 for(const r of list)assert.ok(catalog.some(c=>c.links.some(l=>l.id===r.link.id&&l.url===r.link.url)),'Every recommendation retains an allowed native catalog ID');
});
test('one Intel DSA download covers both GPU and network; absent SSD does not suggest storage packages',async()=>{
 const {buildDriverCatalog,buildDriverRecommendations}=await import('../shared/drivers.mjs');
 const list=buildDriverRecommendations(buildDriverCatalog({cpu:'Intel i7',gpu:['Intel UHD'],network:[{name:'Intel Wi-Fi'}]},'11'));
 const dsa=list.filter(r=>r.link.url.includes('dsadata.intel.com'));
 assert.equal(dsa.length,1);assert.deepEqual(dsa[0].categories,['LAN и Wi-Fi','Видеокарта']);
 assert.equal(list.some(r=>r.categories.includes('Накопители / NVMe / RAID')),false);
 assert.deepEqual(buildDriverRecommendations([]),[]);
});
test('hybrid graphics retain both vendors without suggesting NVIDIA App as a second driver',async()=>{
 const {buildDriverCatalog,buildDriverRecommendations}=await import('../shared/drivers.mjs');
 const list=buildDriverRecommendations(buildDriverCatalog({gpu:['NVIDIA RTX 4060','Intel UHD'],network:[{name:'Intel Wi-Fi'}]},'11'));
 const graphics=list.filter(r=>r.categories.includes('Видеокарта'));
 assert.equal(graphics.length,2);
 assert.ok(graphics.some(r=>r.link.id.endsWith(':nvidia-driver')));
 assert.ok(graphics.some(r=>r.link.url.includes('dsadata.intel.com')));
 assert.equal(list.some(r=>r.link.id.endsWith(':nvidia-app')),false);
});
test('the installed Windows edition and architecture determine each runtime, including native ARM64',async()=>{
 const {buildDriverCatalog,buildDriverRecommendations}=await import('../shared/drivers.mjs');
 for(const arch of ['x64','x86','arm64','unknown']){
  const data=buildDriverCatalog({...system,architecture:arch,version:'10'},'11');
  assert.ok(data.every(cat=>cat.windows==='10'));
  const all=buildDriverRecommendations(data).filter(r=>r.link.id.includes('vcredist'));
  assert.equal(all.length,arch==='unknown'?0:1);
  if(all.length){
   assert.equal(all[0].link.url,'https://aka.ms/vc14/vc_redist.'+arch+'.exe');
   assert.equal(all[0].optional,true);
  }
  if(arch!=='x86')assert.doesNotMatch(JSON.stringify(data),/x86/);
 }
});
test('compact AMD boards use an exact chipset and the board page is revision specific',async()=>{
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 const board=(name,cpu='AMD Ryzen')=>buildDriverCatalog({cpu,board:name,vendor:'ASRock'},'10').find(c=>c.id==='chipset');
 const exact=board('B450M-HDV R4.0');
 assert.equal(exact.device,'B450');
 assert.equal(exact.links[0].url,'https://www.amd.com/en/support/downloads/drivers.html/chipsets/am4/b450.html');
 assert.ok(exact.links[1].url.endsWith('B450M-HDV%20R4.0/index.asp#Download'));
 assert.ok(!board('B450M-HDV R3.0').links[1].url.includes('R4.0'));
 assert.equal(board('X570I PRO').device,'X570');
 assert.equal(board('B650M DS3H').device,'B650');
 for(const name of ['B4500','XB450','B450MARK','B450MX'])assert.ok(!board(name).links[0].url.includes('am4/'));
 assert.ok(!board('B450','Intel Core').links[0].url.includes('am4/'));
});
test('fallback PCI vendor IDs find basic display adapters and ignore VPN and virtual audio endpoints',async()=>{
 const {buildDriverCatalog}=await import('../shared/drivers.mjs');
 const data=buildDriverCatalog({gpu:['Microsoft Basic Display Adapter'],gpuVendors:['VEN_10DE','VEN_1002'],
  network:[{name:'ZeroTier Virtual Port'},{name:'sing-tun'},{name:'Realtek PCIe GbE'}],
  audio:[{name:'VB-Audio Voicemeeter'},{name:'USB Headset'}]},'11');
 assert.ok(data[0].links.some(l=>l.id==='gpu:nvidia-driver'));
 assert.ok(data[0].links.some(l=>l.id==='gpu:amd-gpu'));
 assert.equal(data.find(c=>c.id==='network').device,'Realtek PCIe GbE');
 assert.equal(data.find(c=>c.id==='audio').device,'USB Headset');
});
