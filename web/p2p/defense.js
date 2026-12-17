// Defesas locais da malha. Nenhuma decisão depende de notas enviadas pelos pares:
// idade, cotas e atestações são observações deste dispositivo.

// Reserva com recomposição contínua. Usada por vizinho para limitar inundações.
export class Bucket {
  constructor(capacity, perSecond, now = Date.now()) {
    this.capacity = capacity;
    this.rate = perSecond / 1000;
    this.tokens = capacity;
    this.at = now;
  }
  take(count = 1, now = Date.now()) {
    this.tokens = Math.min(this.capacity, this.tokens + Math.max(0, now - this.at) * this.rate);
    this.at = now;
    if (this.tokens < count) return false;
    this.tokens -= count;
    return true;
  }
}

// Reservas por canal: anúncios verificados, identidades novas, retransmissões e bootstraps.
// Validade de um anúncio sem canal aberto. Cobre o intervalo do modo silencioso
// (30 s + variação) com folga para uma consulta perdida.
export const FRESH_MS = 80000;

export const LIMITS = Object.freeze({
  cards: [256, 32],      // verificações ECDSA de anúncios recebidos
  fresh: [512, 4],       // identidades nunca vistas, contra inundação Sybil do histórico
  relay: [48, 12],       // pacotes encaminhados para terceiros (roteamento)
  ring: [24, 4],         // avisos de caixa postal repassados pela malha
  boots: [4, 1 / 60]     // endereços de bootstrap desconhecidos anunciados
});
export function budget(link, kind, count = 1, now = Date.now()) {
  link.budgets ??= {};
  const [capacity, rate] = LIMITS[kind];
  link.budgets[kind] ??= new Bucket(capacity, rate, now);
  return link.budgets[kind].take(count, now);
}

// Mapa limitado que descarta os registros mais antigos em vez de recusar novos.
// Recusar quando cheio permitiria a um atacante parar a deduplicação e o roteamento.
export function remember(map, key, value, max) {
  if (map.has(key)) return false;
  if (map.size >= max) {
    const now = Date.now();
    for (const [k, v] of map) {
      if (map.size < max) break;
      if ((typeof v === 'number' ? v : v?.expires ?? 0) < now) map.delete(k);
    }
    while (map.size >= max) map.delete(map.keys().next().value);
  }
  map.set(key, value);
  return true;
}

// Idade local de cada identidade: primeiro e último contato observados aqui.
// Identidades recém-criadas (Sybil ou whitewashing) ocupam poucas vagas.
export const YOUNG_MS = 30 * 60 * 1000;
export const MAX_YOUNG_LINKS = 2;
const MAX_AGES = 8192, FORGET_MS = 30 * 86400000;
export class Ages {
  constructor(saved) {
    this.rows = new Map(Array.isArray(saved) ? saved.filter(r => Array.isArray(r) && r.length === 2 &&
      typeof r[0] === 'string' && Array.isArray(r[1])) : []);
    this.dirty = false;
  }
  seen(id, now = Date.now()) {
    const row = this.rows.get(id);
    if (row) {
      if (now - row[1] > 60000) { row[1] = now; this.dirty = true; }
      return;
    }
    if (this.rows.size >= MAX_AGES) this.prune(now);
    // Quando cheio, preservar as identidades antigas. As novas ficam como jovens.
    if (this.rows.size >= MAX_AGES) return;
    this.rows.set(id, [now, now]);
    this.dirty = true;
  }
  age(id, now = Date.now()) {
    const row = this.rows.get(id);
    return row ? Math.max(0, now - row[0]) : 0;
  }
  young(id, now = Date.now()) { return this.age(id, now) < YOUNG_MS; }
  prune(now = Date.now()) {
    for (const [id, [, last]] of this.rows) if (now - last > FORGET_MS) { this.rows.delete(id); this.dirty = true; }
  }
  flush(node) {
    if (!this.dirty) return;
    this.dirty = false;
    node.save('local', 'ages', [...this.rows]);
  }
}

// Diversidade de vizinhos (Eclipse e Sybil). Identidades suspeitas, isto é, jovens
// neste dispositivo ou anunciadas por bootstraps que o usuário não escolheu, ocupam
// no máximo duas vagas preferidas quando existem alternativas antigas e confiáveis.
// Âncoras de longa duração são mantidas. Em redes novas, onde todos são jovens,
// o anel original não muda.
export function diversify(plan, { ages, quality, risky = id => ages.young(id), anchors = [], pinned = new Set(),
    active = new Set(), now = Date.now(), max = 5 }) {
  const { preferred, reserve } = plan;
  const promote = (id, demote) => {
    if (demote !== undefined) {
      preferred.delete(demote);
      reserve.add(demote);
    }
    preferred.add(id);
    reserve.delete(id);
  };
  const suspects = [...preferred].filter(id => !pinned.has(id) && risky(id));
  if (suspects.length > MAX_YOUNG_LINKS) {
    const safe = quality.rank([...reserve].filter(id => !risky(id)));
    // Os mais jovens saem primeiro.
    suspects.sort((a, b) => ages.age(a, now) - ages.age(b, now));
    while (suspects.length > MAX_YOUNG_LINKS && safe.length) promote(safe.shift(), suspects.shift());
  }
  for (const id of anchors.slice(0, 2)) {
    if (preferred.has(id) || !active.has(id) || quality.blocked(id)) continue;
    const spare = [...preferred].filter(other => !anchors.includes(other) && !pinned.has(other))
      .sort((a, b) => ages.age(a, now) - ages.age(b, now))[0];
    if (preferred.size >= max) { if (spare) promote(id, spare); }
    else promote(id);
  }
  return plan;
}

// Âncoras: vizinhos antigos, estáveis e com boa nota, persistidos entre reinícios.
export function chooseAnchors(links, { ages, quality, now = Date.now() }) {
  return [...links.values()]
    .filter(link => link.ready && link.openedAt && now - link.openedAt > 10 * 60000 && !ages.young(link.id, now) &&
      (quality.rows.get(link.id)?.score ?? 0) >= 0)
    .sort((a, b) => a.openedAt - b.openedAt).slice(0, 2).map(link => link.id);
}

// Domínio registrável aproximado (últimos dois rótulos, ou três em .com.br e afins).
// Impede que um operador ocupe a lista de bootstraps com muitos subdomínios.
export function siteOf(url) {
  const host = new URL(url).hostname;
  if (/^[\d.]+$/.test(host) || host.startsWith('[')) return host;
  const parts = host.split('.');
  const n = parts.length >= 3 && parts.at(-2).length <= 3 && parts.at(-1).length === 2 ? 3 : 2;
  return parts.slice(-n).join('.');
}
export const MAX_FEDERATED = 32, MAX_PER_SITE = 2;
