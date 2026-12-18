// Escrow com caução do mediador (contracts/ZypayEscrow.sol).
// Publicado na rede principal da Celo em 18/12/2026 pela carteira Zypay do Luan
// (tx 0x2912ec79dc48db717c669f7dd2dfaa37ecdf2114032b25dce96e2fa3e9e0af3e).
// Nada aqui movimenta saldo sozinho.
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes } from '../auth/vendor/hashes/utils.js';
import { address, check, fee, hex, valid } from './rules.js';

// Endereço do contrato por rede.
// Celo Sepolia (testnet), publicado em 18/12/2026 com USDC de teste (MockUSDC 0xbad3793b6ae086bf843df9f70cb8de7e21522996).
export const deployments = Object.freeze({ 42220: '0x4a323aeb706846798f871f722af222a34775ac0a', 11142220: '0xf5f0b4b3a89dc6eff430824c9c9c8d8a418e4680' });
export const testnetToken = '0xbad3793b6ae086bf843df9f70cb8de7e21522996';
export const escrowAddress = (chain = 42220) => deployments[chain] || null;
export const escrowActive = (chain = 42220) => !!escrowAddress(chain);
// ZypayEscrowV2 (contestação com prazo e Receber PIX automático). Fica nulo até o Luan
// publicar na rede principal pelo botão do app; até lá, as negociações seguem na v1.
// ZypayEscrowV2 publicado pelo Luan em 18/12/2026 (tx 0x33f8c5772b7de078c9b95788a36fa0a48e61d35e77f7aefc4f34dc7f1f1f2987).
export const deploymentsV2 = Object.freeze({ 42220: '0x5e2275efb4fa258f5c38344f6bfa981f1300afae', 11142220: null });
export const escrowV2Address = (chain = 42220) => deploymentsV2[chain] || null;
export const disputeWindow = 72 * 3600; // 72 h para resolver a contestação (decisão do Luan)
export const isV2 = contract => !!contract && Object.values(deploymentsV2).includes(String(contract).toLowerCase());

// Prazos e caução padrão das negociações com escrow.
export const payWindow = 1800;          // 30 min para quem paga o PIX marcar o pagamento
export const releaseWindow = 6 * 3600;  // 6 h para liberar ou contestar (mesmo prazo da denúncia automática)
export const bondShare = 20;            // caução mínima: 20% do valor da negociação
export const gasAdvance = 20000;        // 0,02 USDC adiantados a quem recebe, para pagar o gás do "paguei"
export const minBond = amount => Math.ceil(amount * bondShare / 100);

// Regra do Luan (18/12): no PIX, a comissão de 0,5% e o gás são de quem usa o Zypay (quem paga
// ou recebe PIX pelo app). O mediador do Mercado e quem paga/recebe por app de terceiros não pagam.
// O contrato não muda: ele só exige comissão >= 0,5% para a carteira oficial. Quem arca com ela
// sai dos valores travados, que os dois apps conferem no contrato antes de qualquer envio
// (checkLock com o valor exato). Um app adulterado que proponha outros valores é recusado.
export const mediatorGas = 20000;       // 0,02 USDC: gás do mediador (travar, liberar, contestar)
// gross: USDC equivalente ao valor do PIX na cotação da oferta.
// amount: o que o contrato entrega ao buyer; fee: comissão; client: quanto sai ou entra na carteira de quem usa o Zypay.
export function pixTerms(kind, gross) {
  const g = mediatorGas;
  if (kind === 'receivePix') { const f = fee(gross); return { amount: gross - f - g, fee: f, gas: g, client: gross - f - g }; }
  // O contrato exige comissão >= 0,5% do valor entregue (aqui, PIX + gás do mediador).
  const f = fee(gross + g);
  return { amount: gross + g, fee: f, gas: g, client: gross + g + f };
}
// Valores de uma negociação gravada. Sem a marca payer (combinada antes da regra nova ou com
// mediador de versão anterior), o mediador paga a comissão como antes.
export function tradeTerms(t) {
  if (t.payer) return pixTerms(t.kind, t.gross);
  const f = fee(t.gross);
  return t.kind === 'receivePix' ? { amount: t.gross, fee: f, gas: 0, client: t.gross } : { amount: t.gross - f, fee: f, gas: 0, client: t.gross };
}

