import { accessStore } from '../integrations/store.js';
import { digest,encode } from '../payments/rules.js';
import { readJSON } from '../payments/response.js';

export function normalizePhone(raw) {
  let number=raw.trim().replace(/[\s()-]/g,'');
  if (/^\d{10,11}$/.test(number)) number='+55'+number;
  return /^\+[1-9]\d{9,14}$/.test(number)?number:null;
}
export async function gateway(owner) {
  const sms=await accessStore(owner,s=>s.textbee);
  if (sms?.phase!=='connected' || !sms.device || !sms.token || sms.issue && !['timeout','limit','unavailable'].includes(sms.issue)) return null;
  return {...sms,hash:await digest(['textbee',sms.device,sms.token])};
}
export async function sendToken(service,phone,action) {
  let code='';
  while(code.length<8) {
    const byte=crypto.getRandomValues(new Uint8Array(1))[0];
    if (byte<250) code+=byte%10;
  }
  const salt=crypto.randomUUID(),expires=Date.now()+300000;
  const hash=await digest([salt,code]);
  const r=await fetch('https://api.textbee.dev/api/v1/gateway/send-sms',{
    method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json','x-api-key':service.token},
    body:JSON.stringify({deviceId:service.device,recipients:[phone],
      message:'Zypay: '+code+' para '+action+'. Valido por 5 minutos. Nunca compartilhe.'}),
    signal:AbortSignal.timeout(15000)
  });
  if (!r.ok) throw Error();
  const response=await readJSON(r,65536);
  if (!response.data || response.data.success===false || response.error || response.success===false) throw Error();
  let remaining=5;
  return async input=>{
    if (remaining<=0 || Date.now()>=expires || Date.now()<expires-300000) return false;
    remaining--;
    if (!/^\d{8}$/.test(input) || await digest([salt,input])!==hash) return false;
    remaining=0;
    return true;
  };
}

function params(entry,sms) {
  return {name:'AES-GCM',iv:sms.iv,additionalData:encode(['Zypay-SMS/1',entry.id,entry.wallet.address,
    sms.phone,sms.gateway,sms.twoFactor])};
}
// A chave de recuperação nunca é incluída no arquivo portátil. A importação recria
// o vínculo a partir da carteira autenticada pelo titular no novo perfil.
export async function protectRecovery(entry,options,secret) {
  const {phone,gateway,twoFactor}=options;
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const sms={phone,gateway,twoFactor,key,iv:crypto.getRandomValues(new Uint8Array(12))};
  sms.box=await crypto.subtle.encrypt(params(entry,sms),key,secret);
  return sms;
}
export async function recovered(entry) {
  return new Uint8Array(await crypto.subtle.decrypt(params(entry,entry.sms),entry.sms.key,entry.sms.box));
}
