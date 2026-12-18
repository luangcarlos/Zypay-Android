import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes } from '../auth/vendor/hashes/utils.js';
import { commissionAddress, check, address, valid, fee, hex, peer, digest } from './rules.js';

export const token = '0xceba9300f2b948710d2653dd7b07f33a8b32118c';
const adapter = '0x2f25deb3848c207fc8e0c34035b3ba7fc157602b';
const transferEvent = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const network = 'A consulta à rede Celo falhou. Confira a conexão.';
const bigint = n => {
  check(typeof n === 'string' && /^0x[0-9a-f]{1,64}$/i.test(n), network);
  return BigInt(n);
};
import { mainnet } from './rpc.js';
// A carteira da comissão é verificada pelo checksum EIP-55 ao carregar o módulo.
// Uma alteração acidental ou parcial do endereço impede qualquer assinatura.
export function checksum(wallet) {
  check(address(wallet));
  const lower=wallet.slice(2).toLowerCase(), h=hex(keccak_256(new TextEncoder().encode(lower)));
  return '0x'+[...lower].map((c,i)=>parseInt(h[i],16)>=8?c.toUpperCase():c).join('');
}
check(checksum(commissionAddress)===commissionAddress && commissionAddress==='0x2994468a60f4843986bc0c7C604d2478aD7bDB46',
  'Carteira da comissão adulterada. Nenhuma transação será assinada.');
const padded = address => address.toLowerCase().slice(2).padStart(64,'0');
const data = (to, n, tag) => '0xa9059cbb' + padded(to) + n.toString(16).padStart(64,'0') + tag;
export async function balance(wallet,client) {
  check(address(wallet),'Carteira indisponível.');
  const rpc=client || await mainnet();
  const n = Number(bigint(await rpc('eth_call',{to:token,data:'0x70a08231'+padded(wallet)},'latest')));
  check(Number.isSafeInteger(n),network);
  return n;
}

// O adaptador usa 18 decimais, o contrato do USDC usa 6. Arredondar cada teto para cima.
export const reserve = (gas, price) => Number((gas * price + 999999999999n) / 1000000000000n);
const noFunds = 'Saldo USDC insuficiente para a operação.';
const feeReference=(id,nodes,tag)=>digest(['Zypay2/commission/1',id,[...nodes].sort(),tag]);
export async function quote(deal, tag) {
  const {from,to,gross,kind}=deal;
  check(address(from) && address(to) && from.toLowerCase() !== to.toLowerCase() && valid(gross) && peer(tag));
  const extra = kind === 'receivePix', commission = fee(gross);
  const rpc=await mainnet();
  const available = await balance(from,rpc);
  // Acordos com probe:0 (as duas pontas nesta versão) não têm envio de teste. Acordos
  // antigos de PIX sem o campo continuam com o teste de 0,000001 USDC.
  const probe = deal.probe===1 || deal.probe!==0 && (kind==='payPix' || extra);
  const probeTag = probe ? await digest(['Zypay2/probe',tag]) : null;
  check(available >= gross + (extra ? commission : 0), noFunds);
  const [price,tip,seq] = (await Promise.all([
    rpc('eth_gasPrice',adapter), rpc('eth_maxPriorityFeePerGas',adapter), rpc('eth_getTransactionCount',from,'pending')
  ])).map(bigint);
  check(price > 0n && price >= tip,network);
  async function estimate(dest, n, ref=tag) {
    check(valid(n),'O valor não cobre as taxas.');
    const call = {from,to:token,feeCurrency:adapter,data:data(dest,n,ref)};
    const gas = bigint(await rpc('eth_estimateGas',call));
    check(gas > 0n && gas < 2000000n,network);
    return gas;
  }
  const feeTag=deal.audit===1?await feeReference(deal.id,[deal.node,deal.client],tag):tag;
  const feeGas = await estimate(commissionAddress,commission,feeTag);
  let net = extra ? gross : gross - commission;
  const probeGas = probe ? await estimate(to,1,probeTag) : 0n;
  let gas = await estimate(to,net-Number(probe));
  // Reestimar o calldata final. Um byte não nulo altera o custo intrínseco.
  for (let i=0;i<4;i++) {
    const cost = reserve(gas,price) + reserve(feeGas,price) + reserve(probeGas,price);
    net = extra ? gross : gross - commission - cost;
    const required = extra ? gross + commission + cost : gross;
    check(available >= required, noFunds);
    const exact = await estimate(to,net-Number(probe));
    if (exact <= gas) {
      return {from, to, tag, net, commission, cost, required, available, price:String(price),
        tip:String(tip), nonce:String(seq), probeTag,feeTag, limits:[...(probe?[probeGas]:[]),gas,feeGas].map(String), until:Date.now()+60000};
    }
    gas = exact;
  }
  throw Error('O custo da rede mudou. Consulte novamente.');
}