export const State = Object.freeze({None:0,Open:1,Funded:2,Paid:3,Disputed:4,Released:5,Refunded:6,Settled:7});
export const Action = Object.freeze({MarkPaid:0,Release:1,Cancel:2,Dispute:3});

const kec = bytes => keccak_256(bytes);
const selector = sig => hex(kec(new TextEncoder().encode(sig)).slice(0,4));
const word = n => BigInt(n).toString(16).padStart(64,'0');
const addr = a => { check(address(a),'Carteira inválida.'); return a.toLowerCase().slice(2).padStart(64,'0'); };
const b32 = h => { check(/^0x[0-9a-f]{64}$/i.test(h)); return h.slice(2).toLowerCase(); };
const bytesArg = (h, offset) => {
  const body = h.slice(2), len = body.length / 2;
  return { head: word(offset), tail: word(len) + body.padEnd(Math.ceil(len/32)*64,'0') };
};

const sel = {
  approve: selector('approve(address,uint256)'),
  open: selector('open(bytes32,address,address,uint128,uint128,uint128,uint128,uint64,uint64)'),
  fund: selector('fund(bytes32)'),
  act: selector('act(bytes32,uint8,bytes)'),
  claim: selector('claim(bytes32)'),
  reclaim: selector('reclaim(bytes32)'),
  settle: selector('settle(bytes32,uint256,bytes,bytes)'),
  trades: selector('trades(bytes32)'),
  open2: selector('open(bytes32,(address,address,uint128,uint128,uint128,uint128,uint64,uint64,uint64))'),
  expire: selector('expire(bytes32)'),
};

// Identificador da negociação no contrato: derivado da etiqueta assinada do acordo.
export const tradeId = tag => { check(/^[0-9a-f]{64}$/.test(tag)); return '0x'+hex(kec(new TextEncoder().encode('Zypay2/escrow/'+tag))); };

export const calls = {
  approve: (spender, amount) => '0x'+sel.approve+addr(spender)+word(amount),
  open: ({id, seller, buyer, amount, fee: f, bond, advance=0, pay=payWindow, release=releaseWindow}) =>
    '0x'+sel.open+b32(id)+addr(seller)+addr(buyer)+[amount,f,bond,advance,pay,release].map(word).join(''),
  fund: id => '0x'+sel.fund+b32(id),
  act: (id, action, sig='0x') => { const b = bytesArg(sig, 96); return '0x'+sel.act+b32(id)+word(action)+b.head+b.tail; },
  claim: id => '0x'+sel.claim+b32(id),
  reclaim: id => '0x'+sel.reclaim+b32(id),
  settle: (id, toSeller, sellerSig, buyerSig) => {
    const a = bytesArg(sellerSig, 128), b = bytesArg(buyerSig, 128 + a.tail.length/2);
    return '0x'+sel.settle+b32(id)+word(toSeller)+a.head+b.head+a.tail+b.tail;
  },
  trades: id => '0x'+sel.trades+b32(id),
  // v2: o identificador sai de (salt, seller, buyer); os termos são um struct estático.
  open2: ({salt, seller, buyer, amount, fee: f, bond, advance=0, pay=payWindow, release=releaseWindow, dispute=disputeWindow}) =>
    '0x'+sel.open2+b32(salt)+addr(seller)+addr(buyer)+[amount,f,bond,advance,pay,release,dispute].map(word).join(''),
  expire: id => '0x'+sel.expire+b32(id),
};
// Identificador v2 = keccak256(abi.encode(salt, seller, buyer)), igual ao tradeId() do contrato.
export const tradeId2 = (salt, seller, buyer) => '0x'+hex(kec(hexToBytes(b32(salt)+addr(seller)+addr(buyer))));

