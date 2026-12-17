import { IntegrationError } from './providers.js';

const name = 'Zypay2-Integrations:' + new URL('../', import.meta.url).pathname.toLowerCase();
const encoder = new TextEncoder();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
const listeners = new Set();
const notify = owner => listeners.forEach(callback => callback(owner));
if (channel) channel.onmessage = e => notify(e.data);
export function subscribe(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function open() {
  const request = indexedDB.open(name, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('accounts');
  return result(request);
}

function params(owner, iv) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(name + '/v1/' + owner) };
}

// A chave de uso em segundo plano é própria da conta e deste navegador.
// Não depende da sessão da carteira e nunca é exportada como bytes.
async function write(db, owner, key, state) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = encoder.encode(JSON.stringify(state));
  let ciphertext;
  try {
    ciphertext = await crypto.subtle.encrypt(params(owner, iv), key, bytes);
  } finally {
    bytes.fill(0);
  }
  await new Promise((resolve, reject) => {
    const tx = db.transaction('accounts', 'readwrite', { durability: 'strict' });
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore('accounts');
    if (Object.keys(state).length) store.put({ key, iv, ciphertext }, owner);
    else store.delete(owner);
  });
}

async function decrypt(owner, { key, iv, ciphertext }) {
  const data = new Uint8Array(await crypto.subtle.decrypt(params(owner, iv), key, ciphertext));
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } finally {
    data.fill(0);
  }
}

// As consultas externas acontecem fora da seção crítica. Os dados das três
// integrações são gravados juntos, evitando duas instituições ativas entre abas.
export async function accessStore(owner, callback, writeChanges = false) {
  if (!/^\d{12}$/.test(owner)) throw new IntegrationError('Entre novamente na sua conta.');
  return accessRecord(owner,callback,writeChanges,true);
}

// A tela inicial usa outro registro, outra chave e outro bloqueio por carteira.
export async function homeStore(account,callback,writeChanges=false) {
  if (!/^\d{12}$/.test(account.id) || !/^0x[0-9a-f]{40}$/i.test(account.address)) throw new IntegrationError();
  return accessRecord('home:'+account.id+':'+account.address.toLowerCase(),callback,writeChanges,false);
}

async function accessRecord(owner,callback,writeChanges,broadcast) {
  try {
    const output = await navigator.locks.request(name + ':' + owner, async () => {
      const db = await open();
      try {
        const record = await result(db.transaction('accounts').objectStore('accounts').get(owner));
        const state = record ? await decrypt(owner, record) : {};
        const value = callback(state);
        if (writeChanges) {
          const key = record?.key ?? await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
          await write(db, owner, key, state);
        }
        return value;
      } finally {
        db.close();
      }
    });
    if (broadcast && writeChanges) {
      channel?.postMessage(owner);
      notify(owner);
    }
    return output;
  } catch (error) {
    if (error instanceof IntegrationError) throw error;
    throw new IntegrationError('Não foi possível acessar as integrações salvas neste navegador.');
  }
}

export const maintenanceLock = owner => name + ':health:' + owner;
