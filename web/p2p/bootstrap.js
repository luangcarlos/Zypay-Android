import { primary, installation, retired, loopback, seeds, trustedOrigins } from './config.js';
import { signedRequest } from './protocol.js';
import { MIN_LINKS } from './topology.js';
import { localRelease } from '../payments/release.js';
import { commissionAddress } from '../payments/rules.js';
import { inbound } from '../pwa/filter.js';

export function endpoint(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    const u = new URL(value);
    if (retired(u.href) || u.username || u.password || u.search || u.hash || u.href.includes('?') || u.href.includes('#')) return null;
    if (u.pathname === '/') u.pathname = '/p2p/bootstrap.php';
    if (!/^\/(?:[\w.~-]+\/)*bootstrap\.php$/.test(u.pathname)) return null;
    if (u.origin !== location.origin && !loopback(u.hostname) &&
        (!u.hostname.includes('.') || /(?:\.local|\.internal|\.localhost|\.)$/.test(u.hostname) ||
         /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(u.hostname))) return null;
    const local = loopback(u.hostname) && loopback(location.hostname);
    if (loopback(u.hostname) && !local) return null;
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
    return u.href.length <= 512 ? u.href : null;
  } catch { return null; }
}

// Intervalo de sincronização de um nó com 3 canais WebRTC prontos e nada pendente.
// Mensagens e ofertas para ele chegam pela malha ou acordam a consulta pela campainha.
export const QUIET_MS = 30000;

const options = body => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer'
});

export function trustedEndpoint(value, manual = []) {
  if (endpoint(value) !== value || !value) return false;
  const u = new URL(value);
  if (value === primary || seeds.includes(value) || manual.includes(value)) return true;
  if (loopback(u.hostname)) {
    return u.hostname === location.hostname && u.protocol === location.protocol &&
      u.pathname.toLowerCase() === new URL(installation).pathname.toLowerCase();
  }
  return u.origin === location.origin || trustedOrigins.includes(u.origin);
}

export class Bootstrap {
  constructor(node) {
    this.node = node;
    this.enabled = false;
    this.manual = (node.store.manual || []).filter(url=>endpoint(url)===url);
    this.preferred = endpoint(node.store.preferred) || primary;
    // Sem escolha do usuário, o bootstrap de casa é o mais próximo do ID (fase 3, divisão de carga).
    this.explicit = !!endpoint(node.store.preferred);
    this.url = this.preferred;
    this.nextReturn = 0;
    this.checked = new Map();
    this.probes = new Map();
    this.cursors = new Map();
    this.neighbors = new Set();
    this.state = 'offline';
    this.nextDirectory = 0;
    this.directoryIndex = 0;
  }

  start(url = this.preferred, manual = false) {
    if (!endpoint(url)) return this.node.log('Use a URL HTTPS do bootstrap.php ou localhost para testes.');
    if (manual && endpoint(url) !== this.preferred) {
      this.manual=[...this.manual.filter(s=>s!==url).slice(-31),endpoint(url)];
      this.node.save('local','manual',this.manual);
      this.preferred = endpoint(url);
      this.explicit = true;
      this.node.rememberBoot(this.preferred);
      this.node.save('local', 'preferred', this.preferred);
      this.node.log('Bootstrap padrão definido. ' + this.preferred);
    }
    this.stop();
    this.enabled = true;
    this.tried = new Set();
    this.rounds = 0;
    this.selected = this.preferred;
    this.select(endpoint(url));
  }

  stop() {
    this.node.sessions.clear();
    this.node.earlyIce?.clear();
    clearTimeout(this.timer);
    this.controller?.abort();
    if (this.leave) fetch(this.url, { ...options(this.leave), keepalive: true }).catch(() => {});
    this.leave = null;
    this.enabled = false;
    this.state = 'offline';
    this.node.changed();
  }

  select(url) {
    this.node.sessions.clear();
    this.node.earlyIce?.clear();
    for (const other of this.neighbors) this.checked.delete(other);
    this.neighbors.clear();
    this.nextDirectory=0;
    this.controller?.abort();
    this.controller = new AbortController();
    this.url = url;
    this.acks = [];
    this.messageAcks = [];
    this.after = '';
    this.since = 0;
    this.directoryDue = 0;
    this.bridge = null;
    this.grouped = false;
    this.compact = false;
    this.roster = new Set();
    this.collecting = new Set();
    this.complete = false;
    this.leave = null;
    this.session = crypto.randomUUID();
    this.state = 'connecting';
    this.node.log('Conectando a ' + url);
    this.poll(this.controller.signal);
  }

