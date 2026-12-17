import {readBytes} from '../payments/response.js';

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
  const registration=await sw.register(script,{type:'module',updateViaCache:'none'});
  if (sw.controller) return;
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
const pending=update().catch(()=>{});
if (!navigator.serviceWorker?.controller) await pending;
await import('../main.js');
