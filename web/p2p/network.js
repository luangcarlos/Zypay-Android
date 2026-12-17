import { primary, installation, seeds, loopback } from './config.js';
import { endpoint, trustedEndpoint, Bootstrap } from './bootstrap.js';
import { Quality } from './quality.js';
import { advertise, verifyCard, encryptSignal, decryptSignal, strongWork, strongIdentityWork } from './protocol.js';
import { MAX_LINKS, MIN_LINKS, targets } from './topology.js';
import { responsible } from './dht.js';
import { Link } from './rtc.js';
import { Messages } from './messages.js';
import { Sessions } from './sessions.js';
import { FRESH_MS, Ages, Bucket, budget, remember, diversify, chooseAnchors, siteOf, MAX_FEDERATED, MAX_PER_SITE,
  MAX_YOUNG_LINKS } from './defense.js';

const RING_TTL = 3;
// Fase 3: nós podem morar em bootstraps divulgados e verificados há 24 h (decidido pelo Luan em 17/12/2026).
const HOME_FEDERATED = true, SETTLED_MS = 86400000;
const fresh = card => card && card.at >= Date.now() - FRESH_MS;
const ATTESTED_MS = 300000;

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
    // Bootstraps divulgados pela rede e verificados por este dispositivo (desafio,
    // versão e carteira de comissão). Nunca recebem a credencial do Asaas.
    this.federated = new Map((Array.isArray(store.federated) ? store.federated : [])
      .filter(row => Array.isArray(row) && endpoint(row[0]) === row[0] && !trustedEndpoint(row[0], store.manual))
      .slice(-MAX_FEDERATED).map(([url, at]) => [url, { at: Number(at) || Date.now(), site: siteOf(url), failures: 0 }]));
    this.candidates = new Map();
    this.banned = new Map();
    this.boots = new Set(store.boots.filter(url => trustedEndpoint(url, store.manual) || this.federated.has(url)));
    // Idade local, âncoras e atestação de presença pelos próprios bootstraps.
    this.ages = new Ages(store.ages);
    this.anchors = (Array.isArray(store.anchors) ? store.anchors : []).filter(id => /^[a-f0-9]{64}$/.test(id)).slice(0, 2);
    this.attested = new Map();
    this.attesting = new Map();
    this.attestBudget = new Bucket(20, 20 / 60);
    this.attestFlight = 0;
    this.serverSource = { id: 'bootstrap' };
    // Histórico para descoberta. O envio de dados ainda exige uma prova de serviço recente.
    this.verified = new Set((store.verified || []).filter(url => this.boots.has(url)));
    this.links = new Map();
    this.retry = new Map();
    this.waitingOffers = new Map();
    this.earlyIce = new Map();
    this.seen = new Map();
    this.rings = new Map();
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
    // Depois da primeira conexão, para não disputar CPU com a negociação inicial.
    if (!strongWork(this.id, this.identity.work)) this.workTimer = setTimeout(() => this.upgradeWork(), 20000);
    this.monitor = setInterval(() => {
      const now = Date.now();
      this.messages.prune();
      this.messages.resume();
      this.quality.flush(this);
      this.ages.flush(this);
      for (const [key, until] of this.seen) if (until < now) this.seen.delete(key);
      for (const [id, until] of this.attested) if (until < now) this.attested.delete(id);
      for (const [url, until] of this.banned) if (until < now) this.banned.delete(url);
      this.tryCandidate(now);
      this.attestNext(now);
      if (!(this.nextAnchor > now)) this.updateAnchors(now);
      if (this.bootstrap.state === 'online') this.publishIndex(now).catch(() => {});
      if (this.bootstrap.state === 'online' && !(this.nextHome > now)) this.chooseHome(now).catch(() => {});
      for (const [key,row] of this.earlyIce) if (row.until<=now || row.until>now+15000) this.earlyIce.delete(key);
      for (const [id, until] of this.retry) if (until < now) this.retry.delete(id);
      for (const link of this.links.values()) {
        if (link.ready) link.measure(now);
        // Durante o reinício ICE, aguardar a resposta pela sinalização antes de descartar.
        if ((!link.opened && now > link.deadline) || (link.failedAt && now - link.failedAt > (link.restarting ? 20000 : 9000))) link.drop();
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

  // Identidades com a prova provisória de 12 bits calculam a definitiva em segundo
  // plano. Até concluir, os outros nós a tratam como identidade fraca.
  async upgradeWork() {
    this.workAbort = new AbortController();
    const started = Date.now();
    this.log('Preparando a prova de trabalho da identidade em segundo plano.');
    try {
      const work = await strongIdentityWork(this.id, this.workAbort.signal);
      if (this.closed || !strongWork(this.id, work)) return;
      this.identity.work = work;
      await this.store.put('local', 'identity', this.identity);
      // O próximo anúncio já leva a prova nova.
      if (this.card) this.card = { ...this.card, at: 0 };
      this.log('Prova de trabalho concluída em ' + Math.round((Date.now() - started) / 1000) + ' s.');
    } catch {}
  }

  close() {
    clearTimeout(this.workTimer);
    this.workAbort?.abort();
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
    const windowMs = Math.max(FRESH_MS, 25000 + Math.ceil(roster.size / 128) * 10000);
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
      const ready = this.links.get(card.id)?.ready;
      // A saída confirmada pelo bootstrap local dispensa aguardar a expiração do anúncio.
      const local = state === 'online' && complete && card.via === url;
      const listed = roster.has(card.id) || collecting.has(card.id) ||
        this.bootstrap.bridge===id || (this.priority?.id===id && this.priority.until>now);
      // A presença de um mesmo nó pode chegar em outra página do ciclo atual.
      // Um anúncio recebido só de outros nós precisa ser confirmado pelo bootstrap que
      // ele declara. Identidades inventadas por um vizinho não entram no anel (Eclipse).
      const vouched = this.attested.get(card.id) > now || state !== 'online' || this.bootstrap.bridge === id ||
        (this.priority?.id === id && this.priority.until > now);
      if (ready || (local ? listed && card.at > now - windowMs : fresh(card) && vouched)) {
        active.push(card.id);
      } else if (!local && fresh(card) && !vouched) remember(this.attesting, card.id, card.via, 256);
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
      bootstraps: [...this.boots], manual:[...this.bootstrap.manual], federated:[...this.federated.keys()],
      peers: Object.fromEntries([...connected, ...assisted].map(id => [id, {
        via: this.cards.get(id)?.via ?? null, age: this.ages.age(id), weak: !strongWork(id, this.cards.get(id)?.work) }])),
      strongWork: strongWork(this.id, this.identity.work), quiet: this.quiet(), registered: this.registered, slots: this.links.size,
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
    if (!url || this.boots.has(url)) return;
    if (!trustedEndpoint(url, this.bootstrap.manual)) return this.propose(url, source);
    if (this.boots.size >= 64 && ![primary, ...seeds, this.bootstrap.selected].includes(url)) return;
    // No XAMPP local, nomes de pasta com outra capitalização apontam para o mesmo arquivo.
    if (loopback(location.hostname) && this.boots.has(installation) && url.toLowerCase() === installation.toLowerCase()) return;
    this.boots.add(url);
    this.save('bootstraps', url, { discovered: Date.now() });
    if (this.bootstrap.checked.has(url)) this.validated(url, source);
    this.log('Bootstrap registrado. ' + url);
  }

  // Endereço desconhecido anunciado por um par. Entra numa fila limitada e só é
  // usado depois de responder ao desafio com a mesma versão e a mesma comissão.
  propose(url, source) {
    const now = Date.now();
    if (!source || this.closed || this.candidates.has(url) || this.banned.get(url) > now ||
        this.candidates.size >= 16 || !budget(source, 'boots', 1, now)) return;
    const { hostname, port } = new URL(url);
    if (!loopback(hostname) && (port || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(hostname))) return;
    this.candidates.set(url, { at: now, from: source.id });
  }

  // Uma sondagem por vez, no máximo a cada 20 segundos. Evita que anúncios falsos
  // transformem os clientes em geradores de tráfego contra terceiros.
  tryCandidate(now = Date.now()) {
    if (this.closed || this.probingCandidate || this.nextCandidate > now || !this.bootstrap.enabled) return;
    const url = this.candidates.keys().next().value;
    if (!url) return;
    this.nextCandidate = now + 20000;
    this.probingCandidate = true;
    this.bootstrap.probe(url).then(() => this.admit(url)).catch(() => this.banned.set(url, Date.now() + 3600000))
      .finally(() => { this.candidates.delete(url); this.probingCandidate = false; });
  }

  admit(url) {
    if (this.closed || this.boots.has(url)) return;
    const site = siteOf(url);
    if ([...this.federated.values()].filter(row => row.site === site).length >= MAX_PER_SITE) return;
    if (this.federated.size >= MAX_FEDERATED) {
      const [oldest] = [...this.federated].filter(([other]) => other !== this.bootstrap.url).sort((a, b) => a[1].at - b[1].at)[0] || [];
      if (!oldest) return;
      this.forget(oldest);
    }
    this.federated.set(url, { at: Date.now(), site, failures: 0 });
    this.saveFederated();
    this.boots.add(url);
    this.save('bootstraps', url, { discovered: Date.now(), federated: true });
    this.log('Bootstrap divulgado pela rede verificado. ' + url);
    this.validated(url);
  }

  forget(url) {
    if (!this.federated.delete(url)) return;
    this.saveFederated();
    this.boots.delete(url);
    this.verified.delete(url);
    this.save('bootstraps', url, undefined);
    this.save('local', 'verified', [...this.verified]);
    this.log('Bootstrap divulgado removido após falhas. ' + url);
  }

  saveFederated() { this.save('local', 'federated', [...this.federated].map(([url, row]) => [url, row.at])); }

  // Falhas repetidas de um bootstrap divulgado o retiram da lista local.
  bootFailed(url) {
    const row = this.federated.get(url);
    if (row && ++row.failures >= 3 && url !== this.bootstrap.url) this.forget(url);
  }

  bootWorked(url) {
    const row = this.federated.get(url);
    if (row) { row.failures = 0; row.at = Date.now(); }
  }

  attest(id) { this.attested.set(id, Date.now() + ATTESTED_MS); this.attesting.delete(id); }

  // Consulta pontual ao bootstrap declarado no anúncio, com cota por minuto.
  attestNext(now = Date.now()) {
    const b = this.bootstrap;
    if (this.closed || b.state !== 'online' || !this.card) return;
    for (const [id, via] of this.attesting) {
      if (this.attestFlight >= 2) break;
      const card = this.cards.get(id);
      if (!card || !fresh(card) || card.via !== via || this.attested.get(id) > now ||
          !(via === b.url || this.boots.has(via) || b.neighbors.has(via))) {
        this.attesting.delete(id);
        continue;
      }
      if (!this.attestBudget.take(1, now)) break;
      this.attesting.delete(id);
      this.attestFlight++;
      const signal = b.controller.signal;
      b.request(via, 'directory', { find: id }, signal).then(async ({ found }) => {
        if (!this.closed && !signal.aborted && found?.id === id && found.via === via) await this.learn([found]);
      }).catch(() => {}).finally(() => this.attestFlight--);
    }
  }

  updateAnchors(now = Date.now()) {
    this.nextAnchor = now + 60000;
    const next = chooseAnchors(this.links, { ages: this.ages, quality: this.quality, now });
    if (!next.length || next.join() === this.anchors.join()) return;
    this.anchors = next;
    this.save('local', 'anchors', next);
  }

  // Identidade jovem, com prova de trabalho provisória ou anunciada por um bootstrap
  // divulgado, que o usuário não escolheu.
  risky(id, now = Date.now()) {
    const card = this.cards.get(id), via = card?.via;
    const row = via && this.federated.get(via);
    return this.ages.young(id, now) || (!!row && !(row.at <= now - SETTLED_MS)) || !strongWork(id, card?.work);
  }

  validated(url, source) {
    if (this.closed || !this.boots.has(url) || this.verified.has(url)) return;
    this.verified.add(url);
    this.save('local', 'verified', [...this.verified]);
    this.broadcast({ type: 'directory', cards: [], boots: [url] }, source);
  }

  // Bootstraps conhecidos e já aceitos para consultas: os do usuário e os divulgados verificados.
  knownBoots() {
    const b = this.bootstrap;
    return [...new Set([b.url, ...this.boots, ...this.federated.keys()])].filter(Boolean);
  }

  // Busca de uma contraparte por ID (fase 2): o próprio bootstrap e os 3 responsáveis pela faixa
  // do ID, em paralelo. Só vale um anúncio assinado pelo próprio nó e servido pelo bootstrap que
  // ele declara. Um bootstrap responsável só indica o endereço; um que minta ou omita é coberto
  // pelos outros dois.
  async locate(id) {
    const b=this.bootstrap;
    if (this.closed || b.state!=='online' || !this.card || !/^[a-f0-9]{64}$/.test(id) || id===this.id) return;
    if (this.lookup?.id===id && this.lookup.session===b.session) return this.lookup.pending;
    const session=b.session, signal=b.controller.signal;
    const ask = async url => {
      const { found, home } = await b.request(url, 'directory', { find: id }, signal);
      if (this.closed || session !== b.session) return null;
      if (found?.id === id && found.via === url) {
        await this.learn([found], undefined, true);
        return this.cards.get(id)?.via === url ? this.cards.get(id) : null;
      }
      return typeof home === 'string' && endpoint(home) === home ? home : null;
    };
    const pending=(async()=>{
      const targets=[b.url, ...(await responsible(id, this.knownBoots()))];
      const answers=await Promise.allSettled([...new Set(targets)].map(ask));
      const values=answers.map(a=>a.status==='fulfilled'?a.value:null);
      const card=values.find(v=>v && typeof v==='object');
      if (card) return card;
      // O índice apontou o bootstrap do nó: só consultá-lo se ele já for conhecido e aceito.
      const known=new Set(this.knownBoots());
      for (const home of new Set(values.filter(v=>typeof v==='string'))) {
        if (!known.has(home) && !b.federation(home)) { this.rememberBoot(home, this.serverSource); continue; }
        const found=await ask(home).catch(()=>null);
        if (found && typeof found==='object') return found;
      }
    })().finally(()=>{ if (this.lookup?.pending===pending) this.lookup=null; });
    this.lookup={id,session,pending};
    return pending;
  }

  // Bootstraps onde este nó pode morar (fase 3): os confiáveis do usuário e, para dividir a carga,
  // os divulgados pela rede que respondem ao desafio há pelo menos 24 horas. Só presença e caixa
  // postal: o Asaas continua restrito aos confiáveis.
  homeCandidates(now = Date.now()) {
    const b = this.bootstrap;
    // Só os que já responderam ao desafio neste aparelho.
    const trusted = [primary, installation, ...b.manual].filter(url => url && endpoint(url) === url &&
      (url === b.url || this.verified.has(url)));
    const aged = HOME_FEDERATED ? [...this.federated].filter(([, row]) => row.at <= now - SETTLED_MS &&
      !(row.failures > 0)).map(([url]) => url) : [];
    return [...new Set([...trusted, ...aged])];
  }

  // Sem escolha explícita do usuário, mora no candidato mais próximo do próprio ID.
  // A troca acontece pela volta ao preferido que o cliente já faz; falhas levam de volta aos confiáveis.
  async chooseHome(now = Date.now()) {
    const b = this.bootstrap;
    this.nextHome = now + 600000;
    if (b.explicit || this.closed) return;
    const candidates = this.homeCandidates(now);
    // Com um único candidato não há carga a dividir: mantém o padrão.
    if (candidates.length < 2) return;
    const [home] = await responsible(this.id, candidates, 1);
    if (!home || home === b.preferred) return;
    b.preferred = home;
    b.nextReturn = 0;
    this.log('Bootstrap de casa pela faixa do ID. ' + home);
  }

  // Publica no índice dos bootstraps responsáveis pela própria faixa em qual bootstrap este nó está.
  // Uma vez a cada 10 minutos (e ao trocar de bootstrap), cerca de 0,3 requisição por minuto.
  async publishIndex(now = Date.now()) {
    const b = this.bootstrap;
    if (this.closed || b.state !== 'online' || !this.card || this.card.via !== b.url) return;
    if (this.published?.via === b.url && this.published.until > now) return;
    this.published = { via: b.url, until: now + 600000 };
    const signal = b.controller.signal;
    for (const url of await responsible(this.id, this.knownBoots())) {
      if (url === b.url) continue;
      b.request(url, 'publish', {}, signal).catch(() => {});
    }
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

  // Sem origem, os anúncios vieram de um bootstrap e contam como presença atestada.
  async learn(entries, source, attest = !source) {
    const updates = [];
    let changed = false;
    for (const entry of entries) {
      if (this.closed || (source && !source.current())) return;
      if (!entry || entry.id === this.id || typeof entry.via !== 'string' || endpoint(entry.via) !== entry.via) continue;
      const known = this.cards.get(entry.id);
      if (known?.at >= entry.at) {
        if (attest && known.at === entry.at && known.proof === entry.proof) this.attest(entry.id);
        continue;
      }
      // Cotas por vizinho: verificações de assinatura e identidades nunca vistas.
      if (source && (!budget(source, 'cards') || (!known && !budget(source, 'fresh')))) break;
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
      this.ages.seen(card.id);
      if (attest) this.attest(card.id);
      if (fresh(card)) this.recent.add(card.id);
      if (!old || old.via !== card.via || !fresh(old)) changed = true;
      // A atividade expira em memória. O registro permanente não precisa de escrita a cada pulso.
      if (!old || !Number.isInteger(old.work) || old.via !== card.via) this.save('nodes', card.id, card);
      // Um anúncio entregue pelo próprio bootstrap também pode revelar um servidor novo,
      // por exemplo quando o remetente de uma sinalização usa outro bootstrap.
      this.rememberBoot(card.via, source || (attest ? this.serverSource : undefined));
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
    } else if (msg.type === 'ring' && Number.isInteger(msg.ttl) && msg.ttl >= 0 && msg.ttl <= RING_TTL &&
        typeof msg.to === 'string' && /^[a-f0-9]{64}$/.test(msg.to)) {
      this.receiveRing(msg.to, link, msg.ttl);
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
    const pinned = new Set();
    if (cross) { prefer(bridge); pinned.add(bridge); }
    if (this.priority?.until > Date.now() && this.cards.has(this.priority.id)) {
      prefer(this.priority.id);
      pinned.add(this.priority.id);
    }
    return diversify(plan, { ages: this.ages, quality: this.quality, risky: id => this.risky(id),
      anchors: this.anchors, pinned, active: members, max: MAX_LINKS });
  }

  // As cinco vagas incluem ofertas e respostas em andamento. Nunca criamos um
  // RTCPeerConnection antes de reservar capacidade dos dois tipos de negociação.
  reserve(id, preferred, ticket) {
    if (!this.rtcAvailable || this.links.has(id) || this.closed || this.quality.blocked(id)) return;
    // Vagas para identidades suspeitas são limitadas mesmo com capacidade livre.
    if (!preferred.has(id) && this.links.size >= MIN_LINKS && this.risky(id) &&
        [...this.links.keys()].filter(other => this.risky(other)).length >= MAX_YOUNG_LINKS) return;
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
        if (!this.waitingOffers.has(id)) this.waitingOffers.set(id,now+9000);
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

  // Modo silencioso: com 3 canais prontos e nada em negociação, o bootstrap é consultado a cada ~30 s.
  quiet(now = Date.now()) {
    let ready = 0;
    for (const link of this.links.values()) if (link.ready) ready++;
    const s = this.sessions;
    return ready >= MIN_LINKS && !this.waitingSince && !this.messages.pending.size && !this.negotiating() &&
      !s.negotiating() && !s.rows.size && !(s.busyUntil > now);
  }

  // Campainha: avisa pela malha que há algo na caixa postal do destino. Não leva conteúdo;
  // o destino só antecipa a próxima consulta ao próprio bootstrap (no máximo uma a cada 2 s).
  ring(to) {
    if (this.closed || !this.cards.has(to)) return;
    remember(this.rings, to + ':' + Math.floor(Date.now() / 2000), Date.now() + 5000, 4096);
    const direct = this.links.get(to);
    if (direct?.ready && direct.send({ type: 'ring', to, ttl: 0 })) return;
    this.broadcast({ type: 'ring', to, ttl: RING_TTL });
  }

  receiveRing(to, source, ttl) {
    if (to === this.id) return this.bootstrap.wake();
    const now = Date.now();
    if (!ttl || !this.cards.has(to) || !budget(source, 'ring') ||
        !remember(this.rings, to + ':' + Math.floor(now / 2000), now + 5000, 4096)) return;
    const message = { type: 'ring', to, ttl: ttl - 1 };
    const direct = this.links.get(to);
    if (!(direct?.ready && direct.send({ ...message, ttl: 0 }))) this.broadcast(message, source);
  }

  async signal(id, description) {
    const peer = this.cards.get(id);
    const packet = await encryptSignal(this.identity, peer, description);
    if (this.closed) return;
    try {
      if (!this.bootstrap.enabled || (peer.via === this.bootstrap.url && this.bootstrap.state !== 'online')) throw Error();
      // Vizinho direto primeiro. Senão, a oferta fica no bootstrap e a campainha acorda o destino.
      const direct = this.links.get(id);
      if (direct?.ready && direct.send({ type: 'relay', ttl: 0, packet })) return;
      await this.bootstrap.request(peer.via, 'signal', { packet }, this.bootstrap.controller.signal);
      this.ring(id);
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
    if (!remember(this.seen, tag, Date.now() + 95000, 4096)) return;
    if (packet.to !== this.id) {
      // Cota de encaminhamento por vizinho. Um par não amplia tráfego pela malha.
      if (source && ttl && this.cards.has(packet.to) && !this.quality.blocked(packet.from) && budget(source, 'relay')) {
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
    } else if (type === 'restart' && link?.ticket===ticket && link.opened) {
      await link.restartAnswer(sdp);
    } else if (type === 'restart-answer' && link?.ticket===ticket && link.opened) {
      await link.restartDone(sdp);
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
