// Escrow com caução do mediador (contracts/ZypayEscrow.sol).
// Enquanto não houver contrato publicado na rede principal (deployments[42220] nulo),
// escrowActive() é falso e o fluxo de pagamento continua exatamente como antes,
// com o envio de teste de 0,000001 USDC. Nada aqui movimenta saldo sozinho.
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes } from '../auth/vendor/hashes/utils.js';
import { address, check, fee, hex, valid } from './rules.js';

// Endereço do contrato por rede. A rede principal só recebe um endereço depois da
// publicação decidida pelo Luan (recomendada auditoria externa antes).
// Celo Sepolia (testnet), publicado em 18/12/2026 com USDC de teste (MockUSDC 0xbad3793b6ae086bf843df9f70cb8de7e21522996).
export const deployments = Object.freeze({ 42220: null, 11142220: '0xf5f0b4b3a89dc6eff430824c9c9c8d8a418e4680' });
export const testnetToken = '0xbad3793b6ae086bf843df9f70cb8de7e21522996';
export const escrowAddress = (chain = 42220) => deployments[chain] || null;
export const escrowActive = (chain = 42220) => !!escrowAddress(chain);

// Prazos e caução padrão das negociações com escrow.
export const payWindow = 1800;          // 30 min para quem paga o PIX marcar o pagamento
export const releaseWindow = 6 * 3600;  // 6 h para liberar ou contestar (mesmo prazo da denúncia automática)
export const bondShare = 20;            // caução mínima: 20% do valor da negociação
export const gasAdvance = 20000;        // 0,02 USDC adiantados a quem recebe, para pagar o gás do "paguei"
export const minBond = amount => Math.ceil(amount * bondShare / 100);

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
};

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
  check(typeof ret === 'string' && /^0x[0-9a-f]{768}$/i.test(ret),'Resposta do contrato inválida.');
  const w = i => BigInt('0x'+ret.slice(2+i*64, 66+i*64));
  const a = i => '0x'+ret.slice(26+i*64, 66+i*64).toLowerCase();
  return { seller:a(0), buyer:a(1), sellerIsMediator:w(2)===1n, state:Number(w(3)), amount:Number(w(4)), fee:Number(w(5)),
    bond:Number(w(6)), advance:Number(w(7)), payWindow:Number(w(8)), releaseWindow:Number(w(9)), payBy:Number(w(10)), releaseBy:Number(w(11)) };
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
    t.bond >= minBond(amount) && t.releaseWindow <= releaseWindow && t.advance <= gasAdvance,
    'O escrow não corresponde à negociação.');
  check(t.state === state, 'O escrow não está no estado esperado.');
  if (state === State.Funded) check(t.payBy - at >= 300, 'Prazo do escrow quase vencido.');
  return true;
}
