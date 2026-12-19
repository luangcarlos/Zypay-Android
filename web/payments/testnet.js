// Escrow de teste na Celo Sepolia (modo testnet).
// Fluxo PIX com o contrato ZypayEscrow, sem o envio de teste de 0,000001 USDC:
// - Receber PIX: o mediador trava USDC + comissão + caução antes de gerar o QR; o cliente
//   confere o contrato e só então mostra o QR; o mediador libera quando a instituição
//   confirma o PIX. Sem liberação em 6 h depois do "PIX pago", o cliente resgata tudo e a caução.
// - Pagar PIX: o mediador trava a caução; o cliente confere e trava o USDC; o mediador paga
//   o PIX e marca pago; o cliente libera (ou o mediador recebe depois de 6 h sem contestação).
// Usa USDC de teste (MockUSDC) e gás em CELO de teste. Nada aqui toca a rede principal.
import * as E from './escrow.js';
import { bank } from './pix.js';
import { authorizeWallet } from '../auth/accounts.js';
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes, bytesToHex } from '../auth/vendor/hashes/utils.js';
import { address, check, convert, digest, fee, pixCode, uuid, valid } from './rules.js';
import { seal, unseal, isSealed } from '../pwa/vault.js';

export const CHAIN = 11142220;
export const net = { rpc: 'https://forno.celo-sepolia.celo-testnet.org', escrow: E.escrowAddress(CHAIN), token: E.testnetToken, chain: CHAIN };
export const faucet = 'https://faucet.celo.org/celo-sepolia';
const pad = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const word = n => BigInt(n).toString(16).padStart(64, '0');
const S = E.State;

export async function rpc(method, ...params) {
  const r = await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (j.error) throw Error('Celo Sepolia: ' + (j.error.message || 'erro'));
  return j.result;
}

const num = n => { if (n === 0n) return new Uint8Array(); const s = n.toString(16); return hexToBytes(s.length % 2 ? '0' + s : s); };
const join = parts => Uint8Array.from(parts.flatMap(p => Array.from(p)));
function rlp(v) {
  const list = Array.isArray(v);
  const b = list ? join(v.map(rlp)) : typeof v === 'bigint' ? num(v) : hexToBytes(v.replace(/^0x/, ''));
  if (!list && b.length === 1 && b[0] < 128) return b;
  const p = list ? 192 : 128;
  if (b.length < 56) return join([[p + b.length], b]);
  const l = num(BigInt(b.length));
  return join([[p + 55 + l.length], l, b]);
}

