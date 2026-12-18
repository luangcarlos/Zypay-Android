// Acesso à rede principal da Celo para o ZypayEscrow: leituras com quórum de RPCs e
// transações com gás pago em USDC (CIP-64). Só envia ao escrow ou ao contrato do USDC.
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes, bytesToHex } from '../auth/vendor/hashes/utils.js';
import { mainnet } from './rpc.js';
import { token } from './celo.js';
import { escrowAddress, escrowV2Address } from './escrow.js';
import { check } from './rules.js';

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
const pause = ms => new Promise(r => setTimeout(r, ms));

export function mainnetChain() {
  const escrow = escrowAddress(42220), escrowV2 = escrowV2Address(42220);
  check(escrow, 'Escrow indisponível na rede principal.');
  return {
    chain: 42220, escrow, escrowV2, token,
    async call(to, data) { const rpc = await mainnet(); return rpc('eth_call', { to, data }, 'latest'); },
    // sign recebe uma função que usa a chave e devolve {raw, hash}.
    async send(sign, from, to, data) {
      check([escrow, escrowV2, token].filter(Boolean).includes(to.toLowerCase()), 'Destino não permitido para o escrow.');
      const rpc = await mainnet();
      const [price, tip, nonce, gas] = (await Promise.all([rpc('eth_gasPrice', adapter), rpc('eth_maxPriorityFeePerGas', adapter),
        rpc('eth_getTransactionCount', from, 'pending'), rpc('eth_estimateGas', { from, to, data, feeCurrency: adapter })])).map(big);
      const fields = [42220n, nonce, tip, price * 13n / 10n, gas * 13n / 10n, to, 0n, data, [], adapter];
      const packet = f => join([[0x7b], rlp(f)]);
      const tx = await sign(async secret => {
        const sig = await signAsync(keccak_256(packet(fields)), secret, { format: 'recovered', prehash: false });
        const raw = packet([...fields, BigInt(sig[0]), BigInt('0x' + bytesToHex(sig.slice(1, 33))), BigInt('0x' + bytesToHex(sig.slice(33)))]);
        return { raw: '0x' + bytesToHex(raw), hash: '0x' + bytesToHex(keccak_256(raw)) };
      });
      for (let i = 0; i < 3; i++) {
        try { await rpc.broadcast(tx); break; } catch (err) {
          if (await rpc('eth_getTransactionByHash', tx.hash).catch(() => null)) break;
          if (i === 2) throw err;
          await pause(1500);
        }
      }
      return tx.hash;
    },
    async mined(hash) {
      const rpc = await mainnet();
      // A Celo fecha blocos a cada ~1 s: consulta a cada 1 s no começo e depois a cada 3 s (5 min no total).
      for (let i = 0; i < 115; i++) {
        const r = await rpc('eth_getTransactionReceipt', hash).catch(() => null);
        if (r) { check(r.status === '0x1', 'Transação do escrow revertida na Celo. Hash: ' + hash); return r; }
        await pause(i < 30 ? 1000 : 3000);
      }
      throw Error('Sem confirmação da Celo em 5 minutos. Hash: ' + hash);
    },
    // Relógio da rede: um bloco já visto por todos os servidores do quórum.
    async time() {
      const rpc = await mainnet();
      const n = big(await rpc('eth_blockNumber')) - 3n;
      const b = await rpc('eth_getBlockByNumber', '0x' + n.toString(16), false);
      return Number(big(b.timestamp));
    },
  };
}
