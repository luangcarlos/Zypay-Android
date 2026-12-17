// Fase 2 do plano de escala: DHT Kademlia entre os nós.
// IDs de 256 bits (SHA-256 da chave pública), distância XOR, baldes de K contatos.
// Defesas: no máximo MAX_PER_VIA contatos por bootstrap em cada balde (Eclipse),
// preferência por contatos antigos e buscas por caminhos disjuntos (S/Kademlia).
export const K = 20, ALPHA = 3, PATHS = 3, MAX_PER_VIA = 2, MAX_REPLY = 20, MAX_ROUNDS = 12;

const valid = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
export const big = id => BigInt('0x' + id);
export const distance = (a, b) => big(a) ^ big(b);

// Índice do balde: quantidade de bits iniciais em comum (0..255). -1 para o próprio ID.
export function bucketOf(self, other) {
  const d = distance(self, other);
  if (d === 0n) return -1;
  return 256 - d.toString(2).length;
}

export function closest(target, entries, n = K) {
  const t = big(target);
  return [...entries].map(e => [big(e.id) ^ t, e]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .slice(0, n).map(([, e]) => e);
}

export class Table {
  constructor(self, { k = K, perVia = MAX_PER_VIA } = {}) {
    if (!valid(self)) throw TypeError('ID inválido');
    this.self = self;
    this.k = k;
    this.perVia = perVia;
    this.buckets = new Map();
    this.spare = new Map();
  }

  get size() { let n = 0; for (const b of this.buckets.values()) n += b.length; return n; }
  all() { return [...this.buckets.values()].flat(); }
  has(id) { const b = this.buckets.get(bucketOf(this.self, id)); return !!b?.some(e => e.id === id); }

  // Retorna 'added', 'updated', 'full' (guardado como reserva) ou 'rejected'.
  // Campos extras do contato (por exemplo o anúncio verificado) são guardados junto.
  add({ id, via, ...extra }, now = Date.now()) {
    if (!valid(id) || id === this.self || typeof via !== 'string') return 'rejected';
    const index = bucketOf(this.self, id);
    const bucket = this.buckets.get(index) || [];
    const at = bucket.findIndex(e => e.id === id);
    if (at >= 0) {
      const [entry] = bucket.splice(at, 1);
      // Um contato conhecido não muda de bootstrap por um anúncio sem nova verificação.
      entry.seen = now; entry.failures = 0;
      bucket.push(entry);
      return 'updated';
    }
    const sameVia = bucket.filter(e => e.via === via).length;
    if (bucket.length < this.k && sameVia < this.perVia) {
      bucket.push({ ...extra, id, via, seen: now, since: now, failures: 0 });
      this.buckets.set(index, bucket);
      return 'added';
    }
    if (sameVia >= this.perVia) return 'rejected';
    // Kademlia mantém os antigos. O novo fica na reserva até um antigo parar de responder.
    const spare = this.spare.get(index) || [];
    if (!spare.some(e => e.id === id)) spare.push({ ...extra, id, via, seen: now, since: now, failures: 0 });
    this.spare.set(index, spare.slice(-this.k));
    return 'full';
  }

  // Três falhas seguidas removem o contato e promovem a reserva mais recente que caiba.
  failed(id, limit = 3) {
    const index = bucketOf(this.self, id);
    const bucket = this.buckets.get(index);
    const entry = bucket?.find(e => e.id === id);
    if (!entry || ++entry.failures < limit) return false;
    bucket.splice(bucket.indexOf(entry), 1);
    const spare = this.spare.get(index) || [];
    for (let i = spare.length - 1; i >= 0; i--) {
      const s = spare[i];
      if (bucket.filter(e => e.via === s.via).length < this.perVia) {
        spare.splice(i, 1);
        bucket.push(s);
        break;
      }
    }
    if (!bucket.length) this.buckets.delete(index);
    return true;
  }

  closest(target, n = K) { return closest(target, this.all(), n); }

  // Baldes sem atividade recente precisam de uma busca de renovação num ID aleatório da faixa.
  stale(now = Date.now(), age = 3600000) {
    return [...this.buckets].filter(([, b]) => b.every(e => now - e.seen > age)).map(([i]) => i);
  }
}

// Busca iterativa por caminhos disjuntos. query(contact, target) devolve contatos (no máximo MAX_REPLY),
// já verificados pelo chamador. Um contato usado por um caminho nunca é consultado por outro.
// Retorna os K mais próximos encontrados, o total de rodadas (o caminho mais longo) e os caminhos que viram o alvo.
export async function lookup(target, seeds, query, { k = K, alpha = ALPHA, paths = PATHS, maxRounds = MAX_ROUNDS } = {}) {
  if (!valid(target)) throw TypeError('ID inválido');
  const t = big(target);
  const dist = e => big(e.id) ^ t;
  const claimed = new Set();
  const start = closest(target, seeds, k);
  const groups = Array.from({ length: paths }, () => []);
  start.forEach((e, i) => groups[i % paths].push(e));
  const found = new Map();
  let rounds = 0, foundBy = 0, firstFound = 0;

  async function walk(initial) {
    const shortlist = new Map(initial.map(e => [e.id, e]));
    for (const e of initial) claimed.add(e.id);
    const asked = new Set();
    let steps = 0, saw = false;
    // O anúncio do alvo é verificável por si só (ID = hash da chave): um caminho que o encontre basta
    // e os outros param na rodada seguinte.
    while (steps < maxRounds && !(firstFound && steps >= firstFound)) {
      const sorted = [...shortlist.values()].sort((a, b) => dist(a) < dist(b) ? -1 : 1).slice(0, k);
      const batch = sorted.filter(e => !asked.has(e.id)).slice(0, alpha);
      if (!batch.length) break;
      steps++;
      const replies = await Promise.all(batch.map(async e => {
        asked.add(e.id);
        try { return (await query(e, target)) || []; } catch { return []; }
      }));
      for (const reply of replies) for (const c of reply.slice(0, MAX_REPLY)) {
        if (!valid(c?.id)) continue;
        if (c.id === target) saw = true;
        if (shortlist.has(c.id)) continue;
        // Disjunção: outro caminho já reivindicou este contato.
        if (claimed.has(c.id)) continue;
        claimed.add(c.id);
        shortlist.set(c.id, c);
      }
      // Termina quando acha o alvo ou quando os K mais próximos já foram consultados.
      if (saw) { firstFound = firstFound ? Math.min(firstFound, steps) : steps; break; }
    }
    rounds = Math.max(rounds, steps);
    if (saw) foundBy++;
    for (const e of shortlist.values()) found.set(e.id, e);
  }
  await Promise.all(groups.filter(g => g.length).map(walk));
  return { closest: closest(target, found.values(), k), rounds: firstFound || rounds, foundBy, paths: groups.filter(g => g.length).length };
}

// Bootstraps responsáveis por um ID, por hashing de rendezvous (HRW): cada par (ID, bootstrap)
// recebe uma nota pseudoaleatória e ganham as R maiores. A distância XOR deixaria a carga desigual
// (alguns bootstraps com 6 vezes a média); o HRW dá a cada bootstrap a mesma fatia esperada e, na
// queda de um, espalha os nós dele por todos os outros. Todos os nós que conhecem o mesmo conjunto
// de bootstraps chegam à mesma resposta.
export const RESPONSIBLE = 3;
const M64 = (1n << 64n) - 1n;
function mix64(x) {
  x = (x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n & M64;
  x = (x ^ (x >> 27n)) * 0x94d049bb133111ebn & M64;
  return x ^ (x >> 31n);
}
const urlHashes = new Map();
async function urlHash(url) {
  if (!urlHashes.has(url)) {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url)));
    if (urlHashes.size > 4096) urlHashes.clear();
    urlHashes.set(url, [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''));
  }
  return urlHashes.get(url);
}
export async function responsible(id, urls, r = RESPONSIBLE) {
  if (!valid(id)) return [];
  const words = [0, 16, 32, 48].map(i => BigInt('0x' + id.slice(i, i + 16)));
  const list = [];
  for (const url of new Set(urls)) {
    const h = await urlHash(url);
    let score = 0n;
    for (let i = 0; i < 4; i++) score = mix64(score ^ words[i] ^ BigInt('0x' + h.slice(i * 16, i * 16 + 16)));
    list.push([score, url]);
  }
  return list.sort((a, b) => a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : a[1] < b[1] ? -1 : 1).slice(0, r).map(([, url]) => url);
}