// Assina e envia uma transação EIP-1559 (gás em CELO de teste). Só para o escrow ou o token de teste.
export async function sendTx(secret, from, to, data) {
  check([net.escrow, net.escrowV2, net.token].filter(Boolean).includes(to.toLowerCase()), 'Destino não permitido no modo testnet.');
  check(Number(await rpc('eth_chainId')) === net.chain, 'O RPC não está na Celo Sepolia.');
  const [nonce, price, tip] = await Promise.all([rpc('eth_getTransactionCount', from, 'pending'), rpc('eth_gasPrice'),
    rpc('eth_maxPriorityFeePerGas').catch(() => '0x0')]).then(v => v.map(BigInt));
  const gas = BigInt(await rpc('eth_estimateGas', { from, to, data })) * 13n / 10n;
  const fields = [BigInt(net.chain), nonce, tip, price * 2n + tip, gas, to, 0n, data, []];
  const sig = await signAsync(keccak_256(join([[2], rlp(fields)])), secret, { format: 'recovered', prehash: false });
  const raw = '0x' + bytesToHex(join([[2], rlp([...fields, BigInt(sig[0]), BigInt('0x' + bytesToHex(sig.slice(1, 33))), BigInt('0x' + bytesToHex(sig.slice(33)))])]));
  return rpc('eth_sendRawTransaction', raw);
}
export async function mined(hash) {
  for (let i = 0; i < 90; i++) {
    const r = await rpc('eth_getTransactionReceipt', hash).catch(() => null);
    if (r) { check(r.status === '0x1', 'Transação revertida na Celo Sepolia.'); return r; }
    await new Promise(res => setTimeout(res, 2000));
  }
  throw Error('Sem confirmação da Celo Sepolia em 3 minutos.');
}
// Prazos do contrato seguem o relógio da rede, não o do aparelho.
export const chainTime = async () => Number(BigInt((await rpc('eth_getBlockByNumber', 'latest', false)).timestamp));
const call = (to, data) => rpc('eth_call', { to, data }, 'latest');
export const tokenBalance = async a => BigInt(await call(net.token, '0x70a08231' + pad(a)));
export const gasBalance = async a => BigInt(await rpc('eth_getBalance', a, 'latest'));
const allowance = async a => BigInt(await call(net.token, '0xdd62ed3e' + pad(a) + pad(net.escrow)));
export const readTrade = async id => E.decodeTrade(await call(net.escrow, E.calls.trades(id)));
// O código do mediador de teste: zytn1:<nó>:<oferta>:<lado>:<preço>
export const offerCode = (node, o) => ['zytn1', node, o.id, o.side === 'Venda' ? 'V' : 'C', o.price].join(':');
export function parseCode(text) {
  const [tag, node, id, side, price] = String(text || '').trim().split(':');
  check(tag === 'zytn1' && /^[0-9a-f]{64}$/.test(node) && uuid(id) && ['V', 'C'].includes(side) && valid(Number(price)),
    'Código do mediador de teste inválido.');
  return { node, offer: id, side: side === 'V' ? 'Venda' : 'Compra', price: Number(price) };
}
const tradeKey = async id => E.tradeId(await digest(['Zypay2/testnet', id]));
const names = ['—', 'Aguardando depósito do cliente', 'USDC travado no escrow', 'PIX marcado como pago', 'Em contestação',
  'Concluído (USDC liberado)', 'Devolvido', 'Encerrado por acordo'];
export const stateName = n => names[n] || '—';

export class Testnet {
  constructor(engine) {
    this.e = engine;
    this.key = 'zypay-testnet:' + engine.account.id;
    this.state = { offers: [], trades: [] };
    this.listeners = new Set();
    // Negociações de teste têm códigos PIX (nome e chave de quem recebe): ficam cifradas (pwa/vault.js).
    this.saving = Promise.resolve();
    this.ready = this.load();
    this.running = false;
    // Testes injetam a instituição e a carteira simuladas.
    this.bank = engine.testnetDeps?.bank || bank;
    this.authorize = engine.testnetDeps?.authorizeWallet || authorizeWallet;
  }
  get address() { return this.e.account.address.toLowerCase(); }
  async load() {
    let saved = {};
    try {
      const raw = localStorage.getItem(this.key);
      // Cópia antiga em texto aberto: lida uma vez e regravada cifrada logo abaixo.
      if (raw) saved = JSON.parse(isSealed(raw) ? await unseal(this.key, raw) : raw) || {};
    } catch { saved = {}; }
    // Mantém o que já foi criado nesta aba enquanto a cópia salva era decifrada.
    const ids = list => new Set(list.map(x => x.id));
    const offers = ids(this.state.offers), trades = ids(this.state.trades);
    this.state.offers = [...this.state.offers, ...(saved.offers || []).filter(o => !offers.has(o.id))];
    this.state.trades = [...this.state.trades, ...(saved.trades || []).filter(t => !trades.has(t.id))];
    this.save();
  }
  save() {
    const text = JSON.stringify(this.state);
    this.saving = this.saving.then(async () => { localStorage.setItem(this.key, await seal(this.key, text)); }).catch(() => {});
    for (const f of this.listeners) try { f(); } catch {}
  }
  trade(id) { return this.state.trades.find(t => t.id === id); }
  owns(body) { return this.state.offers.some(o => o.id === body?.offer && !o.closed) || !!this.trade(body?.id); }
  knows(ref) { return this.state.offers.some(o => o.id === ref && !o.closed) || this.state.trades.some(t => t.id === ref); }
  // Usa a carteira destravada no login. Com senha de transações, usa a senha guardada ao armar a mediação
  // ou a informada na tela.
  wallet(fn, second) {
    return this.authorize(this.e.account, null, secret => fn(secret), second ?? this.e.mediationSecret?.() ?? undefined, { kind: 'testnet', cents: 0 });
  }
  async tx(to, data, second) {
    const hash = await this.wallet(secret => sendTx(secret, this.address, to, data), second);
    await mined(hash);
    return hash;
  }
  async approve(need, second) {
    if (await allowance(this.address) < BigInt(need)) await this.tx(net.token, E.calls.approve(net.escrow, 2n ** 256n - 1n), second);
  }
  async mint(second) { return this.tx(net.token, '0x40c10f19' + pad(this.address) + word(100_000_000), second); }

