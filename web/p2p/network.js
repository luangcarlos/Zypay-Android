import { primary, installation, seeds, loopback } from './config.js';
import { endpoint, trustedEndpoint, Bootstrap } from './bootstrap.js';
import { Quality } from './quality.js';
import { advertise, verifyCard, encryptSignal, decryptSignal } from './protocol.js';
import { MAX_LINKS, MIN_LINKS, targets } from './topology.js';
import { Link } from './rtc.js';
import { Messages } from './messages.js';
import { Sessions } from './sessions.js';

const fresh = card => card && card.at >= Date.now() - 40000;

export class Network {
  constructor(store, publish, notify) {
    this.store = store;
    this.identity = store.identity;
    this.id = this.identity.id;
    this.logs = store.logs;
    this.cards = new Map(store.nodes.map(card => [card.id, card]));
    // O histórico inteiro continua consultável. Só presenças recentes entram
    // no cálculo recorrente da malha.
    this.recent = new Set(store.nodes.filter(fresh).map(card=>card.id));
    this.registered=store.nodeCount ?? this.cards.size;
    store.nodes=[];
    this.boots = new Set(store.boots.filter(url => trustedEndpoint(url, store.manual)));
    // Histórico para descoberta. O envio de dados ainda exige uma prova de serviço recente.
    this.verified = new Set((store.verified || []).filter(url => this.boots.has(url)));
    this.links = new Map();
    this.retry = new Map();
    this.waitingOffers = new Map();
    this.earlyIce = new Map();
    this.seen = new Map();
    this.publish = publish;
    this.quality = new Quality(store.quality);
    this.rtcAvailable = typeof RTCPeerConnection === 'function';
    this.messages = new Messages(this, notify);
    this.bootstrap = new Bootstrap(this);
    this.sessions = new Sessions(this);
    for (const url of [primary, ...seeds]) this.rememberBoot(url);
  }

  start() {
    this.log('Nó local ' + this.id.slice(0, 12) + ' iniciado.');
    if (!this.rtcAvailable) this.log('WebRTC indisponível. Mensagens pelo bootstrap PHP.');
    this.bootstrap.start();
    this.monitor = setInterval(() => {
      const now = Date.now();
      this.messages.prune();
      this.messages.resume();
      this.quality.flush(this);
      for (const [key, until] of this.seen) if (until < now) this.seen.delete(key);
      for (const [key,row] of this.earlyIce) if (row.until<=now || row.until>now+15000) this.earlyIce.delete(key);
      for (const [id, until] of this.retry) if (until < now) this.retry.delete(id);
      for (const link of this.links.values()) {
        if (link.ready) link.measure(now);
        if ((!link.opened && now > link.deadline) || (link.failedAt && now - link.failedAt > 9000)) link.drop();
      }
      if (this.links.size && this.card && this.bootstrap.enabled && this.bootstrap.state === 'offline') {
        this.contact(this.card.via).then(card => {
          if (this.bootstrap.state === 'offline' && this.bootstrap.enabled) this.announce(card);
        }).catch(() => {});
      }
      const active=this.activeIds();
      this.trimHistory();
      const plan=this.plan(active);
      this.reconcile(plan);
      this.sessions.tick(now,active,plan);
    }, 2000);
  }

  close() {
    this.quality.flush(this);
    this.closed = true;
    clearInterval(this.monitor);
    this.earlyIce.clear();
    clearTimeout(this.timer);
    this.messages.close();
    this.bootstrap.stop();
    for (const link of this.links.values()) link.drop(false);
    this.store.close();
  }

  save(table, key, value) {
    if (this.closed || this.storageFailed) return;
    this.store.put(table, key, value).catch(() => {
      this.storageFailed = true;
      this.log('Falha ao gravar no IndexedDB. Alterações novas ficarão apenas nesta sessão.');
    });
  }

