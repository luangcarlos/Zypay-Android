// Negociações PIX com o ZypayEscrow na rede principal (sem o envio de teste de 0,000001 USDC).
// - Receber PIX: o mediador trava USDC + comissão + caução antes de gerar o QR; o cliente
//   confere o contrato e só então mostra o QR; o mediador libera quando a instituição
//   confirma o PIX. Se o cliente marcar "PIX pago" e o mediador não liberar em 6 h, o cliente
//   resgata o USDC e a caução.
// - Pagar PIX: o mediador trava a caução; o cliente confere e trava o USDC; o mediador paga
//   o PIX e marca pago; o cliente libera (ou, sem contestação em 6 h, o mediador recebe).
//   Sem PIX pago em 30 min, o cliente recupera o USDC e leva a caução.
// As negociações ficam no diário cifrado da conta (state.escrows), que entra no backup.
import * as E from './escrow.js';
import { bank, label, institutions } from './pix.js';
import { authorizeWallet, hasSession } from '../auth/accounts.js';
import { address, check, convert, digest, fee, peer, pixCode, uuid, valid } from './rules.js';
import { makeAlert, readAlert, accused, alertPolicy, newClientCents } from './alerts.js';
import { history } from './risk.js';
import { weakNode } from './witnesses.js';

const S = E.State;
const pad = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const final = [S.Released, S.Refunded, S.Settled];
// Prazo para o cliente do Pagar PIX travar o USDC; depois o mediador recolhe a caução.
export const fundWindow = 20 * 60000;
// O mediador só paga um PIX se ainda sobrar este tempo para marcar pago no contrato.
export const payMargin = 600;
// Mediador do Pagar PIX: recusa da instituição por mais que isso cancela sem multa.
export const refuseGrace = 5 * 60000;
export const tradeKey = async id => E.tradeId(await digest(['Zypay2/escrow/main', id]));
// v2: o contrato deriva o identificador de (salt, seller, buyer).
export const tradeSalt = async id => '0x' + await digest(['Zypay2/escrow/v2', id]);
export const tradeKey2 = async (id, seller, buyer) => E.tradeId2(await tradeSalt(id), seller, buyer);
// Prazo de resposta do mediador antes de o cliente marcar "pago" sozinho (mediador fora do ar).
const statusWait = 15000;
export const isEscrowAction = a => typeof a === 'string' && a.startsWith('es');
// Confirmação de que o mediador está pronto vale por este tempo.
export const readyLife = 90000;
const lockWait = 240000;
// Comprovante PIX informado pelo mediador do Pagar PIX (C1, 19/12): só vale o identificador
// fim a fim no formato do Banco Central, com 32 caracteres: E + ISPB (8 dígitos) + data e hora
// UTC AAAAMMDDHHMM + 11 letras ou números, com a data dentro da negociação (since, em ms).
// Mesmo assim um E2E falso bem formado passa: por isso o comprovante NUNCA libera o USDC sozinho.
// Ele só evita a contestação automática; quem libera é o cliente, depois de conferir com o recebedor.
export function receiptValid(end, since = 0, now = Date.now()) {
  const m = typeof end === 'string' && /^E\d{8}(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})[A-Za-z0-9]{11}$/.exec(end);
  if (!m) return false;
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isFinite(at) && at >= since - 15 * 60000 && at <= now + 15 * 60000;
}
// Vigia do Pagar PIX: vizinhos guardam uma contestação pré-assinada pelo cliente e a enviam se o
// mediador marcar pago sem apresentar o comprovante e o cliente estiver fora do ar.
export const watchLead = 1200, clientLead = 3600, maxWatch = 64;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Error('O mediador não respondeu a tempo.')), ms))]);

// Aprovação manual na instituição (pedidos do Luan, 18/12). O Asaas marca alguns PIX como
// evento crítico (AWAITING_CRITICAL_ACTION_AUTHORIZATION) e a API pública não aprova: só o
// Token SMS/APP no painel ou no app do Asaas, então o mediador é avisado na hora.
// A Woovi aceita a aprovação pela API (payment/approve): se o pagamento seguir CREATED
// depois da aprovação, o app aprova de novo sozinho (até wooviRetries vezes, 1 por minuto)
// e só avisa o mediador se a Woovi continuar pedindo.
export const approvalGrace = 60000, wooviRetries = 3;
const wooviWaiting = (t, info, now) => info.awaiting === 'woovi' && !!t.approving &&
  now - Math.max(t.approvedAt || t.paying || 0, t.reapprovedAt || 0) > approvalGrace;
export function wooviReapprove(t, info, now) {
  return wooviWaiting(t, info, now) && (t.reapprovals || 0) < wooviRetries;
}
export function manualApproval(t, info, now) {
  if (info.awaiting === 'asaas') return true;
  return wooviWaiting(t, info, now) && (t.reapprovals || 0) >= wooviRetries;
}
export const authorizeTitle = kind => kind === 'woovi' ? 'Aprove o PIX no Woovi' : 'Aprove o PIX no Asaas';
export function authorizeStep(kind, payBy) {
  const where = kind === 'asaas' ? 'no app ou painel do Asaas (Token SMS ou APP)' : 'no painel do Woovi';
  return `${authorizeTitle(kind)}: a instituição pede aprovação manual. Aprove ${where} até ` +
    new Date(payBy * 1000).toLocaleString('pt-BR') + '. Depois desse prazo, cancele o PIX lá: o USDC volta ao cliente.';
}

export function escrowStatus(t) {
  if (t.done) return t.result || 'Concluído';
  if (t.failed) return t.error || 'Negociação encerrada.';
  return t.step || 'Negociação com escrow em andamento';
}