  async createOffer(side, qty, price, second) {
    check(['Venda', 'Compra'].includes(side) && valid(qty) && valid(price), 'Oferta inválida.');
    if (this.e.account.protected && second) await this.e.armMediation(second, Date.now() + 6 * 3600000);
    const provider = await this.bank(this.e.account.id);
    if (side === 'Venda') check(await tokenBalance(this.address) >= BigInt(qty + fee(qty) + E.minBond(qty)), 'Saldo de USDC de teste insuficiente (valor + comissão + caução de 20%).');
    else check(await tokenBalance(this.address) >= BigInt(E.minBond(qty)), 'Saldo de USDC de teste insuficiente para a caução de 20%.');
    check(await gasBalance(this.address) > 0n, 'Sem CELO de teste para o gás. Use o faucet.');
    const o = { id: crypto.randomUUID(), side, qty, price, binding: provider.binding, created: Date.now() };
    this.state.offers = this.state.offers.filter(x => x.side !== side);
    this.state.offers.push(o);
    this.save();
    return offerCode(this.e.me, o);
  }
  offerCode(o) { return offerCode(this.e.me, o); }
  closeOffer(id) { const o = this.state.offers.find(x => x.id === id); if (o) { o.closed = true; this.save(); } }

  // Cliente: abre a negociação com o mediador do código.
  async start(kind, code, cents, pix = '', second) {
    check(['receivePix', 'payPix'].includes(kind) && valid(cents) && cents >= 2, 'Valor inválido.');
    const m = parseCode(code);
    check(m.side === (kind === 'receivePix' ? 'Venda' : 'Compra'), kind === 'receivePix' ?
      'Este código é de compra. Para receber PIX use um código de venda.' : 'Este código é de venda. Para pagar PIX use um código de compra.');
    if (kind === 'payPix') check((pixCode(pix).cents ?? cents) === cents, 'Valor do PIX divergente.');
    check(await gasBalance(this.address) > 0n, 'Sem CELO de teste para o gás. Use o faucet.');
    const gross = convert(cents, m.price);
    if (kind === 'payPix') check(await tokenBalance(this.address) >= BigInt(gross), 'Saldo de USDC de teste insuficiente.');
    const id = crypto.randomUUID();
    const t = { id, role: 'client', kind, peer: m.node, offer: m.offer, cents, price: m.price, gross, pix: kind === 'payPix' ? pix : '',
      created: Date.now(), step: 'Abrindo com o mediador…', log: [] };
    this.state.trades.unshift(t); this.save();
    try {
      const r = await this.e.mesh.request(m.node, m.offer, 'tnOpen', { id, offer: m.offer, kind, cents, price: m.price, wallet: this.address, code: t.pix });
      t.trade = await tradeKey(id);
      check(r?.trade === t.trade && address(r.wallet), 'Resposta do mediador inválida.');
      t.mediator = r.wallet.toLowerCase();
      const onchain = await readTrade(t.trade);
      if (kind === 'receivePix') {
        E.checkLock(onchain, { seller: t.mediator, buyer: this.address, amount: gross, mediatorSells: true, state: S.Funded });
        check(pixCode(r.code).cents === cents, 'O QR do mediador não tem o valor combinado.');
        t.code = r.code;
        t.step = 'USDC travado no escrow. Mostre o QR a quem vai pagar e marque "PIX pago" depois do pagamento.';
      } else {
        const f = fee(gross);
        E.checkLock(onchain, { seller: this.address, buyer: t.mediator, amount: gross - f, mediatorSells: false, state: S.Open });
        check(onchain.fee === f, 'Comissão do escrow divergente.');
        t.step = 'Caução do mediador conferida. Travando o seu USDC…'; this.save();
        await this.approve(gross, second);
        await this.tx(net.escrow, E.calls.fund(t.trade), second);
        t.step = 'USDC travado. O mediador vai pagar o PIX.';
        this.save();
        await this.e.mesh.request(m.node, id, 'tnFunded', { id }).catch(() => {});
      }
      this.save();
      return t;
    } catch (err) { t.error = err.message; t.step = 'Falhou: ' + err.message; this.save(); throw err; }
  }