  async fetchJSON(url, body, signal, limit = 2000000) {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    const timer = setTimeout(cancel, 6500);
    signal?.addEventListener('abort', cancel);
    try {
      if (signal?.aborted) throw Error('Cancelado');
      const r = await fetch(url, { ...options(body), signal: abort.signal });
      if (!r.ok || !r.headers.get('content-type')?.startsWith('application/json')) throw Error('HTTP ' + r.status);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let raw = '', size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((size += value.length) > limit) {
          cancel();
          throw Error('Resposta grande demais');
        }
        raw += decoder.decode(value, { stream: true });
      }
      const data = inbound(JSON.parse(raw + decoder.decode()));
      if (data?.v !== 1 || data.ok !== true) throw Error('Resposta inválida');
      return data;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  // Apenas a origem da aplicação ou o servidor padrão podem publicar os
  // vizinhos desta instalação. A lista não se propaga nem autoriza o Asaas.
  updateNeighbors(entries) {
    const next=new Set();
    if ((this.url===installation || this.url===primary) && Array.isArray(entries)) {
      for (const value of entries.slice(0,8)) {
        const url=endpoint(value);
        if (!url || url!==value || url===this.url || url===this.preferred) continue;
        const {hostname,port}=new URL(url);
        if (!loopback(hostname) && (port || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(hostname))) continue;
        next.add(url);
      }
    }
    for (const url of this.neighbors) if (!next.has(url)) {
      this.checked.delete(url);
      this.cursors.delete(url);
    }
    this.neighbors=next;
  }

  // Nunca enviar identidade, anúncios nem mensagens para um simples endereço recebido.
  // Vizinhos do servidor, bootstraps divulgados já verificados e candidatos em sondagem.
  federation(url) {
    return this.neighbors.has(url) || !!this.node.federated?.has(url) || !!this.node.candidates?.has(url);
  }

  async probe(url) {
    const federated=url!==this.selected && !trustedEndpoint(url,this.manual);
    if (federated && !this.federation(url)) throw Error('Origem não autorizada');
    if ((this.checked.get(url) || 0) > Date.now()) return;
    if (!this.probes.has(url)) {
      const probe = crypto.randomUUID();
      const challenge=federated ? crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','') : undefined;
      const session=this.session;
      const request = this.fetchJSON(url, JSON.stringify({ probe,challenge }), null, 2048).then(async data => {
        if (data.service !== 'zypay2-p2p-v2' || data.probe !== probe || data.endpoint !== url) {
          throw Error('Serviço de bootstrap inválido');
        }
        if (federated && (data.challenge!==challenge || data.commission!==commissionAddress ||
            data.release!==await localRelease() || this.session!==session || !this.federation(url)))
          throw Error('Bootstrap incompatível');
        this.checked.set(url, Date.now() + 300000);
        this.node.validated(url);
      }).finally(() => this.probes.delete(url));
      this.probes.set(url, request);
    }
    return this.probes.get(url);
  }

  async request(url, action, fields, signal) {
    await this.probe(url);
    if (signal?.aborted) throw Error('Cancelado');
    const { body, nonce } = await signedRequest(this.node.identity, url, {
      action, session: this.session, card: this.node.card, ...fields
    });
    const start = performance.now();
    const data = await this.fetchJSON(url, body, signal);
    if (data.nonce !== nonce) throw Error('Resposta inválida');
    this.node.quality.sample(url, performance.now() - start);
    return data;
  }

  // A cada 10 minutos, conta ao bootstrap até 4 outros bootstraps já verificados por este
  // cliente e pede a lista dos que outros clientes também verificaram (malha entre bootstraps).
  bootReport(url, now = Date.now()) {
    if (this.nextBootReport > now) return {};
    this.nextBootReport = now + 600000;
    const n = this.node;
    const verified = [...new Set([...(n.verified || []), ...(n.federated?.keys() || [])])]
      .filter(other => other !== url && endpoint(other) === other);
    for (let i = verified.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [verified[i], verified[j]] = [verified[j], verified[i]];
    }
    return { boots: verified.slice(0, 4), wantBoots: true };
  }

  wake() {
    if (!this.enabled || this.state!=='online' || !this.timer || this.lastWake>Date.now()-2000) return;
    this.lastWake=Date.now();
    clearTimeout(this.timer);
    this.poll(this.controller.signal);
  }

  async poll(signal) {
    this.timer=null;
    const n = this.node, url = this.url;
    try {
      // Só divulgar um novo endereço como rota própria depois da confirmação do PHP.
      const card = await n.contact(url);
      if (signal.aborted) return;
      const inboxOnly=this.complete && Date.now()<this.directoryDue;
      const data = await this.request(url, 'sync', {
        card, acks: this.acks, messageAcks: this.messageAcks, after: this.after,
        since: this.since, inboxOnly, window:!this.after && !inboxOnly, ...this.bootReport(url)
      }, signal);
      if (signal.aborted) return;
      const messages = data.messages ?? [];
      this.updateNeighbors(data.neighbors);
      // Bootstraps relatados por clientes de 3 faixas de rede. Cada um ainda passa pelo desafio.
      if (Array.isArray(data.federation)) for (const other of data.federation.slice(0, 16)) {
        if (typeof other === 'string' && other.length <= 512) n.rememberBoot(other, n.serverSource);
      }
      if (!Array.isArray(data.signals) || !Array.isArray(messages) ||
          data.signals.length > 24 || messages.length > 16) throw Error('Diretório inválido');
      // Servidores anteriores podem responder com a página completa.
      const skipped=inboxOnly && data.inboxOnly===true;
      const first=!skipped && !this.after;
      let membershipChanged = !skipped && this.page(data);
      if (!skipped) this.directoryDue=Date.now()+(this.compact?14000:this.roster.size>=512?7500:2700);
      if (this.selected === url && !this.manual.includes(url)) {
        this.manual = [...this.manual.slice(-31), url];
        n.save('local', 'manual', this.manual);
      }
      n.announce(card);
      if (this.state !== 'online') {
        this.state = 'online';
        n.rememberBoot(url);
        if (url !== this.preferred) this.nextReturn = Date.now() + 15000;
        n.log('Bootstrap conectado. ' + url);
      }
      this.tried.clear();
      this.rounds = 0;
      // Pronto antes de pagehide, quando o navegador pode encerrar a página imediatamente.
      const leave = await signedRequest(n.identity, url, { action: 'leave', session: this.session, card: n.card });
      if (signal.aborted) return;
      this.leave = leave.body;
      if (!skipped) await n.learn(data.peers);
      if (signal.aborted) return;
      if (first) {
        this.grouped=this.compact || Object.hasOwn(data,'bridge');
        const candidate=data.bridge;
        let next=null;
        if (candidate?.via===url && candidate.id!==n.id && typeof candidate.id==='string') {
          await n.learn([candidate]);
          if (signal.aborted) return;
          const saved=n.cards.get(candidate.id);
          if (saved?.via===url && saved.at>=Date.now()-90000) next=saved.id;
        }
        if (this.bridge!==next) membershipChanged=true;
        this.bridge=next;
      }
      if (membershipChanged) n.sessions.tick();
      if (membershipChanged) n.changed();
      this.acks = [];
      for (const item of data.signals) {
        if (!/^[a-f0-9]{64}$/.test(item?.token)) continue;
        this.acks.push(item.token);
        await n.learn([item.card]);
        if (signal.aborted) return;
        await n.receiveSignal(item.packet).catch(() => {});
      }
      this.messageAcks = [];
      for (const item of messages) {
        if (typeof item?.token !== 'string' || !/^[a-f0-9]{64}$/.test(item.token)) continue;
        if (item.card?.id === item.packet?.from && item.packet?.to === n.id) {
          await n.learn([item.card]);
          if (signal.aborted) return;
          // Um pacote adulterado é descartado sem gerar recibo nem derrubar a sessão.
          await n.messages.receive(item.packet).catch(() => {});
          if (signal.aborted) return;
        }
        this.messageAcks.push(item.token);
      }
      n.reconcile();
      const quiet = n.quiet();
      if (url !== this.preferred && Date.now() >= this.nextReturn) {
        this.nextReturn = Date.now() + (quiet ? 120000 : 15000);
        this.tryPreferred(signal).catch(() => {});
      } else if (Date.now() >= this.nextDirectory) this.discover(signal).catch(() => {});
      const large = this.compact || this.roster.size >= 512;
      const fast = n.messages.pending.size || n.sessions.negotiating() || (!this.complete && this.after);
      const interval = fast || n.negotiating() ? 900 : n.sessions.busyUntil>Date.now() ? 1000 :
        n.sessions.rows.size ? 3000 : quiet ? QUIET_MS : large ? 8000 : 3000;
      this.timer = setTimeout(() => this.poll(signal), interval + Math.random() * (quiet ? 3000 : large ? 800 : 200));
    } catch (e) {
      if (signal.aborted) return;
      this.state = 'offline';
      n.sessions.clear();
      this.checked.delete(url);
      n.quality.failure(url);
      this.leave = null;
      this.tried.add(url);
      n.log('Bootstrap indisponível (' + e.message + '). Os canais diretos continuam ativos.');
      const alternatives=n.quality.rank([...n.boots].filter(other => !this.tried.has(other)));
      const next = !this.tried.has(this.preferred) ? this.preferred :
        alternatives.find(other=>this.manual.includes(other)||other===installation || other===primary)||alternatives[0];
      const delay = next ? 300 : Math.min(30000, 1200 * 2 ** this.rounds++) + Math.random() * 500;
      if (!next) this.tried.clear();
      this.timer = setTimeout(() => this.select(next || this.preferred), delay);
    }
  }

  page(data) {
    checkPage(data, this.after);
    if (data.compact===true && (this.after || data.next!==null || data.ids.length!==16 ||
        data.peers.length!==16)) throw Error('Diretório inválido');
    this.compact=data.compact===true;
    if (!this.after) this.cycleStart = data.serverTime;
    for (const id of data.ids) this.collecting.add(id);
    if (this.collecting.size > 16384) throw Error('Diretório excessivo');
    this.after = data.next || '';
    if (this.after) return false;
    const roster = this.collecting;
    const changed = !this.complete || roster.size !== this.roster.size ||
      [...roster].some(id => !this.roster.has(id));
    this.roster = roster;
    this.collecting = new Set();
    this.complete = true;
    this.since = this.compact ? 0 : Math.max(0, this.cycleStart - 1000);
    return changed;
  }

  // Consulta pontual para juntar grupos em servidores diferentes, sem registrar outra sessão.
  async tryPreferred(signal) {
    // Consultar sem registrar outra sessão nem interromper a conexão de reserva.
    const url = this.preferred;
    this.checked.delete(url);
    const data = await this.request(url, 'directory', {}, signal);
    if (signal.aborted || this.state !== 'online' || url !== this.preferred) return;
    checkPage(data, '');
    this.start();
  }

  async discover(signal) {
    this.nextDirectory = Date.now() + (this.node.links.size < MIN_LINKS ? 15000 : 90000);
    const others = [...new Set([...this.neighbors,...this.node.boots])].filter(url => url !== this.url && url !== this.preferred);
    if (!others.length) return;
    const url = others[this.directoryIndex++ % others.length];
    const after = this.cursors.get(url) || '';
    let data;
    try {
      data = await this.request(url, 'directory', { after }, signal);
      checkPage(data, after);
    } catch (e) {
      if (!signal.aborted) this.node.bootFailed?.(url);
      throw e;
    }
    if (signal.aborted) return;
    this.node.bootWorked?.(url);
    this.cursors.set(url, data.next);
    await this.node.learn(data.peers);
  }
}

function checkPage(data, after) {
  const { ids, peers, next, serverTime } = data;
  if (!Array.isArray(ids) || ids.length > 128 || !Array.isArray(peers) || peers.length > ids.length ||
      !Number.isSafeInteger(serverTime) || ids.some((id, i) => typeof id !== 'string' ||
        !/^[a-f0-9]{64}$/.test(id) || id <= (i ? ids[i - 1] : after)) ||
      new Set(peers.map(peer=>peer?.id)).size!==peers.length || peers.some(peer => !ids.includes(peer?.id)) ||
      (next !== null && (!ids.length || next !== ids.at(-1)))) throw Error('Página de diretório inválida');
}
