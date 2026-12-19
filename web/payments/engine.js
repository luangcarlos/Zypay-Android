import { authorizeWallet, hasSession, checkMediationSecret } from '../auth/accounts.js';
import { orderSigner } from './signer.js';
import { exchange,centsFor,invoiceBRL,reference,referenceNow } from './prices.js';
import { checkLimit,pixLimit } from './risk.js';
import { weakNode } from './witnesses.js';
import { signingContext } from '../p2p/store.js';
import { bank } from './pix.js';
import * as celo from './celo.js';
import { Mesh, connected } from './mesh.js';
import { signed, verify, journal, lockKey, validateBlock } from './journal.js';
import { migrateReports, reputation } from './reputation.js';
import { collect, certify, checkCertificate } from './vote.js';
import { present, verifyInstallation } from './installation.js';
import { liquid, owed, pendingCost, shortage, counterpart } from './liquidity.js';
import { Testnet } from './testnet.js';
import { escrowActive, pixTerms } from './escrow.js';
import { mainnetChain } from './escrow-chain.js';
import { EscrowDesk, isEscrowAction, escrowStatus, manualApproval } from './escrow-desk.js';
import { address, check, candidates, convert, digest, fee, valid, uuid, pixCode, parseInvoice, invoiceCode,commissionAddress, capacity, liquidityShortage, fairOffer, peer } from './rules.js';

const life = 900000;
const expiry = () => Date.now()+life;
const stale = 'Cobrança expirada ou já usada.';
const remaining = o => o.qty>0 ? Number(BigInt(o.qty)*BigInt(o.price)/10000000000n) : 0;
const wait = 'Mantenha os dois aplicativos abertos e conectados.';
const now = () => Date.now();
// Prazo para o mediador concluir a entrega depois de receber o pagamento integral.
export const deliveryWindow = 6*3600000;
// Recebimento PIX: a cobrança continua depois do prazo do QR. Um PIX pago tarde ainda
// é conferido por até 24 h, e um PIX confirmado é cobrado do mediador sem expirar.
export const lateWindow = 24*3600000;
// Intervalo crescente das cobranças ao mediador: 30 s, 1, 2, 4, 8, 16 min, depois a cada 30 min.
export const backoff = n => Math.min(30000*2**Math.max(0,n-1),1800000);
// Um PIX já pago ao mediador continua pendente até a entrega do USDC ou a denúncia.
export const old = o => !o.escrow && o.expires <= now() && !o.txs && !o.hashes && !o.credit && !o.pixPaid;
export const canStop=o=>['payPix','zypay'].includes(o.kind) && o.sender && o.txs && (o.plan || o.txs.length===3) && !o.probeAck &&
  !o.txs[1]?.attempts && !o.txs[1]?.sent;
export const cancelable=o=>!o.escrow && !o.done && !o.failed && !o.archived && pending(o) && !o.txs && !o.hashes && !o.credit &&
  !o.pixPaid && !o.paying && !o.payout && !o.readyPix && !o.queuedPix && !o.confirmed;
export const manualClose=o=>!o.escrow && o.maker && o.kind==='payPix' && o.readyPix && !o.end && !o.done && !o.failed &&
  (o.payout || o.paying) && now()-o.created>600000;
export const frozen = 'Parte do seu saldo USDC está congelada nas suas ofertas do Mercado. Cancele a oferta ou transfira um valor menor.';
export const pending = o => !o.done && !o.failed && (o.escrow || !old(o) || o.kind === 'receivePix' && o.ref);
export function status(o) {
  if (o.escrow) return escrowStatus(o);
  if (o.archived && !o.done && !o.failed) return 'Ordem restaurada. Concilie os comprovantes antes de repetir.';
  if (o.done) return 'Concluído';
  if (o.failed) return o.error;
  if (o.needsSigner) return 'Confirme a senha para assinar as próximas etapas desta ordem.';
  if (o.queuedPix) return 'PIX autorizado. Aguardando a finalização dos blocos na Celo.';
  if (o.authorize && !o.end) return o.authorize==='asaas' ? 'Aprove o PIX no Asaas: a instituição pede aprovação manual (Token SMS ou APP).' :
    'Aprove o PIX no Woovi: a instituição pede aprovação manual no painel.';
  if (o.paying && !o.payout) return 'PIX sem resposta. Confira o extrato da instituição antes de qualquer ação.';
  if (o.payout && !o.end) return 'Aguardando confirmação do PIX pela instituição';
  if (o.readyPix && !o.end) return 'USDC recebido. O PIX só será enviado após a finalização na Celo.';
  if (o.pilot && !o.hashes && !old(o)) return 'Teste confirmado. Aguardando o restante em USDC';
  if (canStop(o) && o.expires<=now()) return 'Prazo encerrado após o teste. O restante não será enviado.';
  if (o.fraud) return o.error;
  if (o.txs && (o.plan ? o.plan.limits.length===3 : o.kind!=='zypay') && !o.probeAck) return 'Aguardando confirmação do teste de 0,000001 USDC pelos dois nós';
  if (o.txs && !o.txs.at(-1).sent) return 'Envio em andamento. Comissão ainda não confirmada.';
  if (o.confirmed && o.kind==='payPix') return 'Em andamento';
  if (o.hashes) return 'Aguardando a confirmação na Celo e as duas assinaturas';
  if (o.credit) return 'PIX recebido. Autorize o envio de USDC.';
  if (old(o)) return 'Prazo encerrado. Confira o extrato antes de gerar outra cobrança.';
  if (o.kind==='receivePix' && o.agreement?.data.full===1 && o.pixPaid) return 'PIX confirmado pelo mediador. Aguardando USDC';
  if (o.kind==='receivePix' && o.agreement?.data.remainder) {
    if (o.pixPaid) return 'PIX confirmado pelo mediador. Aguardando USDC';
    return !o.pixChecked ? 'Aguardando o PIX de teste de R$ 0,01' : 'Teste confirmado. Aguardando o PIX restante';
  }
  if (o.kind === 'receivePix') return o.maker ? 'Aguardando o PIX na instituição' : 'Aguardando o PIX e o envio de USDC pelo mediador';
  if (o.sender) return 'Aguardando sua autorização';
  return 'Cobrança pendente';
}