  activeIds() {
    const active = [];
    const { state, url, roster = new Set(), collecting = new Set(), complete } = this.bootstrap;
    const windowMs = Math.max(40000, 25000 + Math.ceil(roster.size / 128) * 10000);
    const now=Date.now();
    for (const id of this.recent) {
      const card=this.cards.get(id);
      if (!card || (!this.links.get(id)?.ready && card.at < now-windowMs)) {
        this.recent.delete(id);
        continue;
      }
      if (!Number.isInteger(card.work) || this.quality.blocked(card.id) ||
          (!this.boots.has(card.via) && !this.bootstrap.neighbors.has(card.via) &&
           !trustedEndpoint(card.via, this.bootstrap.manual))) continue;
      // A saída confirmada pelo bootstrap local dispensa aguardar a expiração do anúncio.
      const local = state === 'online' && complete && card.via === url;
      const listed = roster.has(card.id) || collecting.has(card.id) ||
        this.bootstrap.bridge===id || (this.priority?.id===id && this.priority.until>now);
      // A presença de um mesmo nó pode chegar em outra página do ciclo atual.
      if (this.links.get(card.id)?.ready || (local ? listed && card.at > now - windowMs : fresh(card))) {
        active.push(card.id);
      }
    }
    return active;
  }

  // A janela de memória pode ser reduzida sem apagar nenhum registro do IndexedDB.
  trimHistory() {
    if (this.cards.size<=4096+this.recent.size+256) return;
    const pinned=new Set([...this.links.keys(),...this.sessions.rows.keys(),this.priority?.id,
      ...[...this.messages.outbox.values()].map(item=>item.to)]);
    for (const id of this.cards.keys()) {
      if (!this.recent.has(id) && !pinned.has(id)) this.cards.delete(id);
      if (this.cards.size<=4096+this.recent.size) break;
    }
  }

  async knownCard(id) {
    if (!/^[a-f0-9]{64}$/.test(id) || this.closed) return;
    if (this.cards.has(id) || this.cards.size===this.registered) return this.cards.get(id);
    const card=await this.store.storedNode(id);
    if (!this.closed && card?.id===id && !this.cards.has(id)) this.cards.set(id,card);
    return this.cards.get(id);
  }

  get state() {
    const connected = [...this.links.values()].filter(link => link.ready).map(link => link.id);
    const assisted = [...this.sessions.rows.keys()].filter(id => this.sessions.ready(id))
      .slice(0,MAX_LINKS-connected.length);
    return {
      id: this.id, host: this.bootstrap.url, preferred: this.bootstrap.preferred, status: this.bootstrap.state, enabled: this.bootstrap.enabled,
      bootstraps: [...this.boots], manual:[...this.bootstrap.manual], registered: this.registered, slots: this.links.size,
      active: this.activeIds(), connected, assisted, onlinePeers:[...connected,...assisted],
      checkedBootstraps: [...this.bootstrap.checked].filter(([, until]) => until > Date.now()).map(([url]) => url),
      pending: this.messages.outbox.size,
      quality: Object.fromEntries([...this.links.keys(), ...this.boots].map(id => [id, this.quality.rows.get(id)])),
      logs: this.logs.slice()
    };
  }

  changed() { if (!this.closed) this.publish(this.state); }

  log(text) {
    if (this.closed) return;
    this.logs.push('[' + new Date().toLocaleTimeString('pt-BR') + '] ' + text);
    if (this.logs.length > 300) this.logs.shift();
    this.save('local', 'logs', this.logs);
    this.changed();
  }

  command(action, url) {
    if (action === 'preferPeer') {
      if (!/^[0-9a-f]{64}$/.test(url) || url===this.id || !this.bootstrap.enabled || this.closed) return;
      this.priority = { id: url, until: Date.now() + 90000 };
      if (fresh(this.cards.get(url))) this.reserve(url, this.plan().preferred)?.negotiate();
      else this.locate(url).then(()=>this.reconcile()).catch(()=>{});
      return;
    }
    if (action === 'clear') {
      this.logs.length = 0;
      this.save('local', 'logs', []);
      this.changed();
    } else if (action === 'connect') {
      this.bootstrap.start(url || primary, true);
    } else if (action === 'disconnect') {
      this.bootstrap.stop();
      this.log('Bootstrap pausado manualmente.');
    } else if (action === 'send') {
      const { onlinePeers, active } = this.state;
      const targets = [...new Set([...onlinePeers, ...active])].slice(0, MAX_LINKS);
      if (!targets.length) return this.log('Nenhum nó ativo para o teste.');
      const token = crypto.randomUUID();
      this.log('Teste iniciado para ' + targets.length + ' nó(s). ZYPAY-TEST-' + token);
      for (const id of targets) {
        this.messages.send(id, { kind: 'test', token }).catch(e => this.log(id.slice(0, 12) + ' • ' + e.message));
      }
    } else if (action === 'wake') {
      if (this.bootstrap.enabled && this.bootstrap.state === 'offline') this.bootstrap.start();
      else this.bootstrap.wake();
      for (const link of this.links.values()) if (link.ready) link.measure(Date.now());
      this.reconcile();
      this.changed();
    }
  }