export class EscrowDesk {
  constructor(engine, chain, deps = {}) {
    this.e = engine;
    this.c = chain;
    this.bank = deps.bank || bank;
    this.authorize = deps.authorizeWallet || authorizeWallet;
    this.now = deps.now || (() => Date.now());
    engine.state.escrows ??= [];
    engine.state.esWatch ??= [];
    engine.state.esAlerts ??= [];
    this.running = false;
    this.ready = new Map();
    this.hasSession = deps.hasSession || hasSession;
    // live: o motor do app pede rodadas extras logo após cada avanço (os testes chamam tick() à mão).
    this.live = !!deps.live;
    this.secrets = new Map();
    // Ao reabrir o app, as negociações abertas são consultadas na hora, sem a espera das falhas anteriores.
    for (const t of this.list) if (!t.done && !t.failed) { delete t.next; t.tries = 0; }
  }
  // Rodada extra do tick (mensagem do outro lado, etapa concluída ou PIX aguardando confirmação).
  poke(ms = 300) {
    if (!this.live) return;
    clearTimeout(this.poked);
    this.poked = setTimeout(() => { this.tick().then(() => this.e.changed(), () => {}); }, ms);
  }
  stop() { this.live = false; clearTimeout(this.poked); }
  // Conta com senha de transações e app reaberto: sem a senha confirmada, as etapas que precisam
  // de assinatura (marcar pago, liberar, resgatar, cancelar) ficam paradas. A tela pede a senha.
  needsSecret() {
    // Sem senha de transações, só as negociações acima de R$ 50 precisam da senha da conta.
    return !!(!this.e.mediationSecret?.() && this.list.some(t => t.trade && !t.done && !t.failed &&
      !this.secrets.get(t.trade) && (this.e.account.protected || t.cents > 5000)));
  }
  // Cancelamento pedido pelo usuário: o que dá para fazer agora sem mudar o contrato.
  // Devolve null quando não há cancelamento possível nesta etapa.
  cancelOption(t) {
    if (!t?.escrow || t.done || t.failed || t.cancelling) return null;
    const st = t.chain?.state ?? S.None;
    if (t.role === 'client' && t.kind === 'payPix') {
      if (!t.funded && st <= S.Open) return { text: 'A operação é encerrada e nenhum valor sai da sua carteira. A caução volta ao mediador.' };
      if (st <= S.Funded) return { text: 'O mediador é avisado e, se ainda não enviou o PIX à instituição, devolve o seu USDC e a comissão na hora. Se o PIX já foi enviado, o cancelamento é recusado.' };
      return null;
    }
    if (t.role === 'client' && t.kind === 'receivePix') {
      if (st <= S.Paid) return { text: 'O USDC travado volta ao mediador. Só cancele se ninguém pagou o QR: um PIX pago depois do cancelamento fica com o mediador.' };
      return null;
    }
    if (t.role === 'mediator' && t.kind === 'payPix') {
      if (t.paying || t.payout || t.end || t.approving) return null;
      if (st <= S.Open) return { text: 'A negociação é encerrada e a caução volta à sua carteira.' };
      if (st === S.Funded) return { text: 'O PIX não será pago. O USDC e a comissão voltam ao cliente e a caução volta à sua carteira, sem multa.' };
    }
    return null;
  }
  async cancel(t, second) {
    const opt = this.cancelOption(t);
    check(opt, 'Esta operação não pode mais ser cancelada.');
    if (second) this.secrets.set(t.trade, second);
    const st = t.chain?.state ?? S.None;
    if (t.role === 'client' && t.kind === 'payPix' && !t.funded && st <= S.Open) {
      Object.assign(t, { failed: this.now(), cancelled: this.now(), error: 'Operação cancelada por você. Nenhum valor saiu da sua carteira.' });
      delete t.pending;
      t.step = t.error;
      await this.save();
      this.e.mesh.request(t.peer, t.id, 'esAbort', { id: t.id }).catch(() => {});
      return t;
    }
    if (t.role === 'client' && t.kind === 'payPix') {
      const c = await this.read(t);
      t.chain = c;
      if (c.state === S.Funded && await this.c.time() > c.payBy) { t.next = 0; await this.wait(t); return t; }
      const r = await withTimeout(this.e.mesh.request(t.peer, t.id, 'esAbort', { id: t.id }), 20000)
        .catch(err => ({ ok: false, reason: /desconhecida/.test(err.message) ? 'O mediador usa uma versão anterior do app, sem cancelamento.' : 'O mediador não respondeu.' }));
      const until = c.payBy ? ' Se o PIX não for pago até ' + new Date(c.payBy * 1000).toLocaleString('pt-BR') + ', o USDC volta sozinho com a caução do mediador.' : '';
      check(r?.ok === true, (r?.reason || 'O mediador recusou o cancelamento.') + until);
      t.step = 'Cancelamento aceito pelo mediador. Aguardando a devolução do USDC…';
      t.cancelling = this.now();
      await this.save();
      await this.wait(t);
      return t;
    }
    if (t.role === 'client' && t.kind === 'receivePix') {
      if (st >= S.Funded) {
        const r = await withTimeout(this.e.mesh.request(t.peer, t.id, 'esStatus', { id: t.id }), statusWait).catch(() => null);
        check(!r?.received, 'O mediador já recebeu o PIX. O USDC será liberado para você.');
      }
      t.cancelling = this.now();
      t.step = 'Cancelando: o USDC volta ao mediador…';
      await this.save();
      this.e.mesh.request(t.peer, t.id, 'esAbort', { id: t.id }).catch(() => {});
      await this.wait(t);
      return t;
    }
    t.aborting = this.now();
    t.step = 'Cancelando a negociação…';
    await this.save();
    await this.wait(t);
    return t;
  }
  // Roda o tick até a negociação encerrar (ou 90 s).
  async wait(t) {
    for (let i = 0; i < 60 && !t.done && !t.failed; i++) {
      t.next = 0;
      if (!this.running) await this.tick();
      if (t.done || t.failed) break;
      await new Promise(r => setTimeout(r, 1500));
    }
    if (t.done || t.failed) this.secrets.delete(t.trade);
    if (t.error && !t.done && !t.failed) throw Error(t.error);
  }
  // Mediador: o cliente pediu para cancelar. Só aceita se nenhum PIX foi enviado.
  async abort(t) {
    if (t.done || t.failed) return { ok: true };
    if (t.kind === 'receivePix') { t.aborting = this.now(); await this.save(); this.poke(); return { ok: true }; }
    if (t.paying || t.payout || t.end || t.approving) return { ok: false, reason: 'O mediador já enviou o PIX à instituição.' };
    const c = await this.read(t);
    if (c.state === S.Funded && await this.c.time() >= c.payBy - 60) return { ok: false, reason: 'O prazo do escrow está no fim.' };
    if (c.state > S.Funded) return { ok: false, reason: 'O PIX já foi marcado como pago.' };
    t.aborting = this.now();
    t.step = 'O cliente cancelou. Devolvendo o USDC ao cliente…';
    await this.save();
    this.poke();
    return { ok: true };
  }
  get list() { return this.e.state.escrows; }
  get address() { return this.e.account.address.toLowerCase(); }
  trade(id) { return this.list.find(t => t.id === id); }
  owns(body, action) {
    if (action === 'esOpen' || action === 'esReady') return this.e.state.offers.some(o => o.id === body?.offer && o.escrow === 1 && !o.closed);
    if (action === 'esWatch') return this.canSign() && !!this.c.escrowV2;
    return !!this.trade(body?.id) || (action === 'esPaid' && this.e.state.esWatch.some(w => w.id === body?.id));
  }
  // Política dos alertas automáticos (sem nada visual): autores com prova de trabalho provisória não contam.
  policy() {
    if (!this.cached || this.now() - this.cached.at > 30000)
      this.cached = { at: this.now(), value: alertPolicy(this.e.state, Date.now(), n => !weakNode(n)) };
    return this.cached.value;
  }
  // Mediador que nega PIX (sugestão 5): fora do Receber PIX deste aparelho.
  deniedOffer(o) {
    const p = this.policy();
    return p.deniedNodes.has(o.node) || p.deniedWallets.has(String(o.wallet).toLowerCase());
  }
  async acceptAlert(record) {
    const d = await readAlert(record);
    const list = this.e.state.esAlerts;
    if (list.some(a => a.record.data.kind === d.kind && a.record.data.trade === d.trade)) return false;
    check([this.c.escrow, this.c.escrowV2].includes(d.contract), 'Contrato desconhecido.');
    const c = await this.c.call(d.contract, E.calls.trades(d.trade)).then(E.decodeTrade);
    const wallet = accused(d.kind, c, S);
    check(wallet, 'O alerta não confere com a Celo.');
    if (list.length >= 512) list.shift();
    list.push({ record, wallet, seen: Date.now() });
    this.cached = null;
    await this.save();
    return true;
  }
  async alert(kind, t, other) {
    const record = await makeAlert(this.e.identity, kind, t, other);
    if (await this.acceptAlert(record).catch(() => false)) this.e.mesh.flood({ action: 'esAlert', esAlert: record });
  }
  knows(ref) { return this.list.some(t => t.id === ref && !t.done && !t.failed); }
  async save() { await this.e.save(); }
  wallet(fn, second, cents, ref) {
    // Senha digitada no cancelamento: só na memória desta aba, nunca no diário.
    const typed = ref && this.secrets.get(ref);
    return this.authorize(this.e.account, null, fn, second ?? typed ?? this.e.mediationSecret?.() ?? undefined, { kind: 'payPix', cents, ref });
  }
  contract(t) { return t?.contract || this.c.escrow; }
  v2(t) { return !!t?.contract && t.contract === this.c.escrowV2; }
  async tx(t, data, second, to = this.contract(t)) {
    const hash = await this.c.send(sign => this.wallet(sign, second, t?.cents || 0, t?.trade), this.address, to, data);
    if (t) { (t.txs ||= []).push(hash); await this.save(); }
    await this.c.mined(hash);
    return hash;
  }
  read(t) { return this.c.call(this.contract(t), E.calls.trades(t.trade)).then(E.decodeTrade); }
  balance(a) { return this.c.call(this.c.token, '0x70a08231' + pad(a)).then(v => Number(BigInt(v))); }
  allowance(to = this.c.escrow) { return this.c.call(this.c.token, '0xdd62ed3e' + pad(this.address) + pad(to)).then(v => BigInt(v)); }
  async approve(t, need, second) {
    const to = this.contract(t);
    if (await this.allowance(to) < BigInt(need)) await this.tx(t, E.calls.approve(to, need), second, this.c.token);
  }
  // O mediador só aceita negociações com escrow quando consegue assinar sozinho.
  canSign() {
    const e = this.e;
    return !!(e.unlocked() && this.hasSession(e.account) && (!e.account.protected || e.mediationSecret?.()));
  }
  // Maior valor bruto (USDC) que o saldo cobre nesta oferta, com caução e gás.
  static capacity(side, qty, funds) {
    const spare = funds - 50000;
    if (spare <= 0) return 0;
    const max = side === 'Venda' ? Math.floor(spare / (1 + 0.005 + E.bondShare / 100)) : Math.floor(spare * 100 / E.bondShare);
    return Math.max(0, Math.min(qty, max));
  }
  // Mediador: autoriza no contrato do USDC o valor de todas as ofertas com escrow (uma vez).
  async prepare() {
    const need = this.e.state.offers.filter(o => o.escrow === 1 && !o.closed && o.expires > this.now())
      .reduce((n, o) => n + EscrowDesk.need(o.side, o.qty), 0);
    if (need) await this.approve(null, need);
    if (need && this.c.escrowV2) await this.approve({ contract: this.c.escrowV2 }, need);
  }
  // Valores que o mediador precisa ter para uma oferta com escrow.
  static need(side, qty) { return side === 'Venda' ? qty + fee(qty) + E.minBond(qty) : E.minBond(qty); }