export function startEngine(account,active,notify,unlocked) {
  const ctl = new AbortController();
  const validSession = () => !ctl.signal.aborted && active();
  navigator.locks.request(lockKey(account.id), {signal:ctl.signal}, async () => {
    const db = await journal(account.id);
    let e, handle, wake;
    try {
      let identity;
      for (let i=0;i<80 && validSession();i++) {
        identity = (await signingContext().catch(()=>null))?.identity;
        if (identity && identity.id === window.ZypayP2P.getState().id) break;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      if (!validSession()) return;
      check(identity?.id && identity.id === window.ZypayP2P.getState().id,'Identidade P2P indisponível.');
      e = new Engine(account,identity,db,validSession,notify);
      e.unlocked=unlocked;
      // Escrow de teste (Celo Sepolia): independente do motor da rede principal.
      e.testnet=new Testnet(e);
      // Escrow da rede principal: negociações PIX com mediadores que anunciam escrow:1.
      // Os testes do fluxo anterior desligam o escrow com ZYPAY_LEGACY_ONLY.
      if (escrowActive() && !globalThis.ZYPAY_LEGACY_ONLY) e.escrow=new EscrowDesk(e,mainnetChain(),{live:true});
      e.changed();
      const round=()=>{e.tick();e.testnet.tick().catch(()=>{});e.escrow?.tick().then(()=>e.changed(),()=>{});};
      handle = setInterval(round,10000);
      // Ao abrir (ou voltar ao app e à internet), as ordens em andamento são consultadas na hora,
      // sem esperar o primeiro intervalo de 10 s (o celular pausa os temporizadores em segundo plano).
      wake = ()=>{ if (document.visibilityState!=='hidden') round(); };
      document.addEventListener('visibilitychange',wake);
      addEventListener('online',wake);
      round();
      await new Promise(resolve=>ctl.signal.addEventListener('abort',resolve,{once:true}));
    } finally {
      clearInterval(handle);
      if (wake) { document.removeEventListener('visibilitychange',wake); removeEventListener('online',wake); }
      e?.escrow?.stop?.();
      if (e) {
        e.revoke();
        e.mesh.stop();
        for (const task of e.mesh.waiting.values()) task.fail(Error('Sessão encerrada.'));
        await e.queue;
      }
      db.close();
    }
  }).catch(err=>{ if (validSession()) notify(null,err.message); });
  return () => ctl.abort();
}

export class Engine {
  constructor(account,identity,db,active,notify) {
    this.account = account;
    this.identity = identity;
    this.me = identity.id;
    this.state = db.state;
    this.active = active;
    this.guard=async()=>{
      try {await db.guard();}
      catch (err) {this.broken=true;this.revoke();throw err;}
    };
    this.unlocked=active;
    this.signers=new Map();
    this.payouts=new Map();
    for (const order of this.state.orders) {
      order.queuedPix=false;
      order.needsSigner=!!(order.plan && order.txs && order.txs.length<order.plan.limits.length);
    }
    this.changed = () => { if (active()) notify(this); };
    this.save = async () => {
      try { this.saved=db.save(); await this.saved; }
      catch (err) { this.broken = true; throw err; }
      this.changed();
    };
    migrateReports(this.state,this.me);
    this.updateReputation();
    this.queue = Promise.resolve();
    this.mesh = new Mesh(this);
  }
  assert() {
    check(this.active() && !this.broken && address(this.account.address),'Sessão ou armazenamento indisponível.');
  }
  revoke() {
    this.cancelApi();
    for (const signer of this.signers.values()) signer.close();
    this.signers.clear();
    this.payouts.clear();
  }
  dropSigner(o) {
    this.signers.get(o.id)?.close();
    this.signers.delete(o.id);
    delete o.needsSigner;
  }
  run(fn) {
    const result = this.queue.then(()=>{this.assert();return fn();});
    this.queue = result.catch(()=>{});
    return result;
  }
  order(id) { return this.state.orders.find(o=>o.id===id); }
  async presentation(id,node,client) {
    const provider=client===this.me?node:this.me;
    const [ballot,device]=await Promise.all([collect(id,client,provider,'',this),present(this.account,id,this.me,node)]);
    const declaration=await signed(this.identity,{type:'commission',rule:'Zypay2/Celo/fee-1',
      id,node:this.me,other:node,wallet:commissionAddress});
    return {ballot,device,declaration};
  }
  async checkCommission(declaration,id,node) {
    const statement=await verify(declaration,'commission');
    check(statement.rule==='Zypay2/Celo/fee-1' && statement.id===id && statement.node===node &&
      statement.other===this.me && address(statement.wallet));
    if (statement.wallet.toLowerCase()!==commissionAddress.toLowerCase()) {
      await this.mesh.proof([declaration]);
      throw Error('Negociação bloqueada. A assinatura do outro nó indica uma carteira de comissão diferente.');
    }
  }
  // A comissão nunca vem dos votos: o destino é a constante assinada no
  // manifesto. Um voto por outra carteira só pode bloquear a negociação e
  // é divulgado como prova contra quem votou.
  async certify(...args) {
    try {
      const result=await certify(...args);
      await this.punish(result.deviants);
      return result;
    } catch (err) {
      await this.punish(err.deviants);
      throw err;
    }
  }
  async punish(records) {
    for (const record of records||[]) await this.mesh.proof([record]).catch(()=>{});
  }
  async checkPeer(record,id,node,wallet) {
    const remote=await verifyInstallation(record,id,node,this.me,wallet);
    check(!this.state.orders.some(o=>this.blocked.has(o.peer) && o.remote &&
      (o.remote.device===remote.device || o.remote.wallet===remote.wallet)),
      'Instalação ou carteira vinculada a um nó bloqueado neste perfil.');
    return remote;
  }
  async link(o) {
    const {gross,cents}=o.agreement.data;
    const terms=await digest([o.id,o.peer,o.remote.wallet,gross,cents]);
    return signed(this.identity,{type:'link',node:this.me,other:o.peer,id:o.id,hash:o.tag,terms});
  }
  async verifyLink(o,record) {
    const d=await verify(record,'link'),{gross,cents}=o.agreement.data;
    check(d.node===o.peer && d.other===this.me && d.id===o.id && d.hash===o.tag &&
      d.terms===await digest([o.id,this.me,this.account.address.toLowerCase(),gross,cents]));
    o.peerLink=record;
  }
  updateReputation() {
    const {stats,blocked}=reputation(this.state);
    this.stats=stats;
    this.blocked=blocked;
  }
  async saveReputation() {
    this.updateReputation();
    await this.save();
  }
  // Uma restrição a novas negociações não deve impedir a conciliação de
  // envios autorizados ou a entrega do USDC de um PIX já emitido.
  canSettle(o) {
    return !o.archived && (!this.blocked.has(o.peer) || (!this.stats.get(o.peer)?.conflict &&
      (!!o.hashes || o.kind==='receivePix')));
  }
  // Quem publica oferta já aceitou mediar: a senha de transações (contas antigas que a têm) ou a
  // senha da conta é confirmada uma vez na publicação e fica só na memória desta aba para as entregas
  // automáticas (USDC no Receber PIX, PIX no Pagar PIX). Some ao recarregar ou sair.
  async armMediation(second,until) {
    check(hasSession(this.account),'Entre novamente na conta.');
    await checkMediationSecret(this.account,second);
    this.mediation={second,until};
  }
  mediationSecret() {
    // Vale enquanto houver oferta própria aberta (o prazo é renovado com o app aberto) ou
    // negociação em mediação; sem nenhuma, cai no prazo da autorização.
    const active=this.state.offers?.some(o=>!o.closed && o.expires>now()) ||
      this.state.orders?.some(o=>o.maker && pending(o)) || (this.state.escrows||[]).some(t=>!t.done && !t.failed);
    if (this.mediation && (active || this.mediation.until>now())) return this.mediation.second;
    this.mediation=null;
    return null;
  }
  // USDC congelado: o que as ofertas abertas e as mediações ainda não travadas no contrato
  // precisam manter na carteira. As outras saídas do app não usam esse saldo.
  reserved(except,withGas=true) {
    const t=now();
    let total=0, gas=false;
    for (const o of this.state.offers||[]) {
      if (o.closed || o.expires<=t || o.id===except) continue;
      if (o.escrow===1) { total+=EscrowDesk.need(o.side,o.qty); gas=true; }
      else if (o.side==='Venda') total+=o.qty+fee(o.qty);
    }
    for (const o of this.state.orders||[]) {
      const d=o.agreement?.data;
      if (o.maker && o.sender && !o.hashes && pending(o) && valid(d?.gross)) total+=d.gross+fee(d.gross);
    }
    for (const x of this.state.escrows||[]) {
      if (x.role!=='mediator' || x.done || x.failed || x.chain?.state>0 || !valid(x.gross)) continue;
      total+=x.kind==='receivePix' ? x.gross+fee(x.gross)+EscrowDesk.need('Compra',x.gross) : EscrowDesk.need('Compra',x.gross);
      gas=true;
    }
    return total+(gas && withGas?50000:0);
  }
  // Saldo livre para transferências e novas ofertas (saldo na Celo menos o congelado).
  async free() {
    const funds=await celo.balance(this.account.address);
    return {funds,reserved:this.reserved(),free:Math.max(0,funds-this.reserved())};
  }
  // Retira as ofertas que o saldo na Celo deixou de cobrir (USDC movido fora do app).
  async guardOffers() {
    if (this.guarding > now()-120000) return;
    this.guarding=now();
    const own=(this.state.offers||[]).filter(o=>!o.closed && o.expires>now());
    if (!own.some(o=>o.escrow===1 || o.side==='Venda')) return;
    const funds=await celo.balance(this.account.address).catch(()=>null);
    if (funds===null) return;
    for (const o of own.sort((a,b)=>b.expires-a.expires)) {
      if (funds>=this.reserved()) break;
      o.closed=true;
      this.offerNotice='Sua oferta de '+o.side.toLowerCase()+' foi retirada: o saldo USDC ficou abaixo do valor congelado.';
      await this.save();
      await this.mesh.announce(o,true).catch(()=>{});
    }
  }
  async createOffer(side,qty,price,second) {
    check(['Compra','Venda'].includes(side) && valid(qty) && valid(price));
    // Com senha de transações (contas antigas) ou com a senha da conta, confirmada uma vez aqui.
    if (second) await this.armMediation(second,now()+15*60000+7200000);
    const provider = await bank(this.account.id);
    const cents = Number(BigInt(qty)*BigInt(price)/10000000000n);
    check(valid(cents) && cents <= 9999999999,'Valor total da oferta inválido.');
    checkLimit(this.state,this.me,this.stats.get(this.me),cents);
    check(globalThis.ZypayP2P?.getState?.().strongWork!==false,'Aguarde a prova de identidade da rede terminar para publicar ofertas.');
    check(cents<=5000 || this.account.protected || second,'Confirme a senha da conta para oferecer mais de R$ 50.');
    check(!this.state.offers.some(o=>!o.closed && o.side===side && o.expires>now()),
      'Cancele a oferta anterior deste tipo.');
    // As duas ofertas conferem a instituição (compra: saldo para pagar os PIX; venda: a
    // instituição responde para gerar as cobranças) e o USDC livre, que fica congelado.
    if (side === 'Venda') await provider.balance();
    else await provider.funds(cents);
    const funds = await celo.balance(this.account.address);
    // O gás (0,05 USDC) entra uma vez só, em escrowNeed.
    const free = funds - this.reserved(undefined,!this.escrow);
    const escrowNeed = EscrowDesk.need(side,qty)+50000;
    if (this.escrow) check(free >= escrowNeed,side==='Venda' ?
      'Saldo USDC livre insuficiente: a oferta congela '+(escrowNeed/1e6).toFixed(2)+' USDC (valor, comissão, caução de 20% e gás).' :
      'Saldo USDC livre insuficiente para a caução: a oferta congela '+(escrowNeed/1e6).toFixed(2)+' USDC (20% do valor e gás).');
    else if (side === 'Venda') check(free >= qty+fee(qty),'Saldo USDC livre insuficiente.');
    this.assert();
    const offer = {id:crypto.randomUUID(),side,qty,price,expires:expiry(),binding:provider.binding};
    // Com o escrow, a oferta usa o contrato da rede principal. Clientes antigos seguem
    // pelo fluxo anterior na mesma oferta.
    if (this.escrow && this.escrow.canSign()) offer.escrow=1;
    this.state.offers = this.state.offers.filter(o=>!o.closed && o.expires>now());
    this.state.offers.push(offer);
    // Autoriza o escrow a puxar o valor da oferta já na publicação: cada negociação
    // vira uma só transação. Sem a autorização, a oferta segue no fluxo anterior.
    if (offer.escrow) await this.escrow.prepare().catch(()=>{ delete offer.escrow; });
    await this.save();
    await this.mesh.announce(offer);
  }
  async cancelOffer(id) {
    const o = this.state.offers.find(o=>o.id===id && !o.closed);
    check(o,stale);
    o.closed = true;
    await this.save();
    await this.mesh.announce(o,true);
  }
  async invoice(gross,rate={},api) {
    check(valid(gross) && fee(gross)<gross,'O valor não cobre a comissão.');
    this.assert();
    check(this.unlocked());
    const o = {kind:'zypay',id:crypto.randomUUID(),node:this.me,to:this.account.address,gross,expires:expiry(),created:now(),...rate,api};
    this.state.orders.unshift(o);
    await this.save();
    return o;
  }
  async payInvoice(code,api) {
    const inv = parseInvoice(code);
    check(inv.node!==this.me && inv.to.toLowerCase()!==this.account.address.toLowerCase(),
      'Esta cobrança é deste nó ou desta carteira. Use o código do destinatário em outro dispositivo.');
    const previous=this.order(inv.id);
    if (previous) {
      check(previous.kind==='zypay' && previous.sender && previous.peer===inv.node &&
        previous.agreement && invoiceCode(previous.agreement.data)===code,'O código diverge da cobrança registrada.');
      check(!previous.archived,'Cobrança restaurada. Confira os comprovantes antes de tentar novamente.');
      check(!previous.done,'Esta cobrança já foi paga. Consulte o extrato.');
      check(!previous.failed && !previous.hashes && !previous.txs && !previous.paying,
        'Esta cobrança já tem uma tentativa de envio. Consulte o andamento antes de continuar.');
      check(!api && !previous.api,'Esta cobrança já foi registrada. Consulte a operação original.');
      check(this.unlocked() && this.canSettle(previous),'A negociação está bloqueada.');
    }
    const local=await exchange(this);
    const estimate=centsFor(inv.gross,local.price);
    check(!inv.cents || Math.abs(inv.cents-estimate)<=Math.max(1,inv.cents*0.05),
      'A cotação da cobrança diverge do mercado. Peça um novo código.');
    if (previous) {
      await this.checkTerms(previous);
      previous.estimate=Math.max(previous.estimate||0,estimate);
      await this.confirmLink(previous);
      return previous;
    }
    // direct:1 pede o acordo sem o envio de teste (probe:0). Versões anteriores ignoram o
    // campo e assinam probe:1; nesse caso o teste de 0,000001 USDC continua.
    // ZYPAY_FORCE_PROBE simula nos testes um aparelho da versão anterior.
    const request = {id:inv.id,kind:'zypay',wallet:this.account.address,cents:inv.cents||0,price:inv.price||0,invoice:await digest(code),
      ...(globalThis.ZYPAY_FORCE_PROBE?{}:{direct:1}),...await this.presentation(inv.id,inv.node,this.me)};
    const result = await this.mesh.request(inv.node,inv.id,'open',request);
    return this.accept(inv.node,request,result,inv,api,estimate);
  }
  // Transferir para um contato: o pagador informa só o ID do usuário e o valor. O app do
  // destinatário (aberto e nesta versão) gera a cobrança Zypay e devolve o código; daí em
  // diante o fluxo é o mesmo do código de transferência.
  async askInvoice(node,cents) {
    check(peer(node),'ID do usuário inválido. Confira os 64 caracteres.');
    check(node!==this.me,'Este é o seu próprio ID de usuário.');
    check(valid(cents) && cents>=2 && cents<=9999999999,'Informe um valor de pelo menos R$ 0,02.');
    const id=crypto.randomUUID();
    let result;
    try { result=await this.mesh.request(node,id,'askInvoice',{id,cents}); }
    catch (err) {
      this.assert();
      throw Error(/não respondeu|sessão com o outro/.test(err.message) ?
        'O destinatário não respondeu. Ele precisa estar com o Zypay aberto, conectado e atualizado.' : err.message);
    }
    const code=String(result?.code||'');
    const inv=parseInvoice(code);
    check(inv.node===node && inv.cents===cents,'A cobrança do destinatário não confere com o ID ou o valor.');
    return code;
  }
  async answerInvoice(from,r) {
    check(this.unlocked(),'Entre novamente para aceitar uma nova negociação.');
    check(!this.blocked.has(from),'Nó bloqueado para novas negociações.');
    check(valid(r.cents) && r.cents>=2 && r.cents<=9999999999);
    const previous=this.state.orders.find(o=>o.contact===from && o.ask===r.id);
    if (previous) return {code:invoiceCode(previous)};
    // Pedidos de terceiros não podem acumular cobranças abertas.
    const open=this.state.orders.filter(o=>o.contact && !o.peer && pending(o));
    check(open.length<20 && open.filter(o=>o.contact===from).length<3,'Muitas cobranças pendentes para este contato. Tente mais tarde.');
    const o=await invoiceBRL(this,r.cents);
    Object.assign(o,{contact:from,ask:r.id});
    await this.save();
    return {code:invoiceCode(o)};
  }
  // Contatos salvos (ID do usuário e nome), no diário cifrado da conta e no backup.
  async saveContact(id,name) {
    check(peer(id) && id!==this.me,'ID do usuário inválido.');
    name=String(name).trim().replace(/\s+/g,' ').slice(0,40);
    check(name.length>0,'Informe um nome para o contato.');
    const list=this.state.contacts??=[];
    const found=list.find(c=>c.id===id);
    if (found) Object.assign(found,{name,at:now()});
    else { check(list.length<500,'Limite de 500 contatos atingido.'); list.push({id,name,at:now()}); }
    list.sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
    await this.save();
  }
  async deleteContact(id) {
    this.state.contacts=(this.state.contacts||[]).filter(c=>c.id!==id);
    await this.save();
  }
  async repeatPix(code) {
    const hash=await digest(code);
    const parsed=pixCode(code);
    const matches=this.state.orders.filter(o=>o.kind==='payPix' && !o.maker && o.agreement?.data.pix===hash);
    check(!matches.some(o=>pending(o) || o.failed==='commission'),
      'Já existe uma transferência para este código. Confira o extrato.');
    const paid=matches.some(o=>o.done);
    check(!paid || !parsed.unique,'Esta cobrança PIX já foi paga.');
    return paid;
  }
  // Maior valor em centavos que o Mercado atende agora numa única oferta, já com o
  // limite por negociação de cada mediador e sem nós bloqueados.
  liquidity(kind) {
    check(['payPix','receivePix'].includes(kind));
    const blockedWallets=new Set(this.state.orders.filter(o=>this.blocked.has(o.peer) && o.remote?.wallet).map(o=>o.remote.wallet));
    // Ofertas com escrow só contam depois que o mediador confirmou que está pronto agora.
    const ref=referenceNow()?.price;
    if (!ref) reference().catch(()=>{});
    const usable=this.mesh.offers().filter(o=>!blockedWallets.has(String(o.wallet).toLowerCase()) && fairOffer(o,ref) && !weakNode(o.node) &&
      !(kind==='receivePix' && this.escrow?.deniedOffer(o)) && !(this.escrow && o.escrow!==1))
      .map(o=>o.escrow===1 && this.escrow ? {...o,qty:this.escrow.readyQty(o)} : o).filter(o=>o.qty>0);
    return capacity(usable,kind==='payPix'?'Compra':'Venda',this.blocked,
      o=>pixLimit(this.state,o.node,this.stats.get(o.node)));
  }
  async swap(kind,cents,code='',repeat=false,api) {
    check(['payPix','receivePix'].includes(kind) && valid(cents));
    check(kind!=='receivePix' || cents>1,'O recebimento exige pelo menos R$ 0,02 para o teste PIX.');
    if (kind === 'payPix') {
      const value = pixCode(code).cents;
      check(!await this.repeatPix(code) || repeat,'Confirme o novo uso do código PIX.');
      check(!value || value===cents,'Valor do PIX divergente.');
      check(!this.state.orders.some(o=>o.code===code && pending(o)),'Já existe um pagamento pendente para este código.');
    }
    const side = kind === 'payPix' ? 'Compra' : 'Venda';
    // Mesmas regras no app e na API: pergunta aos mediadores com escrow se estão prontos
    // (saldo, caução e instituição) antes de calcular a liquidez.
    if (this.escrow) await this.escrow.probe(this.mesh.offers().filter(o=>o.escrow===1 && o.side===side)).catch(()=>{});
    const max = this.liquidity(kind);
    check(cents <= max, liquidityShortage(max));
    // Oferta fora da faixa de preço justo (cotação externa) nunca é usada.
    const ref=(await reference().catch(()=>null))?.price;
    const offers = candidates(this.mesh.offers().map(o=>o.escrow===1 && this.escrow ? {...o,qty:this.escrow.readyQty(o)} : o)
      .filter(o=>o.qty>0 && fairOffer(o,ref)),side,cents,this.blocked);
    check(offers.length,'Sem oferta que cubra o valor integral deste PIX.');
    let reason='';
    for (const offer of offers) {
      if (this.state.orders.some(o=>this.blocked.has(o.peer) && o.remote?.wallet===offer.wallet.toLowerCase())) continue;
      const req = {kind,id:crypto.randomUUID(),wallet:this.account.address,cents,code,offer:offer.id,price:offer.price};
      // PIX Copia e Cola com o valor total: bancos não fazem a etapa de R$ 0,01. Os testes de
      // valor mínimo ficam só na rede Zypay (USDC). Mediadores antigos ignoram e mandam o teste.
      if (kind==='receivePix') req.full=1;
      // Sem envio de teste quando o mediador também tem esta versão (probe:0 no acordo).
      if (!globalThis.ZYPAY_FORCE_PROBE) req.direct=1;
      if (cents>pixLimit(this.state,offer.node,this.stats.get(offer.node))) continue;
      if (weakNode(offer.node)) continue;
      if (kind==='receivePix' && this.escrow?.deniedOffer(offer)) continue;
      // PIX só com escrow (mediadores atualizados recusam o fluxo antigo).
      if (this.escrow && offer.escrow!==1) continue;
      // Recebimento PIX: o mediador precisa ter na Celo o USDC e a comissão antes de qualquer PIX.
      if (kind==='receivePix') {
        const gross=convert(cents,offer.price);
        const funds=await liquid(offer.wallet,gross+fee(gross)).catch(()=>null);
        if (!funds?.ok) continue;
      }
      // Pagar PIX: confere o próprio saldo antes de pedir ao mediador (ele recusaria com
      // "saldo insuficiente no outro aparelho", que confunde quem paga).
      if (kind==='payPix') {
        // Com escrow, quem paga pelo Zypay cobre também a comissão e o gás do mediador (pixTerms).
        const need=offer.escrow===1 && this.escrow ? pixTerms('payPix',convert(cents,offer.price)).client : convert(cents,offer.price), held=this.reserved?.()||0;
        const funds=await liquid(this.account.address,need+held).catch(()=>null);
        if (funds && !funds.ok) throw Error(funds.available>=need ? frozen : 'Saldo USDC insuficiente na sua carteira para este pagamento.');
      }
      // Mediador com escrow: sem envio de teste; o contrato garante as duas pontas.
      if (offer.escrow===1 && this.escrow) {
        try { return await this.escrow.start(kind,offer,cents,code,api); }
        catch (err) { this.assert(); if (/Saldo USDC|Valor do PIX divergente/.test(err.message)) throw err; reason=err.message; continue; }
      }
      Object.assign(req,await this.presentation(req.id,offer.node,this.me));
      let result;
      try { result = await this.mesh.request(offer.node,offer.id,'open',req); }
      catch (err) { this.assert(); reason=err.message; continue; }
      return this.accept(offer.node,req,result,offer,api);
    }
    throw Error('Nenhum mediador confirmou a operação.'+(reason?' Motivo: '+reason:' Verifique o código, os saldos e a conexão.'));
  }
  async accept(node,r,{agreement,code,link,device,ballot,declaration},source,api,estimate) {
    await this.checkCommission(declaration,r.id,node);
    const d = await verify(agreement,'agreement');
    const incoming = r.kind === 'receivePix', normal = r.kind === 'zypay';
    const remote = normal ? source.to : source.wallet;
    check(d.node===node && d.id===r.id && d.kind===r.kind && d.client===this.me && d.expires>now() &&
      d.expires<=expiry()+60000 && d.from===(incoming ? remote : r.wallet) && d.to===(incoming ? r.wallet : remote) &&
      d.gross===(normal ? source.gross : convert(r.cents,r.price)) && d.cents===(r.cents||0) &&
      d.price===(r.price||0) && d.offer===(r.offer||'') && d.pix===await digest(code) &&
      (incoming ? (d.full===1 ? r.full===1 && pixCode(code).cents===d.cents && d.remainder===undefined :
        pixCode(code).cents===1 && /^[a-f0-9]{64}$/.test(d.remainder)) : code===(r.code||'')) &&
      (d.probe===1 || r.direct===1 && d.probe===0) && d.audit===1 && valid(d.minimum) &&
      (normal ? d.expires===source.expires : d.offer===source.id) && !this.order(r.id));
    check(incoming ? d.minimum===d.gross : d.minimum<=d.gross-fee(d.gross));
    // Antes de exibir o PIX, confere de novo o saldo público do mediador.
    if (incoming) check((await liquid(remote,owed(d,d.gross))).ok,'O mediador não tem saldo USDC suficiente. Nenhum PIX foi solicitado.');
    this.assert();
    const evidence=await this.certify(r.id,this.me,node,r.kind,r.ballot,ballot);
    if (!normal) checkLimit(this.state,node,this.stats.get(node),d.cents,evidence);
    check(normal || !weakNode(node),'O mediador ainda não concluiu a prova de identidade. Nenhum PIX foi solicitado.');
    check(await digest(evidence)===await digest(d.certificate),'A votação divergiu. Nenhum envio foi autorizado.');
    const identity=await this.checkPeer(device,r.id,node,remote);
    const tag = await digest(d);
    const o = {id:r.id,created:now(),kind:r.kind,expires:d.expires,agreement,peer:node,code,sender:!incoming,api,estimate,
      ballots:[r.ballot,ballot],declaration,
      tag,remote:identity};
    await this.verifyLink(o,link);
    o.link=await this.link(o);
    // O mesmo recibo assinado deve sobreviver à perda da resposta do destinatário.
    // Uma nova assinatura para o mesmo acordo não é uma repetição válida do ACK.
    if (normal) o.pendingAck=true;
    else check(await this.mesh.request(node,r.id,'ack',{id:r.id,tag,link:o.link})===true);
    this.state.orders.unshift(o);
    await this.save();
    if (normal) await this.confirmLink(o);
    return o;
  }
  async confirmLink(o) {
    if (!o.pendingAck) return;
    check(o.kind==='zypay' && o.sender && pending(o) && !o.txs && !o.hashes && this.canSettle(o));
    check(await this.mesh.request(o.peer,o.id,'ack',{id:o.id,tag:o.tag,link:o.link})===true,wait);
    delete o.pendingAck;
    await this.save();
  }
  async open(from,r) {
    check(this.unlocked(),'Entre novamente para aceitar uma nova negociação.');
    check(!this.blocked.has(from),'Nó bloqueado para novas negociações.');
    const {id,kind,wallet} = r;
    const normal = kind === 'zypay', sell = kind === 'receivePix';
    const oldOrder = this.order(id);
    check(address(wallet) && wallet.toLowerCase()!==this.account.address.toLowerCase() && uuid(id));
    check(normal || sell || kind==='payPix');
    // Decisão do Luan (18/12): PIX só pelo escrow, onde a comissão e o gás são de quem usa o Zypay.
    // O fluxo antigo (sem escrow) fica recusado para que um app antigo ou adulterado não empurre as taxas ao mediador.
    check(normal || !this.escrow,'Atualize o Zypay: o PIX agora só funciona com o contrato de escrow.');
    await this.checkCommission(r.declaration,id,from);
    let offer,provider,charge,gross,cents=0,price=0,code='',expires=expiry();
    if (normal) {
      check(oldOrder?.node===this.me && !oldOrder.archived && oldOrder.kind===kind && !oldOrder.done && !old(oldOrder) &&
        r.invoice===await digest(invoiceCode(oldOrder)),stale);
      check(!oldOrder.peer || oldOrder.peer===from && oldOrder.agreement.data.from===wallet &&
        !oldOrder.hashes && !oldOrder.peerLink,stale);
      ({gross,expires}=oldOrder);
      cents=oldOrder.cents||0;
      price=oldOrder.price||0;
      check(cents===(r.cents||0) && price===(r.price||0),stale);
    } else {
      check(!oldOrder && valid(r.cents) && r.cents<=9999999999 && uuid(r.offer) && (!sell || r.cents>1));
      offer = this.state.offers.find(o=>o.id===r.offer && o.price===r.price && !o.closed && o.expires>now());
      check(offer?.side===(sell?'Venda':'Compra'),stale);
      price = offer.price;
      cents = r.cents;
      check(cents<=5000 || this.account.protected || this.mediationSecret(),'Oferta sem autorização de valor elevado.');
      gross = convert(cents,price);
      check(gross<=offer.qty);
      provider = await bank(this.account.id,offer.binding);
      if (!sell) code = r.code;
    }
    const remote=await this.checkPeer(r.device,id,from,wallet);
    const {device,ballot,declaration}=await this.presentation(id,from,from);
    const certificate=await this.certify(id,from,this.me,kind,r.ballot,ballot);
    if (!normal) checkLimit(this.state,this.me,this.stats.get(this.me),cents,certificate);
    if (!normal && !sell) {
      const pix=await digest(code);
      const unique=pixCode(code).unique;
      check(!this.state.orders.some(item=>item.maker && item.kind==='payPix' && item.agreement?.data.pix===pix &&
        (pending(item) || unique && item.paying)),'Código PIX reservado ou já utilizado.');
      const expiresAt=await provider.decode(code,cents);
      check(!expiresAt || expiresAt>now()+30*60000,'Código PIX com validade insuficiente para a liquidação.');
      await provider.funds(cents);
    }
    const base = {type:'agreement',node:this.me,client:from,id,kind,expires,offer:offer?.id || '',
      from:sell ? this.account.address : wallet,to:sell ? wallet : this.account.address,gross,cents,price,
      probe:r.direct===1?0:1,audit:1,certificate};
    const q = await celo.quote(base,await digest(base));
    let trial;
    if (sell && r.full===1) {
      this.assert();
      charge = await provider.create(cents,id);
      check(!this.state.orders.some(item=>[item.trial,item.ref].some(ref=>ref===charge.ref)),
        'A instituição reutilizou uma cobrança PIX.');
      code = charge.code;
      check(pixCode(code).cents===cents,'A cobrança PIX não tem o valor combinado.');
      base.full=1;
      charge={ref:charge.ref};
    } else if (sell) {
      this.assert();
      trial = await provider.create(1,crypto.randomUUID());
      code = trial.code;
      check(pixCode(code).cents===1,'A instituição não aceitou o PIX de teste.');
      this.assert();
      charge = await provider.create(cents-1,id);
      check(!this.state.orders.some(item=>[item.trial,item.ref].some(ref=>ref===charge.ref || ref===trial.ref)),
        'A instituição reutilizou uma cobrança PIX.');
      check(charge.ref!==trial.ref && code!==charge.code && pixCode(charge.code).cents===cents-1,
        'A cobrança PIX não tem o valor combinado.');
      base.remainder=await digest(charge.code);
    }
    check(expires>now() && connected(from),stale);
    // O pagador recota antes de assinar. Com um provedor fora, o gás vem do maior de
    // dois em vez da mediana de três, e o custo sobe alguns centésimos. Aceitar até o
    // dobro do custo da rede estimado aqui; no recebimento PIX o líquido é o bruto.
    const d = {...base,pix:await digest(code),minimum:sell ? q.net : Math.max(2,q.net-q.cost)};
    const agreement = await signed(this.identity,d);
    const o = oldOrder || {id,kind,created:now(),expires};
    Object.assign(o,{peer:from,agreement,code,sender:sell,tag:await digest(d),maker:!normal,declaration:r.declaration,
      binding:provider?.binding,ref:charge?.ref,trial:trial?.ref,remainder:charge?.code,remote,ballots:[r.ballot,ballot]});
    o.link = await this.link(o);
    if (offer) {
      // A oferta continua com o que sobrou. Só fecha quando o resto não cobre
      // um PIX mínimo (R$ 0,02). A conferência e o desconto ficam juntos, sem
      // espera no meio, para duas negociações simultâneas não passarem do total.
      check(!offer.closed && offer.expires>now() && gross<=offer.qty,stale);
      offer.qty -= gross;
      offer.closed = remaining(offer) < 2;
      this.state.orders.unshift(o);
    }
    await this.save();
    if (offer) await this.mesh.announce(offer,offer.closed);
    return {agreement,code,link:o.link,device,ballot,declaration};
  }
  async respond(from,action,r) {
    if (action.startsWith('tn')) return this.testnet.respond(from,action,r);
    if (isEscrowAction(action)) { check(this.escrow,'Escrow indisponível.'); return this.escrow.respond(from,action,r); }
    if (action==='open') return this.open(from,r);
    if (action==='askInvoice') return this.answerInvoice(from,r);
    const o = this.order(r.id);
    check(o?.peer===from && !o.archived && o.tag===r.tag && o.agreement && !this.stats.get(from)?.conflict);
    const d = o.agreement.data;
    if (action==='ack') {
      check(o.remote && !o.done && !o.failed);
      if (o.peerLink) return o.peerLink.signature===r.link?.signature;
      await this.verifyLink(o,r.link);
      await this.save();
      return true;
    }
    if (action==='pixStage') {
      check(o.peerLink && o.maker && o.kind==='receivePix' && (d.remainder || d.full===1));
      // Liberar apenas depois de persistir a confirmação do primeiro PIX.
      await this.saved;
      this.assert();
      if (o.credit && !o.txs && !o.hashes) o.autoNext=0;
      let release=!!d.remainder && o.pixChecked && !o.credit && !old(o);
      if (release && !(await liquid(this.account.address,owed(d,d.gross))).ok) {
        // Sem liquidez o restante do PIX não é liberado ao pagador.
        release=false;
        o.error=shortage;
      }
      return {tag:o.tag,code:release?o.remainder:'',paid:!!o.credit};
    }
    check(!o.sender);
    if (action==='ready' || action==='probe') {
      // Um PIX já creditado continua criando obrigação de entrega após expirar o QR.
      check((!d.certificate || o.peerLink) && this.canSettle(o) && !o.hashes && (!old(o) || o.kind==='receivePix' || action==='probe') &&
        valid(r.net) && r.net>=d.minimum && r.net<=d.gross && !o.failed);
      if (action==='ready') {
        check(!o.pilot && !o.failed && !o.done && (o.kind==='receivePix' ? r.net===d.gross : r.net<=d.gross-fee(d.gross)));
        await this.checkTerms(o);
        const ballot=await collect(o.id,from,this.me,o.tag,this);
        const certificate=await this.certify(o.id,from,this.me,o.kind,r.ballot,ballot,o.tag);
        if (o.kind==='payPix') checkLimit(this.state,this.me,this.stats.get(this.me),d.cents,certificate);
        // Teste de liquidez antes da primeira assinatura do remetente.
        check((await liquid(d.from,owed(d,r.net))).ok,counterpart);
        o.authorization={ballots:[r.ballot,ballot],certificate,net:r.net};
        await this.save();
      }
      if (action==='probe') {
        check(o.authorization && (!o.pilot || o.pilot===r.hashes[0]) &&
          (o.authorization.net===undefined || o.authorization.net===r.net));
        if (!await celo.confirmed(d,o.tag,r.net,r.hashes,1)) return {};
        o.pilot=r.hashes[0];
        await this.save();
        // Após o teste, o remetente precisa manter o restante e a comissão.
        // Retirar a liquidez prometida depois do teste é tratado como fraude.
        const funds=await liquid(d.from,owed(d,r.net,true));
        if (!funds.ok) {
          await this.flagFraud(o,'liquidity','A carteira de origem retirou o saldo após o teste. A negociação foi encerrada e denunciada automaticamente.');
          throw Error(counterpart);
        }
      }
      if (o.kind==='payPix') {
        const p = await bank(this.account.id,o.binding);
        await p.decode(o.code,d.cents);
        await p.funds(d.cents);
      }
      return {tag:o.tag,net:r.net,pilot:o.pilot,liquid:true,
        ...(action==='ready'?{ballot:o.authorization.ballots[1],certificate:o.authorization.certificate}:{})};
    }
    if (action==='finish') {
      check(o.signature && r.block?.[0]?.signature===o.signature.signature);
      await validateBlock(r.block);
      await this.complete(o,r.block);
      return true;
    }
    check(action==='confirm' && valid(r.net) && r.net>=d.minimum &&
      (o.kind==='receivePix' ? r.net===d.gross : r.net<=d.gross-fee(d.gross)));
    if (!o.hashes) {
      if (d.audit===1) {
        await this.checkTerms(o);
        check(o.peerLink && o.authorization && !o.failed && !o.done &&
          (o.authorization.net===undefined || o.authorization.net===r.net));
        checkCertificate(o.authorization);
      }
      check(d.probe===0 || !(d.probe || o.authorization && o.kind!=='zypay') || o.pilot && o.pilot===r.hashes[0] && r.hashes.length===3);
      if (!await celo.confirmed(d,o.tag,r.net,r.hashes)) return {};
      Object.assign(o,{hashes:r.hashes,net:r.net,readyPix:o.kind==='payPix'});
      await this.save();
    }
    check(o.net===r.net && o.hashes.join()===r.hashes.join());
    if (o.readyPix && !o.end) return {};
    return {end:o.end||'',signature:await this.receipt(o)};
  }
  async checkTerms(o) {
    const d=await verify(o.agreement,'agreement');
    if (d.audit===1) await this.checkCommission(o.declaration,o.id,o.peer);
    const mine=o.kind==='receivePix'?o.sender:!o.sender;
    check(d.id===o.id && d.kind===o.kind && o.tag===await digest(d) &&
      d.node===(mine?this.me:o.peer) && d.client===(mine?o.peer:this.me) && (o.sender?d.from:d.to)===this.account.address);
    if (d.certificate) checkCertificate(d);
    if (o.kind==='payPix') check(o.code && await digest(o.code)===d.pix,'O código PIX da ordem foi alterado.');
    if (o.remote) check((o.sender?d.to:d.from).toLowerCase()===o.remote.wallet);
  }
  async review(o) {
    check(o.sender && !o.done && !o.failed && !o.hashes && !old(o) && this.canSettle(o),stale);
    await this.checkTerms(o);
    await this.confirmLink(o);
    if (o.kind==='receivePix') check(o.credit,'Aguardando a confirmação do PIX.');
    const q = await celo.quote(o.agreement.data,o.tag);
    check(q.net>=o.agreement.data.minimum,'A taxa aumentou além do limite combinado. Atualize a cotação.');
    // A mediação usa o próprio saldo congelado; as demais saídas não podem usá-lo.
    if (!o.maker) check(q.available-this.reserved()>=q.required,frozen);
    return q;
  }
  cancelApi() {
    if (this.apiPermit) {
      clearTimeout(this.apiPermit.timer);
      this.apiPermit.signer.close();
      this.apiPermit=null;
    }
  }
  async approveApi(o,q,password,second,shareFee) {
    check((this.userUnlocked||this.unlocked)() && o.api && !this.apiPermit && q.tag===o.tag && q.until>now() &&
      o.sender && !o.hashes && !old(o) && this.canSettle(o),'Ordem indisponível ou outra autorização em andamento.');
    await this.guard();
    await this.checkTerms(o);
    const plan=structuredClone(q);
    const signer=await orderSigner(this.account,password,second,o.agreement.data,plan,0,o.estimate);
    if (!(this.userUnlocked||this.unlocked)() || !this.active() || q.until<=now()) {signer.close();throw Error(stale);}
    const timer=setTimeout(()=>{this.cancelApi();this.changed();},q.until-now());
    this.apiPermit={id:o.id,plan,signer,shareFee,timer};
    this.changed();
  }
  async confirmApi(o,active) {
    const permit=this.apiPermit;
    check(o?.api && permit?.id===o.id && permit.plan.until>now() && active());
    try {await this.pay(o,permit.plan,null,null,permit.shareFee,permit,active);}
    finally {if (this.apiPermit===permit) this.cancelApi();}
  }
  async pay(o,q,password,second,shareFee=false,permit=null,active=()=>true) {
    check(!this.apiPermit || permit===this.apiPermit,'Cancele a autorização da API antes de enviar.');
    check(this.unlocked());
    check(o.tag===q.tag && !this.state.orders.some(item=>item.txs && !item.confirmed),
      'Já existe um envio pendente. Consulte o andamento antes de continuar.');
    const ballot=await collect(o.id,this.me,o.peer,o.tag,this);
    const ready = await this.mesh.request(o.peer,o.id,'ready',{id:o.id,tag:o.tag,net:q.net,ballot});
    check(ready.tag===o.tag && ready.net===q.net,wait);
    const certificate=await this.certify(o.id,this.me,o.peer,o.kind,ballot,ready.ballot,o.tag);
    check(await digest(ready.certificate)===await digest(certificate),'Votação divergente antes da assinatura.');
    if (o.kind==='payPix') checkLimit(this.state,o.peer,this.stats.get(o.peer),o.agreement.data.cents,certificate);
    const next = await this.review(o);
    check(next.from===q.from && next.to===q.to && next.commission===q.commission &&
      next.probeTag===q.probeTag && next.limits.length===q.limits.length &&
      next.nonce===q.nonce && next.required<=q.required && next.net>=q.net &&
      BigInt(next.price)<=BigInt(q.price) && next.limits.every((v,i)=>BigInt(v)<=BigInt(q.limits[i])),
      'A cotação mudou. Revise os valores novamente.');
    await this.guard();
    const plan=structuredClone(q);
    const signer=permit?.signer||await orderSigner(this.account,password,second,o.agreement.data,plan,0,o.estimate);
    try {
      this.assert();
      check(this.unlocked() && connected(o.peer) && !old(o) && plan.until>now(),wait);
      await this.checkTerms(o);
      const tx=await signer.sign(plan,0);
      check(this.unlocked() && plan.until>now() && active() && (!permit||permit===this.apiPermit),wait);
      if (permit) {clearTimeout(permit.timer);this.apiPermit=null;}
      Object.assign(o,{plan,shareFee,txs:[tx],hashes:[tx.hash],net:plan.net,cost:plan.cost,
        authorization:{ballots:[ballot,ready.ballot],certificate}});
      this.signers.set(o.id,signer);
    } catch(err) {signer.close();throw err;}
    await this.save();
    await this.advance(o);
  }
  async resume(o,password,second) {
    check(this.unlocked() && o.needsSigner && o.txs?.length && this.canSettle(o),stale);
    await this.guard();
    await this.checkTerms(o);
    const signer=await orderSigner(this.account,password,second,o.agreement.data,o.plan,o.txs.length,o.estimate);
    if (!this.unlocked() || !this.active()) {signer.close();throw Error(stale);}
    this.dropSigner(o);
    this.signers.set(o.id,signer);
    await this.advance(o);
  }
  async payout(o,password,second) {
    check(this.unlocked() && o.readyPix && !o.paying && !o.queuedPix && !o.done && this.canSettle(o),stale);
    await this.guard();
    await this.checkTerms(o);
    await authorizeWallet(this.account,password,()=>true,second,o.agreement.data);
    this.assert();
    check(this.unlocked());
    this.payouts.set(o.id,{until:now()+7200000,tag:o.tag,hashes:o.hashes.join()});
    o.queuedPix=true;
    await this.advance(o);
  }
  async releasePix(o) {
    const permit=this.payouts.get(o.id);
    if (!permit || now()>=permit.until) {
      this.payouts.delete(o.id);
      o.queuedPix=false;
      return;
    }
    await this.guard();
    await this.checkTerms(o);
    check(permit.tag===o.tag && permit.hashes===o.hashes.join() && !o.paying && o.readyPix);
    const d = o.agreement.data;
    if (!await celo.confirmed(d,o.tag,o.net,o.hashes,undefined,true)) return;
    const p = await bank(this.account.id,o.binding);
    await p.decode(o.code,d.cents);
    await p.funds(d.cents);
    this.assert();
    check(permit===this.payouts.get(o.id) && now()<permit.until && await digest(o.code)===d.pix);
    check(!this.state.orders.some(item=>item!==o && item.paying && item.agreement?.data.pix===d.pix && !item.end),
      'Já existe um PIX sem resposta para este código. Confira o extrato.');
    const verifyPermit=async()=>{
      await this.guard();
      await bank(this.account.id,o.binding);
      this.assert();
      check(permit===this.payouts.get(o.id) && permit.until>now() && permit.tag===o.tag &&
        permit.hashes===o.hashes.join() && this.canSettle(o) && !o.failed && !o.done);
    };
    await verifyPermit();
    o.queuedPix=false;
    o.paying = true;
    await this.save();
    try {
      await verifyPermit();
      o.payout = await p.pay(o.code,d.cents,o.id,async()=>{
        await verifyPermit();
        check(!o.approving && await digest(o.code)===d.pix);
        o.approving=true;
        await this.save();
        await verifyPermit();
      });
      o.approvedAt = now();
    } finally {this.payouts.delete(o.id);}
    await this.save();
    await this.settle(o);
  }
  async receipt(o) {
    if (o.signature) return o.signature;
    const hash = await digest([o.tag,o.hashes,o.net,o.end||'']);
    const data={type:'receipt',node:this.me,other:o.peer,id:o.id,hash,prev:this.state.head};
    if (o.agreement.data.audit===1) {
      data.commission=await digest([o.tag,o.hashes.at(-1)]);
      if (o.sender && o.shareFee) data.audit={tag:o.tag,hash:o.hashes.at(-1)};
    }
    o.signature = await signed(this.identity,data);
    await this.save();
    return o.signature;
  }
  async complete(o,block) {
    if (o.done) return;
    const hash = await validateBlock(block);
    check(block.some(s=>s.data.node===this.me && s.signature===o.signature.signature));
    o.done = now();
    o.block = block;
    this.state.head = hash;
    delete o.code;
    delete o.remainder;
    delete o.txs;
    this.dropSigner(o);
    await this.saveReputation();
    await this.mesh.block(block);
  }
  async advance(o) {
    if (!o || o.done || o.failed || !o.peer) return;
    // Conferir na própria instituição um PIX que o mediador já pagou não depende do outro nó:
    // mesmo com o nó bloqueado ou em conflito, a ordem fecha quando o PIX é confirmado.
    if (!this.canSettle(o)) { if (o.maker && o.kind==='payPix' && o.readyPix) await this.settle(o); return; }
    try {
      await this.settle(o);
      if (!o.failed) o.error='';
    } catch (err) {
      if (!(err instanceof celo.TransferReverted) || !o.txs) throw err;
      const count=o.plan?.limits.length||o.txs.length;
      o.failed = err.index===count-1 ? 'commission' : 'principal';
      o.partial = err.index===1 && count===3 ? 1 : 0;
      this.dropSigner(o);
      o.failedAt = now();
      o.error = err.message;
      delete o.txs;
      await this.saveReputation();
    }
  }
  // Mediador do Pagar PIX (fluxo antigo): o USDC já chegou (conferido na Celo) e o PIX foi enviado, mas a
  // instituição não confirma pela API. Depois de 10 min, o mediador confere o extrato e fecha a ordem neste
  // aparelho. Nenhum valor se move: só o registro local é encerrado.
  async closePaidOrder(o) {
    check(manualClose(o),'Esta ordem não pode ser concluída manualmente.');
    o.done=now();
    o.closedLocally=true;
    o.closedManually=true;
    delete o.txs;
    this.dropSigner(o);
    await this.saveReputation();
  }
  // Ordem sem nenhum valor movimentado (sem USDC enviado nem PIX confirmado): o usuário encerra.
  async cancelOrder(o) {
    check(cancelable(o),'Esta ordem já movimentou valores e não pode mais ser cancelada.');
    o.stopped=true;
    this.dropSigner(o);
    this.payouts.delete(o.id);
    o.failed=now();
    o.error='Ordem cancelada por você. Nenhum valor saiu da sua carteira.';
    await this.saveReputation();
  }
  async stopAfterTest(o) {
    check(canStop(o),'O restante já foi autorizado. Confira o andamento.');
    check(await celo.confirmed(o.agreement.data,o.tag,o.net,o.hashes,1),
      'Aguarde a confirmação do teste na Celo antes de encerrar.');
    o.stopped=true;
    this.dropSigner(o);
    o.failed='principal';
    o.partial=1;
    o.error='Encerrado após o teste de 0,000001 USDC. Restante e comissão não enviados.';
    delete o.txs;
    await this.saveReputation();
  }
  async settle(o) {
    const d = o.agreement.data;
    if (o.queuedPix && !o.paying) return this.releasePix(o);
    if (o.maker && o.kind==='payPix' && o.readyPix && !o.paying && !o.end && !o.payout) return this.autoPayout(o);
    const late=o.kind==='receivePix' && o.expires<=now();
    if (late && !o.pixPaid && !o.credit) {
      // QR vencido: confere o PIX tardio a cada 5 min por até 24 h, sem consultar a instituição a cada 10 s.
      if (now()-o.expires>lateWindow || now()<(o.lateNext||0)) return;
      o.lateNext=now()+300000;
    }
    if ((d.remainder || d.full===1) && !o.maker && !o.pixPaid && !o.hashes && (!old(o) || d.full===1) && connected(o.peer)) {
      const stage=await this.mesh.request(o.peer,o.id,'pixStage',{id:o.id,tag:o.tag});
      check(stage.tag===o.tag);
      if (stage.paid) {
        o.pixPaid=true;
        o.pixPaidAt??=now();
        delete o.code;
        await this.save();
      } else if (d.remainder && stage.code && !o.pixChecked) {
        check(await digest(stage.code)===d.remainder && pixCode(stage.code).cents===d.cents-1);
        // O restante só aparece se o mediador ainda tiver o USDC prometido.
        if (!(await liquid(d.from,owed(d,d.gross))).ok)
          return this.flagFraud(o,'liquidity','O mediador retirou o saldo USDC após o PIX de teste. Não pague o restante. A negociação foi denunciada automaticamente.');
        o.code=stage.code;
        o.pixChecked=true;
        await this.save();
      }
      return;
    }
    if (o.maker && o.kind==='receivePix' && !o.credit) {
      const p = await bank(this.account.id,o.binding);
      if (o.trial && !o.pixChecked) {
        if (!await p.received(o.trial,1)) return;
        o.pixChecked=true;
        await this.save();
      }
      if (await p.received(o.ref,d.cents-Number(!!o.trial))) {
        o.credit = true;
        await this.save();
      }
      return;
    }
    if (o.readyPix && !o.end && (o.payout || o.paying)) {
      // Só leitura: se a integração foi reconectada (outra credencial), consulta com a atual.
      // O PIX é localizado pelo identificador do pagamento, então outra conta não o encontra.
      const p = await bank(this.account.id,o.binding).catch(err=>
        /integração vinculada/.test(err.message) ? bank(this.account.id) : Promise.reject(err));
      const ref = o.payout || (p.id==='woovi' && o.id);
      const info = {};
      const end = ref && await p.paid(ref,d.cents,o.code,info);
      if (end) {
        delete o.authorize;
        this.checkPixReceipt(o,end);
        o.end = end;
        await this.save();
      } else if (info.seen && o.error!==info.seen) {
        o.error=info.seen;
        if (manualApproval(o,info,now()) !== !!o.authorize) o.authorize ? delete o.authorize : o.authorize = info.awaiting;
        await this.save();
      } else if (manualApproval(o,info,now()) !== !!o.authorize) {
        if (o.authorize) delete o.authorize;
        else o.authorize = info.awaiting;
        await this.save();
      }
      return;
    }
    // Mediador do Pagar PIX: USDC conferido na Celo (readyPix) e PIX confirmado pela instituição.
    // O outro aparelho fecha a ordem com a assinatura final; se ele não fizer isso em 15 min
    // (app fechado, versão antiga ou nó bloqueado), a ordem fecha aqui como concluída. O mediador
    // continua respondendo ao "confirm" do outro lado depois disso.
    if (o.maker && o.kind==='payPix' && o.readyPix && o.end) {
      o.endAt ??= now();
      if (now()-o.endAt>=900000) {
        o.done=now();
        o.closedLocally=true;
        delete o.txs;
        this.dropSigner(o);
        await this.saveReputation();
      } else await this.save();
      return;
    }
    if (!o.sender) {
      // PIX confirmado: cobra o mediador periodicamente até o USDC chegar. Não expira;
      // a denúncia automática de 6 h continua valendo sem encerrar a cobrança.
      if (o.kind==='receivePix' && d.full===1 && o.pixPaid && !o.maker && !o.hashes && !o.pilot &&
          now()>=(o.chargeNext||0) && connected(o.peer)) {
        o.charges=(o.charges||0)+1;
        o.chargeNext=now()+backoff(o.charges);
        o.chargedAt=now();
        await this.mesh.request(o.peer,o.id,'pixStage',{id:o.id,tag:o.tag}).catch(err=>{o.error=err.message;});
      }
      return this.watchDelivery(o);
    }
    if (o.maker && o.kind==='receivePix' && o.credit && !o.txs && !o.hashes) return this.deliver(o);
    if (!o.txs) return;
    if (!o.confirmed) {
      const count=o.plan?.limits.length||o.txs.length;
      for (let i=0;i<count;i++) {
        let tx=o.txs[i];
        if (tx?.sent && now()-tx.sent<60000) continue;
        // Sem repassar a comissão enquanto o principal puder ter falhado.
        if (i && !await celo.confirmed(d,o.tag,o.net,o.hashes,i)) return;
        if (count===3 && i===1 && !o.probeAck) {
          if (o.kind==='payPix' && o.expires<=now()) return this.stopAfterTest(o);
          // Teste concluído: confere de novo o próprio saldo antes de assinar o restante.
          if (!tx && o.plan && !(await liquid(o.plan.from,pendingCost(o.plan,1))).ok) throw Error(shortage);
          const result=await this.mesh.request(o.peer,o.id,'probe',{id:o.id,tag:o.tag,net:o.net,hashes:o.hashes});
          if (result.tag!==o.tag || result.net!==o.net || result.pilot!==o.hashes[0]) return;
          // A outra ponta só responde depois de conferir o saldo da origem e da instituição.
          check(result.liquid===true,counterpart);
          if (o.kind==='payPix' && o.expires<=now()) return this.stopAfterTest(o);
          if (tx) {o.probeAck=true;await this.save();}
        }
        if (!tx) {
          const signer=this.signers.get(o.id);
          if (!signer?.valid()) {o.needsSigner=true;return;}
          await this.guard();
          await this.checkTerms(o);
          await celo.verifyPlan(d,o.plan);
          check(o.plan.net===o.net && o.plan.tag===o.tag && o.txs.length===i);
          await celo.checkNextNonce(o.plan,i);
          this.assert();
          tx=await signer.sign(o.plan,i);
          this.assert();
          if (count===3 && i===1) o.probeAck=true;
          o.txs.push(tx);
          o.hashes.push(tx.hash);
          await this.save();
          if (i===count-1) this.dropSigner(o);
        }
        await this.guard();
        this.assert();
        try { await celo.publish(tx); }
        catch (err) { await this.save(); throw err; }
        tx.sent = now();
        await this.save();
      }
      if (!await celo.confirmed(d,o.tag,o.net,o.hashes)) return;
      o.confirmed = true;
      o.confirmedAt = now();
      await this.save();
    }
    const ref = {id:o.id,tag:o.tag};
    const {signature,end} = await this.mesh.request(o.peer,o.id,'confirm',{...ref,net:o.net,hashes:o.hashes});
    if (!signature) return this.watchDelivery(o);
    const other = await verify(signature,'receipt');
    check(other.node===o.peer && other.other===this.me && other.id===o.id && typeof end==='string' &&
      (o.kind==='payPix' ? /^[A-Za-z0-9_-]{8,64}$/.test(end) : end==='') &&
      other.hash===await digest([o.tag,o.hashes,o.net,end]));
    if (o.kind==='payPix') this.checkPixReceipt(o,end);
    o.end = end;
    const block = [signature,await this.receipt(o)];
    await validateBlock(block);
    check(await this.mesh.request(o.peer,o.id,'finish',{...ref,block})===true);
    await this.complete(o,block);
  }
  // Detecção automática: liquidez retirada após o teste ou mediador que não
  // entrega no prazo. Usa a mesma denúncia e as mesmas regras de bloqueio.
  async flagFraud(o,reason,message,fail=true) {
    if (o.fraud || o.done) return;
    o.fraud={reason,at:now()};
    o.error=message;
    if (fail && !o.failed) {
      o.failed=reason;
      o.failedAt=now();
      this.dropSigner(o);
    }
    await this.save();
    if (o.reportedAt) return;
    try { await this.reportFailure(o); }
    catch {
      o.reportedAt??=now();
      await this.saveReputation();
    }
  }
  // Mediador: PIX creditado pela instituição, o USDC sai sozinho com a carteira destravada
  // no login. Falhas tentam de novo com intervalo crescente; valores que exigem senha de
  // transações ficam para o Transferir.
  async deliver(o) {
    if (now()<(o.autoNext||0) || !this.unlocked() || !hasSession(this.account)) return;
    try {
      const q=await this.review(o);
      await this.pay(o,q,null,this.mediationSecret(),true);
      o.autoTries=0;
    } catch (err) {
      o.autoTries=(o.autoTries||0)+1;
      o.autoNext=now()+backoff(o.autoTries);
      throw err;
    }
  }
  // Mediador do Pagar PIX: USDC recebido, o PIX é autorizado sozinho (a oferta publicada
  // é o consentimento). O envio do PIX continua esperando a finalização na Celo.
  async autoPayout(o) {
    if (now()<(o.autoNext||0) || !this.unlocked() || !hasSession(this.account)) return;
    try {
      await this.payout(o,null,this.mediationSecret());
      o.autoTries=0;
    } catch (err) {
      o.autoTries=(o.autoTries||0)+1;
      o.autoNext=now()+backoff(o.autoTries);
      throw err;
    }
  }
  async watchDelivery(o) {
    if (o.done || o.failed || o.fraud) return;
    const since=o.kind==='payPix' && o.sender ? o.confirmedAt : o.kind==='receivePix' && !o.maker ? o.pixPaidAt : 0;
    if (!since) return;
    const d=o.agreement.data;
    // PIX pago e teste USDC ainda não enviado: o mediador precisa manter o saldo.
    if (o.kind==='receivePix' && !o.pilot && !o.hashes && now()-(this.lastLiquidity?.get(o.id)||0)>=60000) {
      (this.lastLiquidity??=new Map()).set(o.id,now());
      if (!(await liquid(d.from,owed(d,d.gross))).ok)
        return this.flagFraud(o,'liquidity','O mediador retirou o saldo USDC depois de receber o PIX. A negociação foi denunciada automaticamente.',false);
    }
    if (now()-since>=deliveryWindow)
      await this.flagFraud(o,'delivery','O mediador não concluiu a entrega no prazo. A negociação foi denunciada automaticamente.',false);
  }
  checkPixReceipt(o,end) {
    check(typeof end==='string' && /^[A-Za-z0-9_-]{8,64}$/.test(end) &&
      (!o.end || o.end===end) && !this.state.orders.some(item=>item!==o && item.end===end),
      'Comprovante PIX inválido ou já vinculado a outra negociação.');
  }
  async reportFailure(o,description) {
    check(o?.peer && this.order(o.id)===o && !o.reportedAt,'Falha já registrada ou negociação indisponível.');
    const link = o.block?.find(s=>s.data.node===o.peer) || o.peerLink || o.link;
    check(!description || o.peerLink?.data.terms);
    if (link?.data.node===o.peer) {
      const {gross,cents}=o.agreement.data;
      const details=description?{description,wallet:this.account.address,gross,cents,at:now()}:undefined;
      const notice = await signed(this.identity,{type:'report',node:this.me,other:o.peer,id:o.id,
        hash:await digest(link.data),details});
      await this.mesh.report({notice,link,block:o.block,terms:details && o.block ? o.peerLink : undefined},null,o);
    } else {
      o.reportedAt = now();
      await this.saveReputation();
    }
  }
  // Os anúncios das ofertas valem 46 s na malha. Eles saem num ciclo próprio para
  // não esperarem a conciliação das negociações, que pode passar disso quando
  // há várias pendentes ou a Celo responde devagar, e a oferta sumiria do Mercado.
  async heartbeat() {
    if (this.syncing || !this.active() || this.broken) return;
    this.syncing = true;
    try { await this.mesh.sync(); if (this.unlocked()) await this.guardOffers(); }
    catch {}
    finally { this.syncing = false; }
  }
  async tick() {
    this.heartbeat();
    if (this.running || !this.active() || this.broken) return;
    this.running = true;
    try {
      // Recebimentos PIX vencidos seguem por 24 h para captar um PIX pago tarde.
      const late=o=>o.kind==='receivePix' && !o.done && !o.failed && !o.archived && now()-o.expires<=lateWindow;
      for (const o of this.state.orders.filter(o=>pending(o) || late(o))) {
        if (!o.peer || old(o) && now()-o.expires>(o.kind==='receivePix' ? lateWindow : 3600000)) continue;
        try { await this.run(()=>this.advance(o)); }
        catch (err) { o.error = err.message; }
      }
      this.changed();
    } catch (err) {
      if (this.active()) this.changed();
    } finally { this.running = false; }
  }
}
