import {readBytes} from '../payments/response.js';

// Segunda fonte independente do servidor: o manifesto da main no GitHub. A versão do servidor
// pode estar atrás da main, por isso vale também qualquer versão do histórico assinado dela.
export const official=['app.zypay.com.br'];
export const sources=['https://raw.githubusercontent.com/luangcarlos/Zypay/main/p2p/release.json',
  'https://api.github.com/repos/luangcarlos/Zypay/contents/p2p/release.json?ref=main'];
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export async function listed(id,raw) {
  if (hex(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)))===id) return true;
  const history=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)).history;
  return Array.isArray(history) && history.includes(id);
}
export async function published(id,host=location.hostname,get=fetch) {
  if (!official.includes(host)) return true;
  for (const url of sources) {
    try {
      const r=await get(url,{cache:'no-store',credentials:'omit',redirect:'follow',referrerPolicy:'no-referrer',
        headers:url.includes('api.github.com')?{Accept:'application/vnd.github.raw'}:{},signal:AbortSignal.timeout(8000)});
      if (r.status!==200) continue;
      if (await listed(id,await readBytes(r,65536))) return true;
    } catch {}
  }
  return false;
}
