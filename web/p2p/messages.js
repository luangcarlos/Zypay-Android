import { encryptMessage, decryptMessage, sessionPrefix } from './protocol.js';
import { budget, remember, FRESH_MS } from './defense.js';

const HOPS = 4;
const LIFETIME = 24 * 60 * 60 * 1000;
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const localCipher = ({ id, to, expires, iv }) => ({
  name: 'AES-GCM', iv, additionalData: encode(['zy2-outbox', id, to, expires])
});
const routes = { direct: 'WebRTC direto', peer: 'retransmissão P2P', bootstrap: 'bootstrap PHP' };
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const frame = (packet, ttl) => ({ type: 'message', packet, ttl });

export function jsonPayload(value) {
  const json = JSON.stringify(value);
  if (json === undefined || new TextEncoder().encode(json).length > 8192) {
    throw Error('Envie dados JSON com até 8 KiB.');
  }
  return JSON.parse(json);
}

function validPacket(p) {
  return p && typeof p === 'object' && Object.keys(p).length === 5 &&
    typeof p.from === 'string' && typeof p.to === 'string' && p.from !== p.to &&
    Number.isSafeInteger(p.at) && Math.abs(Date.now() - p.at) <= 45000 &&
    typeof p.iv === 'string' && /^[A-Za-z0-9+/]{16}$/.test(p.iv) &&
    typeof p.data === 'string' && p.data.length >= 24 && p.data.length <= 12288;
}

// O mesmo envelope segue pelas rotas em ordem. Só um recibo autenticado do
// destinatário resolve o envio. A aceitação do PHP não comprova a entrega.
export class Messages {
  constructor(node, notify) {
    this.node = node;
    this.notify = notify;
    this.pending = new Map();
    this.outbox = new Map(node.store.outbox.map(item => [item.id, item]));
    this.forwarded = new Map();
    this.received = new Map(node.store.recent);
    for (const item of node.store.receipts) this.received.set(item.key, item);
    this.prune();
  }

  prune() {
    const now = Date.now();
    for (const [key, expires] of this.forwarded) if (expires < now) this.forwarded.delete(key);
    for (const [key, entry] of this.received) if (entry.expires < now) {
      this.received.delete(key);
      if (entry.key) this.node.save('receipts', key, undefined);
    }
  }

  close() {
    for (const task of this.pending.values()) task.wake?.();
    this.pending.clear();
  }

  async post(packet) {
    const n = this.node, boot = n.bootstrap;
    if (n.closed || !boot.enabled || !n.card) return false;
    const peer = n.cards.get(packet.to);
    try {
      const reply = await boot.request(peer.via, 'relay', { packet }, boot.controller.signal);
      if (reply.queued === true) n.ring(packet.to);
      return reply.queued === true;
    } catch { return false; }
  }

  // Sem fila e sem fallback. O protocolo financeiro confirma o conteúdo separadamente.
  async direct(to, payload) {
    const n = this.node, peer = n.cards.get(to), link = n.links.get(to);
    if (!n.closed && peer && link?.ready && !n.quality.blocked(to)) {
      const id = crypto.randomUUID();
      const packet = await encryptMessage(n.identity, peer, { kind: 'direct', id, payload });
      if (link.send(frame(packet, 0))) return { id, to, route: 'direct' };
    }
    throw Error('Conexão WebRTC direta indisponível.');
  }

  async send(to, body) {
    const n = this.node;
    let peer=n.cards.get(to) || await n.knownCard(to);
    if (n.priority?.id===to && n.priority.until>Date.now() && (!peer || peer.at<Date.now()-FRESH_MS)) {
      peer=await n.locate(to).catch(()=>null) || peer;
    }
    if (!peer || n.closed || !n.card) throw Error('Nó desconhecido ou rede indisponível.');
    if (this.outbox.size >= 128 || this.pending.size >= 32) throw Error('Muitos envios pendentes.');
    const id = crypto.randomUUID();
    const item = { id, to, expires: Date.now() + LIFETIME, attempts: 0, next: 0,
      iv: crypto.getRandomValues(new Uint8Array(12)) };
    return this.attempt(item, body);
  }

