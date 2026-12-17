import { check } from './rules.js';
import { readJSON } from './response.js';

export const endpoints = Object.freeze(['https://forno.celo.org','https://celo.drpc.org','https://celo-rpc.publicnode.com']);
const unavailable = 'Sem concordância de dois servidores RPC da Celo. Tente novamente.';
async function call(url,method,params) {
  const id=crypto.randomUUID();
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
    credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(8500),
    body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  check(response.ok);
  const data=await readJSON(response,method==='eth_getBlockByNumber'?2097152:524288);
  check(data.id===id && !data.error && Object.hasOwn(data,'result'));
  return data.result;
}

// Normalizar apenas os campos utilizados na autorização. Provedores podem devolver metadados distintos.
function fingerprint(method,r) {
  if (!r) return JSON.stringify(r);
  if (method==='eth_getBlockByNumber') return JSON.stringify([r.number,r.hash]);
  if (method==='eth_getTransactionByHash')
    return JSON.stringify([r.hash,r.blockHash,r.blockNumber,r.transactionIndex,r.to,r.from,r.input,r.feeCurrency,
      r.nonce,r.value,r.chainId,r.type]).toLowerCase();
  if (method==='eth_getTransactionReceipt')
    return JSON.stringify([r.transactionHash,r.blockHash,r.blockNumber,r.transactionIndex,r.status,r.from,r.to,
      r.logs?.map(l=>[!!l.removed,l.address,l.topics,l.data,l.blockHash,l.blockNumber,l.transactionHash,l.transactionIndex])]).toLowerCase();
  return JSON.stringify(r);
}
const variable=new Set(['eth_blockNumber','eth_gasPrice','eth_maxPriorityFeePerGas','eth_estimateGas']);
export async function quorum(urls,method,...params) {
  urls=[...new Map(urls.map(url=>[new URL(url).origin,url])).values()];
  check(urls.length>=2,unavailable);
  const responses=await Promise.allSettled(urls.map(url=>call(url,method,params)));
  const values=responses.filter(r=>r.status==='fulfilled').map(r=>r.value);
  if (variable.has(method)) {
    const sorted=values.filter(x=>typeof x==='string' && /^0x[0-9a-f]{1,64}$/i.test(x))
      .map(BigInt).sort((a,b)=>a<b?-1:a>b?1:0);
    if (sorted.length<2) console.warn('Zypay RPC sem concordância',method,responses.map((r,i)=>new URL(urls[i]).host+': '+
      (r.status==='fulfilled'?String(r.value).slice(0,40):String(r.reason?.message||r.reason).slice(0,80))));
    check(sorted.length>=2,unavailable);
    // Para duas respostas, usar a altura menor e o teto de gás maior.
    if (method!=='eth_blockNumber') check(sorted[1]<=sorted[0]*2n+1n ||
      (sorted.length===3 && sorted[2]<=sorted[1]*2n+1n),unavailable);
    return '0x'+sorted[sorted.length===2 && method==='eth_blockNumber'?0:1].toString(16);
  }
  const seen=new Set();
  for (const result of values) {
    let key;
    try {key=fingerprint(method,result);} catch {continue;}
    if (seen.has(key)) return result;
    seen.add(key);
  }
  // Leitura de saldo em 'latest': um provedor um bloco atrás devolve outro valor.
  // Repetir no bloco mais alto que todos os que responderam já têm.
  if (method==='eth_call' && params.at(-1)==='latest' && values.length>=2) {
    const heights=(await Promise.allSettled(urls.map(url=>call(url,'eth_blockNumber',[]))))
      .filter(r=>r.status==='fulfilled' && /^0x[0-9a-f]{1,16}$/i.test(r.value)).map(r=>BigInt(r.value));
    if (heights.length>=2) {
      const common='0x'+heights.reduce((a,b)=>a<b?a:b).toString(16);
      const again=(await Promise.allSettled(urls.map(url=>call(url,method,[...params.slice(0,-1),common]))))
        .filter(r=>r.status==='fulfilled').map(r=>r.value);
      const keys=new Set();
      for (const result of again) {
        const key=JSON.stringify(result);
        if (keys.has(key)) return result;
        keys.add(key);
      }
    }
  }
  // Diagnóstico no console: qual consulta ficou sem concordância e o que cada provedor fez.
  console.warn('Zypay RPC sem concordância',method,responses.map((r,i)=>new URL(urls[i]).host+': '+
    (r.status==='fulfilled'?JSON.stringify(r.value)?.slice(0,80):String(r.reason?.message||r.reason).slice(0,80))));
  throw Error(unavailable);
}
// Diagnóstico para o painel P2P: cada servidor, a rede, o bloco atual e o tempo de resposta.
// Só lê dados públicos da Celo; não envia carteira nem transação.
export async function diagnose() {
  return Promise.all(endpoints.map(async url=>{
    const start=performance.now();
    try {
      const [chain,block]=await Promise.all([call(url,'eth_chainId',[]),call(url,'eth_blockNumber',[])]);
      return {url,ok:chain==='0xa4ec',chain,block:Number(BigInt(block)),ms:Math.round(performance.now()-start)};
    } catch (err) {
      return {url,ok:false,error:err?.name==='TimeoutError'?'tempo esgotado (8,5 s)':err?.message||'falha',ms:Math.round(performance.now()-start)};
    }
  }));
}
// Provedores públicos limitam rajadas por IP e às vezes falham uma resposta isolada.
// Sem concordância, repetir a mesma leitura depois de 1,5 s e de 4 s. A regra de
// dois provedores iguais continua a mesma; só a tentativa é repetida.
const pause=ms=>new Promise(done=>setTimeout(done,ms));
export const retryDelays=[1500,4000];
export async function again(read,delays=retryDelays) {
  for (let i=0;;i++) {
    try { return await read(); }
    catch (err) {
      if (i>=delays.length || err?.message!==unavailable) throw err;
      await pause(delays[i]);
    }
  }
}
// A rede de cada provedor fica conferida por 5 minutos. Antes, cada etapa da
// transferência repetia eth_chainId nos três provedores e somava à rajada.
let verified=null;
const verifiedFor=300000;
async function chain() {
  if (verified && verified.until>Date.now()) return verified.urls;
  let urls=[];
  for (const wait of [0,...retryDelays]) {
    if (wait) await pause(wait);
    const results=await Promise.allSettled(endpoints.map(url=>call(url,'eth_chainId',[])));
    urls=endpoints.filter((_,i)=>results[i].value==='0xa4ec');
    // Um provedor fora do ar não impede a operação; dois bastam.
    if (urls.length>=2) break;
  }
  check(urls.length>=2,'RPC fora da rede Celo ou sem dois servidores disponíveis.');
  // Com um provedor fora, conferir de novo em 30 s para ele voltar a votar.
  verified={urls,until:Date.now()+(urls.length===endpoints.length?verifiedFor:30000)};
  return urls;
}
export function forgetChain() { verified=null; }
export async function mainnet() {
  const urls=await chain();
  const retried=read=>again(read).catch(err=>{ if (err?.message===unavailable) forgetChain(); throw err; });
  const rpc=(method,...params)=>retried(()=>quorum(urls,method,...params));
  // Um provedor só vota se entregou a transação e o recibo do mesmo pedido.
  // Quóruns separados poderiam ter apenas uma origem em comum.
  rpc.proof=hash=>retried(async()=>{
    const pairs=await Promise.allSettled(urls.map(async url=>{
      const [tx,r]=await Promise.all(['eth_getTransactionByHash','eth_getTransactionReceipt']
        .map(method=>call(url,method,[hash])));
      if (!r) return {key:'pending'};
      check(tx?.hash===hash && r.transactionHash===hash && /^0x[a-f0-9]{64}$/.test(r.blockHash) &&
        r.blockHash===tx.blockHash && r.blockNumber===tx.blockNumber && r.transactionIndex===tx.transactionIndex &&
        [r.blockNumber,r.transactionIndex,tx.nonce].every(v=>typeof v==='string' && /^0x[0-9a-f]{1,16}$/.test(v)) &&
        tx.from?.toLowerCase()===r.from?.toLowerCase() && tx.to?.toLowerCase()===r.to?.toLowerCase() &&
        tx.value==='0x0' && tx.chainId==='0xa4ec' && tx.type==='0x7b' && Array.isArray(r.logs) &&
        r.logs.every(l=>!l.removed && l.transactionHash===hash && l.blockHash===r.blockHash &&
          l.blockNumber===r.blockNumber && l.transactionIndex===r.transactionIndex));
      const key=JSON.stringify([fingerprint('eth_getTransactionByHash',tx),fingerprint('eth_getTransactionReceipt',r)]);
      return {key,tx,r};
    }));
    const seen=new Set();
    for (const p of pairs) if (p.status==='fulfilled') {
      if (seen.has(p.value.key)) return p.value;
      seen.add(p.value.key);
    }
    throw Error(unavailable);
  });
  // Consultar o marco finalizado em cada provedor. Duas alturas podem diferir
  // durante a atualização. Cada provedor precisa atestar também o bloco exato.
  rpc.finalized=receipts=>retried(async()=>{
    const blocks=new Map(receipts.map(r=>[r.blockNumber,r.blockHash]));
    check(blocks.size>0 && receipts.every(r=>blocks.get(r.blockNumber)===r.blockHash &&
      /^0x[a-f0-9]{64}$/i.test(r.blockHash)),unavailable);
    const reads=await Promise.allSettled(urls.map(async url=>{
      const head=await call(url,'eth_getBlockByNumber',['finalized',false]);
      check(/^0x[0-9a-f]+$/i.test(head?.number) && /^0x[a-f0-9]{64}$/i.test(head.hash));
      for (const [height,hash] of blocks) {
        if (BigInt(head.number)<BigInt(height)) return false;
        const block=await call(url,'eth_getBlockByNumber',[height,false]);
        check(block?.number===height && block.hash===hash);
      }
      return true;
    }));
    check(reads.filter(r=>r.status==='fulfilled').length>=2,unavailable);
    return reads.filter(r=>r.value===true).length>=2;
  });
  // Uma tentativa de escrita por ciclo. Em caso ambíguo, consultar o mesmo hash
  // antes de retransmitir os mesmos bytes assinados em outro provedor.
  rpc.broadcast=async tx=>{
    const url=urls[(tx.attempts||0)%urls.length];
    tx.attempts=(tx.attempts||0)+1;
    try { if (await call(url,'eth_sendRawTransaction',[tx.raw])===tx.hash) return; } catch {}
    throw Error('Transmissão sem confirmação. Consulte o andamento antes de tentar outro envio.');
  };
  return rpc;
}
