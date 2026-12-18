import { preferPeer, sendPeer } from '../p2p/app.js';
import { hasPaymentLink } from '../integrations/service.js';
import { address, check, digest, peer, valid, uuid } from './rules.js';
import { signed, verify, validateBlock, offender, validateReport } from './journal.js';
import { cacheReport, serveCases } from './cases.js';
import { inspectFee } from './celo.js';

const net = window.ZypayP2P;
const pause = ms => new Promise(done=>setTimeout(done,ms));
const protocol = 'zy-pay-1';
export const send = (node, body) => sendPeer(node,{protocol,...body});
export const connected = node => net.getState().onlinePeers.includes(node);
const key = d => d.node + '/' + d.id;
const offerLife = 900000;
// Motivos conhecidos de recusa. Só o índice viaja; o texto vem desta lista,
// nunca do outro aparelho. Versões anteriores ignoram o campo.
const reasons = Object.freeze([
  'Sem concordância de dois servidores RPC da Celo. Tente novamente.',
  'RPC fora da rede Celo ou sem dois servidores disponíveis.',
  'A outra parte não tem saldo USDC suficiente para concluir a operação.',
  'A rede não confirmou a carteira da comissão e a versão do aplicativo.',
  'É necessário ao menos um voto externo. Reconecte a rede P2P.',
  'A versão ou a carteira da comissão diverge entre os participantes.',
  'Votos incompatíveis da mesma origem.',
  'Não foi possível validar os arquivos desta versão. Atualize o aplicativo.',
  'A consulta à rede Celo falhou. Confira a conexão.',
  // Acrescentar sempre no fim: o índice é o que viaja entre versões.
  'Dados da negociação inválidos.',
  'Cobrança expirada ou já usada.',
  'Saldo USDC insuficiente para a operação.',
  'O valor não cobre as taxas.',
  'O custo da rede mudou. Consulte novamente.',
  'Votação divergente antes da assinatura.',
  'A votação divergiu. Nenhum envio foi autorizado.',
  'Negociação bloqueada. A assinatura do outro nó indica uma carteira de comissão diferente.',
  'Entre novamente para aceitar uma nova negociação.',
  'Nó bloqueado para novas negociações.',
  'Identidade P2P indisponível.',
  'Sessão ou armazenamento indisponível.',
  'Versão anterior ou incompatível com o histórico certificado neste dispositivo.',
  'Mantenha os dois aplicativos abertos e conectados.',
  'Falha já registrada ou negociação indisponível.',
  'A negociação está bloqueada.',
  'Muitas cobranças pendentes para este contato. Tente mais tarde.']);
