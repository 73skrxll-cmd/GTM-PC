'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {apps}=require('./policy.cjs');

const maxSize=1024*1024*1024;
const cdns={
  steam:['cdn.akamai.steamstatic.com','cdn.cloudflare.steamstatic.com','cdn.fastly.steamstatic.com'],
  discord:['discord.com','discordapp.net','discordapp.com','discordcdn.com'],
  firefox:['mozilla.org','mozilla.net','mozilla.com'],
  nanazip:['github.com','release-assets.githubusercontent.com'],
  memreduct:['github.com','release-assets.githubusercontent.com'],
  qbittorrent:['github.com','release-assets.githubusercontent.com']
};

function checkAddress(id,url){
  if(!Object.hasOwn(apps,id))throw Error('Неизвестный установщик.');
  const target=new URL(url);
  if(target.protocol!=='https:'||target.username||target.password||target.port)
    throw Error('Недопустимый адрес загрузки.');
  if(target.href===apps[id].url)return;
  // Do not silently substitute the legacy Epic installer after a redirect.
  if(id==='epic'){
    if(target.origin==='https://content-download-egs.distro.on.epicgames.com'
      && /^\/Builds\/EGLv2\/[^/]+\/Windows\/EpicGamesLauncherSetup\.exe$/i.test(target.pathname))return;
    throw Error('Проверьте версию Preview на официальном сайте Epic Games.');
  }
  // VideoLAN selects a regional mirror. The exact file is pinned by SHA-256.
  if(id==='vlc'&&apps.vlc.sha256&&target.pathname.endsWith('/'+apps.vlc.file))return;
  if(!cdns[id]?.some(host=>target.hostname===host||target.hostname.endsWith('.'+host)))
    throw Error('Сайт перенаправил загрузку на неизвестный сервер.');
}

function checkInstallerResponse(id,response){
  if(response.status!==200||!response.body)
    throw Error('Сервер не вернул полный установщик.');
  checkAddress(id,response.url);
  const type=response.headers?.get('content-type')||'';
  if(/^(text\/|application\/(?:json|xml))/i.test(type))
    throw Error('Вместо установщика получен другой тип файла.');
}

// Node fetch exposes both the redirect location and the final address in the
// Electron main process. Do not send cookies, credentials or renderer URLs.
async function requestInstaller(id,signal,request=globalThis.fetch){
  if(!Object.hasOwn(apps,id))throw Error('Неизвестный установщик.');
  let url=apps[id].url;
  for(let hop=0;hop<=8;hop++){
    signal.throwIfAborted();
    checkAddress(id,url);
    const response=await request(url,{signal,redirect:'manual',credentials:'omit'});
    if(![301,302,303,307,308].includes(response.status))return response;
    const location=response.headers.get('location');
    await response.body?.cancel().catch(()=>{});
    if(!location)throw Error('Не удалось получить ссылку на установщик.');
    url=new URL(location,url).href;
  }
  throw Error('Слишком много перенаправлений при загрузке.');
}

// Keep a previous file intact on cancellation, HTML responses or hash failure.
// The new file is made visible at the chosen path only after validation.
async function saveInstaller({id,response,destination,signal,progress}){
  const partial=destination+'.'+randomUUID()+'.part';
  let owned=false;
  try{
    checkInstallerResponse(id,response);
    const item=apps[id];
    const ext=path.extname(item.file);
    if(path.extname(destination).toLowerCase()!==ext)
      throw Error('Сохраните файл с расширением '+ext+'.');
    const magic=ext==='.msixbundle'?Buffer.from([80,75,3,4]):Buffer.from('MZ');
    const hash=item.sha256?createHash('sha256'):null;
    const length=response.headers.get('content-length');
    const total=response.headers.get('content-encoding')||length===null?0:Number(length);
    if(!Number.isSafeInteger(total)||total<0||total>maxSize)
      throw Error('Недопустимый размер файла.');
    signal.throwIfAborted();
    const file=await fs.open(partial,'wx');
    owned=true;
    let bytes=0,lastUpdate=0;
    try{
      for await(const chunk of response.body){
        signal.throwIfAborted();
        if(bytes+chunk.length>maxSize||(total&&bytes+chunk.length>total))
          throw Error('Размер файла отличается от ожидаемого.');
        for(let i=0;i<chunk.length&&bytes+i<magic.length;i++){
          if(chunk[i]!==magic[bytes+i])throw Error('Вместо установщика получен другой тип файла.');
        }
        hash?.update(chunk);
        for(let offset=0;offset<chunk.length;){
          const {bytesWritten}=await file.write(chunk,offset,chunk.length-offset);
          if(!bytesWritten)throw Error('Не удалось записать файл.');
          bytes+=bytesWritten;
          offset+=bytesWritten;
        }
        const now=Date.now();
        if(now-lastUpdate>100){
          progress({id,bytes,percent:total?Math.min(99,Math.floor(bytes/total*100)):null});
          lastUpdate=now;
        }
      }
      if(bytes<64||total&&total!==bytes)throw Error('Загрузка прервалась. Попробуйте ещё раз.');
      if(hash&&hash.digest('hex')!==item.sha256)
        throw Error('Контрольная сумма SHA-256 не совпала. Файл отклонён.');
    }finally{await file.close()}
    // Preserve the usual Windows security checks for files from the internet.
    // Drives such as FAT32 cannot store the Zone.Identifier stream.
    if(process.platform==='win32'){
      try{await fs.writeFile(partial+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n')}
      catch(e){if(!['EINVAL','ENOTSUP','ENOENT','UNKNOWN'].includes(e.code))throw e}
    }
    signal.throwIfAborted();
    await fs.rename(partial,destination);
    owned=false;
    progress({id,bytes,percent:100});
  }finally{
    if(owned)await fs.unlink(partial).catch(()=>{});
    if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{});
  }
}
module.exports={requestInstaller,saveInstaller,checkInstallerResponse};
