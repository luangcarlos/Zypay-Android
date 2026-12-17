import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync,createPortal} from 'react-dom';

function Shell() {
  return <>
    <header>
      <img className="logo lightlogo" src={LOGOS[0]} alt="Zypay"/>
      <img className="logo darklogo" src={LOGOS[1]} alt="Zypay"/>
      <button className="toggle" id="theme" aria-label="Alternar tema">☾ <span>Escuro</span></button>
    </header>
    <main><section className="card" id="screen" aria-label="Autenticação"/></main>
    <footer>Zypay</footer>
  </>;
}
function Navigation({page,ico}) {
  if (!page) return null;
  return createPortal(<nav id="dock" className="dock" aria-label="Navegação principal">
    {['Início','Transferências','Mercado'].map((label,i)=>
      <button key={label} className={page===label?'active':''} aria-current={page===label?'page':undefined}
        data-action={'navigate|'+label}>
        <span style={{display:'contents'}} dangerouslySetInnerHTML={{__html:ico(['home','transfer','market'][i])}}/>
        {label}
      </button>)}
  </nav>,document.body);
}
const root=createRoot(document.getElementById('android-root'));
function navigation(page,ico) {
  flushSync(()=>root.render(<><Shell/><Navigation page={page} ico={ico}/></>));
}
navigation(null);

let port,reader;
const requests=new Map();
function request(action,data='',timeout=120000) {
  return new Promise((ok,fail)=>{
    if (!port || requests.size>=4) return fail(Error('Recurso indisponível no dispositivo.'));
    const id=crypto.randomUUID();
    const timer=setTimeout(()=>{requests.delete(id);fail(Error('Operação expirada.'));},timeout);
    requests.set(id,{ok,fail,timer});
    port.postMessage(JSON.stringify({id,action,data}));
  });
}
window.addEventListener('message',e=>{
  if (port || !e.isTrusted || e.data!=='zy-native' || e.ports.length!==1) return;
  port=e.ports[0];
  port.onmessage=({data})=>{
    const m=JSON.parse(data);
    if (m.event==='nfc') {
      if (m.text) reader?.onreading?.({message:{records:[{recordType:'text',data:new TextEncoder().encode(m.text)}]}});
      else reader?.onreadingerror?.();
      return;
    }
    const task=requests.get(m.id);
    if (!task) return;
    requests.delete(m.id);
    clearTimeout(task.timer);
    if (m.ok) task.ok(m.value);
    else task.fail(Error('Operação cancelada ou indisponível.'));
  };
  request('capabilities').then(hasNfc=>{
    if (!hasNfc) return;
    window.NDEFReader=class {
      scan({signal}) {return this.start('scan','',signal);}
      write(code,{signal}) {return this.start('write',code,signal);}
      start(action,code,signal) {
        signal.throwIfAborted();
        reader=this;
        signal.addEventListener('abort',()=>{
          if (reader===this) {reader=null;request('cancelNfc').catch(()=>{});}
        },{once:true});
        return request(action,code);
      }
    };
  }).catch(()=>{});
});
async function saveBackup(blob) {
  const token=await request('save',String(blob.size));
  try {
    for (let i=0;i<blob.size;i+=32768) {
      const bytes=new Uint8Array(await blob.slice(i,i+32768).arrayBuffer());
      await request('chunk',token+':'+btoa(String.fromCharCode(...bytes)));
    }
    await request('finish',token);
  } catch(err) {
    await request('cancel',token).catch(()=>{});
    throw err;
  }
}
Object.defineProperty(window,'ZypayAndroid',{value:Object.freeze({navigation,saveBackup})});
document.addEventListener('click',event=>{
  const a=event.target.closest('a[href]');
  if (!a) return;
  event.preventDefault();
  const url=new URL(a.href);
  if (url.origin===location.origin && /^\/downloads\/Zypay(?:-api|-bootstrap)?\.zip$/.test(url.pathname))
    url.href='https://github.com/luangcarlos/Zypay/raw/refs/heads/main'+url.pathname;
  if (url.protocol==='https:' && url.origin!==location.origin) request('external',url.href).catch(()=>{});
},true);
await import('./main.js');
