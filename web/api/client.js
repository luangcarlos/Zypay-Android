// Cliente sem dependências. Node com fetch/Web Crypto ou módulo do aplicativo.
const utf8=new TextEncoder();
const bytes=x=>utf8.encode(JSON.stringify(x));
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const b64=data=>btoa(String.fromCharCode(...new Uint8Array(data)));
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const derive=(key,domain)=>crypto.subtle.digest('SHA-256',bytes(['Zypay/API/1',key,domain]));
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
      const iv=crypto.getRandomValues(new Uint8Array(12)),plain=bytes(value);
      try {
        if (plain.length>16000) throw Error('Resposta ou pedido muito grande.');
        const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(type,id,at)},key,plain);
        return {id,at,iv:b64(iv),box:b64(box)};
      } finally {plain.fill(0);}
    },
    async open(type,{id,at,iv,box}) {
      if (!Number.isSafeInteger(at)||Math.abs(Date.now()-at)>120000||typeof box!=='string'||box.length>22000)
        throw Error('Mensagem inválida ou expirada.');
      const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv),
        additionalData:aad(type,id,at)},key,un64(box)));
      try {return JSON.parse(new TextDecoder().decode(plain));}
      finally {plain.fill(0);}
    },
    async post(op,data={}) {
      const r=await fetch(url,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
        referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({zyApi:1,cap,op,...data})});
      if (!r.ok) throw Error('API HTTP '+r.status);
      const result=await r.json();
      if (result?.service!=='zy-api-1') throw Error('Servidor incompatível.');
      return result.item;
    }
  };
}

export function zypay(host,credential) {
  const connect=channel(host,credential);
  async function request(action,params={},key) {
    const c=await connect,id=crypto.randomUUID(),at=Date.now();
    const item=await c.pack('request',id,at,{action,params,key});
    await c.post('submit',{item});
    while (Date.now()-at<105000) {
      await new Promise(resolve=>setTimeout(resolve,1000));
      const reply=await c.post('result',{id});
      if (!reply) continue;
      if (reply.id!==id || reply.at!==at) throw Error('Resposta divergente.');
      const result=await c.open('response',reply);
      if (!result.ok) throw Object.assign(Error(result.message),{status:result.status});
      return result.data;
    }
    throw Error('Sem resposta. Verifique o aplicativo e consulte a mesma chave de idempotência.');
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
