// Protocolo Zypay2 v1. A presença é assinada também quando chega por outro nó.
const encoder = new TextEncoder();
const bytes = value => encoder.encode(JSON.stringify(value));
const b64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
const signAlgo = { name: 'ECDSA', hash: 'SHA-256' };
const curve = name => ({ name, namedCurve: 'P-256' });
const publicPart = async pair => b64(await crypto.subtle.exportKey('spki', pair.publicKey));
const sign = async (identity, data) => b64(await crypto.subtle.sign(signAlgo, identity.privateKey, data));
const digest = async key => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', unb64(key))),
  b => b.toString(16).padStart(2, '0')).join('');

import { proofLevel, search, WORK_BITS } from './work.js';
import { inbound, outbound } from '../pwa/filter.js';

// Custo único por identidade. O verificador faz um único SHA-256. A prova v2 tem
// WORK_BITS bits; a v1 (12 bits) só é aceita na transição e conta como fraca.
export async function proofValid(id, counter) {
  return proofLevel(id, counter) > 0;
}
export const strongWork = (id, counter) => proofLevel(id, counter) === 2;

// Prova provisória de 12 bits, imediata, para o nó entrar na rede sem esperar.
export async function identityWork(id) {
  for (let base = 0; base < 2 ** 32; base += 4096) {
    for (let i = base; i < base + 4096; i++) if (proofLevel(id, i) === 1) return i;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw Error('Não foi possível preparar a identidade.');
}

// Prova definitiva, em segundo plano, num único Web Worker com pausas (metade do
// tempo ocioso): a página, o WebRTC e outros apps continuam responsivos.
// Sem Web Worker, roda em fatias curtas na própria página.
export async function strongIdentityWork(id, signal) {
  const slice = 1 << 16;
  const pause = elapsed => new Promise(resolve => setTimeout(resolve, Math.min(200, Math.max(10, elapsed))));
  if (typeof Worker === 'function') {
    let worker;
    try {
      worker = new Worker(new URL('./work-worker.js', import.meta.url), { type: 'module' });
      return await new Promise((resolve, reject) => {
        let next = 0, sent = 0;
        const give = () => {
          if (signal?.aborted) return reject(Error('Cancelado'));
          if (next >= 2 ** 32) return reject(Error('Não foi possível preparar a identidade.'));
          const start = next;
          next = Math.min(2 ** 32, next + slice);
          sent = performance.now();
          worker.postMessage({ id, start, end: next, bits: WORK_BITS });
        };
        signal?.addEventListener('abort', () => reject(Error('Cancelado')));
        worker.onmessage = ({ data }) => data.found >= 0 ? resolve(data.found) :
          pause(performance.now() - sent).then(give);
        worker.onerror = event => { event.preventDefault?.(); reject(Error('Worker indisponível')); };
        give();
      });
    } catch (err) {
      if (signal?.aborted) throw err;
    } finally { worker?.terminate(); }
  }
  for (let start = 0; start < 2 ** 32; start += 16384) {
    if (signal?.aborted) throw Error('Cancelado');
    const begun = Date.now();
    const found = search(id, start, start + 16384, WORK_BITS);
    if (found >= 0) return found;
    await pause(Date.now() - begun);
  }
  throw Error('Não foi possível preparar a identidade.');
}

export async function newIdentity(portable=false) {
  const signing = await crypto.subtle.generateKey(curve('ECDSA'), portable, ['sign', 'verify']);
  const exchange = await crypto.subtle.generateKey(curve('ECDH'), portable, ['deriveBits']);
  const key = await publicPart(signing);
  const id = await digest(key);
  if (portable) {
    const backup={id,key,dh:await publicPart(exchange),work:await identityWork(id),
      signing:b64(await crypto.subtle.exportKey('pkcs8',signing.privateKey)),
      exchange:b64(await crypto.subtle.exportKey('pkcs8',exchange.privateKey))};
    return importIdentity(backup);
  }
  return {
    id, key, work: await identityWork(id), dh: await publicPart(exchange),
    privateKey: signing.privateKey, secret: exchange.privateKey
  };
}

// A cópia para migração fica cifrada com uma chave não exportável deste perfil.
export async function importIdentity(data) {
  const {id,key,dh,work,signing,exchange}=data;
  if (typeof signing!=='string'||typeof exchange!=='string'||signing.length>512||exchange.length>512) throw Error();
  const privateKey=await crypto.subtle.importKey('pkcs8',unb64(signing),curve('ECDSA'),false,['sign']);
  const secret=await crypto.subtle.importKey('pkcs8',unb64(exchange),curve('ECDH'),false,['deriveBits']);
  const identity={id,key,dh,work,privateKey,secret};
  if (!await verifyCard(await advertise(identity,''))) throw Error();
  const peer=await crypto.subtle.generateKey(curve('ECDH'),false,['deriveBits']);
  const pub=await crypto.subtle.importKey('spki',unb64(dh),curve('ECDH'),false,[]);
  const derive=(key,other)=>crypto.subtle.deriveBits({name:'ECDH',public:other},key,256);
  if (b64(await derive(secret,peer.publicKey))!==b64(await derive(peer.privateKey,pub))) throw Error();
  const localKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(id)},localKey,bytes({signing,exchange}));
  return {...identity,portable:{localKey,iv,box}};
}
export async function exportIdentity(identity) {
  const {portable,id,key,dh,work}=identity;
  if (!portable) return {id};
  const {localKey,iv,box}=portable;
  const raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:bytes(id)},localKey,box));
  try {return {id,key,dh,work,...JSON.parse(new TextDecoder().decode(raw))};}
  finally {raw.fill(0);}
}