  async respond(from, action, r) {
    if (action === 'tnOpen') return this.open(from, r);
    const t = this.trade(r.id);
    check(t && t.peer === from, 'Negociação de teste desconhecida.');
    if (action === 'tnFunded') { t.wake = true; this.save(); return true; }
    if (action === 'tnPaid') { t.wake = true; this.save(); return true; }
    throw Error('Ação desconhecida.');
  }

  // Mediador: trava no escrow e devolve o QR (Receber PIX) ou a caução (Pagar PIX).
  async open(from, r) {
    check(uuid(r.id) && !this.trade(r.id) && address(r.wallet) && r.wallet.toLowerCase() !== this.address && valid(r.cents) && r.cents >= 2);
    const o = this.state.offers.find(x => x.id === r.offer && !x.closed);
    const sell = r.kind === 'receivePix';
    check(o && o.price === r.price && o.side === (sell ? 'Venda' : 'Compra'), 'Oferta de teste indisponível.');
    const gross = convert(r.cents, o.price), f = fee(gross), bond = E.minBond(gross);
    check(gross <= o.qty, 'A oferta de teste não cobre esse valor.');
    const provider = await this.bank(this.e.account.id, o.binding);
    const id = await tradeKey(r.id);
    const t = { id: r.id, role: 'mediator', kind: r.kind, peer: from, offer: o.id, cents: r.cents, price: o.price, gross, trade: id,
      client: r.wallet.toLowerCase(), binding: o.binding, created: Date.now(), step: 'Travando no escrow…' };
    if (!sell) {
      check((pixCode(r.code).cents ?? r.cents) === r.cents, 'Valor do PIX divergente.');
      await provider.decode(r.code, r.cents);
      await provider.funds(r.cents);
      t.code = r.code;
    }
    o.qty -= gross; if (o.qty < 2) o.closed = true;
    this.state.trades.unshift(t); this.save();
    const second = this.e.mediationSecret?.();
    if (sell) {
      await this.approve(gross + f + bond, second);
      await this.tx(net.escrow, E.calls.open({ id, seller: this.address, buyer: t.client, amount: gross, fee: f, bond }), second);
      const charge = await provider.create(r.cents, r.id);
      check(pixCode(charge.code).cents === r.cents, 'A cobrança PIX não tem o valor combinado.');
      Object.assign(t, { ref: charge.ref, step: 'USDC travado. Aguardando o PIX na instituição.' });
      this.save();
      return { trade: id, wallet: this.address, code: charge.code };
    }
    await this.approve(bond, second);
    await this.tx(net.escrow, E.calls.open({ id, seller: t.client, buyer: this.address, amount: gross - f, fee: f, bond }), second);
    t.step = 'Caução travada. Aguardando o cliente travar o USDC.';
    this.save();
    return { trade: id, wallet: this.address };
  }

  // Ações manuais (botões).
  async act(id, action, second) {
    const t = this.trade(id); check(t?.trade, 'Negociação de teste desconhecida.');
    await this.tx(net.escrow, E.calls.act(t.trade, action), second);
    if (action === E.Action.MarkPaid && t.role === 'client') await this.e.mesh.request(t.peer, t.id, 'tnPaid', { id }).catch(() => {});
    await this.refresh(t); this.save();
  }
  async claim(id, second) { const t = this.trade(id); await this.tx(net.escrow, E.calls.claim(t.trade), second); await this.refresh(t); this.save(); }
  async reclaim(id, second) { const t = this.trade(id); await this.tx(net.escrow, E.calls.reclaim(t.trade), second); await this.refresh(t); this.save(); }
  async refresh(t) { if (t.trade) t.chain = await readTrade(t.trade); return t.chain; }

