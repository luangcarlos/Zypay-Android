// Publicação única do ZypayEscrowV2 na rede principal da Celo, assinada pela carteira Zypay
// do dono do projeto, com gás pago em USDC (CIP-64). Disponível só para um nó e removida
// do app depois da publicação (mesmo procedimento da v1).
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes, bytesToHex } from '../auth/vendor/hashes/utils.js';
import { authorizeWallet } from '../auth/accounts.js';
import { mainnet } from './rpc.js';
import { token, balance, reserve } from './celo.js';
import { check } from './rules.js';
import { escrowBytecode } from './escrow-bytecode-v2.js';
import { escrowV2Address } from './escrow.js';

export const deployerNode = '5727c3804ef1171222c14c073b5428dc7d88858e05a01dd8be0ad66465b8d853';
const adapter = '0x2f25deb3848c207fc8e0c34035b3ba7fc157602b';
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
const big = v => { check(typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v), 'A consulta à rede Celo falhou.'); return BigInt(v); };
const createAddress = (from, nonce) => '0x' + bytesToHex(keccak_256(rlp([from, nonce])).slice(-20));
export const initCode = () => escrowBytecode + token.slice(2).padStart(64, '0');

export async function deployQuote(account) {
  const rpc = await mainnet(), from = account.address, data = initCode();
  const [price, tip, nonce, gas] = (await Promise.all([rpc('eth_gasPrice', adapter), rpc('eth_maxPriorityFeePerGas', adapter),
    rpc('eth_getTransactionCount', from, 'pending'), rpc('eth_estimateGas', { from, data, feeCurrency: adapter })])).map(big);
  const limit = gas * 125n / 100n, cost = reserve(limit, price);
  const available = await balance(from, rpc);
  return { from, price, tip, nonce, limit, cost, available, address: createAddress(from, nonce) };
}

export async function deployEscrow(account, me, second, log = () => {}) {
  check(me === deployerNode, 'Função disponível só para o nó autorizado.');
  check(!escrowV2Address(42220), 'O contrato v2 já está publicado.');
  const q = await deployQuote(account);
  check(q.available >= q.cost, 'Saldo USDC insuficiente para o gás da publicação.');
  log(`Custo máximo de gás: ${(q.cost / 1e6).toFixed(6)} USDC. Contrato será criado em ${q.address}.`);
  const fields = [42220n, q.nonce, q.tip, q.price, q.limit, '0x', 0n, initCode(), [], adapter];
  const packet = f => join([[0x7b], rlp(f)]);
  const tx = await authorizeWallet(account, null, async secret => {
    const sig = await signAsync(keccak_256(packet(fields)), secret, { format: 'recovered', prehash: false });
    const raw = packet([...fields, BigInt(sig[0]), BigInt('0x' + bytesToHex(sig.slice(1, 33))), BigInt('0x' + bytesToHex(sig.slice(33)))]);
    return { raw: '0x' + bytesToHex(raw), hash: '0x' + bytesToHex(keccak_256(raw)) };
  }, second, { kind: 'payPix', cents: 9999999999 });
  const rpc = await mainnet();
  log('Transação assinada: ' + tx.hash);
  for (let i = 0; i < 3; i++) {
    try { await rpc.broadcast(tx); break; } catch (err) {
      if (await rpc('eth_getTransactionByHash', tx.hash).catch(() => null)) break;
      if (i === 2) throw err;
    }
  }
  log('Enviada. Aguardando a confirmação na Celo…');
  for (let i = 0; i < 120; i++) {
    const r = await rpc('eth_getTransactionReceipt', tx.hash).catch(() => null);
    if (r) {
      check(r.status === '0x1', 'A publicação reverteu na Celo. Hash: ' + tx.hash);
      const at = (r.contractAddress || q.address).toLowerCase();
      check(at === q.address.toLowerCase(), 'Endereço do contrato inesperado.');
      for (let k = 0; k < 20; k++) {
        const usdc = await rpc('eth_call', { to: at, data: '0x3e413bee' }, 'latest').catch(() => null);
        if (usdc && usdc.slice(-40) === token.slice(2)) return { address: at, hash: tx.hash };
        await new Promise(res => setTimeout(res, 3000));
      }
      throw Error('Contrato publicado em ' + at + ', mas a conferência do USDC falhou. Hash: ' + tx.hash);
    }
    await new Promise(res => setTimeout(res, 3000));
  }
  throw Error('Sem confirmação em 6 minutos. Hash: ' + tx.hash);
}
