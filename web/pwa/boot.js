import {readBytes} from '../payments/response.js';
import {published} from './published.js';

// O aplicativo importa seus módulos somente depois que o primeiro cache foi validado.
// Em uma sessão já aberta, a nova versão aguarda o fechamento das abas anteriores.
async function update() {
  const sw=navigator.serviceWorker;
  if (!sw || !isSecureContext) return;
  const base=new URL('../',import.meta.url);
  const abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(),6000);
  let raw;
  try {
    const r=await fetch(new URL('p2p/release.json?update=1',base),
      {cache:'no-store',credentials:'omit',redirect:'error',signal:abort.signal});
    if (r.status!==200) return;
    raw=await readBytes(r,65536);
  } finally {clearTimeout(timer);}
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
  const id=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  const script=new URL('service-worker.js?build='+id,base).href;
  if (sw.controller?.scriptURL===script) return;
  // Endereço oficial: a versão nova só entra se também estiver publicada na main do GitHub.
  // Quem invadir só o servidor não consegue empurrar uma versão. Sem confirmação, segue a atual.
  if (sw.controller && !await published(id)) return;
  const registration=await sw.register(script,{type:'module',updateViaCache:'none'});
  if (sw.controller) return offer(registration);
  await new Promise(resolve=>{
    const worker=registration.installing||registration.waiting||registration.active;
    const finish=()=>{
      clearTimeout(limit);
      worker?.removeEventListener('statechange',changed);
      sw.removeEventListener('controllerchange',finish);
      resolve();
    };
    const changed=()=>{if (!worker || worker.state==='redundant' || sw.controller) finish();};
    const limit=setTimeout(finish,15000);
    worker?.addEventListener('statechange',changed);
    sw.addEventListener('controllerchange',finish);
    changed();
  });
}
// Com uma aba aberta, a versão nova fica em espera até todas as abas fecharem,
// e recarregar a página não basta. Oferecer a troca: ela recarrega todas as abas
// de uma vez, então nenhum módulo de outra edição se mistura com a aplicação.
let offered=false;
function offer(registration) {
  const show=worker=>{
    if (offered || !worker) return;
    offered=true;
    const bar=document.createElement('div');
    bar.setAttribute('role','status');
    bar.style.cssText='position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:9999;'+
      'display:flex;gap:12px;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:12px;'+
      'background:#4f0ec6;color:#fff;font:600 14px/1.3 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)';
    const text=document.createElement('span');
    text.textContent='Nova versão do Zypay disponível.';
    const button=document.createElement('button');
    button.type='button';
    button.textContent='Atualizar';
    button.style.cssText='min-height:40px;padding:0 16px;border:0;border-radius:10px;background:#fff;color:#4f0ec6;font:700 14px system-ui,sans-serif;cursor:pointer';
    button.onclick=()=>{button.disabled=true;worker.postMessage('zypay-activate');};
    bar.append(text,button);
    document.body.append(bar);
  };
  if (registration.waiting) return show(registration.waiting);
  const watch=worker=>worker?.addEventListener('statechange',()=>{
    if (worker.state==='installed' && navigator.serviceWorker.controller) show(worker);
  });
  watch(registration.installing);
  registration.addEventListener('updatefound',()=>watch(registration.installing));
}
if (navigator.serviceWorker) {
  // Uma sessão longa também confere publicações novas, a cada 15 minutos com a aba visível.
  setInterval(()=>{if (document.visibilityState==='visible' && !offered) update().catch(()=>{});},900000);
}
const pending=update().catch(()=>{});
if (!navigator.serviceWorker?.controller) await pending;
await import('../main.js');
