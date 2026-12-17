import { check, encode, hex, peer, uuid, digest, address, valid,commissionAddress } from './rules.js';

const name = 'Zypay2-Payments:' + new URL('../',import.meta.url).pathname.toLowerCase();
const algo = {name:'ECDSA',hash:'SHA-256'};
const bytes = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const message = data => encode(['Zypay2/Celo/1',data]);
export const lockKey = owner => name + ':' + owner;

export async function signed(identity,data) {
  check(identity.id === data.node);
  const raw = await crypto.subtle.sign(algo,identity.privateKey,message(data));
  return {data,key:identity.key,signature:btoa(String.fromCharCode(...new Uint8Array(raw)))};
}
export async function verify(record,type) {
  const {data,key,signature} = record;
  check(data?.type === type && peer(data.node) && uuid(data.id) &&
    typeof key === 'string' && key.length === 124 && typeof signature === 'string' && signature.length === 88);
  const pub = bytes(key);
  check(hex(new Uint8Array(await crypto.subtle.digest('SHA-256',pub))) === data.node);
  const imported = await crypto.subtle.importKey('spki',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  check(await crypto.subtle.verify(algo,imported,bytes(signature),message(data)),'Assinatura inválida.');
  return data;
}

export async function validateBlock(block) {
  check(Array.isArray(block) && block.length === 2);
  const [a,b] = await Promise.all(block.map(s=>verify(s,'receipt')));
  check(a.id === b.id && a.node !== b.node && a.other === b.node && b.other === a.node &&
    peer(a.hash) && a.hash === b.hash && peer(a.prev) && peer(b.prev));
  if (a.commission || b.commission || a.audit || b.audit) {
    check(peer(a.commission) && a.commission===b.commission);
    for (const d of [a,b]) if (d.audit) check(peer(d.audit.tag) && /^0x[a-f0-9]{64}$/.test(d.audit.hash) &&
      d.commission===await digest([d.audit.tag,d.audit.hash]));
  }
  return digest(['block',a,b]);
}

// Uma declaração assinada que redirecione expressamente a comissão fixa ou
// duas confirmações incompatíveis do mesmo nó constituem evidência verificável.
// Ausência de resposta ou uma denúncia isolada não são prova de fraude.
export async function offender(pair) {
  // Um voto assinado por uma carteira de comissão diferente também é prova:
  // o nó tentou convencer a rede a aceitar outro destino para as taxas.
  if (Array.isArray(pair) && pair.length===1 && pair[0]?.data?.type==='vote') {
    const vote=await verify(pair[0],'vote');
    check(peer(vote.challenge) && address(vote.commission) &&
      vote.commission.toLowerCase()!==commissionAddress.toLowerCase());
    return vote.node;
  }
  if (Array.isArray(pair) && pair.length===1) {
    const declaration=await verify(pair[0],'commission');
    check(declaration.rule==='Zypay2/Celo/fee-1' && peer(declaration.other) && declaration.node!==declaration.other &&
      address(declaration.wallet) && declaration.wallet.toLowerCase()!==commissionAddress.toLowerCase());
    return declaration.node;
  }
  check(Array.isArray(pair) && pair.length === 2);
  const [a,b] = await Promise.all(pair.map(s=>verify(s,'receipt')));
  check(a.node === b.node && a.id === b.id && a.other === b.other &&
    peer(a.other) && peer(a.hash) && peer(b.hash) && (a.hash !== b.hash ||
      peer(a.commission) && peer(b.commission) && a.commission!==b.commission));
  return a.node;
}

// A assinatura comprova o vínculo e, quando autorizado, o compromisso com os
// valores e a carteira do reclamante. O relato continua sendo uma alegação.
export async function validateReport({notice,link,block,terms}) {
  const d = await verify(notice,'report');
  const other = await verify(link,block ? 'receipt' : 'link');
  check(d.node!==other.node && d.id===other.id && d.other===other.node && other.other===d.node &&
    d.hash===await digest(link.data) && peer(other.hash));
  if (block) {
    await validateBlock(block);
    check(block.some(entry=>entry.signature===link.signature && entry.data.node===d.other));
  }
  if (d.details!==undefined) {
    const {wallet,gross,cents,description,at}=d.details;
    check(address(wallet) && valid(gross) && (cents===0 || valid(cents) && cents<=9999999999) &&
      typeof description==='string' && description.trim().length>=5 && description.length<=400 &&
      !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(description) &&
      Number.isSafeInteger(at) && at>0 && at<=Date.now()+90000);
    const seal=block?await verify(terms,'link'):other;
    check(seal.id===d.id && seal.node===d.other && seal.other===d.node &&
      seal.terms===await digest([d.id,d.node,wallet.toLowerCase(),gross,cents]));
  }
  return d;
}

function result(req) {
  return new Promise((resolve,reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function journal(owner) {
  const request = indexedDB.open(name,1);
  request.onupgradeneeded = () => request.result.createObjectStore('accounts');
  const db = await result(request);
  const checkpoint='anchor:'+owner, altered='Diário alterado ou restaurado. Confira seus extratos antes de movimentar valores.';
  const snapshot=()=>{
    const store=db.transaction('accounts').objectStore('accounts');
    return Promise.all([result(store.get(owner)),result(store.get(checkpoint))]);
  };
  const [record,anchor]=await snapshot();
  const fingerprint=async r=>r && digest([name,owner,r.sequence,r.prev,hex(r.iv),
    hex(new Uint8Array(await crypto.subtle.digest('SHA-256',r.data)))]);
  let sequence=anchor?.sequence||0,head=anchor?.head||'';
  const intact=async (item,point)=>{
    if (!sequence) return !point && !item?.sequence && await fingerprint(item)===await fingerprint(record);
    return point?.sequence===sequence && point.head===head && item?.sequence===sequence &&
      await fingerprint(item)===head;
  };
  if (!await intact(record,anchor)) {db.close();throw Error(altered);}
  const key = record?.key ?? await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const params = ({iv,sequence,prev}) => ({name:'AES-GCM',iv,additionalData:encode(
    sequence?[name,owner,sequence,prev]:[name,owner])});
  const state = record ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    params(record),key,record.data))) : {orders:[],offers:[],blocks:[],proofs:[],head:'0'.repeat(64)};
  state.reports ??= [];
  return {
    state, close:()=>db.close(),
    async guard() {check(await intact(...await snapshot()),altered);},
    async save() {
      await this.guard();
      const item={key,iv:crypto.getRandomValues(new Uint8Array(12)),sequence:sequence+1,prev:head};
      const raw=encode(state);
      try {item.data=await crypto.subtle.encrypt(params(item),key,raw);}
      finally {raw.fill(0);}
      const next=await fingerprint(item);
      const tx = db.transaction('accounts','readwrite',{durability:'strict'});
      const store=tx.objectStore('accounts');
      const before=await result(store.get(checkpoint));
      check((before?.head||'')===head && (before?.sequence||0)===sequence,altered);
      store.put(item,owner);
      store.put({sequence:item.sequence,head:next},checkpoint);
      await new Promise((resolve,reject) => {
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(Error('Falha ao salvar a negociação. Confira o armazenamento.'));
      });
      sequence=item.sequence;
      head=next;
    }
  };
}