  // Cliente: pergunta aos mediadores das ofertas com escrow se estão prontos agora.
  // O Continuar só libera com uma confirmação recente.
  async probe(offers) {
    const due = offers.filter(o => o.escrow === 1 && !(this.ready.get(o.id)?.asked > this.now() - 30000)).slice(0, 6);
    await Promise.all(due.map(async o => {
      const entry = { asked: this.now(), ...this.ready.get(o.id) };
      this.ready.set(o.id, entry);
      try {
        const r = await withTimeout(this.e.mesh.request(o.node, o.id, 'esReady', { id: crypto.randomUUID(), offer: o.id }), 12000);
        if (r?.ok === true && valid(r.qty)) Object.assign(entry, { at: this.now(), qty: Math.min(r.qty, o.qty), reason: '' });
        else Object.assign(entry, { at: 0, reason: r?.reason || 'Mediador indisponível.' });
      } catch (err) { Object.assign(entry, { at: 0, reason: err.message }); }
    }));
    if (due.length) this.e.changed();
  }
  // Oferta com escrow confirmada há pouco: devolve a quantidade que o mediador cobre.
  readyQty(o) {
    const r = this.ready.get(o.id);
    return r?.at > this.now() - readyLife ? r.qty : 0;
  }
  // Motivo informado pelo mediador quando nenhuma oferta está pronta (para mostrar ao cliente).
  reason(offers) { return offers.map(o => this.ready.get(o.id)?.reason).find(Boolean) || ''; }
  probing(offers) { return offers.some(o => o.escrow === 1 && this.ready.get(o.id)?.asked > this.now() - 15000 && !this.readyQty(o)); }
  // Mediador: responde se pode abrir agora (assinatura automática, saldo e oferta vigente).
  async readyCheck(from, r) {
    const e = this.e;
    const o = e.state.offers.find(x => x.id === r.offer && x.escrow === 1 && !x.closed && x.expires > this.now());
    if (!o || e.blocked?.has(from)) return { ok: false, reason: 'Oferta encerrada.' };
    if (!this.canSign()) return { ok: false, reason: 'O mediador precisa abrir o app e confirmar a senha para mediar.' };
    // O saldo congelado pelas outras ofertas e mediações não entra nesta.
    const funds = await this.balance(this.address) - (e.reserved?.(o.id, false) || 0);
    const qty = EscrowDesk.capacity(o.side, o.qty, funds);
    if (!qty) return { ok: false, reason: 'O mediador está sem saldo para a caução.' };
    const provider = await this.bank(e.account.id, o.binding);
    if (o.side === 'Compra') await provider.funds(Number(BigInt(qty) * BigInt(o.price) / 10000000000n));
    else await provider.balance();
    return { ok: true, qty };
  }