const refused = 'A outra parte não confirmou os dados ou o saldo da operação.';
export class Mesh {
  constructor(engine) {
    this.e = engine;
    this.list = new Map();
    this.waiting = new Map();
    this.recent = new Map();
    this.known = new Set(engine.state.blocks.map(b=>b.hash));
    this.nextAudit=new Map();
    engine.state.audits??=[];
    this.previousPeers = new Set();
    this.backlog = new Map();
    const unsubscribe=net.onMessage(message=>this.receive(message).catch(()=>{}));
    this.stop=()=>{
      unsubscribe();
      for (const q of this.backlog.values()) clearTimeout(q.timer);
      this.backlog.clear();
    };
  }
  // Só anúncios assinados e histórico público aguardam aqui. Votos, acordos
  // e confirmações não entram na fila e usam a sessão imediatamente.
  share(node,body,assisted) {
    if (!assisted) return void send(node,body).catch(()=>{});
    let q=this.backlog.get(node);
    if (!q) {
      if (this.backlog.size>=5) return;
      this.backlog.set(node,q={items:new Map()});
    }
    const tag=body.action==='offer'?key(body.record.data):body[body.action];
    if (!q.items.has(tag) && q.items.size>=48) return;
    q.items.set(tag,body);
    if (q.timer) return;
    const flush=()=>{
      if (!this.e.active() || !connected(node) || !q.items.size) {
        this.backlog.delete(node);
        return;
      }
      for (const [id,item] of q.items) {
        q.items.delete(id);
        if (item.action==='offer' && item.record.data.expires<=Date.now()) continue;
        send(node,item).catch(()=>{});
        break;
      }
      q.timer=setTimeout(flush,3500+Math.random()*500);
    };
    q.timer=setTimeout(flush,Math.random()*300);
  }
  flood(body,except) {
    const state=net.getState();
    for (const node of state.onlinePeers)
      if (node!==except) this.share(node,body,state.assisted.includes(node));
  }
  // Convites de "Transferir para um contato": no máximo 10 por minuto.
  askBudget() {
    const now=Date.now();
    this.asks=(this.asks||[]).filter(t=>t>now-60000);
    if (this.asks.length>=10) return false;
    this.asks.push(now);
    return true;
  }
  offers() {
    return Array.from(this.list.values(), r=>r.data).filter(d=>!d.closed && d.expires > Date.now() &&
      d.node !== this.e.me && !this.e.blocked.has(d.node));
  }
  async announce(offer,closed = false) {
    const data = {type:'offer',id:offer.id,node:this.e.me,wallet:this.e.account.address,side:offer.side,
      price:offer.price,qty:offer.qty,at:Date.now(),expires:Math.min(offer.expires, Date.now()+46000),closed};
    if (offer.escrow===1) data.escrow=1;
    const record = await signed(this.e.identity,data);
    this.list.set(key(data),record);
    this.flood({action:'offer',record});
  }
  async sync() {
    this.audit().catch(()=>{});
    const now = Date.now();
    for (const [k,r] of this.list) if (r.data.expires < now) this.list.delete(k);
    for (const [k,t] of this.recent) if (t < now) this.recent.delete(k);
    const state=net.getState(), peers = new Set(state.onlinePeers);
    for (const node of peers) if (!this.previousPeers.has(node)) {
      const assisted=state.assisted.includes(node);
      for (const record of Array.from(this.list.values()).slice(assisted?-3:-16)) this.share(node,{action:'offer',record},assisted);
      for (const proof of this.e.state.proofs.slice(-8)) this.share(node,{action:'proof',proof},assisted);
      for (const report of this.e.state.reports.slice(-8)) this.share(node,{action:'report',report},assisted);
      for (const {block} of this.e.state.blocks.slice(-8)) this.share(node,{action:'block',block},assisted);
      for (const {record} of (this.e.state.esAlerts||[]).slice(-8)) this.share(node,{action:'esAlert',esAlert:record},assisted);
    }
    this.previousPeers = peers;
    const own = this.e.state.offers.filter(o=>o.expires > now && !o.closed);
    if (this.e.unlocked() && own.length && await hasPaymentLink(this.e.account.id)) {
      // A oferta vale enquanto o app está aberto e com o PIX conectado: o prazo de
      // 15 min é renovado a cada minuto e só corre depois que o app sai do ar.
      const renew=own.filter(o=>o.expires-now < offerLife-60000);
      for (const offer of renew) offer.expires = now+offerLife;
      if (renew.length) await this.e.save();
      for (const offer of own) await this.announce(offer);
    }
  }
  async audit() {
    if (this.auditing || !this.e.active()) return;
    const {blocks,audits}=this.e.state;
    const known=new Set(audits.map(a=>a.hash));
    for (const {block} of blocks) {
      const proof=block.find(s=>s.data.audit)?.data;
      if (!proof || known.has(proof.audit.hash) || this.nextAudit.get(proof.id)>Date.now()) continue;
      this.auditing=true;
      if (this.nextAudit.size>=2048) this.nextAudit.delete(this.nextAudit.keys().next().value);
      this.nextAudit.set(proof.id,Date.now()+120000);
      try {
        await validateBlock(block);
        const entry=await inspectFee(proof.id,[proof.node,proof.other],proof.audit);
        if (entry) await this.e.run(async()=>{
          if (audits.some(a=>a.id===entry.id || a.hash===entry.hash)) return;
          if (audits.length>=4096) audits.shift();
          audits.push(entry);
          await this.e.save();
        });
      } finally {this.auditing=false;}
      return;
    }
  }
  // Só o convite sem dados de pagamento admite a fila comum de mensagens.
  async connect(node, ref, action) {
    const order = action!=='open' && this.e.order(ref);
    const settling = order?.peer===node && this.e.canSettle(order);
    check(peer(node) && node !== this.e.me && (!this.e.blocked.has(node) || settling),'Destino inválido ou bloqueado.');
    preferPeer(node);
    if (!connected(node)) {
      net.send(node,{protocol,action:'invite',ref,...(action==='askInvoice'?{ask:1}:{})}).catch(()=>{});
      for (let i=0;i<120 && !connected(node) && this.e.active();i++) await pause(250);
    }
    check(this.e.active() && connected(node),'Não foi possível confirmar uma sessão com o outro dispositivo.');
  }
  async request(node, ref, action, body) {
    await this.connect(node,ref,action);
    const request = crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>fail(Error('O outro dispositivo não respondeu.')),45000);
      const finish = () => { clearTimeout(timer); this.waiting.delete(request); };
      const fail = err => { finish(); reject(err); };
      this.waiting.set(request,{node,done:result=>{finish();resolve(result);},fail});
      send(node,{request,action,body}).catch(fail);
    });
  }
  async proof(proof,source) {
    const id = await offender(proof);
    if (this.e.state.proofs.some(pair=>pair[0].data.node === id)) return;
    this.e.state.proofs.push(proof);
    await this.e.saveReputation();
    this.flood({action:'proof',proof},source);
  }
  async report(report,source,local) {
    const d = await validateReport(report);
    const list = this.e.state.reports;
    if (list.some(r=>r.notice.data.node===d.node && r.notice.data.other===d.other && r.notice.data.id===d.id)) return;
    if (local) local.reportedAt=Date.now();
    if (list.length>=512) list.shift();
    list.push(report);
    await this.e.saveReputation();
    if (d.details) await cacheReport(report).catch(()=>{});
    this.flood({action:'report',report},source);
  }
  async block(block,source) {
    const hash = await validateBlock(block);
    if (this.known.has(hash)) return;
    for (const item of block) {
      const d = item.data;
      const conflict = this.e.state.blocks.flatMap(b=>b.block).find(({data:a})=>
        key(a) === key(d) && a.other === d.other && (a.hash !== d.hash ||
          peer(a.commission) && peer(d.commission) && a.commission!==d.commission));
      if (conflict) await this.proof([conflict,item]);
    }
    this.known.add(hash);
    this.e.state.blocks.push({hash,block});
    if (this.e.state.blocks.length > 2048) this.known.delete(this.e.state.blocks.shift().hash);
    await this.e.saveReputation();
    this.flood({action:'block',block},source);
  }
  async receive({from,route,live,payload:p}) {
    const e = this.e;
    if (!e.active() || p?.protocol !== protocol || e.stats.get(from)?.conflict) return;
    if (p.action === 'invite') {
      if (e.blocked.has(from) && e.order(p.ref)?.peer!==from) return;
      if (uuid(p.ref) && (e.state.offers.some(o=>o.id===p.ref && !o.closed && o.expires>Date.now()) ||
          e.state.orders.some(o=>o.id===p.ref && !o.done && (o.peer===from || !o.peer && o.expires>Date.now())) ||
          e.testnet?.knows(p.ref) || e.escrow?.knows(p.ref) || p.ask===1 && e.unlocked() && this.askBudget()))
        preferPeer(from);
      return;
    }
    // A caixa de saída comum também pode chegar via WebRTC após uma recarga.
    // Apenas convites podem vir dela, mesmo que o último salto tenha sido direto.
    if (live!==true || (route !== 'direct' && route !== 'assisted')) return;
    if (p.action==='cases') return serveCases(from,p,this.e.state.reports);
    if (p.reply) {
      const task = this.waiting.get(p.reply);
      if (task?.node === from) {
        if (p.error) task.fail(Error(Number.isInteger(p.reason) && reasons[p.reason] ?
          refused+' Motivo no outro aparelho: '+reasons[p.reason] : refused));
        else task.done(p.result);
      }
      return;
    }
    if (p.action === 'offer') {
      if (e.blocked.has(from)) return;
      const d = p.record?.data;
      if (!d || d.node === e.me || e.blocked.has(d.node) || (this.list.size >= 2048 && !this.list.has(key(d))) ||
          this.list.get(key(d))?.data.at >= d.at) return;
      check(Number.isSafeInteger(d.expires) && valid(d.price) && valid(d.qty) && address(d.wallet) && ['Compra','Venda'].includes(d.side) &&
        Number.isSafeInteger(d.at) && d.at <= Date.now()+10000 && d.expires > Date.now() &&
        d.expires <= d.at+46000 && typeof d.closed === 'boolean');
      await verify(p.record,'offer');
      if (this.list.get(key(d))?.data.at >= d.at || (this.list.size >= 2048 && !this.list.has(key(d)))) return;
      this.list.set(key(d),p.record);
      this.flood({action:'offer',record:p.record},from);
      e.changed();
      return;
    }
    if (p.action==='esAlert') {
      // Alertas automáticos do escrow: cada nó confere a negociação na Celo antes de aceitar e repassar.
      const hash = await digest(p);
      if (!e.escrow || this.recent.has(hash) || this.recent.size >= 256) return;
      this.recent.set(hash,Date.now()+60000);
      if (await e.escrow.acceptAlert(p.esAlert).catch(()=>false)) this.flood({action:'esAlert',esAlert:p.esAlert},from);
      return;
    }
    if (['proof','block','report'].includes(p.action)) {
      const hash = await digest(p);
      if (this.recent.has(hash) || this.recent.size >= 256) return;
      this.recent.set(hash,Date.now()+60000);
      return e.run(()=>this[p.action](p[p.action],from));
    }
    if (!uuid(p.request) || !uuid(p.body?.id)) return;
    if (p.action==='open' && !e.unlocked()) return;
    // As contas em abas distintas compartilham a identidade de transporte.
    // Somente a dona da cobrança ou da oferta responde ao pedido.
    if (typeof p.action==='string' && p.action.startsWith('tn')) {
      if (!e.testnet?.owns(p.body)) return;
    } else if (typeof p.action==='string' && p.action.startsWith('es')) {
      if (!e.escrow?.owns(p.body,p.action)) return;
    } else if (p.action==='askInvoice') {
      if (!e.unlocked()) return;
    } else if (p.action==='open' && p.body.kind!=='zypay') {
      if (!e.state.offers.some(o=>o.id===p.body.offer)) return;
    } else if (!e.order(p.body.id)) return;
    try {
      // Consulta somente de leitura. O mediador pode já estar esperando o
      // reconhecimento do teste de USDC enquanto o cliente consulta o segundo QR.
      const respond=()=>e.respond(from,p.action,p.body);
      const result = await (p.action==='pixStage'?respond():e.run(respond));
      if (e.active()) await send(from,{reply:p.request,result});
    } catch (err) {
      const reason=reasons.indexOf(err?.message);
      await send(from,{reply:p.request,error:true,...(reason>=0?{reason}:{})});
    }
  }
}