  resume() {
    const n = this.node, now = Date.now();
    for (const [id, item] of this.outbox) {
      if (this.pending.has(id)) continue;
      if (item.expires <= now) {
        this.outbox.delete(id);
        n.save('outbox', id, undefined);
        n.log('Envio expirado sem confirmação. ' + id);
      } else if (item.next <= now && this.pending.size < 4 && n.card &&
          (n.bootstrap.state === 'online' || n.links.get(item.to)?.ready)) {
        this.attempt(item).catch(() => {});
      }
    }
  }

  async attempt(item, body) {
    const n = this.node, { id, to } = item;
    const task = { to };
    this.pending.set(id, task);
    const waiting = () => !n.closed && !task.receipt;
    const wait = ms => new Promise(resolve => {
      if (!waiting()) return resolve();
      const timer = setTimeout(resolve, ms);
      task.wake = () => { clearTimeout(timer); resolve(); };
    });
    try {
      const peer=n.cards.get(to) || await n.knownCard(to);
      if (!peer || n.closed) throw Error('Nó não encontrado.');
      if (body) {
        item.cipher = await crypto.subtle.encrypt(localCipher(item), n.store.outboxKey, encode(body));
        if (this.outbox.size >= 128) throw Error('Fila cheia.');
        this.outbox.set(id, item);
        try {
          // A primeira tentativa de rede só ocorre depois da gravação local.
          await n.store.put('outbox', id, item);
        } catch (e) {
          this.outbox.delete(id);
          throw e;
        }
        n.changed();
      } else {
        const data = await crypto.subtle.decrypt(localCipher(item), n.store.outboxKey, item.cipher);
        body = JSON.parse(new TextDecoder().decode(data));
      }
      task.testToken = body.kind === 'test' ? body.token : null;
      if (!peer || n.quality.blocked(to) || !Number.isInteger(peer.work)) throw Error('Destino temporariamente indisponível.');
      const packet = await encryptMessage(n.identity, peer, { ...body, id });
      const direct = n.links.get(to);
      const rtt = n.quality.rows.get(to)?.rtt ?? 375;
      if (waiting() && direct?.send(frame(packet, 0))) await wait(Math.min(4000, Math.max(900, 4 * rtt)));
      if (waiting() && !n.sessions.ready(to) && n.relay(frame(packet, HOPS), direct, waiting)) await wait(2500);
      // Uma nova tentativa também cobre a troca de bootstrap pelo destinatário.
      for (let attempt = 0; attempt < 2 && waiting() && n.bootstrap.enabled; attempt++) {
        const queued = await this.post(packet);
        await wait(queued ? 8500 : 2500);
      }
      if (!task.receipt) throw Error('Sem confirmação do destinatário. Envio em fila: ' + id);
      return task.receipt;
    } finally {
      if (!task.receipt && !n.closed && this.outbox.has(id)) {
        item.next = Date.now() + Math.min(300000, 10000 * 2 ** Math.min(5, item.attempts++));
        n.save('outbox', id, item);
      }
      this.pending.delete(id);
    }
  }

  forward(packet, source, ttl) {
    const n = this.node;
    if (!source || !ttl || !n.cards.has(packet.to) || source.id === packet.to || n.quality.blocked(packet.from)) return;
    const key = packet.from + ':' + packet.iv;
    // Sem recusar tudo quando a tabela enche e com cota de encaminhamento por vizinho.
    if (this.forwarded.has(key) || !budget(source, 'relay')) return;
    remember(this.forwarded, key, packet.at + 45000, 4096);
    const next = frame(packet, ttl - 1);
    if (!n.links.get(packet.to)?.send(next)) n.broadcast(next, source);
  }

