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
import { bank } from './pix.js';
import { authorizeWallet } from '../auth/accounts.js';
import { address, check, convert, digest, fee, pixCode, uuid, valid } from './rules.js';

const S = E.State;
const pad = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const final = [S.Released, S.Refunded, S.Settled];
// Prazo para o cliente do Pagar PIX travar o USDC; depois o mediador recolhe a caução.
export const fundWindow = 20 * 60000;
// O mediador só paga um PIX se ainda sobrar este tempo para marcar pago no contrato.
export const payMargin = 600;
export const tradeKey = async id => E.tradeId(await digest(['Zypay2/escrow/main', id]));
export const isEscrowAction = a => typeof a === 'string' && a.startsWith('es');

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
    this.running = false;
  }
  get list() { return this.e.state.escrows; }
  get address() { return this.e.account.address.toLowerCase(); }
  trade(id) { return this.list.find(t => t.id === id); }
  owns(body, action) {
    if (action === 'esOpen') return this.e.state.offers.some(o => o.id === body?.offer && o.escrow === 1 && !o.closed);
    return !!this.trade(body?.id);
  }
  knows(ref) { return this.list.some(t => t.id === ref && !t.done && !t.failed); }
  async save() { await this.e.save(); }
  wallet(fn, second, cents) {
    return this.authorize(this.e.account, null, fn, second ?? this.e.mediationSecret?.() ?? undefined, { kind: 'payPix', cents });
  }
  async tx(t, data, second, to = this.c.escrow) {
    const hash = await this.c.send(sign => this.wallet(sign, second, t?.cents || 0), this.address, to, data);
    if (t) { (t.txs ||= []).push(hash); await this.save(); }
    await this.c.mined(hash);
    return hash;
  }
  read(t) { return this.c.call(this.c.escrow, E.calls.trades(t.trade)).then(E.decodeTrade); }
  balance(a) { return this.c.call(this.c.token, '0x70a08231' + pad(a)).then(v => Number(BigInt(v))); }
  allowance() { return this.c.call(this.c.token, '0xdd62ed3e' + pad(this.address) + pad(this.c.escrow)).then(v => BigInt(v)); }
  async approve(t, need, second) {
    if (await this.allowance() < BigInt(need)) await this.tx(t, E.calls.approve(this.c.escrow, need), second, this.c.token);
  }
  // Valores que o mediador precisa ter para uma oferta com escrow.
  static need(side, qty) { return side === 'Venda' ? qty + fee(qty) + E.minBond(qty) : E.minBond(qty); }

  // Cliente: abre a negociação com o mediador da oferta.
  async start(kind, offer, cents, code = '') {
    check(['receivePix', 'payPix'].includes(kind) && valid(cents) && cents >= 2, 'Valor inválido.');
    check(offer?.escrow === 1 && address(offer.wallet), 'Oferta sem escrow.');
    check(offer.side === (kind === 'receivePix' ? 'Venda' : 'Compra'));
    if (kind === 'payPix') check((pixCode(code).cents ?? cents) === cents, 'Valor do PIX divergente.');
    const gross = convert(cents, offer.price);
    if (kind === 'payPix') check(await this.balance(this.address) >= gross, 'Saldo USDC insuficiente.');
    const id = crypto.randomUUID();
    const r = await this.e.mesh.request(offer.node, offer.id, 'esOpen',
      { id, offer: offer.id, kind, cents, price: offer.price, wallet: this.address, code: kind === 'payPix' ? code : '' });
    const trade = await tradeKey(id);
    const mediator = String(offer.wallet).toLowerCase();
    check(r?.trade === trade && String(r.wallet).toLowerCase() === mediator, 'Resposta do mediador inválida.');
    const c = await this.read({ trade });
    const t = { id, escrow: true, role: 'client', kind, peer: offer.node, offer: offer.id, cents, price: offer.price, gross,
      trade, mediator, client: this.address, created: this.now(), expires: this.now() + fundWindow, chain: c };
    if (kind === 'receivePix') {
      E.checkLock(c, { seller: mediator, buyer: this.address, amount: gross, mediatorSells: true, state: S.Funded });
      check(pixCode(r.code).cents === cents, 'O QR do mediador não tem o valor combinado.');
      t.code = r.code;
      t.expires = c.payBy * 1000;
      t.step = 'USDC travado no escrow. Mostre o QR a quem vai pagar. O mediador libera o USDC quando o PIX cair.';
    } else {
      const f = fee(gross);
      E.checkLock(c, { seller: this.address, buyer: mediator, amount: gross - f, mediatorSells: false, state: S.Open });
      check(c.fee === f, 'Comissão do escrow divergente.');
      t.code = code;
      t.sender = true;
      t.step = 'Caução do mediador conferida. Clique em Transferir para travar o USDC no escrow.';
    }
    this.list.unshift(t);
    await this.save();
    return t;
  }
  canFund(t) { return t?.role === 'client' && t.kind === 'payPix' && !t.funded && !t.done && !t.failed && this.now() < t.expires - 120000; }
  // Cliente do Pagar PIX: trava o USDC (um clique em Transferir).
  async fund(t, second) {
    check(this.canFund(t), 'Esta negociação não aceita mais o depósito.');
    const c = await this.read(t);
    E.checkLock(c, { seller: this.address, buyer: t.mediator, amount: t.gross - fee(t.gross), mediatorSells: false, state: S.Open });
    t.step = 'Travando o USDC no escrow…'; this.e.changed();
    await this.approve(t, t.gross, second);
    await this.tx(t, E.calls.fund(t.trade), second);
    t.funded = this.now();
    t.step = 'USDC travado. O mediador vai pagar o PIX.';
    await this.save();
    this.e.mesh.request(t.peer, t.id, 'esFunded', { id: t.id }).catch(() => {});
    return t;
  }

  async respond(from, action, r) {
    if (action === 'esOpen') return this.open(from, r);
    const t = this.trade(r.id);
    check(t && t.peer === from, 'Negociação desconhecida.');
    if (action === 'esFunded' || action === 'esPaid') { t.wake = true; return true; }
    throw Error('Ação desconhecida.');
  }

  // Mediador: trava no escrow e devolve o QR (Receber PIX) ou a caução (Pagar PIX).
  async open(from, r) {
    const e = this.e;
    check(e.unlocked() && !e.blocked?.has(from), 'Nó bloqueado para novas negociações.');
    check(uuid(r.id) && !this.trade(r.id) && address(r.wallet) && r.wallet.toLowerCase() !== this.address &&
      valid(r.cents) && r.cents >= 2 && r.cents <= 9999999999);
    const sell = r.kind === 'receivePix';
    check(sell || r.kind === 'payPix');
    const o = e.state.offers.find(x => x.id === r.offer && x.escrow === 1 && !x.closed && x.expires > this.now());
    check(o && o.price === r.price && o.side === (sell ? 'Venda' : 'Compra'), 'Cobrança expirada ou já usada.');
    check(r.cents <= 5000 || e.account.protected, 'Oferta sem autorização de valor elevado.');
    const gross = convert(r.cents, o.price), f = fee(gross), bond = E.minBond(gross);
    check(gross <= o.qty, 'A oferta não cobre esse valor.');
    const provider = await this.bank(e.account.id, o.binding);
    if (!sell) {
      check((pixCode(r.code).cents ?? r.cents) === r.cents, 'Valor do PIX divergente.');
      const pix = await digest(r.code);
      check(!this.list.some(x => x.role === 'mediator' && x.pix === pix && !x.done && !x.failed), 'Código PIX reservado ou já utilizado.');
      const expiresAt = await provider.decode(r.code, r.cents);
      check(!expiresAt || expiresAt > this.now() + 60 * 60000, 'Código PIX com validade insuficiente para a liquidação.');
      await provider.funds(r.cents);
    }
    const id = await tradeKey(r.id);
    const t = { id: r.id, escrow: true, role: 'mediator', maker: true, kind: r.kind, peer: from, offer: o.id, cents: r.cents,
      price: o.price, gross, trade: id, client: r.wallet.toLowerCase(), mediator: this.address, binding: o.binding,
      created: this.now(), expires: this.now() + fundWindow, step: 'Travando no escrow…', sender: sell };
    if (!sell) { t.code = r.code; t.pix = await digest(r.code); }
    // A oferta continua com o que sobrou; fecha quando o resto não cobre um PIX mínimo.
    o.qty -= gross;
    o.closed = Number(BigInt(o.qty) * BigInt(o.price) / 10000000000n) < 2;
    this.list.unshift(t);
    await this.save();
    e.mesh.announce(o, o.closed).catch(() => {});
    try {
      if (sell) {
        // Quem recebe sem USDC ganha um adiantamento para o gás do "PIX pago" e do resgate.
        const advance = await this.balance(t.client).then(b => b < E.gasAdvance ? E.gasAdvance : 0, () => 0);
        await this.approve(t, gross + f + bond);
        await this.tx(t, E.calls.open({ id, seller: this.address, buyer: t.client, amount: gross, fee: f, bond, advance }));
        const charge = await provider.create(r.cents, r.id);
        check(pixCode(charge.code).cents === r.cents, 'A cobrança PIX não tem o valor combinado.');
        Object.assign(t, { ref: charge.ref, code: charge.code, step: 'USDC travado. Aguardando o PIX na instituição.' });
        await this.save();
        return { trade: id, wallet: this.address, code: charge.code };
      }
      await this.approve(t, bond);
      await this.tx(t, E.calls.open({ id, seller: t.client, buyer: this.address, amount: gross - f, fee: f, bond }));
      t.step = 'Caução travada. Aguardando o cliente travar o USDC.';
      await this.save();
      return { trade: id, wallet: this.address };
    } catch (err) {
      t.error = err.message;
      if (!t.txs?.length) { t.failed = this.now(); o.qty += gross; o.closed = false; }
      await this.save();
      throw err;
    }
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
    if (this.running || !this.e.unlocked?.()) return;
    this.running = true;
    try {
      for (const t of this.list) {
        if (!t.trade || t.done || t.failed || Date.now() < (t.next || 0)) continue;
        try { await this.step(t); delete t.error; t.tries = 0; }
        catch (err) { t.error = err.message; t.tries = (t.tries || 0) + 1; t.next = Date.now() + Math.min(30000 * 2 ** (t.tries - 1), 600000); }
      }
      await this.save();
    } finally { this.running = false; }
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
    if (final.includes(c.state)) return this.finish(t, c);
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
    if (t.credit) { t.step = 'PIX confirmado. Liberando o USDC…'; await this.tx(t, E.calls.act(t.trade, E.Action.Release)); return; }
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
    if (c.state === S.Open) {
      if (this.now() > t.expires) { t.step = 'O cliente não travou o USDC. Recuperando a caução…'; await this.tx(t, E.calls.act(t.trade, E.Action.Cancel)); return; }
      t.step = 'Caução travada. Aguardando o cliente travar o USDC.'; return;
    }
    const provider = await this.bank(this.e.account.id, t.binding);
    if (c.state === S.Funded && !t.paying) {
      check(now < c.payBy - payMargin, 'Prazo insuficiente para pagar o PIX com segurança.');
      await provider.decode(t.code, t.cents);
      await provider.funds(t.cents);
      t.paying = this.now(); t.step = 'USDC do cliente travado. Pagando o PIX…';
      await this.save();
      t.payout = await provider.pay(t.code, t.cents, t.id, async () => {
        const again = await this.read(t);
        check(again.state === S.Funded && await this.c.time() < again.payBy - 120, 'Prazo do escrow encerrado antes do PIX.');
        t.approving = true; await this.save();
      });
      await this.save();
    }
    if (c.state === S.Funded && t.paying) {
      if (!t.end) t.end = await provider.paid(t.payout || t.id, t.cents, t.code) || '';
      if (t.end) { t.step = 'PIX pago. Marcando no escrow…'; await this.save(); await this.tx(t, E.calls.act(t.trade, E.Action.MarkPaid)); return; }
      t.step = 'PIX enviado. Aguardando a confirmação da instituição.'; return;
    }
    if (c.state === S.Paid && now > c.releaseBy) { t.step = 'Sem contestação em 6 h. Recebendo o USDC…'; await this.tx(t, E.calls.claim(t.trade)); return; }
    t.step = c.state === S.Paid ? 'PIX pago. Aguardando o cliente liberar (ou 6 h sem contestação).' :
      c.state === S.Disputed ? 'O cliente contestou o pagamento. O USDC fica travado até um lado ceder.' : t.step;
  }
  // Cliente do Receber PIX.
  async receiveStep(t, c, now) {
    if (c.state === S.Paid && now > c.releaseBy) { t.step = 'O mediador não liberou em 6 h. Resgatando o USDC e a caução…'; await this.tx(t, E.calls.claim(t.trade)); return; }
    t.step = c.state === S.Funded && now > c.payBy ? 'Prazo do PIX encerrado. O USDC volta ao mediador se o PIX não cair.' :
      c.state === S.Paid ? 'PIX marcado como pago. Aguardando o mediador liberar (até 6 h; depois você resgata com a caução).' :
      c.state === S.Disputed ? 'O mediador contestou: não viu o PIX na instituição.' :
      'USDC travado no escrow. Mostre o QR a quem vai pagar. O mediador libera o USDC quando o PIX cair.';
  }
  // Cliente do Pagar PIX.
  async payStep(t, c, now) {
    if (c.state === S.Funded && now > c.payBy) { t.step = 'O mediador não pagou no prazo. Recuperando o USDC e a caução…'; await this.tx(t, E.calls.reclaim(t.trade)); return; }
    if (c.state === S.Open && this.now() > t.expires) { t.failed = this.now(); t.error = 'Prazo para travar o USDC encerrado. Nenhum valor saiu da carteira.'; return; }
    t.step = c.state === S.Paid ? 'O mediador informou o PIX pago. Confira com quem recebeu e libere, ou conteste em até 6 h.' :
      c.state === S.Disputed ? 'Contestado. O USDC fica travado até um lado ceder.' :
      c.state === S.Open ? 'Caução do mediador conferida. Clique em Transferir para travar o USDC no escrow.' :
      'USDC travado. Aguardando o mediador pagar o PIX.';
  }
}