  broadcast(message, except) {
    let count = 0;
    for (const link of this.links.values()) {
      if (link !== except && link.send(message)) count++;
    }
    return count;
  }

  // Encaminhar primeiro pelos melhores vizinhos. O recibo pode dispensar as cópias adicionais.
  relay(message, except, pending) {
    const links = this.quality.rank([...this.links.keys()]).map(id => this.links.get(id))
      .filter(link => link.ready && link !== except);
    if (!links.length) return false;
    const first = links.shift();
    if (!first.send(message)) return this.broadcast(message, except);
    if (links.length) setTimeout(() => {
      if (!this.closed && pending()) for (const link of links) link.send(message);
    }, 180);
    return true;
  }

  rememberBoot(value, source) {
    const url = endpoint(value);
    if (!url || this.boots.has(url) || !trustedEndpoint(url, this.bootstrap.manual)) return;
    if (this.boots.size >= 64 && ![primary, ...seeds, this.bootstrap.selected].includes(url)) return;
    // No XAMPP local, nomes de pasta com outra capitalização apontam para o mesmo arquivo.
    if (loopback(location.hostname) && this.boots.has(installation) && url.toLowerCase() === installation.toLowerCase()) return;
    this.boots.add(url);
    this.save('bootstraps', url, { discovered: Date.now() });
    if (this.bootstrap.checked.has(url)) this.validated(url, source);
    this.log('Bootstrap registrado. ' + url);
  }

  validated(url, source) {
    if (this.closed || !this.boots.has(url) || this.verified.has(url)) return;
    this.verified.add(url);
    this.save('local', 'verified', [...this.verified]);
    this.broadcast({ type: 'directory', cards: [], boots: [url] }, source);
  }

  // Consulta pontual de uma contraparte, sem baixar o diretório de outro grupo.
  async locate(id) {
    const b=this.bootstrap;
    if (this.closed || b.state!=='online' || !this.card || !/^[a-f0-9]{64}$/.test(id) || id===this.id) return;
    if (this.lookup?.id===id && this.lookup.session===b.session) return this.lookup.pending;
    const session=b.session;
    const pending=b.request(b.url,'directory',{find:id},b.controller.signal).then(async ({found})=>{
      if (this.closed || session!==b.session || found?.id!==id || found.via!==b.url) return;
      await this.learn([found]);
      return this.cards.get(id);
    }).finally(()=>{ if (this.lookup?.pending===pending) this.lookup=null; });
    this.lookup={id,session,pending};
    return pending;
  }

  async contact(via) {
    if (this.card?.via === via && Date.now() - this.card.at < 12000) return this.card;
    return advertise(this.identity, via);
  }

  announce(card) {
    if (this.closed || this.card === card) return;
    this.card = card;
    this.broadcast({ type: 'directory', cards: [card], boots: [] });
  }