const cardBytes = ({ id, key, dh, at, via, work }) => bytes(['zy2-card', id, key, dh, at, via, work]);

export async function advertise(identity, via) {
  const { id, key, dh, work } = identity;
  const card = { id, key, dh, work, via, at: Date.now() };
  return { ...card, proof: await sign(identity, cardBytes(card)) };
}

export async function verifyCard({ id, key, dh, at, via, work, proof }) {
  if (![key, dh, proof].every(s => typeof s === 'string' && s.length <= 128) ||
      !Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 30000 ||
      typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) ||
      !Number.isInteger(work) || work < 0 || work >= 2 ** 32 || !await proofValid(id, work) ||
      id !== await digest(key)) return null;
  const verifyKey = await crypto.subtle.importKey('spki', unb64(key), curve('ECDSA'), false, ['verify']);
  if (!await crypto.subtle.verify(signAlgo, verifyKey, unb64(proof), cardBytes({ id, key, dh, at, via, work }))) return null;
  await crypto.subtle.importKey('spki', unb64(dh), curve('ECDH'), false, []);
  return { id, key, dh, at, via, work, proof };
}

export async function signedRequest(identity, endpoint, body) {
  const nonce = crypto.randomUUID();
  const payload = b64(bytes({ v: 1, endpoint, time: Date.now(), nonce, ...body }));
  const signature = await sign(identity, encoder.encode('zy2-request:' + payload));
  return { nonce, body: JSON.stringify({ payload, signature }) };
}

// Uma chave por direção e finalidade. Um envelope de aplicação nunca é um SDP.
const SIGNAL = 'zy2-sdp-v1', MESSAGE = 'zy2-message-v1';
async function packetKey(identity, peer, from, to, usage, purpose) {
  const remote = await crypto.subtle.importKey('spki', unb64(peer.dh), curve('ECDH'), false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, identity.secret, 256);
  let shared;
  try {shared=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);}
  finally {new Uint8Array(bits).fill(0);}
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: bytes(purpose), info: bytes([from, to])
  }, shared, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

