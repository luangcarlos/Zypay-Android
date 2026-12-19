import {fileURLToPath} from 'node:url';
import {resolve,dirname} from 'node:path';
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {verifyRelease,assetList} from '../app/payments/release.js';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const load=path=>read(resolve('../app',path));
const raw=load('p2p/release.json');
const version=await verifyRelease(raw,load);
const {files}=JSON.parse(raw);
const copy=(path,data)=>{
  const dest=resolve('web',path);
  mkdirSync(dirname(dest),{recursive:true});
  write(dest,data);
};
for(const [path,hash] of Object.entries(files)) {
  if (path.endsWith('.php') && path!=='index.php') continue;
  const bytes=load(path);
  if (createHash('sha256').update(bytes).digest('hex')!==hash) throw Error(path);
  copy(path,bytes);
}
// Estilos e imagens (assets/) conferidos por verifyRelease via pwa/assets.js.
if (files['pwa/assets.js']) for (const path of Object.keys(assetList(load('pwa/assets.js')))) copy(path,load(path));
if (files['fraudes.php']) copy('fraudes.php',load('fraudes.php'));
for(const name of ['auth/vendor/hash-wasm.LICENSE','auth/vendor/hashes/LICENSE','auth/vendor/secp256k1/LICENSE',
  'payments/vendor/jsqr/LICENSE','payments/vendor/qrcode-generator/LICENSE']) copy(name,load(name));
write('src/main/res/drawable/icon.png',load('pwa/icon-192.png'));
copy('p2p/release.json',raw);
write('version.txt',String(JSON.parse(raw).history.length+1)+'\n');
console.log('Sincronizado',version);