const join = parts => Uint8Array.from(parts.flatMap(p=>Array.from(p)));
const num = n => {
  const s = n.toString(16);
  return n === 0n ? new Uint8Array() : hexToBytes(s.length%2 ? '0'+s : s);
};
function rlp(value) {
  const list = Array.isArray(value);
  const bytes = list ? join(value.map(rlp)) : typeof value === 'bigint' ? num(value) : hexToBytes(value.slice(2));
  const size = bytes.length, prefix = list ? 192 : 128;
  if (!list && size === 1 && bytes[0] < 128) return bytes;
  if (size < 56) return join([[prefix+size],bytes]);
  const length = num(BigInt(size));
  return join([[prefix+55+length.length],length,bytes]);
}

// O assinador aceita uma única etapa por chamada e sempre deriva o destino da comissão.
export async function signStep(q,secret,i) {
  const packet = fields => join([[0x7b],rlp(fields)]);
  const transfers=parts(q.to,q.net,q.commission,q.tag,q.probeTag,q.feeTag);
  check(Number.isInteger(i) && i>=0 && i<transfers.length && transfers.length===q.limits.length);
  const [dest,amount,ref]=transfers[i];
  check(address(dest) && valid(amount) && peer(ref));
    const fields = [42220n, BigInt(q.nonce)+BigInt(i), BigInt(q.tip), BigInt(q.price),
      BigInt(q.limits[i]), token, 0n, data(dest,amount,ref), [], adapter];
    const sig = await signAsync(keccak_256(packet(fields)),secret,{format:'recovered',prehash:false});
    check(sig[0] <= 1);
    const raw = packet([...fields,BigInt(sig[0]),bigint('0x'+hex(sig.slice(1,33))),bigint('0x'+hex(sig.slice(33)))]);
    return {hash:'0x'+hex(keccak_256(raw)),raw:'0x'+hex(raw)};
}

export async function verifyPlan(d,q) {
  const split=d.probe===1 || d.probe!==0 && d.kind!=='zypay', extra=d.kind==='receivePix';
  check(q.from===d.from && q.to===d.to && q.tag===await digest(d) && address(q.to) &&
    q.feeTag===(d.audit===1?await feeReference(d.id,[d.node,d.client],q.tag):q.tag) &&
    q.commission===fee(d.gross) && q.net>=d.minimum && valid(q.net-Number(split)) &&
    q.probeTag===(split?await digest(['Zypay2/probe',q.tag]):null) &&
    q.limits.length===(split?3:2) && q.limits.every(v=>BigInt(v)>0n && BigInt(v)<2000000n) &&
    BigInt(q.price)>0n && BigInt(q.tip)>=0n && BigInt(q.tip)<=BigInt(q.price) && BigInt(q.nonce)>=0n);
  const cost=q.limits.reduce((n,g)=>n+reserve(BigInt(g),BigInt(q.price)),0);
  check(Number.isSafeInteger(cost) && q.cost===cost && q.required===q.net+q.commission+cost &&
    (extra?q.net===d.gross:q.required===d.gross) && q.required<=q.available,'Alteração nos valores autorizados.');
}

function parts(to,net,commission,tag,probeTag,feeTag=tag) {
  return [...(probeTag ? [[to,1,probeTag]] : []),[to,net-Number(!!probeTag),tag],[commissionAddress,commission,feeTag]];
}

export const hashValid = h => typeof h === 'string' && /^0x[a-f0-9]{64}$/.test(h);
export class TransferReverted extends Error {
  constructor(index,count) {
    super(index<count-1 && count===3 ? (index===0?'Teste revertido. O restante não foi enviado.':
      'Envio revertido após o teste de 0,000001 USDC. A comissão não foi enviada.') : index ? 'Comissão revertida na Celo. O principal já foi enviado. Não repita o pagamento.' :
      'Transferência revertida na Celo. A comissão não foi enviada. A rede pode ter consumido gás.');
    this.index=index;
  }
}
export async function publish(tx) {
  const rpc=await mainnet();
  check('0x'+hex(keccak_256(hexToBytes(tx.raw.slice(2)))) === tx.hash);
  const known = await rpc('eth_getTransactionByHash',tx.hash);
  if (!known) await rpc.broadcast(tx);
}

