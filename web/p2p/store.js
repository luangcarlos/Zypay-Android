import { newIdentity, identityWork } from './protocol.js';

const publicPage=typeof document!=='undefined' && !!document.querySelector('script[src="./payments/public.js"]');
export const name = (publicPage?'Zypay2-Public-P2P:':'Zypay2-P2P:') + new URL('.', import.meta.url).pathname.toLowerCase();

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Leitura pontual na aba da integração, inclusive quando outro nó local lidera.
export async function signingContext() {
  const db = await result(indexedDB.open(name));
  try {
    const local = db.transaction('local').objectStore('local');
    const [identity, preferred] = await Promise.all([result(local.get('identity')), result(local.get('preferred'))]);
    return { identity, preferred };
  } finally { db.close(); }
}

// Apenas a aba que possui o Web Lock desta instalação abre o banco.
export async function openStore() {
  const opening = indexedDB.open(name, 2);
  opening.onupgradeneeded = () => {
    for (const table of ['local', 'nodes', 'bootstraps', 'outbox', 'receipts']) {
      if (!opening.result.objectStoreNames.contains(table)) opening.result.createObjectStore(table);
    }
  };
  const db = await result(opening);
  db.onversionchange = () => db.close();
  function put(table, key, value) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(table, 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      if (value === undefined) tx.objectStore(table).delete(key);
      else tx.objectStore(table).put(value, key);
    });
  }
  const tx = db.transaction(['local', 'nodes', 'bootstraps', 'outbox', 'receipts']);
  const local = tx.objectStore('local');
  const [saved, nodes, boots, logs, preferred, recent, manual, quality, outbox, receipts, key, verified, nodeCount] = await Promise.all([
    result(local.get('identity')), result(tx.objectStore('nodes').getAll(null,4096)),
    result(tx.objectStore('bootstraps').getAllKeys()), result(local.get('logs')), result(local.get('preferred')),
    result(local.get('recent')), result(local.get('manual')), result(local.get('quality')),
    result(tx.objectStore('outbox').getAll()), result(tx.objectStore('receipts').getAll()),
    result(local.get('outboxKey')), result(local.get('verified')),result(tx.objectStore('nodes').count())
  ]);
  const [ages, anchors, federated] = await Promise.all(['ages', 'anchors', 'federated'].map(key => {
    const read = db.transaction('local').objectStore('local').get(key);
    return result(read);
  }));
  const identity = saved || await newIdentity(!publicPage);
  const upgrade = saved && !Number.isInteger(saved.work);
  if (upgrade) identity.work = await identityWork(identity.id);
  if (!saved || upgrade) await put('local', 'identity', identity);
  const outboxKey = key || await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
  if (!key) await put('local', 'outboxKey', outboxKey);
  const storedNode=id=>result(db.transaction('nodes').objectStore('nodes').get(id));
  return { identity, nodes, nodeCount,storedNode, boots, logs: logs || [], preferred, recent, manual, quality, outbox,
    outboxKey, receipts, verified, ages, anchors, federated, put, close: () => db.close() };
}
