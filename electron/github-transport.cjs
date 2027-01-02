'use strict';
// Node and Chromium can use different company proxies and root stores on Windows.
// Never turn an HTTP response or a signature failure into a second request.
async function githubFetch(url,options){
 const check=url.startsWith('https://api.github.com/');
 const signal=check&&process.versions.electron?
  AbortSignal.any([options.signal,AbortSignal.timeout(8500)].filter(Boolean)):options.signal;
 try{return await globalThis.fetch(url,{...options,signal})}
 catch(error){
  if(!process.versions.electron||options.signal?.aborted)throw error;
  return require('electron').net.fetch(url,{...options,credentials:'omit',bypassCustomProtocolHandlers:true});
 }
}
module.exports={githubFetch};
