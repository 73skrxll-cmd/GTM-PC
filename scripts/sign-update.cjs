'use strict';
// Run only on the publisher machine. Never store the private key in this tree.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const {statement}=require('../electron/portable-update.cjs');
const {version}=require('../package.json');
const [file,key]=process.argv.slice(2);
if(!key||path.basename(file)!=='GTM-PC-'+version+'-x64.exe')throw Error('Expected the current portable release and a private key file');
const hash=crypto.createHash('sha256');
const input=fs.createReadStream(file);
input.on('data',data=>hash.update(data));
input.on('end',()=>{
  const text=statement(version,input.bytesRead,hash.digest('hex'));
  const signature=crypto.sign(null,Buffer.from(text),fs.readFileSync(key));
  const pub=fs.readFileSync(path.join(__dirname,'../electron/update-public.pem.txt'));
  if(!crypto.verify(null,Buffer.from(text),pub,signature))throw Error('Wrong signing key');
  console.log(text+' '+signature.toString('base64'));
});