  // Automação de cada lado, chamada pelo tick do motor.
  async tick() {
    if (this.running || !this.e.unlocked?.()) return;
    this.running = true;
    try {
      for (const t of this.state.trades) {
        if (!t.trade || t.final) continue;
        try { await this.step(t); delete t.error; } catch (err) { t.error = err.message; }
      }
      this.save();
    } finally { this.running = false; }
  }
  async step(t) {
    const c = await this.refresh(t);
    const now = await chainTime();
    if ([S.Released, S.Refunded, S.Settled].includes(c.state)) {
      t.final = c.state; t.step = stateName(c.state); return;
    }
    if (t.role === 'mediator') {
      const provider = await this.bank(this.e.account.id, t.binding);
      if (t.kind === 'receivePix') {
        if (!t.credit && [S.Funded, S.Paid, S.Disputed].includes(c.state) && await provider.received(t.ref, t.cents)) t.credit = true;
        if (t.credit) { t.step = 'PIX confirmado. Liberando o USDC…'; await this.tx(net.escrow, E.calls.act(t.trade, E.Action.Release)); return; }
        if (c.state === S.Paid && now > c.releaseBy - 1800) { t.step = 'Cliente marcou pago sem PIX na instituição. Contestando…'; await this.tx(net.escrow, E.calls.act(t.trade, E.Action.Dispute)); return; }
        if (c.state === S.Funded && now > c.payBy) { t.step = 'PIX não pago no prazo. Recuperando o USDC…'; await this.tx(net.escrow, E.calls.reclaim(t.trade)); return; }
        t.step = c.state === S.Disputed ? 'Em contestação: o USDC fica travado até um lado ceder.' : 'USDC travado. Aguardando o PIX na instituição.';
      } else {
        if (c.state === S.Funded && !t.paying) {
          t.paying = true; t.step = 'USDC do cliente travado. Pagando o PIX…'; this.save();
          await provider.decode(t.code, t.cents);
          t.payout = await provider.pay(t.code, t.cents, t.id, async () => {});
          this.save();
        }
        if (c.state === S.Funded && t.paying && !t.end) {
          const end = await provider.paid(t.payout || t.id, t.cents, t.code);
          if (end) { t.end = end; t.step = 'PIX pago. Marcando no escrow…'; this.save(); await this.tx(net.escrow, E.calls.act(t.trade, E.Action.MarkPaid)); }
          return;
        }
        if (c.state === S.Paid && now > c.releaseBy) { t.step = 'Sem contestação em 6 h. Recebendo o USDC…'; await this.tx(net.escrow, E.calls.claim(t.trade)); return; }
        t.step = c.state === S.Open ? 'Caução travada. Aguardando o cliente travar o USDC.' : c.state === S.Paid ?
          'PIX pago. Aguardando o cliente liberar (ou 6 h sem contestação).' : c.state === S.Disputed ? 'Cliente contestou o pagamento.' : t.step;
      }
    } else {
      if (t.kind === 'receivePix') {
        if (c.state === S.Paid && now > c.releaseBy) { t.step = 'Mediador não entregou em 6 h. Resgatando USDC e caução…'; await this.tx(net.escrow, E.calls.claim(t.trade)); return; }
        if (c.state === S.Funded && now > c.payBy) t.step = 'Prazo para marcar o PIX pago terminou.';
        else t.step = c.state === S.Paid ? 'PIX marcado como pago. Aguardando o mediador liberar (até 6 h).' :
          c.state === S.Disputed ? 'O mediador contestou: não viu o PIX na instituição.' : 'USDC travado. Mostre o QR e marque "PIX pago" depois do pagamento.';
      } else {
        if (c.state === S.Funded && now > c.payBy) { t.step = 'Mediador não pagou no prazo. Recuperando USDC e caução…'; await this.tx(net.escrow, E.calls.reclaim(t.trade)); return; }
        t.step = c.state === S.Paid ? 'Mediador informou o PIX pago. Confira com o destinatário e libere, ou conteste em até 6 h.' :
          c.state === S.Disputed ? 'Contestado. O USDC fica travado até um lado ceder.' : c.state === S.Open ? 'Trave o USDC para continuar.' : 'USDC travado. Aguardando o mediador pagar o PIX.';
      }
    }
  }
}