export async function checkNextNonce(plan,index) {
  const rpc=await mainnet();
  const actual=bigint(await rpc('eth_getTransactionCount',plan.from,'pending'));
  check(actual===BigInt(plan.nonce)+BigInt(index),
    'A sequência da carteira mudou. Confira o extrato antes de continuar. Nenhum novo envio foi assinado.');
}

export async function confirmed({from,to,gross,kind,probe,audit,node,client,id},tag,net,hashes,steps,final=false) {
  // Ordens PIX emitidas pela versão anterior só têm dois hashes quando já assinadas.
  const split=probe===1 || (probe===undefined && kind!=='zypay' && hashes?.length===3);
  const count=split?3:2;
  steps??=count;
  check(peer(tag) && valid(net) && Array.isArray(hashes) && hashes.length>=steps && hashes.length<=count &&
    hashes.every(hashValid) && new Set(hashes).size===hashes.length && Number.isInteger(steps) && steps>0 && steps<=count);
  const rpc=await mainnet();
  const head = bigint(await rpc('eth_blockNumber'));
  const receipts=[];
  let firstNonce;
  const transfers=parts(to,net,fee(gross),tag,split?await digest(['Zypay2/probe',tag]):null,
    audit===1?await feeReference(id,[node,client],tag):tag);
  for (const [i,[dest,amount,ref]] of transfers.slice(0,steps).entries()) {
    const {tx,r:receipt}=await rpc.proof(hashes[i]);
    if (!receipt || head < bigint(receipt.blockNumber)+5n) return false;
    const last=receipts.at(-1);
    firstNonce??=bigint(tx.nonce);
    check(bigint(tx.nonce)===firstNonce+BigInt(i) && (!last ||
      bigint(receipt.blockNumber)>bigint(last.blockNumber) ||
      (receipt.blockNumber===last.blockNumber && receipt.blockHash===last.blockHash &&
       bigint(receipt.transactionIndex)>bigint(last.transactionIndex))),network);
    receipts.push(receipt);
    check(tx?.hash === hashes[i] && tx.blockHash === receipt.blockHash && receipt.transactionHash === hashes[i] &&
      tx.to?.toLowerCase() === token && tx.from?.toLowerCase() === from.toLowerCase() &&
      tx.input === data(dest,amount,ref) && tx.feeCurrency?.toLowerCase() === adapter,
      'A transação não corresponde à cobrança.');
    if (receipt.status === '0x0') {
      if (!await rpc.finalized(receipts)) return false;
      throw new TransferReverted(i,count);
    }
    check(receipt.status === '0x1' && receipt.logs.some(l => !l.removed && l.address.toLowerCase() === token &&
        l.topics.length===3 && hashValid(l.data) &&
        l.topics[0] === transferEvent && l.topics[1] === '0x'+padded(from) &&
        l.topics[2] === '0x'+padded(dest) && bigint(l.data) === BigInt(amount)),
      'A transação não corresponde à cobrança.');
  }
  return !final || rpc.finalized(receipts);
}

// Uma prova divulgada só aumenta o limite após confirmação independente.
export async function inspectFee(id,nodes,{hash,tag}) {
  check(hashValid(hash) && peer(tag));
  const rpc=await mainnet();
  const {tx,r}=await rpc.proof(hash);
  if (!r) return;
  const ref=await feeReference(id,nodes,tag);
  check(tx?.hash===hash && r?.transactionHash===hash && tx.blockHash===r.blockHash && r.status==='0x1' &&
    tx.to?.toLowerCase()===token && address(tx.from) && tx.feeCurrency?.toLowerCase()===adapter &&
    /^0xa9059cbb[0-9a-f]{192}$/.test(tx.input));
  const amount=Number(bigint('0x'+tx.input.slice(74,138)));
  check(valid(amount) && valid((amount-1)*200+1) && tx.input===data(commissionAddress,amount,ref) &&
    r.logs.some(l=>!l.removed && l.address.toLowerCase()===token && l.topics.length===3 && hashValid(l.data) && l.topics[0]===transferEvent &&
      l.topics[1]==='0x'+padded(tx.from) && l.topics[2]==='0x'+padded(commissionAddress) && bigint(l.data)===BigInt(amount)));
  if (!await rpc.finalized([r])) return;
  return {id,nodes,hash,volume:(amount-1)*200+1,checked:Date.now()};
}

