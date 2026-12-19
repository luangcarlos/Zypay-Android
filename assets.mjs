import {build} from 'esbuild';
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyRelease,assetList} from './web/payments/release.js';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const parent=path=>read('web/'+path);
const manifest=parent('p2p/release.json');
const id=await verifyRelease(manifest,parent);
const output=resolve('build/generated/zyAssets');
const index={};
const put=(name,bytes)=>{
  const target=resolve(output,name);
  mkdirSync(dirname(target),{recursive:true});
  write(target,bytes);
  index[name]=createHash('sha256').update(bytes).digest('hex');
};
const {files}=JSON.parse(manifest);
for (const [path,digest] of Object.entries(files)) {
  if (path.endsWith('.php') && path!=='index.php') continue;
  if (path==='fraudes.html') continue;
  put(path,parent(path));
  if (index[path]!==digest) throw Error(path);
}
// A página pública é verificada como dado, sem rota navegável no aplicativo.
put('fraudes.html',parent('fraudes.html'));
if (files['fraudes.php']) put('fraudes.php',parent('fraudes.php'));
// Estilos e imagens (assets/), com os hashes assinados em pwa/assets.js.
if (files['pwa/assets.js']) for (const [path,digest] of Object.entries(assetList(parent('pwa/assets.js')))) {
  put(path,parent(path));
  if (index[path]!==digest) throw Error(path);
}
put('p2p/release.json',manifest);
const html=parent('index.php').toString();
const logos=[...html.matchAll(/<img class="logo \w+" src="([^"]+)"/g)].map(r=>r[1]);
if (logos.length!==2 || !html.includes('</head><body>')) throw Error('Estrutura da interface divergente');
// Mesmo cabeçalho do index.php (CSP, folha de estilo com SRI e o filtro de dados pwa/filter.js).
const shell=html.slice(0,html.indexOf('</head>')).replace('http://localhost:* http://127.0.0.1:* http://[::1]:*','')+
  '<style>#android-root{display:contents}</style></head><body><div id="android-root"></div><script type="module" src="./android.js"></script></body></html>';
put('mobile.html',shell);
const result=await build({absWorkingDir:process.cwd(),entryPoints:['./mobile.jsx'],bundle:true,platform:'browser',format:'esm',
  external:['./main.js'],target:'chrome100',define:{LOGOS:JSON.stringify(logos),'process.env.NODE_ENV':'"production"'},
  minify:true,write:false,legalComments:'inline'});
put('android.js',result.outputFiles[0].contents);
const require=createRequire(import.meta.url);
for(const name of ['react','react-dom','scheduler']){
  const resolver=name==='scheduler'?createRequire(require.resolve('react-dom')):require;
  put('licenses/'+name+'.txt',read(resolve(dirname(resolver.resolve(name)),'LICENSE')));
}
for (const item of ['auth/vendor/hash-wasm.LICENSE','auth/vendor/hashes/LICENSE','auth/vendor/secp256k1/LICENSE',
  'payments/vendor/jsqr/LICENSE','payments/vendor/qrcode-generator/LICENSE']) put('licenses/'+item.replaceAll('/','-')+'.txt',parent(item));
put('zy-version.json',JSON.stringify({release:id,assets:index}));
console.log('Android •',id);