  // Cliente: abre a negociação com o mediador da oferta.
  async start(kind, offer, cents, code = '', api) {
    check(['receivePix', 'payPix'].includes(kind) && valid(cents) && cents >= 2, 'Valor inválido.');
    check(offer?.escrow === 1 && address(offer.wallet), 'Oferta sem escrow.');
    check(offer.side === (kind === 'receivePix' ? 'Venda' : 'Compra'));
    if (kind === 'payPix') check((pixCode(code).cents ?? cents) === cents, 'Valor do PIX divergente.');
    const gross = convert(cents, offer.price);
    // Taxas de quem usa o Zypay (E.pixTerms): no Receber PIX o valor precisa cobrir comissão e gás.
    const terms = E.pixTerms(kind, gross);
    check(kind === 'payPix' || terms.amount > 0, 'Valor abaixo do mínimo: não cobre a comissão e o gás da rede.');
    const before = await this.balance(this.address);
    if (kind === 'payPix') {
      const free = before - (this.e.reserved?.() || 0);
      check(free >= terms.client, (this.e.reserved?.() ? 'Saldo USDC livre insuficiente: parte está congelada nas suas ofertas do Mercado.' : 'Saldo USDC insuficiente.'));
    }
    const id = crypto.randomUUID();
    const r = await this.e.mesh.request(offer.node, offer.id, 'esOpen',
      { id, offer: offer.id, kind, cents, price: offer.price, wallet: this.address, code: kind === 'payPix' ? code : '', payer: 1, ...(this.c.escrowV2 ? { v2: 1 } : {}) });
    const mediator = String(offer.wallet).toLowerCase();
    // Só os contratos conhecidos por este app: a v1 e, quando publicada, a v2.
    const contract = r?.contract ? String(r.contract).toLowerCase() : this.c.escrow;
    check([this.c.escrow, this.c.escrowV2].filter(Boolean).includes(contract), 'Contrato de escrow desconhecido.');
    const v2 = contract === this.c.escrowV2;
    const seller = kind === 'receivePix' ? mediator : this.address, buyer = kind === 'receivePix' ? this.address : mediator;
    const trade = v2 ? await tradeKey2(id, seller, buyer) : await tradeKey(id);
    check(r?.trade === trade && String(r.wallet).toLowerCase() === mediator, 'Resposta do mediador inválida.');
    if (kind === 'receivePix') check(pixCode(r.code).cents === cents, 'O QR do mediador não tem o valor combinado.');
    // Dados do PIX para conferir na tela e no extrato. O nome gravado no código vale
    // quando o mediador não informa o recebedor confirmado pela instituição.
    const own = pixCode(kind === 'payPix' ? code : r.code).name;
    const receiver = { name: label(r.receiver?.name) || label(own), bank: label(r.receiver?.bank) };
    // payer: o mediador aplicou a regra nova (taxas de quem usa o Zypay). Mediador de versão anterior
    // responde sem a marca e paga a comissão como antes (só favorece o cliente).
    const t = { id, escrow: true, role: 'client', kind, contract, peer: offer.node, offer: offer.id, cents, price: offer.price, gross,
      payer: r.payer === 1 || undefined, trade, mediator, client: this.address, receiver, balanceBefore: before, api, created: this.now(), expires: this.now() + lockWait + fundWindow,
      pending: kind === 'receivePix' ? r.code : true, code: kind === 'payPix' ? code : undefined, sender: kind === 'payPix' || undefined,
      step: kind === 'receivePix' ? 'Aguardando o mediador travar o USDC no escrow…' : 'Aguardando o mediador travar a caução no escrow…' };
    this.list.unshift(t);
    await this.save();
    // O QR só aparece depois do USDC travado; o Transferir, depois da caução.
    for (let i = 0; i < 30 && t.pending && !t.failed; i++) {
      await new Promise(res => setTimeout(res, i ? 3000 : 1500));
      await this.verifyLock(t).catch(err => { t.error = err.message; });
    }
    if (t.failed) throw Error(t.error);
    return t;
  }
  // Cliente: confere no contrato os termos combinados antes de liberar o QR ou o Transferir.
  async verifyLock(t) {
    if (!t.pending || t.done || t.failed) return;
    const c = await this.read(t);
    t.chain = c;
    if (c.state === S.None) {
      if (this.now() > t.created + lockWait) {
        t.failed = this.now();
        t.error = t.cancelling ? 'Operação cancelada por você. Nenhum valor saiu da sua carteira.' : 'O mediador não travou no escrow a tempo. Nenhum valor saiu da sua carteira.';
        await this.save();
      }
      return;
    }
    // Cancelado antes da trava: assim que o USDC do mediador trava, ele volta (Receber PIX).
    if (t.cancelling && t.kind === 'receivePix') { delete t.pending; await this.save(); return; }
    try {
      if (t.kind === 'receivePix') {
        const k = this.terms(t);
        E.checkLock(c, { seller: t.mediator, buyer: this.address, amount: k.amount, mediatorSells: true, state: S.Funded });
        check(c.fee === k.fee, 'Comissão do escrow divergente.');
        Object.assign(t, { code: t.pending, expires: c.payBy * 1000,
          step: 'USDC travado no escrow. Mostre o QR a quem vai pagar. O mediador libera o USDC quando o PIX cair.' });
      } else {
        const k = this.terms(t);
        E.checkLock(c, { seller: this.address, buyer: t.mediator, amount: k.amount, mediatorSells: false, state: S.Open });
        check(c.fee === k.fee, 'Comissão do escrow divergente.');
        Object.assign(t, { expires: this.now() + fundWindow, step: 'Caução do mediador conferida. Clique em Transferir para travar o USDC no escrow.' });
      }
      delete t.pending;
    } catch (err) {
      // Termos diferentes do combinado: nada é mostrado nem enviado.
      if (c.state !== S.None) { t.failed = this.now(); t.error = err.message + ' Nenhum valor saiu da sua carteira.'; }
    }
    await this.save();
    this.e.changed();
  }
  // Valores travados no contrato (regra das taxas em escrow.js, tradeTerms).
  terms(t) { return E.tradeTerms(t); }
  canFund(t) { return t?.role === 'client' && t.kind === 'payPix' && !t.pending && !t.funded && !t.done && !t.failed && !t.cancelling && this.now() < t.expires - 120000; }
  // Cliente do Pagar PIX: trava o USDC (um clique em Transferir).
  async fund(t, second) {
    check(this.canFund(t), 'Esta negociação não aceita mais o depósito.');
    const c = await this.read(t);
    const k = this.terms(t);
    E.checkLock(c, { seller: this.address, buyer: t.mediator, amount: k.amount, mediatorSells: false, state: S.Open });
    check(c.fee === k.fee, 'Comissão do escrow divergente.');
    t.step = 'Travando o USDC no escrow…'; this.e.changed();
    await this.approve(t, k.amount + k.fee, second);
    check(!t.failed, 'Operação cancelada.');
    await this.tx(t, E.calls.fund(t.trade), second);
    t.funded = this.now();
    t.step = 'USDC travado. O mediador vai pagar o PIX.';
    await this.save();
    if (this.v2(t)) await this.arm(t, second).catch(() => {});
    this.e.mesh.request(t.peer, t.id, 'esFunded', { id: t.id, watchers: t.watchers || [] }).catch(() => {});
    return t;
  }
  // Cliente do Pagar PIX: deixa com até 3 vizinhos uma contestação pré-assinada (só vale enquanto
  // o mediador não apresentar o comprovante do PIX). Ninguém além do cliente consegue liberar.
  async arm(t, second) {
    const online = globalThis.ZypayP2P?.getState?.()?.connected || [];
    const nodes = online.filter(n => peer(n) && n !== t.peer && !weakNode(n)).slice(0, 6);
    if (!nodes.length) return;
    const sig = await this.wallet(secret => E.signAction(secret, this.c.chain, this.contract(t), t.trade, E.Action.Dispute), second, t.cents, t.trade);
    const body = { id: t.id, trade: t.trade, contract: this.contract(t), sig, mediator: t.peer };
    const accepted = [];
    for (const node of nodes) {
      if (accepted.length >= 3) break;
      if (await withTimeout(this.e.mesh.request(node, t.id, 'esWatch', body), 8000).catch(() => false) === true) accepted.push(node);
    }
    t.watchers = accepted;
    await this.save();
  }

