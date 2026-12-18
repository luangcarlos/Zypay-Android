import {check,valid,convert,brl,usdc} from './rules.js';
import {readJSON} from './response.js';

// Preços em milionésimos de real por USDC. Uma amostra por participante.
const median=values=>{
  values.sort((a,b)=>a-b);
  return Math.round((values[(values.length-1)>>1]+values[values.length>>1])/2);
};
export function marketPrice(engine,now=Date.now()) {
  if (!engine) return null;
  const peers=new Map();
  for (const item of [...engine.mesh.offers(),...engine.state.offers]) {
    if (item.closed || item.expires<=now || !valid(item.price) || !valid(item.qty)) continue;
    const id=item.node||engine.me;
    if (engine.blocked.has(id)) continue;
    const side=peers.get(id)||{};
    if (!side[item.side] || (item.at||0)>side[item.side].at) side[item.side]=item;
    peers.set(id,side);
  }
  if (!peers.size) return null;
  return {price:median([...peers.values()].map(s=>median(Object.values(s).map(o=>o.price)))),
    source:'Mercado Zypay',at:now};
}
let cache,loading;
async function read(url,parse) {
  const res=await fetch(url,{referrerPolicy:'no-referrer',credentials:'omit',cache:'no-store',
    redirect:'error',signal:AbortSignal.timeout(6000)});
  check(res.ok);
  const price=Math.round(Number(parse(await readJSON(res)))*1e6);
  check(valid(price));
  return price;
}
async function external() {
  const results=await Promise.allSettled([
    read('https://api.coinbase.com/v2/exchange-rates?currency=USDC',r=>r.data.currency==='USDC' && r.data.rates.BRL),
    read('https://api.mercadobitcoin.net/api/v4/tickers?symbols=USDC-BRL',r=>r.find(x=>x.pair==='USDC-BRL').last)
  ]);
  const prices=results.filter(x=>x.status==='fulfilled').map(x=>x.value);
  check(prices.length && Math.max(...prices)<=Math.min(...prices)*1.05,
    'Cotação em reais indisponível ou divergente. Tente novamente.');
  return cache={price:median(prices),source:results.map((r,i)=>r.status==='fulfilled'?['Coinbase','Mercado Bitcoin'][i]:'').filter(Boolean).join(' e '),at:Date.now()};
}
export function currentPrice(engine) {
  return marketPrice(engine) || (cache && Math.abs(Date.now()-cache.at)<60000 ? cache : null);
}
export async function exchange(engine) {
  const known=currentPrice(engine);
  if (known) return known;
  loading??=external().finally(()=>{loading=null;});
  const result=await loading;
  return marketPrice(engine)||result;
}
// Cotação externa (Coinbase e Mercado Bitcoin), independente das ofertas do Mercado.
// Serve de referência de preço justo para escolher o mediador.
export async function reference() {
  if (cache && Math.abs(Date.now()-cache.at)<300000) return cache;
  loading??=external().finally(()=>{loading=null;});
  return loading;
}
export const referenceNow=()=>cache && Math.abs(Date.now()-cache.at)<600000 ? cache : null;
export const centsFor=(amount,price)=>Number((BigInt(amount)*BigInt(price)+5000000000n)/10000000000n);
export function paired(amount,price) {
  if (price || !amount) return brl(centsFor(amount,price||0))+' · '+usdc(amount);
  return usdc(amount);
}
export async function invoiceBRL(engine,cents,api) {
  const rate=await exchange(engine);
  const gross=convert(cents,rate.price);
  check(centsFor(gross,rate.price)===cents,'A cotação não permite representar esse valor.');
  return engine.invoice(gross,{cents,price:rate.price,source:rate.source},api);
}
