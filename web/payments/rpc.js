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
    return JSON.stringify([r.hash,r.blockHash,r.to,r.from,r.input,r.feeCurrency]).toLowerCase();
  if (method==='eth_getTransactionReceipt')
    return JSON.stringify([r.transactionHash,r.blockHash,r.blockNumber,r.status,
      r.logs?.map(l=>[!!l.removed,l.address,l.topics,l.data])]).toLowerCase();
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
  throw Error(unavailable);
}
export async function mainnet() {
  const results=await Promise.allSettled(endpoints.map(url=>call(url,'eth_chainId',[])));
  const urls=endpoints.filter((_,i)=>results[i].value==='0xa4ec');
  check(urls.length>=2,'RPC fora da rede Celo ou sem dois servidores disponíveis.');
  const rpc=(method,...params)=>quorum(urls,method,...params);
  // Consultar o marco finalizado em cada provedor. Duas alturas podem diferir
  // durante a atualização. Cada provedor precisa atestar também o bloco exato.
  rpc.finalized=async receipts=>{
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
  };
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
