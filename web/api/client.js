// Cliente sem dependências. Node com fetch/Web Crypto ou módulo do aplicativo.
const utf8=new TextEncoder();
const bytes=x=>utf8.encode(JSON.stringify(x));
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const b64=data=>btoa(String.fromCharCode(...new Uint8Array(data)));
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
// Filtro de entrada e saída (mesmas regras de pwa/filter.js, copiadas para o cliente seguir sem dependências):
// bloqueia caracteres de controle, inversões bidirecionais, surrogates soltos e chaves de protótipo.
const forbidden=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function filtered(value,depth=0) {
  if (depth>32) throw Error('Dados bloqueados pelo filtro de segurança.');
  if (typeof value==='string') {if (forbidden.test(value)) throw Error('Dados bloqueados pelo filtro de segurança.');}
  else if (value && typeof value==='object') for (const k of Object.keys(value)) {
    if (k==='__proto__'||k==='constructor'||k==='prototype'||forbidden.test(k)) throw Error('Dados bloqueados pelo filtro de segurança.');
    filtered(value[k],depth+1);
  }
  return value;
}
const derive=(key,domain)=>crypto.subtle.digest('SHA-256',bytes(['Zypay/API/1',key,domain]));
async function responseItem(r) {
  const reader=r.body?.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let raw='',total=0;
  if (!reader) throw Error('Servidor incompatível.');
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>32768) throw Error('Servidor incompatível.');
      raw+=decoder.decode(value,{stream:true});
    }
    const result=filtered(JSON.parse(raw+decoder.decode()));
    if (result?.service!=='zy-api-1') throw Error('Servidor incompatível.');
    return result.item;
  } catch(e) {
    reader.cancel().catch(()=>{});
    throw e;
  } finally {reader.releaseLock();}
}
export const generateKey=()=> 'zy2_'+hex(crypto.getRandomValues(new Uint8Array(32)));
export function endpoint(raw) {
  const u=new URL(raw);
  if (u.pathname.endsWith('/')) u.pathname+='api/index.php';
  if (u.username||u.password||u.hash||u.search||!u.pathname.match(/\/(?:api\/index|bootstrap)\.php$/)||
      !(u.protocol==='https:' || u.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)))
    throw Error('Informe a raiz HTTPS do Zypay ou o endereço de bootstrap.php.');
  return u.href;
}
export async function channel(host,secret) {
  if (!/^zy2_[0-9a-f]{64}$/.test(secret)) throw Error('Credencial inválida.');
  const url=endpoint(host),cap=hex(await derive(secret,'queue'));
  const key=await crypto.subtle.importKey('raw',await derive(secret,'messages'),'AES-GCM',false,['encrypt','decrypt']);
  const aad=(type,id,at)=>bytes(['zy-api-1',url,cap,type,id,at]);
  return {
    async pack(type,id,at,value) {
      const iv=crypto.getRandomValues(new Uint8Array(12)),plain=bytes(filtered(value));
      try {
        if (plain.length>16000) throw Error('Resposta ou pedido muito grande.');
        const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(type,id,at)},key,plain);
        return {id,at,iv:b64(iv),box:b64(box)};
      } finally {plain.fill(0);}
    },
    async open(type,{id,at,iv,box}) {
      const now=Date.now();
      if (!Number.isSafeInteger(at)||at<now-120000||at>now+15000||
          typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)||
          typeof iv!=='string'||!/^[A-Za-z0-9+/]{16}$/.test(iv)||
          typeof box!=='string'||box.length<24||box.length>22000)
        throw Error('Mensagem inválida ou expirada.');
      const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv),
        additionalData:aad(type,id,at)},key,un64(box)));
      try {return filtered(JSON.parse(new TextDecoder().decode(plain)));}
      finally {plain.fill(0);}
    },
    async post(op,data={}) {
      const r=await fetch(url,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
        referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({zyApi:1,cap,op,...data})});
      if (!r.ok) throw Error('API HTTP '+r.status);
      return responseItem(r);
    }
  };
}

// hosts: um endereço ou a lista dos bootstraps confiáveis do titular (Configurações → API).
// Se um sair do ar, o mesmo pedido (mesmo id e chave de idempotência) segue pelo próximo.
export function zypay(hosts,credential) {
  const list=(Array.isArray(hosts)?hosts:[hosts]).slice(0,8);
  if (!list.length) throw Error('Informe ao menos um endereço da API.');
  const links=new Map();
  const connect=host=>{if (!links.has(host)) links.set(host,channel(host,credential));return links.get(host);};
  let current=0;
  async function request(action,params={},key) {
    const id=crypto.randomUUID(),at=Date.now();
    let lastError=Error('Sem resposta. Verifique o aplicativo e consulte a mesma chave de idempotência.');
    for (let tried=0;tried<list.length && Date.now()-at<105000;tried++) {
      const host=list[(current+tried)%list.length];
      try {
        const c=await connect(host);
        await c.post('submit',{item:await c.pack('request',id,at,{action,params,key})});
        let failures=0;
        while (Date.now()-at<105000) {
          await new Promise(resolve=>setTimeout(resolve,1000));
          let reply;
          try {reply=await c.post('result',{id});failures=0;}
          catch(err) {if (++failures>=3) throw err;continue;}
          if (!reply) continue;
          if (reply.id!==id || reply.at!==at) throw Error('Resposta divergente.');
          const result=await c.open('response',reply);
          current=(current+tried)%list.length;
          if (!result.ok) throw Object.assign(Error(result.message),{status:result.status,final:true});
          return result.data;
        }
      } catch(err) {
        if (err.final || err.message==='Resposta divergente.') throw err;
        lastError=err;
      }
    }
    throw lastError;
  }
  return Object.freeze({
    request, saldo:()=>request('saldo'),cotacao:()=>request('cotacao'),
    receber:(centavos,key,tipo='zypay')=>request('receber',{centavos,tipo},key),
    consultarCodigo:codigo=>request('consultar_codigo',{codigo}),
    pagar:(codigo,key,centavos,tipo='zypay')=>request('pagar',{codigo,tipo,centavos},key),
    transacao:id=>request('transacao',{id}),
    confirmar:id=>request('confirmar',{id}),
    operacao:key=>request('operacao',{key}),
    extrato:(offset=0)=>request('extrato',{offset})
  });
}