  async respond(from, action, r) {
    if (action === 'esOpen') return this.open(from, r);
    if (action === 'esReady') return this.readyCheck(from, r);
    if (action === 'esWatch') {
      check(uuid(r.id) && /^0x[0-9a-f]{64}$/.test(r.trade) && r.contract === this.c.escrowV2 &&
        typeof r.sig === 'string' && /^0x[0-9a-f]{130}$/i.test(r.sig) && peer(r.mediator) && r.mediator !== from);
      const list = this.e.state.esWatch;
      if (!list.some(w => w.id === r.id)) {
        if (list.length >= maxWatch) list.shift();
        list.push({ id: r.id, trade: r.trade, contract: r.contract, sig: r.sig, client: from, mediator: r.mediator, at: this.now() });
        await this.save();
      }
      return true;
    }
    if (action === 'esPaid' && !this.trade(r.id)) {
      const w = this.e.state.esWatch.find(x => x.id === r.id && x.mediator === from);
      check(w, 'Negociação desconhecida.');
      if (receiptValid(r.end, w.at - 3600000, this.now())) { w.receipt = r.end; await this.save(); }
      return true;
    }
    const t = this.trade(r.id);
    check(t && t.peer === from, 'Negociação desconhecida.');
    if (action === 'esFunded' || action === 'esPaid') {
      if (action === 'esPaid' && t.role === 'client' && receiptValid(r.end, t.created, this.now())) t.receipt = r.end;
      if (action === 'esFunded' && t.role === 'mediator' && Array.isArray(r.watchers))
        t.watchers = r.watchers.filter(n => peer(n) && n !== from && n !== this.e.me).slice(0, 3);
      t.wake = true; await this.save(); this.poke(); return true;
    }
    if (action === 'esAbort' && t.role === 'mediator') return this.abort(t);
    // v2 (Receber PIX automático):
    // - esStatus: o cliente pergunta se o PIX caiu; durante a contestação recebe o código novo.
    // - esDispute: o mediador avisa o cliente da contestação e manda o código para concluir.
    // - esCancel: o cliente desiste da contestação e o mediador retransmite a assinatura.
    if (action === 'esStatus' && t.role === 'mediator') {
      // retryCode só existe depois da contestação automática (o PIX original não caiu).
      if ((t.chain?.unpaid || t.retryCode) && !t.done && !t.failed && (!t.retryAt || this.now() - t.retryAt > 13 * 60000))
        await this.retry(t).catch(() => {});
      return { received: !!t.credit, code: t.retryCode && !t.done ? t.retryCode : undefined };
    }
    if (action === 'esDispute' && t.role === 'client' && t.kind === 'receivePix') {
      if (typeof r.code === 'string' && pixCode(r.code).cents === t.cents) t.disputeCode = r.code;
      t.wake = true; await this.save(); this.e.changed(); this.poke(); return true;
    }
    if (action === 'esCancel' && t.role === 'mediator' && this.v2(t) && typeof r.sig === 'string' && /^0x[0-9a-f]{130}$/i.test(r.sig)) {
      // O contrato confere que a assinatura é do cliente (buyer).
      this.tx(t, E.calls.act(t.trade, E.Action.Cancel, r.sig)).then(() => this.step(t)).then(() => this.save()).catch(() => {});
      return true;
    }
    throw Error('Ação desconhecida.');
  }
  // Mediador: novo código PIX para o cliente concluir durante a contestação (o anterior venceu).
  async retry(t, provider) {
    provider ||= await this.bank(this.e.account.id, t.binding);
    const charge = await provider.create(t.cents, crypto.randomUUID());
    check(pixCode(charge.code).cents === t.cents, 'A cobrança PIX não tem o valor combinado.');
    t.retryRefs = [...(t.retryRefs || []), charge.ref].slice(-20);
    Object.assign(t, { retryCode: charge.code, retryAt: this.now() });
    await this.save();
    this.e.mesh.request(t.peer, t.id, 'esDispute', { id: t.id, code: charge.code }).catch(() => {});
  }
  // Cliente: desiste da contestação (o USDC volta ao mediador). Sem gás, a assinatura vai ao mediador.
  async giveUp(t, second) {
    check(t?.role === 'client' && this.v2(t) && t.chain?.state === S.Disputed && !t.done, 'Não há contestação aberta.');
    await this.buyerCancel(t, second);
    await this.step(t).catch(() => {});
    await this.save();
  }
  // Cliente do Receber PIX (buyer) devolve o USDC ao mediador. Sem gás, a assinatura vai ao mediador (v2).
  async buyerCancel(t, second) {
    try { await this.tx(t, E.calls.act(t.trade, E.Action.Cancel), second); }
    catch (err) {
      if (!this.v2(t) || /senha/i.test(err.message)) throw err;
      const sig = await this.wallet(secret => E.signAction(secret, this.c.chain, this.contract(t), t.trade, E.Action.Cancel), second, t.cents, t.trade);
      await this.e.mesh.request(t.peer, t.id, 'esCancel', { id: t.id, sig });
    }
  }

  // Mediador: trava no escrow e devolve o QR (Receber PIX) ou a caução (Pagar PIX).
  async open(from, r) {
    const e = this.e;
    check(e.unlocked() && !e.blocked?.has(from), 'Nó bloqueado para novas negociações.');
    check(uuid(r.id) && !this.trade(r.id) && address(r.wallet) && r.wallet.toLowerCase() !== this.address &&
      valid(r.cents) && r.cents >= 2 && r.cents <= 9999999999);
    const sell = r.kind === 'receivePix';
    check(sell || r.kind === 'payPix');
    if (sell) {
      // Sugestão 7: cliente com PIX devolvido (MED) não recebe; cliente novo tem limite menor.
      const p = this.policy();
      check(!p.medNodes.has(from) && !p.medWallets.has(r.wallet.toLowerCase()), 'Nó bloqueado para novas negociações.');
      const known = this.list.filter(x => x.role === 'mediator' && x.settled === 'buyer' && (x.peer === from || x.client === r.wallet.toLowerCase())).length;
      check(r.cents <= newClientCents || Math.max(known, history(e.state, from).count) >= 3, 'A oferta não cobre esse valor.');
    }
    const o = e.state.offers.find(x => x.id === r.offer && x.escrow === 1 && !x.closed && x.expires > this.now());
    check(o && o.price === r.price && o.side === (sell ? 'Venda' : 'Compra'), 'Cobrança expirada ou já usada.');
    check(r.cents <= 5000 || e.account.protected || e.mediationSecret?.(), 'Oferta sem autorização de valor elevado.');
    // Regra do Luan (18/12): comissão e gás são de quem usa o Zypay. O mediador só aceita clientes
    // que combinam essa regra (payer: 1); app antigo ou adulterado sem ela é recusado.
    check(r.payer === 1, 'Atualize o Zypay: no PIX, a comissão e o gás agora são pagos por quem usa o app.');
    const gross = convert(r.cents, o.price), k = E.pixTerms(r.kind, gross), f = k.fee, bond = E.minBond(Math.max(gross, k.amount));
    check(k.amount > 0, 'Valor abaixo do mínimo: não cobre a comissão e o gás da rede.');
    check(gross <= o.qty, 'A oferta não cobre esse valor.');
    const provider = await this.bank(e.account.id, o.binding);
    if (!sell) {
      check((pixCode(r.code).cents ?? r.cents) === r.cents, 'Valor do PIX divergente.');
      const pix = await digest(r.code);
      check(!this.list.some(x => x.role === 'mediator' && x.pix === pix && !x.done && !x.failed), 'Código PIX reservado ou já utilizado.');
      const info = await provider.inspect(r.code, r.cents);
      const expiresAt = info.expires;
      r.receiver = { name: info.name, bank: info.bank };
      // Maquininhas geram códigos curtos: 10 min bastam, porque o código vencido no meio cancela sem multa.
      check(!expiresAt || expiresAt > this.now() + 10 * 60000, 'Código PIX com validade insuficiente para a liquidação.');
      await provider.funds(r.cents);
    }
    // Cliente atualizado e v2 publicada: a negociação vai para a v2 (contestação com prazo).
    const contract = r.v2 === 1 && this.c.escrowV2 ? this.c.escrowV2 : this.c.escrow;
    const v2 = contract === this.c.escrowV2;
    const client = r.wallet.toLowerCase();
    const id = v2 ? await tradeKey2(r.id, sell ? this.address : client, sell ? client : this.address) : await tradeKey(r.id);
    const t = { id: r.id, escrow: true, role: 'mediator', maker: true, kind: r.kind, contract, peer: from, offer: o.id, cents: r.cents,
      price: o.price, gross, payer: true, trade: id, client: r.wallet.toLowerCase(), mediator: this.address, binding: o.binding,
      created: this.now(), expires: this.now() + fundWindow, step: 'Travando no escrow…', sender: sell };
    if (!sell) { t.code = r.code; t.pix = await digest(r.code); t.receiver = r.receiver; }
    // A oferta continua com o que sobrou; fecha quando o resto não cobre um PIX mínimo.
    o.qty -= gross;
    o.closed = Number(BigInt(o.qty) * BigInt(o.price) / 10000000000n) < 2;
    this.list.unshift(t);
    await this.save();
    e.mesh.announce(o, o.closed).catch(() => {});
    check(this.canSign(), 'O mediador precisa abrir o app e confirmar a senha para mediar.');
    let reply;
    try {
      if (sell) {
        const charge = await provider.create(r.cents, r.id);
        check(pixCode(charge.code).cents === r.cents, 'A cobrança PIX não tem o valor combinado.');
        t.receiver = { name: label(pixCode(charge.code).name), bank: institutions[provider.id] || '' };
        Object.assign(t, { ref: charge.ref, code: charge.code });
        reply = { trade: id, wallet: this.address, code: charge.code, receiver: t.receiver, contract, payer: 1 };
      } else reply = { trade: id, wallet: this.address, receiver: t.receiver, contract, payer: 1 };
      await this.save();
    } catch (err) {
      Object.assign(t, { error: err.message, failed: this.now() }); o.qty += gross; o.closed = false;
      await this.save();
      throw err;
    }
    // A resposta sai na hora; a trava no contrato segue em seguida (o cliente confere na Celo).
    this.locking = (this.locking || Promise.resolve()).then(() => this.lock(t, o, { gross, f, bond, id })).catch(() => {});
    return reply;
  }
  async lock(t, o, { gross, f, bond, id }) {
    const sell = t.kind === 'receivePix';
    if (t.aborting || t.failed) {
      // O cliente cancelou antes da trava: nada vai ao contrato e a oferta recupera o valor.
      if (!t.failed) Object.assign(t, { failed: this.now(), error: 'Cancelada pelo cliente antes da trava no escrow.' });
      o.qty += gross; o.closed = false;
      await this.save();
      return;
    }
    try {
      if (sell) {
        // Quem recebe sem USDC ganha um adiantamento para o gás do "PIX pago" e do resgate.
        // Um adiantamento por cliente (nó ou carteira) a cada 24 h: limita o custo de quem abre
        // cobranças sem pagar só para receber o gás.
        const day = this.now() - 86400000;
        const given = this.list.some(x => x !== t && x.advanced && x.created > day && (x.peer === t.peer || x.client === t.client));
        const k = this.terms(t);
        // O contrato exige adiantamento menor que o valor entregue.
        const advance = given || k.amount <= E.gasAdvance ? 0 : await this.balance(t.client).then(b => b < E.gasAdvance ? E.gasAdvance : 0, () => 0);
        if (advance) t.advanced = true;
        await this.approve(t, k.amount + k.fee + bond);
        const terms = { seller: this.address, buyer: t.client, amount: k.amount, fee: k.fee, bond, advance };
        await this.tx(t, this.v2(t) ? E.calls.open2({ salt: await tradeSalt(t.id), ...terms }) : E.calls.open({ id, ...terms }));
        t.step = 'USDC travado. Aguardando o PIX na instituição.';
      } else {
        await this.approve(t, bond);
        const k = this.terms(t);
        const terms = { seller: t.client, buyer: this.address, amount: k.amount, fee: k.fee, bond };
        await this.tx(t, this.v2(t) ? E.calls.open2({ salt: await tradeSalt(t.id), ...terms }) : E.calls.open({ id, ...terms }));
        t.step = 'Caução travada. Aguardando o cliente travar o USDC.';
      }
    } catch (err) {
      t.error = err.message;
      if (!t.txs?.some(Boolean) || !(await this.read(t).then(c => c.state !== S.None, () => true))) {
        t.failed = this.now(); o.qty += gross; o.closed = false;
      }
    }
    await this.save();
    this.e.changed();
  }

