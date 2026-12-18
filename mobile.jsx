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
// A PWA chama navigation(página) com a sessão aberta e navigation(null) ao sair: o nativo mantém
// o serviço em primeiro plano só enquanto houver sessão.
let session=false;
const syncSession=()=>{if (port) request('session',session?'on':'off').catch(()=>{});};
function navigation(page,ico) {
  flushSync(()=>root.render(<><Shell/><Navigation page={page} ico={ico}/></>));
  if (!!page!==session) {session=!!page;syncSession();}
}
navigation(null);

let port,reader,keystore=false;
const failures={
  locked:'Desbloqueie o Zypay para continuar.',
  auth:'Autenticação do aparelho não confirmada.',
  invalidated:'A chave protegida deste aparelho foi invalidada. Restaure a carteira pela cópia cifrada.'
};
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
  if (port || !e.isTrusted || e.source || window!==window.top ||
      location.href!=='https://appassets.androidplatform.net/mobile.html' ||
      e.data!=='zy-native' || e.ports.length!==1) return;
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
    else task.fail(Object.assign(Error(failures[m.value]||'Operação cancelada ou indisponível.'),
      {code:typeof m.value==='string'?m.value:'failed'}));
  };
  if (session) syncSession();
  request('capabilities').then(caps=>{
    keystore=caps?.keystore===true;
    if (caps?.nfc!==true) return;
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
// Comprovante em PDF: o Android grava no cache e abre o "Compartilhar" do sistema.
async function sharePdf(blob,name) {
  const bytes=new Uint8Array(await blob.arrayBuffer());
  if (bytes.length>1024*1024) throw Error('Comprovante grande demais.');
  await request('sharePdf',JSON.stringify({name,data:base64(bytes)}));
}
// Notificação na barra do celular (pagamentos, recebimentos, contestações). Funciona com o
// app em segundo plano enquanto o serviço da sessão mantém a página viva.
async function notify(title,text,tag='') {
  await request('notify',JSON.stringify({title:String(title).slice(0,80),text:String(text).slice(0,240),tag:String(tag).slice(0,120)}));
}
const base64=bytes=>{let s='';for(const b of bytes)s+=String.fromCharCode(b);return btoa(s);};
const unbase64=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
// Envelope AES-256-GCM em chave do Android Keystore (StrongBox quando houver), exigindo biometria forte
// ou credencial do aparelho. O AAD (até 256 bytes) prende o envelope ao contexto, como o id da conta.
const deviceKey=Object.freeze({
  available:()=>keystore,
  async seal(bytes,aad=new Uint8Array()) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>8192 || aad.length>256) throw TypeError('Dados inválidos.');
    return unbase64(await request('seal',JSON.stringify({value:base64(bytes),aad:base64(aad)})));
  },
  async open(sealed,aad=new Uint8Array()) {
    if (!(sealed instanceof Uint8Array) || sealed.length<29 || sealed.length>8221 || aad.length>256) throw TypeError('Dados inválidos.');
    return unbase64(await request('open',JSON.stringify({value:base64(sealed),aad:base64(aad)})));
  }
});
Object.defineProperty(window,'ZypayAndroid',{value:Object.freeze({navigation,saveBackup,sharePdf,deviceKey,notify})});
document.addEventListener('click',event=>{
  const a=event.target.closest('a[href]');
  if (!a) return;
  event.preventDefault();
  const url=new URL(a.href);
  if (event.isTrusted && url.protocol==='https:') request('external',url.href).catch(()=>{});
},true);
await import('./main.js');
