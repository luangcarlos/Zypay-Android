import {verifyRelease} from './payments/release.js';

const root=self.registration.scope;
const prefix='zypay-static:'+root+':';
const build=new URL(self.location.href).searchParams.get('build');
const version=prefix+build;
const manifest='p2p/release.json';

const mime={php:'text/html',html:'text/html',js:'application/javascript',mjs:'application/javascript',
  json:'application/json',webmanifest:'application/manifest+json',png:'image/png'};
async function download(path) {
  const r=await fetch(new URL(path,root),{cache:'no-store',credentials:'omit',redirect:'error'});
  if (r.status!==200) throw Error('Recurso indisponível.');
  return r.arrayBuffer();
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
  if (await verifyRelease(await load(manifest),load)!==build) throw Error('Versão divergente.');
  return assets;
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  if (!/^[a-f0-9]{64}$/.test(build)) throw Error('Versão inválida.');
  // Cada alternativa tem que validar a distribuição inteira, inclusive o manifesto.
  const assets=await verified(true).catch(()=>verified(false));
  const cache=await caches.open(version);
  await Promise.all([...assets].map(([url,response])=>cache.put(url,response)));
})()));

self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for (const name of await caches.keys())
    if (name.startsWith(prefix) && name!==version) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
  const {request}=event;
  if (request.method!=='GET' || !request.url.startsWith(root)) return;
  const url=new URL(request.url);
  if (request.mode==='navigate') url.search='';
  const path=url.href.slice(root.length) || 'index.php';
  if (path!==manifest && path!=='index.php' && path!=='fraudes.html' &&
      !/^(?:[\w-]+\/)*[\w.-]+\.(?:m?js|webmanifest|png)$/.test(path)) return;
  // Nunca misturar um módulo de outra edição com a aplicação em execução.
  event.respondWith(caches.match(root+path,{cacheName:version}).then(async cached=>{
    if (cached) return cached;
    const files=await verified(true).catch(()=>verified(false));
    const restored=files.get(root+path);
    if (!restored) return new Response('',{status:404});
    await (await caches.open(version)).put(root+path,restored.clone());
    return restored;
  }));
});