  // Ações manuais (botões).
  async act(t, action, second) {
    check(t?.trade && !t.done && !t.failed, 'Negociação encerrada.');
    await this.tx(t, E.calls.act(t.trade, action), second);
    if (action === E.Action.MarkPaid) { t.markedPaid = this.now(); this.e.mesh.request(t.peer, t.id, 'esPaid', { id: t.id }).catch(() => {}); }
    await this.step(t);
    await this.save();
  }

  // Automação de cada lado, chamada pelo tick do motor.
  async tick() {
    if (!this.e.unlocked?.()) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    this.again = false;
    let soon = false;
    try {
      await this.watchTick().catch(() => {});
      await this.refundTick().catch(() => {});
      for (const t of this.list) {
        if (!t.trade || t.done || t.failed || Date.now() < (t.next || 0)) continue;
        const before = (t.chain?.state ?? -1) + '|' + t.step;
        try { if (t.pending) { await this.verifyLock(t); continue; } await this.step(t); delete t.error; t.tries = 0; }
        catch (err) { t.error = err.message; t.tries = (t.tries || 0) + 1; t.next = Date.now() + Math.min(30000 * 2 ** (t.tries - 1), 600000); }
        // Avançou (ou o PIX aguarda a instituição): a próxima consulta sai em segundos, não em 10 s.
        if (!t.done && !t.failed && !t.error && (before !== (t.chain?.state ?? -1) + '|' + t.step || t.soon > this.now())) soon = true;
      }
      await this.save();
    } finally { this.running = false; }
    if (this.again || soon) this.poke(this.again ? 500 : 2500);
  }
  // Vigia (sugestão 6): manda a contestação pré-assinada do cliente se o mediador marcou pago,
  // não apresentou o comprovante e o cliente não liberou perto do prazo.
  async watchTick() {
    const list = this.e.state.esWatch;
    for (const w of [...list]) {
      if (this.now() - (w.checked || 0) < 120000) continue;
      w.checked = this.now();
      if (this.now() - w.at > 10 * 86400000) { list.splice(list.indexOf(w), 1); continue; }
      const c = await this.c.call(w.contract, E.calls.trades(w.trade)).then(E.decodeTrade);
      if (final.includes(c.state)) { list.splice(list.indexOf(w), 1); continue; }
      if (c.state !== S.Paid || receiptValid(w.receipt, w.at - 3600000, this.now()) || w.sent || !this.canSign()) continue;
      if (await this.c.time() <= c.releaseBy - watchLead) continue;
      w.sent = this.now();
      await this.save();
      await this.c.send(sign => this.wallet(sign, undefined, 0, w.trade), this.address, w.contract, E.calls.act(w.trade, E.Action.Dispute, w.sig));
    }
  }
  // Mediador do Receber PIX (sugestão 7): por 30 dias confere se a instituição devolveu o PIX (MED).
  async refundTick() {
    for (const t of this.list) {
      if (t.role !== 'mediator' || t.kind !== 'receivePix' || t.settled !== 'buyer' || t.medAt || !t.ref ||
          this.now() - t.done > 30 * 86400000 || this.now() - (t.medCheck || 0) < 6 * 3600000) continue;
      t.medCheck = this.now();
      const provider = await this.bank(this.e.account.id, t.binding);
      if (!provider.refunded) continue;
      for (const ref of [t.ref, ...(t.retryRefs || [])]) {
        if (!await provider.refunded(ref, t.cents)) continue;
        t.medAt = this.now();
        await this.alert('med', t, t.peer);
        break;
      }
    }
  }
  finish(t, c) {
    t.chain = c;
    t.done = this.now();
    const mine = t.role === 'client' ? (t.kind === 'receivePix' ? 'buyer' : 'seller') : (t.kind === 'receivePix' ? 'seller' : 'buyer');
    const toBuyer = c.state === S.Released, toSeller = c.state === S.Refunded;
    if (c.state === S.Settled) t.result = 'Encerrado por acordo entre as partes.';
    else if (t.kind === 'receivePix') t.result = toBuyer ? (mine === 'buyer' ? 'USDC recebido. Transação concluída.' : 'USDC entregue ao cliente.') :
      (mine === 'buyer' ? 'O USDC voltou ao mediador (PIX não confirmado).' : 'USDC devolvido à sua carteira.');
    else t.result = toBuyer ? (mine === 'buyer' ? 'USDC recebido pelo PIX pago.' : 'PIX pago e USDC entregue ao mediador.') :
      (mine === 'seller' ? 'USDC devolvido à sua carteira.' : 'O USDC voltou ao cliente.');
    t.settled = toBuyer ? 'buyer' : toSeller ? 'seller' : 'split';
    t.step = t.result;
  }
  async step(t) {
    if (!t.trade || t.done || t.failed) return;
    const c = await this.read(t);
    t.chain = c;
    if (final.includes(c.state)) {
      this.finish(t, c);
      // Sugestão 5: o mediador contestou "PIX não recebido" e recuperou tudo. O cliente avisa a rede.
      if (t.role === 'client' && t.kind === 'receivePix' && this.v2(t) && c.state === S.Refunded && c.unpaid && !t.alerted) {
        t.alerted = this.now();
        this.alert('denied', t, t.peer).catch(() => {});
      }
      // Saldo da carteira depois da liquidação, para o extrato.
      t.balance = await this.balance(this.address).catch(() => undefined);
      return;
    }
    const now = await this.c.time();
    if (c.state === S.None) {
      // O mediador não chegou a abrir no contrato.
      if (this.now() > t.created + 30 * 60000) { t.failed = this.now(); t.error = 'O escrow não foi aberto. Nenhum valor saiu da carteira.'; }
      return;
    }
    if (t.role === 'mediator') return t.kind === 'receivePix' ? this.sellStep(t, c, now) : this.buyStep(t, c, now);
    return t.kind === 'receivePix' ? this.receiveStep(t, c, now) : this.payStep(t, c, now);
  }
  // Mediador do Receber PIX (vende USDC).
  async sellStep(t, c, now) {
    const provider = await this.bank(this.e.account.id, t.binding);
    if (!t.credit && t.ref && await provider.received(t.ref, t.cents)) { t.credit = this.now(); await this.save(); }
    for (const ref of t.retryRefs || []) if (!t.credit && await provider.received(ref, t.cents)) { t.credit = this.now(); await this.save(); }
    if (t.credit) {
      t.step = 'PIX confirmado. Liberando o USDC…';
      await this.tx(t, E.calls.act(t.trade, E.Action.Release));
      // Avisa o cliente para ele ver a conclusão na hora (sem esperar a próxima consulta).
      this.e.mesh.request(t.peer, t.id, 'esPaid', { id: t.id }).catch(() => {});
      return;
    }
    // Nos primeiros 3 min do QR, a instituição é consultada a cada poucos segundos.
    if (c.state === S.Funded) t.soon = t.created + 180000;
    if (this.v2(t)) {
      // Receber PIX automático: sem PIX no prazo, contesta sozinho e manda um código novo ao
      // cliente; se o PIX cair durante a contestação, libera (acima). Vencidas as 72 h, recupera tudo.
      if (c.state === S.Funded && now > c.payBy) {
        t.step = 'PIX não recebido no prazo. Abrindo contestação…';
        await this.tx(t, E.calls.act(t.trade, E.Action.Dispute));
        await this.retry(t, provider).catch(() => {});
        return;
      }
      if (c.state === S.Disputed) {
        if (now > c.resolveBy) { t.step = 'Contestação vencida. O USDC volta à sua carteira…'; await this.tx(t, E.calls.expire(t.trade)); return; }
        if (c.unpaid && !t.retryCode) await this.retry(t, provider).catch(() => {});
        t.step = c.unpaid ? 'Contestação aberta: PIX não recebido. O cliente recebeu um código novo; o USDC é liberado assim que o PIX cair.' :
          'Contestação aberta: o cliente marcou pago sem PIX na instituição.';
        return;
      }
    }
    if (c.state === S.Paid && now > c.releaseBy - 1800) {
      t.step = 'O cliente marcou pago sem PIX na instituição. Contestando…';
      await this.tx(t, E.calls.act(t.trade, E.Action.Dispute)); return;
    }
    if (c.state === S.Funded && now > c.payBy) { t.step = 'PIX não pago no prazo. Recuperando o USDC…'; await this.tx(t, E.calls.reclaim(t.trade)); return; }
    t.step = c.state === S.Disputed ? 'Em contestação: o USDC fica travado até um lado ceder.' :
      c.state === S.Paid ? 'O cliente marcou o PIX como pago. Aguardando a instituição.' : 'USDC travado. Aguardando o PIX na instituição.';
  }
  // Mediador do Pagar PIX (compra USDC): paga o PIX depois do USDC travado e marca pago.
  async buyStep(t, c, now) {
    // Cancelamento (botão do mediador ou pedido do cliente) antes de qualquer PIX: sem multa.
    if (t.aborting && !t.paying && !t.payout && (c.state === S.Open || c.state === S.Funded && now < c.payBy - 60)) {
      t.step = 'Cancelando: o USDC volta ao cliente e a caução à sua carteira…';
      await this.tx(t, E.calls.act(t.trade, E.Action.Cancel)); return;
    }
    // App do mediador fechado durante todo o prazo: nenhum PIX saiu. Devolve o USDC ao cliente
    // (com a caução, como o contrato manda) em vez de esperar o cliente abrir o app.
    if (c.state === S.Funded && !t.paying && !t.payout && now > c.payBy) {
      t.step = 'O prazo para pagar o PIX terminou sem pagamento. Devolvendo o USDC ao cliente…';
      await this.tx(t, E.calls.reclaim(t.trade)); return;
    }
    if (c.state === S.Open) {
      if (this.now() > t.expires) { t.step = 'O cliente não travou o USDC. Recuperando a caução…'; await this.tx(t, E.calls.act(t.trade, E.Action.Cancel)); return; }
      t.step = 'Caução travada. Aguardando o cliente travar o USDC.'; return;
    }
    const provider = await this.bank(this.e.account.id, t.binding);
    if (c.state === S.Funded && !t.paying) {
      try {
        check(now < c.payBy - payMargin, 'Prazo insuficiente para pagar o PIX com segurança.');
        await provider.decode(t.code, t.cents);
        await provider.funds(t.cents);
        if (t.aborting) return;
        t.paying = this.now(); t.step = 'USDC do cliente travado. Pagando o PIX…';
        await this.save();
        t.payout = await provider.pay(t.code, t.cents, t.id, async () => {
          const again = await this.read(t);
          check(again.state === S.Funded && await this.c.time() < again.payBy - 120, 'Prazo do escrow encerrado antes do PIX.');
          t.approving = true; await this.save();
        });
        delete t.refusedSince;
        t.approvedAt = this.now();
        await this.save();
      } catch (err) {
        // Nenhum PIX saiu (a aprovação não começou). Código vencido (comum em maquininhas),
        // recusa que dura 5 min ou prazo curto: o mediador desiste sem multa antes do prazo.
        // O USDC e a comissão voltam ao cliente e a caução ao mediador (decisão do Luan, 18/12).
        if (t.approving) throw err;
        delete t.paying;
        t.refusedSince ||= this.now();
        const expired = /vencido|validade/i.test(err.message);
        const stuck = this.now() - t.refusedSince > refuseGrace || now >= c.payBy - payMargin;
        if (now < c.payBy - 60 && (expired || stuck)) {
          t.error = err.message; t.cancelled = this.now();
          t.step = 'A instituição recusou o código PIX (vencido ou inválido). Devolvendo o USDC ao cliente, sem multa…';
          await this.save();
          await this.tx(t, E.calls.act(t.trade, E.Action.Cancel));
          return;
        }
        await this.save();
        throw err;
      }
    }
    if (c.state === S.Funded && t.paying) {
      const info = {};
      if (!t.end) t.end = await provider.paid(t.payout || t.id, t.cents, t.code, info) || '';
      if (!t.end && provider.approve && wooviReapprove(t, info, this.now()) && now < c.payBy - 120) {
        t.reapprovedAt = this.now(); t.reapprovals = (t.reapprovals || 0) + 1;
        t.step = 'O Woovi pediu aprovação. Aprovando o PIX pela API…';
        await this.save();
        await provider.approve(t.payout || t.id, t.cents, t.code).catch(() => {});
        return;
      }
      if (!t.end && manualApproval(t, info, this.now())) {
        if (!t.authorize || t.authorizeKind !== info.awaiting) { t.authorize ||= this.now(); t.authorizeKind = info.awaiting; await this.save(); }
        t.step = authorizeStep(info.awaiting, c.payBy);
        return;
      }
      if (t.authorize) { delete t.authorize; delete t.authorizeKind; await this.save(); }
      if (t.end) {
        t.step = 'PIX pago. Marcando no escrow…'; await this.save();
        await this.tx(t, E.calls.act(t.trade, E.Action.MarkPaid));
        await this.sendReceipt(t);
        return;
      }
      // Nos primeiros 3 min a confirmação é consultada a cada poucos segundos.
      t.soon = t.paying + 180000;
      t.step = 'PIX enviado. Aguardando a confirmação da instituição.'; return;
    }
    if (c.state === S.Paid && now > c.releaseBy) { t.step = 'Sem contestação em 6 h. Recebendo o USDC…'; await this.tx(t, E.calls.claim(t.trade)); return; }
    // O comprovante vai ao cliente e aos vigias dele até a liberação (a mensagem pode se perder).
    // Sem E2E no formato do Banco Central (o Asaas às vezes demora a informar), consulta de novo.
    if ((c.state === S.Paid || c.state === S.Disputed && !c.unpaid) && t.end && this.now() - (t.receiptAt || 0) > 300000) {
      if (!receiptValid(t.end, t.created, this.now())) {
        const fresh = await this.bank(this.e.account.id, t.binding).then(p => p.paid(t.payout || t.id, t.cents, t.code)).catch(() => '');
        if (fresh) t.end = fresh;
      }
      await this.sendReceipt(t);
    }
    if (this.v2(t) && c.state === S.Disputed && now > c.resolveBy) { t.step = 'Contestação vencida. Cada um recebe de volta o que travou…'; await this.tx(t, E.calls.expire(t.trade)); return; }
    t.step = c.state === S.Paid ? 'PIX pago. Aguardando o cliente liberar (ou 6 h sem contestação).' :
      c.state === S.Disputed ? 'O cliente contestou o pagamento. O USDC fica travado até um lado ceder.' : t.step;
  }
  async sendReceipt(t) {
    t.receiptAt = this.now();
    await this.save();
    for (const node of [t.peer, ...(t.watchers || [])])
      this.e.mesh.request(node, t.id, 'esPaid', { id: t.id, end: t.end }).catch(() => {});
  }
  // Cliente do Receber PIX.
  async receiveStep(t, c, now) {
    if (t.cancelling && [S.Funded, S.Paid].includes(c.state)) {
      t.step = 'Cancelando: o USDC volta ao mediador…';
      await this.buyerCancel(t); return;
    }
    if (this.v2(t)) {
      if (c.state === S.Disputed && c.unpaid) {
        t.disputed ||= this.now();
        if (!t.disputeCode || this.now() - (t.statusAt || 0) > 60000) {
          t.statusAt = this.now();
          const r = await withTimeout(this.e.mesh.request(t.peer, t.id, 'esStatus', { id: t.id }), statusWait).catch(() => null);
          if (typeof r?.code === 'string' && pixCode(r.code).cents === t.cents) t.disputeCode = r.code;
        }
        t.step = 'Contestação: o mediador não recebeu o PIX. Pague com o novo código até ' +
          new Date(c.resolveBy * 1000).toLocaleString('pt-BR') + ' ou desista. Quando o PIX cair, o USDC é liberado sozinho.';
        return;
      }
      if (c.state === S.Funded && now > c.payBy - 120 && now <= c.payBy && !t.statusChecked) {
        // Perto do prazo: pergunta ao mediador. Só marca "pago" sozinho se ele não responder
        // (fora do ar); com ele no ar, o próprio mediador confere a instituição.
        t.statusChecked = this.now();
        const r = await withTimeout(this.e.mesh.request(t.peer, t.id, 'esStatus', { id: t.id }), statusWait).catch(() => null);
        if (!r) { t.step = 'O mediador não respondeu. Marcando o PIX como pago para proteger o seu USDC…'; await this.tx(t, E.calls.act(t.trade, E.Action.MarkPaid)); t.markedPaid = this.now(); return; }
      }
    }
    if (this.v2(t) && c.state === S.Disputed && now > c.resolveBy) { await this.tx(t, E.calls.expire(t.trade)).catch(() => {}); return; }
    if (c.state === S.Paid && now > c.releaseBy) { t.step = 'O mediador não liberou em 6 h. Resgatando o USDC e a caução…'; await this.tx(t, E.calls.claim(t.trade)); return; }
    t.step = c.state === S.Funded && now > c.payBy ? 'Prazo do PIX encerrado. O USDC volta ao mediador se o PIX não cair.' :
      c.state === S.Paid ? 'PIX marcado como pago. Aguardando o mediador liberar (até 6 h; depois você resgata com a caução).' :
      c.state === S.Disputed ? 'O mediador contestou: não viu o PIX na instituição.' :
      'USDC travado no escrow. Mostre o QR a quem vai pagar. O mediador libera o USDC quando o PIX cair.';
  }
  // Cliente do Pagar PIX.
  async payStep(t, c, now) {
    if (this.v2(t) && c.state === S.Disputed && now > c.resolveBy) { t.step = 'Contestação vencida. O USDC volta à sua carteira…'; await this.tx(t, E.calls.expire(t.trade)); return; }
    if (c.state === S.Funded && now > c.payBy) { t.step = 'O mediador não pagou no prazo. Recuperando o USDC e a caução…'; await this.tx(t, E.calls.reclaim(t.trade)); return; }
    if (c.state === S.Open && this.now() > t.expires) { t.failed = this.now(); t.error = 'Prazo para travar o USDC encerrado. Nenhum valor saiu da carteira.'; return; }
    if (this.v2(t)) {
      // C1 (19/12): o comprovante nunca libera sozinho (um texto não prova o PIX). Sem comprovante
      // no formato do Banco Central perto do prazo, contesta. Com ele, espera o cliente conferir com
      // o recebedor e tocar em "PIX recebido"; sem toque, o mediador recebe no fim do prazo.
      if (c.state === S.Paid && now > c.releaseBy - clientLead && !receiptValid(t.receipt, t.created, this.now())) {
        t.step = 'Conferindo o pagamento do PIX…'; await this.tx(t, E.calls.act(t.trade, E.Action.Dispute)); return;
      }
    }
    if (c.state === S.Paid && receiptValid(t.receipt, t.created, this.now())) {
      t.step = 'O mediador informou o PIX pago (comprovante ' + t.receipt + '). Confira com quem recebeu e toque em "PIX recebido: liberar o USDC".';
      return;
    }
    t.step = c.state === S.Paid ? 'PIX informado pelo mediador, ainda sem comprovante.' :
      c.state === S.Disputed ? 'Contestado. O USDC fica travado até um lado ceder.' :
      c.state === S.Open ? 'Caução do mediador conferida. Clique em Transferir para travar o USDC no escrow.' :
      'USDC travado. Aguardando o mediador pagar o PIX.';
  }
}