async function seal(identity, peer, message, purpose) {
  const from = identity.id, to = peer.id, at = Date.now();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await packetKey(identity, peer, from, to, 'encrypt', purpose);
  const plain=bytes(outbound(message));
  try {
    const cipher = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: bytes([from, to, at])
    }, key, plain);
    return { from, to, at, iv: b64(iv), data: b64(cipher) };
  } finally {plain.fill(0);}
}

async function open(identity, peer, { from, to, at, iv, data }, purpose) {
  if (from !== peer.id || to !== identity.id || !Number.isSafeInteger(at) ||
      Math.abs(Date.now() - at) > 45000 || typeof iv !== 'string' || iv.length !== 16 ||
      typeof data !== 'string' || data.length > (purpose === MESSAGE ? 12288 : 32000)) throw Error('Envelope inválido');
  const key = await packetKey(identity, peer, from, to, 'decrypt', purpose);
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: unb64(iv), additionalData: bytes([from, to, at])
  }, key, unb64(data));
  return decodePlain(plain);
}

function decodePlain(plain) {
  try {return inbound(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain)));}
  finally {new Uint8Array(plain).fill(0);}
}

export const encryptSignal = (me, peer, body) => seal(me, peer, body, SIGNAL);
export const decryptSignal = (me, peer, packet) => open(me, peer, packet, SIGNAL);
export const encryptMessage = (me, peer, body) => seal(me, peer, body, MESSAGE);
export const decryptMessage = (me, peer, packet) => open(me, peer, packet, MESSAGE);

// Uma sessão assistida usa segredo efêmero próprio. Não reutiliza chaves de
// mensagens, de sinalização ou da carteira. Cada nó assina o desafio do outro.
const channel = 'zy2-channel-1';
export const sessionPrefix = b64(encoder.encode('ZY-C01'));
export async function sessionPair() {
  const pair = await crypto.subtle.generateKey(curve('ECDH'), false, ['deriveBits']);
  return {secret:pair.privateKey,key:await publicPart(pair)};
}
const challenge = (from,to,hello,reply) => bytes([channel,from,to,hello.id,
  hello.sid,hello.key,reply.sid,reply.key]);
export function signSession(me,peer,hello,reply) {
  return sign(me,challenge(peer.id,me.id,hello,reply));
}
export async function sessionKeys(me,peer,pair,hello,reply) {
  const signing = await crypto.subtle.importKey('spki',unb64(peer.key),curve('ECDSA'),false,['verify']);
  if (!await crypto.subtle.verify(signAlgo,signing,unb64(reply.proof),challenge(me.id,peer.id,hello,reply)))
    throw Error('Assinatura da sessão inválida.');
  const pub=await crypto.subtle.importKey('spki',unb64(reply.key),curve('ECDH'),false,[]);
  const bits=await crypto.subtle.deriveBits({name:'ECDH',public:pub},pair.secret,256);
  const shared=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
  new Uint8Array(bits).fill(0);
  const local=[me.id,hello.sid,pair.key],remote=[peer.id,reply.sid,reply.key];
  const derive=(from,to,usage)=>crypto.subtle.deriveKey({
    name:'HKDF',hash:'SHA-256',salt:bytes([channel,from,to]),info:bytes(['payload'])
  },shared,{name:'AES-GCM',length:256},false,[usage]);
  return {send:await derive(local,remote,'encrypt'),receive:await derive(remote,local,'decrypt')};
}
export async function sealSession(key,from,to,body) {
  const at=Date.now(),iv=crypto.getRandomValues(new Uint8Array(12));
  const plain=bytes(body);
  try {
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes([channel,from,to,at])},
      key,plain);
    return {from,to,at,iv:b64(iv),data:sessionPrefix+b64(cipher)};
  } finally {plain.fill(0);}
}
export async function openSession(key,{from,to,at,iv,data}) {
  if (!data.startsWith(sessionPrefix) || data.length>12288 || Math.abs(Date.now()-at)>30000)
    throw Error('Envelope de sessão inválido.');
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv),
    additionalData:bytes([channel,from,to,at])},key,unb64(data.slice(sessionPrefix.length)));
  return decodePlain(plain);
}