  async learn(entries, source) {
    const updates = [];
    let changed = false;
    for (const entry of entries) {
      if (this.closed || (source && !source.current())) return;
      if (!entry || entry.id === this.id || this.cards.get(entry.id)?.at >= entry.at ||
          typeof entry.via !== 'string' || endpoint(entry.via) !== entry.via) continue;
      const card = await verifyCard(entry).catch(() => null);
      if (this.closed) return;
      if (!card) {
        if (source) source.violation();
        continue;
      }
      if (!this.cards.has(card.id) && this.cards.size<this.registered) await this.knownCard(card.id);
      if (this.closed) return;
      const old = this.cards.get(card.id);
      if (old && (old.at >= card.at || old.dh !== card.dh)) continue;
      if (!old) this.registered++;
      this.cards.set(card.id, card);
      if (fresh(card)) this.recent.add(card.id);
      if (!old || old.via !== card.via || !fresh(old)) changed = true;
      // A atividade expira em memória. O registro permanente não precisa de escrita a cada pulso.
      if (!old || !Number.isInteger(old.work) || old.via !== card.via) this.save('nodes', card.id, card);
      this.rememberBoot(card.via, source);
      // Evitar inundar toda a malha com cada renovação de presença do mesmo servidor.
      if (!(this.bootstrap.grouped && card.via===this.bootstrap.url && source) &&
          (!old || old.via !== card.via || card.via !== this.bootstrap.url || this.bootstrap.state !== 'online') &&
          this.verified.has(card.via)) updates.push(card);
    }
    if (!updates.length && !changed) return;
    while (updates.length) this.broadcast({ type: 'directory', cards: updates.splice(0, 16), boots: [] }, source);
    this.changed();
    this.schedule();
  }

  async receive(link, msg) {
    if (msg.type === 'directory' && Array.isArray(msg.cards) && msg.cards.length <= 16 &&
        Array.isArray(msg.boots) && msg.boots.length <= 16) {
      for (const url of msg.boots) this.rememberBoot(url, link);
      await this.learn(msg.cards, link);
    } else if (msg.type === 'message') {
      await this.messages.receive(msg.packet, link, msg.ttl);
    } else if (msg.type === 'relay' && Number.isInteger(msg.ttl) && msg.ttl >= 0 && msg.ttl <= 8) {
      await this.receiveSignal(msg.packet, link, msg.ttl);
    }
  }

  negotiating() { return [...this.links.values()].some(link => !link.opened); }