// abi.encode(string,uint256,address,bytes32,uint8|uint256), igual ao contrato.
function encodeDigest(label, chain, contract, id, value) {
  const s = new TextEncoder().encode(label), len = s.length;
  const str = word(len) + hex(s).padEnd(Math.ceil(len/32)*64,'0');
  const body = word(160) + word(chain) + addr(contract) + b32(id) + word(value) + str;
  const inner = kec(hexToBytes(body));
  const prefix = new TextEncoder().encode('\x19Ethereum Signed Message:\n32');
  return kec(Uint8Array.from([...prefix, ...inner]));
}
export const actionDigest = (chain, contract, id, action) => encodeDigest('ZypayEscrow/1/act', chain, contract, id, action);
export const settleDigest = (chain, contract, id, toSeller) => encodeDigest('ZypayEscrow/1/settle', chain, contract, id, toSeller);

async function sign65(digest, secret) {
  const sig = await signAsync(digest, secret, {format:'recovered', prehash:false});
  return '0x'+hex(sig.slice(1))+(27+sig[0]).toString(16);
}
// Assinatura de uma ação, que qualquer nó pode retransmitir ao contrato (quem não tem gás).
export const signAction = (secret, chain, contract, id, action) => sign65(actionDigest(chain, contract, id, action), secret);
export const signSettle = (secret, chain, contract, id, toSeller) => sign65(settleDigest(chain, contract, id, toSeller), secret);

export function decodeTrade(ret) {
  check(typeof ret === 'string' && /^0x(?:[0-9a-f]{768}|[0-9a-f]{960})$/i.test(ret),'Resposta do contrato inválida.');
  const v2 = ret.length === 962;
  const w = i => BigInt('0x'+ret.slice(2+i*64, 66+i*64));
  const a = i => '0x'+ret.slice(26+i*64, 66+i*64).toLowerCase();
  return { seller:a(0), buyer:a(1), sellerIsMediator:w(2)===1n, state:Number(w(3)), amount:Number(w(4)), fee:Number(w(5)),
    bond:Number(w(6)), advance:Number(w(7)), payWindow:Number(w(8)), releaseWindow:Number(w(9)), payBy:Number(w(10)), releaseBy:Number(w(11)),
    ...(v2 ? {disputeWindow:Number(w(12)), resolveBy:Number(w(13)), unpaid:w(14)===1n} : {}) };
}

export async function readTrade(rpc, id, chain = 42220) {
  const to = escrowAddress(chain);
  check(to, 'Escrow indisponível nesta rede.');
  return decodeTrade(await rpc('eth_call', {to, data:calls.trades(id)}, 'latest'));
}

// Conferência feita por quem vai pagar o PIX (Receber PIX) ou travar USDC (Pagar PIX):
// o contrato precisa mostrar exatamente os termos combinados e a caução mínima.
export function checkLock(t, {seller, buyer, amount, mediatorSells, state}, at = Math.floor(Date.now()/1000)) {
  check(valid(amount) && t.seller === seller.toLowerCase() && t.buyer === buyer.toLowerCase() &&
    t.sellerIsMediator === mediatorSells && t.amount === amount && t.fee >= fee(amount) &&
    t.bond >= minBond(amount) && t.releaseWindow <= releaseWindow && t.payWindow <= payWindow && t.advance <= gasAdvance,
    'O escrow não corresponde à negociação.');
  check(t.disputeWindow === undefined || t.disputeWindow <= disputeWindow, 'Prazo de contestação acima do combinado.');
  check(t.state === state, 'O escrow não está no estado esperado.');
  if (state === State.Funded) check(t.payBy - at >= 300, 'Prazo do escrow quase vencido.');
  return true;
}
