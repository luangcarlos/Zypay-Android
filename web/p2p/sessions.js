import { encryptMessage, sessionPair, signSession, sessionKeys, sealSession, openSession } from './protocol.js';
import { MAX_LINKS } from './topology.js';

// Uma sessão só fica ativa após a troca de desafios e a verificação da assinatura
// do outro nó. Uma resposta HTTP do servidor nunca basta para ativá-la.
const START = 6000, HEARTBEAT = 16000, TIMEOUT = 22000, LEASE = 42000;
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const unavailable = 'A sessão cifrada não está disponível. Aguarde a reconexão.';

export class Sessions {
  constructor(node) {
    this.node = node;
    this.rows = new Map();
  }

  clear() { this.rows.clear(); this.busyUntil=0; }

  current(id,row) {
    const n = this.node, b = n.bootstrap;
    return !!row && this.rows.get(id) === row && !n.closed && b.enabled && b.state === 'online' &&
      row.session === b.session && n.cards.get(id)?.via === row.via && this.allowed(row.via) &&
      !n.quality.blocked(id);
  }

  allowed(via) {
    const n=this.node,b=n.bootstrap;
    return !!via && (via===b.url || n.boots?.has(via) || b.neighbors?.has(via));
  }

  confirmed(id,row,now) {
    return this.current(id,row) && !!row.keys && row.answered === row.remote &&
      row.until > now && row.until <= now + LEASE;
  }

  ready(id, now = Date.now()) {
    return !this.node.links.get(id)?.ready && this.confirmed(id,this.rows.get(id),now);
  }

  upgrade(id) {
    // Um retorno via WebRTC pode cruzar uma resposta já em trânsito pelo PHP.
    const row=this.rows.get(id);
    if (row) row.drain = Date.now()+10000;
  }

  tick(now = Date.now(), ids, plan) {
    const n = this.node, b = n.bootstrap;
    if (n.closed || !b.enabled || b.state !== 'online' || !b.complete) return this.clear();
    const active = new Set(ids || n.activeIds());
    const remaining = MAX_LINKS - [...n.links.values()].filter(link => link.ready).length;
    const selected = new Set([...(plan || n.plan(active)).preferred].filter(id => active.has(id) &&
      !n.links.get(id)?.ready && this.allowed(n.cards.get(id)?.via)).slice(0, remaining));
    let changed = false;
    for (const [id,row] of this.rows) {
      if (row.drain > now && n.links.get(id)?.ready && this.current(id,row)) continue;
      if (!selected.has(id) || !this.current(id,row)) {
        this.rows.delete(id);
        if (row.until) changed = true;
      } else if (row.until && (row.until<=now || row.until>now+LEASE)) {
        this.rows.delete(id);
        n.log('Sessão via bootstrap expirou com ' + id.slice(0,12) + '.');
      }
    }
    for (const id of selected) {
      let row = this.rows.get(id);
      if (!row) {
        row = {session:b.session,via:n.cards.get(id).via,local:crypto.randomUUID(),until:0,next:now+START,cursor:0};
        this.rows.set(id,row);
      }
      row.drain=0;
      if (now >= row.next && (!row.challenge || now >= row.deadline)) this.probe(id,row,now);
    }
    if (changed) n.changed();
  }

  negotiating() {
    return [...this.rows.values()].some(row=>row.challenge && !row.until && !row.drain);
  }

  probe(id,row,now) {
    row.challenge = crypto.randomUUID();
    row.deadline = now + TIMEOUT;
    row.next = now + HEARTBEAT;
    const nonce = row.challenge;
    row.pair ??= sessionPair();
    row.pair.then(({key})=>this.post(id,row,{kind:'hello',id:nonce,sid:row.local,key}))
      .catch(()=>{if (this.current(id,row)) this.rows.delete(id);});
  }

  async post(id,row,body) {
    if (!this.current(id,row) || row.drain) return false;
    const n = this.node;
    const packet = await encryptMessage(n.identity,n.cards.get(id),body);
    return this.current(id,row) && n.messages.post(packet);
  }

  async receive(id,body) {
    const n = this.node, row = this.rows.get(id), now = Date.now();
    if (!this.current(id,row) || row.drain || !uuid(body.sid) || !uuid(body.id) ||
        typeof body.key!=='string' || body.key.length!==124) return;
    const peer=n.cards.get(id), wasReady=this.ready(id);
    if (body.kind === 'hello') {
      if (row.replyAfter > now || row.last === body.id) return;
      row.last = body.id;
      row.replyAfter = now + 2500;
      if (!row.challenge && (!row.remote || row.remote !== body.sid)) this.probe(id,row,now);
      const {key}=await row.pair;
      const reply = {kind:'hello-ack',id:body.id,sid:row.local,for:body.sid,key};
      reply.proof=await signSession(n.identity,peer,body,reply);
      // Troca limitada de registros já verificados, sem credenciais nem ordens.
      // Uma janela por vizinho, sem percorrer o histórico todo a cada pulso.
      row.directory??=n.cards.values();
      for (let i=0;i<16;i++) {
        const {done,value}=row.directory.next();
        if (done) {row.directory=n.cards.values();break;}
        if (value.id!==id && n.verified.has(value.via)) {reply.card=value;break;}
      }
      const boots = [...n.verified];
      if (boots.length) reply.boot = boots[row.cursor % boots.length];
      row.cursor++;
      if (!await this.post(id,row,reply) || !this.current(id,row)) return;
      row.answered = body.sid;
    } else {
      if (body.kind !== 'hello-ack' || body.for !== row.local || body.id !== row.challenge ||
          now >= row.deadline || row.deadline > now + TIMEOUT ||
          typeof body.proof!=='string' || body.proof.length!==88) return;
      const pair=await row.pair;
      const keys=await sessionKeys(n.identity,peer,pair,
        {id:body.id,sid:row.local,key:pair.key},body);
      if (!this.current(id,row) || row.challenge!==body.id || Date.now()>=row.deadline) return;
      row.challenge = null;
      row.remote = body.sid;
      row.keys = keys;
      row.until = now + LEASE;
      // Dados vindos do par, não do bootstrap: sem atestação e com as cotas da sessão.
      row.id ??= id;
      row.current ??= () => this.rows.get(id) === row;
      row.violation ??= () => n.quality.violation(id);
      if (body.boot) n.rememberBoot(body.boot, row);
      if (body.card) await n.learn([body.card], row, false);
    }
    if (!wasReady && this.ready(id)) n.log('Sessão cifrada via bootstrap confirmada com ' + id.slice(0,12) + '.');
  }

  // Sem persistência ou repetição de comandos. Só o protocolo da operação
  // reconhece uma resposta financeira, verificando o ID e os termos assinados.
  async send(to,payload) {
    const n=this.node,row=this.rows.get(to);
    if (!this.ready(to)) throw Error(unavailable);
    const id=crypto.randomUUID(), remote=row.remote;
    this.busyUntil=Date.now()+9000;
    const packet=await sealSession(row.keys.send,n.id,to,{id,payload});
    if (!this.ready(to) || row.remote!==remote || !this.current(to,row) ||
        !await n.messages.post(packet)) throw Error(unavailable);
    return {id,to,route:'assisted'};
  }

  async open(packet) {
    const id=packet.from,row=this.rows.get(id);
    if (!this.confirmed(id,row,Date.now()) || packet.to!==this.node.id) return;
    const remote=row.remote;
    const body=await openSession(row.keys.receive,packet);
    if (this.confirmed(id,row,Date.now()) && remote===row.remote) return body;
  }
}