  schedule() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reconcile(), 180);
  }

  plan(active=this.activeIds()) {
    const members=new Set([...active,...this.links.keys()]);
    const {bridge}=this.bootstrap;
    const cross=bridge && members.delete(bridge);
    const plan = targets(this.id, members, this.bootstrap.compact);
    const prefer=id=>{
      if (!plan.preferred.has(id) && plan.preferred.size >= MAX_LINKS) {
        const other = [...plan.preferred].at(-1);
        plan.preferred.delete(other);
        plan.reserve.add(other);
      }
      plan.preferred.add(id);
      plan.reserve.delete(id);
    };
    if (cross) prefer(bridge);
    if (this.priority?.until > Date.now() && this.cards.has(this.priority.id)) prefer(this.priority.id);
    return plan;
  }

  // As cinco vagas incluem ofertas e respostas em andamento. Nunca criamos um
  // RTCPeerConnection antes de reservar capacidade dos dois tipos de negociação.
  reserve(id, preferred, ticket) {
    if (!this.rtcAvailable || this.links.has(id) || this.closed || this.quality.blocked(id)) return;
    if (this.links.size >= MAX_LINKS) {
      if (!preferred.has(id)) return;
      const spare = this.links.get(this.quality.rank([...this.links.keys()].filter(key => !preferred.has(key))).at(-1));
      if (!spare) return;
      spare.drop(false);
    }
    let link;
    try {
      link = new Link(this, id, ticket);
    } catch {
      // A política do navegador pode expor a API mas impedir a abertura do canal.
      this.retry.set(id, Date.now() + 30000);
      this.log('Não foi possível abrir WebRTC com ' + id.slice(0, 12) + '. Retransmissão disponível.');
      return;
    }
    this.links.set(id, link);
    this.changed();
    return link;
  }

  reconcile(existing) {
    if (this.closed || !this.rtcAvailable || !this.card || !this.bootstrap.enabled) return;
    const { preferred, reserve } = existing || this.plan();
    // O menor ID inicia primeiro. Se a oferta nunca chegar, o outro lado
    // também pode abrir a negociação, mesmo numa rede de apenas dois nós.
    const now=Date.now();
    for (const id of this.waitingOffers.keys())
      if (!preferred.has(id) || this.links.has(id)) this.waitingOffers.delete(id);
    for (const id of preferred) {
      if (this.retry.has(id) || this.links.has(id)) continue;
      if (this.id > id) {
        if (!this.waitingOffers.has(id)) this.waitingOffers.set(id,now+14000);
        if (this.waitingOffers.get(id)>now) continue;
        this.waitingOffers.delete(id);
      }
      this.reserve(id, preferred)?.negotiate();
    }
    // Se um vizinho falha, procurar um substituto antes da próxima tentativa.
    const missing = [...preferred].some(id => this.retry.has(id));
    if (missing || (this.links.size < MIN_LINKS && this.waitingSince && Date.now() - this.waitingSince > 9000)) {
      for (const id of this.quality.rank([...reserve])) {
        if (this.links.size >= MAX_LINKS) break;
        if (this.retry.has(id) || this.links.has(id)) continue;
        this.reserve(id, preferred)?.negotiate();
        break;
      }
    }
    if (this.links.size >= MIN_LINKS || !reserve.size) this.waitingSince = 0;
    else this.waitingSince ||= Date.now();
  }

  async signal(id, description) {
    const peer = this.cards.get(id);
    const packet = await encryptSignal(this.identity, peer, description);
    if (this.closed) return;
    try {
      if (!this.bootstrap.enabled || (peer.via === this.bootstrap.url && this.bootstrap.state !== 'online')) throw Error();
      await this.bootstrap.request(peer.via, 'signal', { packet }, this.bootstrap.controller.signal);
    } catch {
      // Caminho alternativo durante uma indisponibilidade do serviço de sinalização.
      if (!this.broadcast({ type: 'relay', ttl: 8, packet })) throw Error('Sem rota');
    }
  }

  async receiveSignal(packet, source, ttl = 0) {
    if (!this.rtcAvailable || !packet || this.closed || !this.bootstrap.enabled || packet.from === this.id ||
        typeof packet.iv !== 'string' || packet.iv.length !== 16 || !Number.isSafeInteger(packet.at) ||
        Math.abs(Date.now() - packet.at) > 45000 || !this.cards.has(packet.from)) return;
    const tag = packet.from + ':' + packet.iv;
    if (this.seen.has(tag) || this.seen.size >= 4096) return;
    this.seen.set(tag, Date.now() + 95000);
    if (packet.to !== this.id) {
      if (source && ttl && this.cards.has(packet.to)) {
        const message = { type: 'relay', packet, ttl: ttl - 1 };
        if (!this.links.get(packet.to)?.send(message)) this.broadcast(message, source);
      }
      return;
    }
    const id = packet.from;
    const { type, ticket, sdp } = await decryptSignal(this.identity, this.cards.get(id), packet);
    if (this.closed || !this.bootstrap.enabled || typeof ticket !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(ticket) || typeof sdp !== 'string' || sdp.length > 23000) return;
    const link = this.links.get(id);
    if (type === 'ice') {
      if (link?.ticket===ticket) return link.addCandidates(sdp);
      // Candidatos antes da oferta. Limites por origem, sessão, ticket e tempo.
      if (link?.opened || this.quality.blocked(id) || sdp.length>16000 ||
          (!this.earlyIce.has(id) && this.earlyIce.size>=16)) return;
      let row=this.earlyIce.get(id);
      if (!row || row.ticket!==ticket || row.until<=Date.now()) {
        row={ticket,session:this.bootstrap.session,until:Date.now()+15000,batches:new Set()};
        this.earlyIce.set(id,row);
      }
      if (row.batches.size<3) row.batches.add(sdp);
    } else if (type === 'answer' && link?.ticket===ticket) {
      await link.answer(sdp);
    } else if (type === 'offer') {
      if (link) {
        if (link.ticket === ticket && link.pc.localDescription?.type==='answer') link.repeat();
        if (link.opened || link.ticket === ticket || this.id < id) return;
        link.drop(false);
      }
      const { preferred } = this.plan();
      const next=this.reserve(id,preferred,ticket);
      if (!next) return;
      const row=this.earlyIce.get(id);
      this.earlyIce.delete(id);
      if (row?.ticket===ticket && row.session===this.bootstrap.session && row.until>Date.now()) {
        for (const raw of row.batches) {
          try {next.addCandidates(raw);} catch {next.violation();}
        }
      }
      if (next.current()) next.negotiate(sdp);
    }
  }
}
