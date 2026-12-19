import { check,encode,hex,peer } from './rules.js';
import {readBytes} from './response.js';

const base=new URL('../',import.meta.url);
const bytes=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const hash=async data=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',data)));
const invalid='Não foi possível validar os arquivos desta versão. Atualize o aplicativo.';
class Unavailable extends Error {}
async function read(file) {
  try {
    const response=await fetch(new URL(file,base),{credentials:'omit',cache:'no-store',redirect:'error',
      referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)});
    check(response.ok,invalid);
    return await readBytes(response,file==='p2p/release.json'?65536:4194304);
  } catch(err) {
    if (err instanceof TypeError || err.name==='TimeoutError') throw new Unavailable();
    throw err;
  }
}
export async function verifyRelease(raw,load=read) {
  check(raw?.byteLength>0 && raw.byteLength<=65536,invalid);
  const {version,files,key,signature,history}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  check(typeof key==='string' && key.length===124 && typeof signature==='string' && signature.length===88 &&
    files && typeof files==='object' && !Array.isArray(files),invalid);
  const publicKey=await crypto.subtle.importKey('spki',bytes(key),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  check(version===2 && Array.isArray(history) && history.every(peer) && new Set(history).size===history.length &&
    await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,
    bytes(signature),encode([version,files,history])),invalid);
  for (const path of ['index.php','app.js','main.js','fraudes.html','manifest.webmanifest','service-worker.js',
    'pwa/about.js','pwa/install.js','pwa/icon-192.png','pwa/icon-180.png','pwa/icon-512.png','payments/public.js','p2p/page.js','auth/backup.js',
    'auth/sms.js','api/client.js','api/service.js','payments/prices.js','p2p/api.php','api/index.php',
    'auth/accounts.js','auth/wallet.js','auth/hash-worker.js','auth/order-worker.js','integrations/store.js',
    'payments/engine.js','payments/celo.js','payments/vote.js','payments/signer.js','payments/journal.js',
    'payments/rpc.js','payments/pix.js','payments/risk.js','payments/majority.js','p2p/trust.js',
    'payments/response.js','payments/mesh.js','p2p/app.js','p2p/network.js','p2p/rtc.js','p2p/http.php',
    'payments/ui.js','payments/vendor/qrcode-generator/qrcode.js','integrations/providers.js',
    'payments/cases.js','pwa/boot.js',
    'p2p/bootstrap.js','p2p/protocol.js','p2p/messages.js','p2p/store.js','p2p/config.js','p2p/topology.js',
    'payments/rules.js','payments/release.js','p2p/sessions.js','p2p/bootstrap.php','p2p/files.php']) check(peer(files[path]),invalid);
  const paths=Object.keys(files);
  check(paths.length<=128 && paths.every(p=>peer(files[p]) && /^(?:[\w-]+\/)*[\w.-]+\.(?:m?js|php|html|webmanifest|png)$/.test(p)),invalid);
  // index.php e fraudes.php são páginas estáticas: os bytes servidos têm o hash assinado.
  const queue=paths.filter(p=>p==='index.php' || p==='fraudes.php' || !p.endsWith('.php'));
  await Promise.all(Array.from({length:5},async()=>{
    while (queue.length) {
      const p=queue.shift();
      if (await hash(await load(p))===files[p]) continue;
      // Alguns CDNs recodificam PNGs. A cópia precisa ter o mesmo hash assinado.
      check(/^pwa\/icon-(180|192|512)\.png$/.test(p) &&
        await hash(await load(p+'.bin'))===files[p],invalid);
    }
  }));
  // Estilos e imagens (assets/): o hash de cada um está em pwa/assets.js, que é assinado acima.
  // Versões anteriores ignoram esta etapa; distribuições sem pwa/assets.js seguem válidas.
  if (files['pwa/assets.js']) for (const [p,digest] of Object.entries(assetList(await load('pwa/assets.js')))) {
    if (await hash(await load(p))===digest) continue;
    check(p.endsWith('.png') && await hash(await load(p+'.bin'))===digest,invalid);
  }
  return hash(raw);
}
// Lê o mapa de pwa/assets.js (gerado por tools/sign-release.mjs) sem executar o módulo.
export function assetList(bytes) {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const list=JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1));
  const entries=Object.entries(list);
  check(entries.length<=64 && entries.every(([p,d])=>/^assets\/(?:[\w-]+\/)*[\w.-]+\.(?:css|png)$/.test(p) &&
    !p.includes('..') && /^[a-f0-9]{64}$/.test(d)),invalid);
  return list;
}
let verification,started=0,pinned,history,rejected=false,interrupted=false;
// Versões publicadas depois desta aba, assinadas e com esta versão no histórico.
const newer=new Set();
// Uma publicação nova não pode impedir a negociação com quem ainda usa a anterior.
// Aceita a versão desta aba, as 16 últimas do histórico assinado e as sucessoras conferidas.
export function compatible(id) {
  return peer(id) && !!pinned && (id===pinned || !!history?.slice(-16).includes(id) || newer.has(id));
}
// A outra parte já está numa versão publicada depois desta aba. Conferir no servidor
// a versão nova, assinada e descendente desta, sem passar pelo cache do service
// worker (o endereço com consulta não é atendido por ele). Falha não afeta esta aba.
export async function learn(id) {
  if (compatible(id) || !peer(id) || !pinned) return compatible(id);
  try {
    const fresh=file=>read(file+'?release='+id);
    const raw=await fresh('p2p/release.json');
    if (await hash(raw)!==id) return false;
    const next=JSON.parse(new TextDecoder().decode(raw));
    if (!Array.isArray(next.history) || !next.history.includes(pinned)) return false;
    if (await verifyRelease(raw,fresh)===id) newer.add(id);
  } catch {}
  return compatible(id);
}
const dbName='Zypay2-Releases:'+base.pathname.toLowerCase();
export function follows(anchor,id,parents) {
  return !anchor || (anchor.sequence===parents.length ? anchor.id===id :
    anchor.sequence<parents.length && parents[anchor.sequence]===anchor.id);
}
function readRequest(req) {
  return new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function continuity(id,parents,commit) {
  const opening=indexedDB.open(dbName,1);
  opening.onupgradeneeded=()=>opening.result.createObjectStore('certified');
  const db=await readRequest(opening);
  try {
    const tx=db.transaction('certified',commit?'readwrite':'readonly');
    const store=tx.objectStore('certified');
    const anchor=await readRequest(store.get('latest'));
    check(follows(anchor,id,parents),'Versão anterior ou incompatível com o histórico certificado neste dispositivo.');
    if (commit && anchor?.id!==id) {
      const next={sequence:parents.length,id,at:Date.now()};
      store.put(next,'latest');
      store.put(next,next.sequence);
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    }
  } finally {db.close();}
}
export async function checkUpgrade(raw,build,active) {
  const {history:parents}=JSON.parse(new TextDecoder().decode(raw));
  check(!active || build===active || parents.includes(active),invalid);
  await continuity(build,parents,false);
}
export async function rememberRelease(id) {
  check(id===pinned && history,invalid);
  await continuity(id,history,true);
}
// Número exibido ao usuário: o mesmo versionName do APK (1.0.<posição no histórico assinado>).
export function releaseVersion() {
  return pinned && history ? {name:'1.0.'+(history.length+1),id:pinned.slice(0,12)} : null;
}
export async function localRelease() {
  check(!rejected,invalid);
  if (!verification || Math.abs(Date.now()-started)>60000) {
    started=Date.now();
    verification=(async()=>{
      let raw;
      try {raw=await read('p2p/release.json');}
      catch(err) {
        // Apenas indisponibilidade de transporte, na aba que conferiu o pacote inteiro.
        if (!pinned || interrupted || !(err instanceof Unavailable)) throw err;
        await continuity(pinned,history,false);
        return pinned;
      }
      try {
        const digestRaw=await hash(raw);
        if (pinned && digestRaw!==pinned) {
          // O servidor já publicou outra versão. Esta aba segue com a dela,
          // desde que a nova seja assinada e descenda da versão fixada.
          if (!newer.has(digestRaw)) {
            const next=JSON.parse(new TextDecoder().decode(raw));
            check(Array.isArray(next.history) && next.history.includes(pinned),invalid);
            check(await verifyRelease(raw)===digestRaw,invalid);
            newer.add(digestRaw);
          }
          await continuity(pinned,history,false);
          return pinned;
        }
        const id=await verifyRelease(raw);
        const data=JSON.parse(new TextDecoder().decode(raw));
        await continuity(id,data.history,false);
        check(!pinned || id===pinned,invalid);
        pinned=id;
        history=data.history;
        interrupted=false;
        return id;
      } catch (err) {
        // Uma leitura interrompida exige nova verificação completa, mas permite tentar de novo.
        if (err instanceof Unavailable) interrupted=true;
        else rejected=true;
        throw err;
      }
    })().catch(()=>{verification=null;throw Error(invalid);});
  }
  return verification;
}
