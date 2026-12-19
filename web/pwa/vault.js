// ZYPAY · COFRE LOCAL
// Cifra dados confidenciais guardados fora do diário cifrado (por exemplo, no localStorage)
// com AES-256-GCM. A chave é criada neste navegador como não exportável e fica no IndexedDB:
// scripts, extensões ou cópias de perfil que leiam o localStorage só veem texto cifrado.
const dbName = 'Zypay2-Vault:' + new URL('../', import.meta.url).pathname.toLowerCase();
const encoder = new TextEncoder();
const PREFIX = 'zyv1:';
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const request = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

const keys = new Map();
async function vaultKey(name) {
  if (!keys.has(name)) keys.set(name, (async () => {
    const open = indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    const db = await request(open);
    try {
      const saved = await request(db.transaction('keys').objectStore('keys').get(name));
      if (saved) return saved;
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      // add() falha se outra aba criou a chave ao mesmo tempo: nesse caso, usar a dela.
      try {
        const tx = db.transaction('keys', 'readwrite', { durability: 'strict' });
        tx.objectStore('keys').add(key, name);
        await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
        return key;
      } catch {
        return await request(db.transaction('keys').objectStore('keys').get(name));
      }
    } finally { db.close(); }
  })().catch(err => { keys.delete(name); throw err; }));
  return keys.get(name);
}

export const isSealed = text => typeof text === 'string' && text.startsWith(PREFIX);

// Texto → "zyv1:<iv>:<cifra>". O nome entra como dado autenticado (não dá para trocar entre contas).
export async function seal(name, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = encoder.encode(text);
  try {
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(name) },
      await vaultKey(name), plain);
    return PREFIX + b64(iv) + ':' + b64(cipher);
  } finally { plain.fill(0); }
}

export async function unseal(name, sealed) {
  const [iv, cipher] = sealed.slice(PREFIX.length).split(':');
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv),
    additionalData: encoder.encode(name) }, await vaultKey(name), unb64(cipher)));
  try { return new TextDecoder().decode(plain); } finally { plain.fill(0); }
}
