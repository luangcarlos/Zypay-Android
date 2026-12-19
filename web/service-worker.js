import {verifyRelease,checkUpgrade} from './payments/release.js';
import {readBytes} from './payments/response.js';

const root=self.registration.scope;
const prefix='zypay-static:'+root+':';
const build=new URL(self.location.href).searchParams.get('build');
const version=prefix+build;
const manifest='p2p/release.json';

const mime={php:'text/html',html:'text/html',js:'application/javascript',mjs:'application/javascript',
  json:'application/json',webmanifest:'application/manifest+json',png:'image/png',css:'text/css'};
async function download(path) {
  const r=await fetch(new URL(path,root),{cache:'no-store',credentials:'omit',redirect:'error'});
  if (r.status!==200) throw Error('Recurso indisponível.');
  return readBytes(r,path.startsWith('pwa/client.bin?')?12582912:path.startsWith(manifest+'?')?65536:4194304);
}
async function verified(packed) {
  const assets=new Map();
  let data;
  if (packed) {
    const raw=await download('pwa/client.bin?build='+build);
    if (raw.byteLength>12582912) throw Error('Pacote muito grande.');
    data=JSON.parse(new TextDecoder().decode(raw));
  }
  async function load(path) {
    if (packed && (typeof data[path]!=='string' || data[path].length>5592408)) throw Error('Recurso indisponível.');
    const bytes=packed?Uint8Array.from(atob(data[path]),c=>c.charCodeAt(0)):await download(path+'?build='+build);
    const file=path.replace(/\.png\.bin$/,'.png');
    const type=mime[file.split('.').pop()];
    const headers={'Content-Type':type,'Cache-Control':'no-store, no-transform','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer'};
    if (type==='text/html') Object.assign(headers,{'Content-Security-Policy':"frame-ancestors 'none'",
      'X-Frame-Options':'DENY','Cross-Origin-Opener-Policy':'same-origin',
      'Permissions-Policy':'geolocation=(), microphone=(), camera=(self)'});
    assets.set(root+file,new Response(bytes,{headers}));
    return bytes;
  }
  const raw=await load(manifest);
  if (await verifyRelease(raw,load)!==build) throw Error('Versão divergente.');
  const active=self.registration.active?.scriptURL;
  const prior=active && new URL(active).searchParams.get('build');
  await checkUpgrade(raw,build,/^[a-f0-9]{64}$/.test(prior)?prior:null);
  return assets;
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  if (!/^[a-f0-9]{64}$/.test(build)) throw Error('Versão inválida.');
  // Cada alternativa tem que validar a distribuição inteira, inclusive o manifesto.
  const assets=await verified(true).catch(()=>verified(false));
  const cache=await caches.open(version);
  await Promise.all([...assets].map(([url,response])=>cache.put(url,response)));
})()));

// A aba pede a troca pelo botão Atualizar. As abas recarregam ao receber o controle.
let requested=false;
self.addEventListener('message',event=>{
  if (event.data!=='zypay-activate') return;
  requested=true;
  self.skipWaiting();
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for (const name of await caches.keys())
    if (name.startsWith(prefix) && name!==version) await caches.delete(name);
  await self.clients.claim();
  // Troca pedida com abas abertas: recarregar todas, inclusive as de versões
  // anteriores, para nenhuma continuar com módulos de outra edição.
  if (requested) for (const client of await self.clients.matchAll({type:'window'}))
    client.navigate(client.url).catch(()=>{});
})()));

let restoring;
function repair() {
  if (!restoring) restoring=verified(true).catch(()=>verified(false)).then(async files=>{
    const cache=await caches.open(version);
    await Promise.all([...files].map(([path,response])=>cache.put(path,response)));
    return cache;
  }).finally(()=>{restoring=null;});
  return restoring;
}
self.addEventListener('fetch',event=>{
  const {request}=event;
  if (request.method!=='GET' || !request.url.startsWith(root)) return;
  const url=new URL(request.url);
  if (request.mode==='navigate') url.search='';
  const path=url.href.slice(root.length) || 'index.php';
  const asset=/^assets\/(?:[\w-]+\/)*[\w.-]+\.(?:css|png)$/.test(path);
  if (path!==manifest && path!=='index.php' && path!=='fraudes.html' && path!=='fraudes.php' && !asset &&
      !/^(?:[\w-]+\/)*[\w.-]+\.(?:m?js|webmanifest|png)$/.test(path)) return;
  // Nunca misturar um módulo de outra edição com a aplicação em execução.
  event.respondWith(caches.match(root+path,{cacheName:version}).then(async cached=>{
    if (cached) return cached;
    const index=await caches.match(root+manifest,{cacheName:version});
    if (index && path!==manifest && !asset && !Object.hasOwn((await index.json()).files,path))
      return new Response('',{status:404});
    return await (await repair()).match(root+path) || new Response('',{status:404});
  }));
});