  async receive(packet, source = null, ttl = 0) {
    const n = this.node;
    if (n.closed || !validPacket(packet) || !Number.isInteger(ttl) || ttl < 0 || ttl > HOPS) return;
    const peer = n.cards.get(packet.from);
    if (!peer) return;
    if (packet.to !== n.id) return this.forward(packet, source, ttl);

    const assisted=packet.data.startsWith(sessionPrefix);
    if (assisted && (source || ttl!==0)) return;
    const body = assisted ? await n.sessions.open(packet) : await decryptMessage(n.identity, peer, packet);
    if (n.closed || !uuid(body?.id)) return;
    if (assisted) {
      const key=peer.id+':'+body.id;
      if (this.received.has(key) || this.received.size>=32768) return;
      this.received.set(key,{expires:Date.now()+90000});
      this.notify({from:peer.id,id:body.id,route:'assisted',live:true,payload:jsonPayload(body.payload)});
      return;
    }
    if (body.kind === 'hello' || body.kind === 'hello-ack') {
      if (!source && ttl === 0) await n.sessions.receive(peer.id,body);
      return;
    }
    if (body.kind === 'ack') {
      const item = this.outbox.get(body.id);
      const task = this.pending.get(body.id) || {};
      if (item?.to !== peer.id || task.receipt || typeof body.route !== 'string' || !Object.hasOwn(routes, body.route)) return;
      this.outbox.delete(body.id);
      n.save('outbox', body.id, undefined);
      task.receipt = { id: body.id, to: peer.id, route: body.route };
      task.wake?.();
      n.log('Entrega confirmada por ' + peer.id.slice(0, 12) + ' via ' + routes[body.route] +
        (task.testToken ? ' • ZYPAY-TEST-' + task.testToken : '.'));
      return;
    }

    if (body.kind === 'direct') {
      if (!source?.ready || source.id !== peer.id || n.links.get(peer.id)!==source || ttl !== 0) return;
      const key = peer.id + ':' + body.id;
      if (this.received.has(key) || this.received.size >= 32768) return;
      this.received.set(key, { expires: Date.now() + 90000 });
      this.notify({ from: peer.id, id: body.id, route: 'direct', live:true, payload: jsonPayload(body.payload) });
      return;
    }
    const test = body.kind === 'test' && uuid(body.token);
    if (!test && body.kind !== 'data') return;
    const route = !source ? 'bootstrap' : source.id === peer.id ? 'direct' : 'peer';
    const key = peer.id + ':' + body.id;
    let record = this.received.get(key);
    if (!record) {
      if (this.received.size >= 32768) return;
      const payload = test ? null : jsonPayload(body.payload);
      record = { key, route, expires: Date.now() + LIFETIME + 90000 };
      this.received.set(key, record);
      // Os recibos não incluem o conteúdo da mensagem recebida.
      try {
        record.saved = n.store.put('receipts', key, { ...record });
        await record.saved;
        delete record.saved;
      } catch (e) {
        this.received.delete(key);
        throw e;
      }
      n.log('Recebido de ' + peer.id.slice(0, 12) + ' via ' + routes[route] +
        (test ? ' • ZYPAY-TEST-' + body.token : '.'));
      if (!test) this.notify({ from: peer.id, id: body.id, route, live:false, payload });
    } else await record.saved;
    // Se o primeiro recibo se perdeu, confirmar novamente sem entregar duas vezes.
    if (record.lastRoute === route && Date.now() - record.replied < 1000) return;
    record.lastRoute = route;
    record.replied = Date.now();
    const ack = await encryptMessage(n.identity, peer, { kind: 'ack', id: body.id, route: record.route });
    if (n.closed) return;
    if (source?.send(frame(ack, route === 'direct' ? 0 : HOPS))) return;
    // Um servidor remoto lento não pode bloquear o processamento da caixa local.
    if (!source || !n.broadcast(frame(ack, HOPS), source)) void this.post(ack);
  }
}