// Importação de carteira externa: move todo o USDC de outra carteira para a carteira Zypay.
// O gás é pago em USDC pelo adaptador (CIP-64), então a carteira externa não precisa de CELO.
// A chave externa só existe na memória da aba durante a assinatura; nada é salvo nem
// enviado à rede P2P. Só a transação assinada vai para os servidores RPC da Celo.
export function externalKey(text) {
  const clean = String(text ?? '').trim().replace(/^0x/i,'');
  check(/^[0-9a-f]{64}$/i.test(clean) && !/^0+$/.test(clean),'Chave privada inválida. Use os 64 caracteres hexadecimais da carteira.');
  return hexToBytes(clean.toLowerCase());
}
export async function sweepQuote(from,to) {
  check(address(from),'Endereço da carteira externa inválido.');
  check(address(to),'Carteira Zypay indisponível.');
  check(from.toLowerCase()!==to.toLowerCase(),'A carteira externa é a própria carteira Zypay.');
  const rpc=await mainnet();
  const available=await balance(from,rpc);
  check(available>0,'A carteira externa não tem saldo USDC na rede Celo.');
  const [price,tip,seq]=(await Promise.all([
    rpc('eth_gasPrice',adapter), rpc('eth_maxPriorityFeePerGas',adapter), rpc('eth_getTransactionCount',from,'pending')
  ])).map(bigint);
  check(price>0n && price>=tip,network);
  // Teto 25% acima do preço atual para a transação não travar se a taxa base subir.
  // A diferença não usada volta para a carteira externa como resíduo.
  const cap=price+price/4n;
  const estimate=async n=>{
    const gas=bigint(await rpc('eth_estimateGas',{from,to:token,feeCurrency:adapter,data:data(to,n,'')}));
    check(gas>0n && gas<2000000n,network);
    return gas;
  };
  let gas=await estimate(Math.max(1,available-1));
  for (let i=0;i<4;i++) {
    const cost=reserve(gas,cap), amount=available-cost;
    check(amount>0,'O saldo USDC da carteira externa não cobre a taxa da rede.');
    const exact=await estimate(amount);
    if (exact<=gas) return {from,to,amount,cost,available,price:String(cap),tip:String(tip),nonce:String(seq),gas:String(gas)};
    gas=exact;
  }
  throw Error('O custo da rede mudou. Tente novamente.');
}
export async function signSweep(q,secret) {
  check(address(q.from) && address(q.to) && valid(q.amount) && q.amount+q.cost===q.available);
  const fields=[42220n,BigInt(q.nonce),BigInt(q.tip),BigInt(q.price),BigInt(q.gas),token,0n,data(q.to,q.amount,''),[],adapter];
  const packet=f=>join([[0x7b],rlp(f)]);
  const sig=await signAsync(keccak_256(packet(fields)),secret,{format:'recovered',prehash:false});
  check(sig[0]<=1);
  const raw=packet([...fields,BigInt(sig[0]),bigint('0x'+hex(sig.slice(1,33))),bigint('0x'+hex(sig.slice(33)))]);
  return {hash:'0x'+hex(keccak_256(raw)),raw:'0x'+hex(raw)};
}
// Espera o recibo confirmado por dois servidores. Devolve o status final.
export async function sweepReceipt(q,hash,{tries=60,wait=3000}={}) {
  const rpc=await mainnet();
  for (let i=0;i<tries;i++) {
    let proof;
    try { proof=await rpc.proof(hash); } catch {}
    if (proof?.r) {
      const {tx,r}=proof;
      check(tx.from?.toLowerCase()===q.from.toLowerCase() && tx.to?.toLowerCase()===token &&
        tx.input===data(q.to,q.amount,''),'A transação confirmada não corresponde à importação.');
      return r.status==='0x1';
    }
    await new Promise(res=>setTimeout(res,wait));
  }
  return null;
}
