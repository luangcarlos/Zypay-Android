import {channel,endpoint,generateKey} from './client.js';
import {accessStore,subscribe} from '../integrations/store.js';
import {authenticate,isCurrent} from '../auth/accounts.js';
import {localRelease} from '../payments/release.js';
import {trustedRoutes} from '../p2p/trust.js';
import {digest,check,invoiceCode,parseInvoice,pixCode,valid,uuid} from '../payments/rules.js';
import {exchange,invoiceBRL,centsFor} from '../payments/prices.js';
import {balance} from '../payments/celo.js';
import {fee} from '../payments/rules.js';
import {State,escrowAddress,tradeTerms} from '../payments/escrow.js';

const read=owner=>accessStore(owner,state=>state.api);
export async function apiSettings(owner) {
  const item=await read(owner);
  return {host:item?.host,configured:!!item?.secret,enabled:!!item?.enabled};
}
// A API só usa bootstraps que o titular marcou como confiáveis. Com mais de um, o app atende
// em todos e o integrador troca sozinho quando um sai do ar.
export const apiRoutes=owner=>trustedRoutes(owner).then(list=>list.filter(url=>{try {return endpoint(url)===url;} catch {return false;}}));
export const noRoutes='Marque ao menos um bootstrap como confiável em Configurações → Rede P2P para usar a API.';
export async function configure(account,password,second,host,action,active) {
  if (action!=='revoke') {
    const routes=await apiRoutes(account.id);
    check(routes.length,noRoutes);
    host=routes[0];
    await authenticate(account,password,second);
  }
  check(active(),'Sessão encerrada.');
  return accessStore(account.id,s=>{
    check(active());
    if (action==='revoke') {delete s.api;return;}
    const secret=action==='rotate'||!s.api?.secret?generateKey():s.api.secret;
    s.api={host,secret,enabled:true,revision:crypto.randomUUID()};
    return secret;
  },true);
}
// Negociação PIX com o escrow (sem etapa de teste): mesmo formato das demais ordens.
function escrowTransaction(t,includeCode=true) {
  const st=t.chain?.state??0, client=t.role==='client';
  const status=t.done?(t.settled==='buyer'||t.settled==='split'?'concluida':'devolvida'):t.failed?'falhou':
    t.pending?'pendente':client && t.kind==='payPix' && !t.funded?'aguardando_autorizacao':'processando';
  const code=includeCode && client && t.kind==='receivePix' && !t.pending && !t.done && !t.failed && st===State.Funded ? t.code : null;
  const done=!!t.done && status==='concluida';
  return {id:t.id,tipo:t.kind,status,concluida:done,criada_em:t.created,validade:t.expires,
    centavos:t.cents,usdc_micro:t.gross,preco_micro:t.price,liquido_micro:tradeTerms(t).amount,
    comissao_micro:tradeTerms(t).fee,gas_mediador_micro:tradeTerms(t).gas,total_cliente_micro:tradeTerms(t).client,origem:t.kind==='receivePix'?t.mediator:t.client,destino:t.kind==='receivePix'?t.client:t.mediator,
    hashes:t.txs||[],fim:t.done||null,pix_id:t.end||undefined,codigo:code||undefined,etapa:code?'integral':undefined,
    escrow:escrowAddress()||undefined,caucao_micro:t.chain?.bond||undefined,
    recebedor:t.receiver?.name||undefined,banco:t.receiver?.bank||undefined,situacao:t.step||t.error||undefined};
}
const find=(e,id)=>e.order(id)||e.escrow?.trade(id);
export function transaction(o,includeCode=true) {
  check(o,'Transação não encontrada.');
  if (o.escrow) return escrowTransaction(o,includeCode);
  const d=o.agreement?.data||o;
  const expired=o.expires<=Date.now() && !o.hashes && !o.credit;
  const status=o.done?'concluida':o.failed?'falhou':o.archived?'conciliar':expired?'expirada':
    o.hashes?'processando':o.sender?'aguardando_autorizacao':'pendente';
  const code=includeCode && !o.archived && !expired && !o.done && !o.failed && !o.hashes &&
    (o.kind==='zypay' && o.node && !o.peer?invoiceCode(o):o.kind==='receivePix' && !o.maker && !o.pixPaid?o.code:null);
  let name; try { name=o.code ? pixCode(o.code).name : undefined; } catch {}
  return {id:o.id,tipo:o.kind,status,concluida:!!o.done,criada_em:o.created,validade:o.expires,recebedor:name,
    centavos:d.cents||null,usdc_micro:d.gross,preco_micro:d.price||null,liquido_micro:o.net,
    origem:d.from,destino:d.to,hashes:o.hashes||[],fim:o.done||null,pix_id:o.end||undefined,
    codigo:code||undefined,etapa:code && o.kind==='receivePix'?(o.pixChecked?'restante':'teste'):undefined};
}
const keyValid=key=>typeof key==='string' && /^[A-Za-z0-9_-]{8,96}$/.test(key);
const failure=(status,message)=>{throw Object.assign(Error(message),{status});};
async function lookup(e,key,expected) {
  if (!keyValid(key)) failure(400,'Informe uma chave de idempotência de 8 a 96 caracteres.');
  const id=await digest(['zy-api-1',key]);
  const prior=e.state.apiRequests?.[id];
  if (prior && expected && prior.digest!==expected) failure(409,'Essa chave já identifica outro pedido.');
  const order=e.state.orders.find(o=>o.api===id)||(e.state.escrows||[]).find(t=>t.api===id);
  return {id,prior,order};
}
export async function dispatch(e,{action,params:p,key},stillActive) {
  check((e.userUnlocked||e.unlocked)() && stillActive(),'Desbloqueie a conta para usar a API.');
  check(p && typeof p==='object' && !Array.isArray(p));
  if (action==='cotacao') return exchange(e);
  if (action==='saldo') {
    const [amount,rate]=await Promise.all([balance(e.account.address),exchange(e).catch(()=>null)]);
    return {endereco:e.account.address,usdc_micro:amount,centavos:rate?centsFor(amount,rate.price):null,cotacao:rate};
  }
  if (action==='extrato') {
    check(Number.isSafeInteger(p.offset) && p.offset>=0);
    const all=[...e.state.orders,...(e.state.escrows||[])].sort((a,b)=>b.created-a.created);
    return {total:all.length,itens:all.slice(p.offset,p.offset+10).map(o=>transaction(o,false))};
  }
  if (action==='transacao'||action==='confirmar') {
    if (!uuid(p.id) || !find(e,p.id)) failure(404,'Transação não encontrada.');
    const o=find(e,p.id);
    // No escrow, travar o USDC do Pagar PIX é autorizado em Transferências (Transferir), como no app.
    if (action==='confirmar' && o.escrow) {
      if (!o.funded) failure(409,'Autorize em Transferências: Transferir trava o USDC no escrow.');
      return transaction(o);
    }
    if (action==='confirmar' && !o.hashes) {
      if (!o.api || e.apiPermit?.id!==p.id) failure(409,'A ordem não possui autorização vigente.');
      await e.confirmApi(o,stillActive);
    }
    const result=transaction(o);
    if (e.apiPermit?.id===o.id) return {...result,status:'autorizada',autoriza_ate:e.apiPermit.plan.until};
    return result;
  }
  if (action==='consultar_codigo') {
    check(typeof p.codigo==='string' && p.codigo.length<=1024);
    if (p.codigo.startsWith('ZYPAY')) {
      const inv=parseInvoice(p.codigo);
      return {id:inv.id,tipo:'zypay',centavos:inv.cents,usdc_micro:inv.gross,destino:inv.to,no:inv.node,validade:inv.expires};
    }
    const pix=pixCode(p.codigo);
    return {tipo:'pix',centavos:pix.cents,nome:pix.name,destino:pix.key};
  }
  if (action==='operacao') {
    const {prior,order}=await lookup(e,p.key);
    if (order) return transaction(order);
    if (!prior) failure(404,'Chave desconhecida.');
    return {status:prior.status,concluida:false};
  }
  if (!['receber','pagar'].includes(action)) failure(400,'Ação desconhecida.');
  const pay=action==='pagar',pix=p.tipo==='pix';
  check(pix||p.tipo==='zypay');
  if (pay) check(typeof p.codigo==='string' && p.codigo.length<=1024);
  if (pix||!pay) check(valid(p.centavos) && p.centavos<=9999999999);
  const fingerprint=await digest([action,p.tipo,p.centavos??null,p.codigo??null]);
  const {id,prior,order}=await lookup(e,key,fingerprint);
  if (order) return transaction(order);
  if (prior) failure(409,'Pedido já registrado. Consulte a operação antes de tentar novamente.');
  if (pay && !pix) {
    const inv=parseInvoice(p.codigo);
    check(inv.cents && inv.cents===p.centavos,'Confirme o valor exato da cobrança em centavos.');
  }
  check(stillActive() && (e.userUnlocked||e.unlocked)());
  // Reservar antes de conversar com o par. Falhas ambíguas nunca iniciam outra negociação.
  e.state.apiRequests??={};
  e.state.apiRequests[id]={at:Date.now(),digest:fingerprint,status:'iniciada'};
  await e.save();
  try {
    check(stillActive() && (e.userUnlocked||e.unlocked)());
    const o=pix?await e.swap(pay?'payPix':'receivePix',p.centavos,p.codigo||'',false,id):
      pay?await e.payInvoice(p.codigo,id):await invoiceBRL(e,p.centavos,id);
    return transaction(o);
  } catch(err) {
    e.state.apiRequests[id].status='verificar';
    await e.save();
    throw err;
  }
}

export function listenApi(engine,notice) {
  let closed=false,config,transports=[],timer,version=0;
  const busy=new Set();
  const owner=engine.account.id;
  async function refresh() {
    const token=++version;
    try {
      const next=await read(owner);
      const routes=next?.enabled?await apiRoutes(owner):[];
      const same=next?.revision===config?.revision && routes.join()===transports.map(t=>t.route).join();
      if (closed||token!==version||same) return;
      engine.cancelApi();
      config=next;
      transports=[];
      const links=await Promise.all(routes.map(async route=>Object.assign(await channel(route,config.secret),{route})));
      if (token===version && !closed) transports=links;
    } catch {transports=[];}
  }
  // Cada bootstrap confiável é consultado à parte: um fora do ar não atrasa os outros.
  function tick() {
    if (closed || !(engine.userUnlocked||engine.unlocked)()) return;
    for (const c of transports) if (!busy.has(c)) poll(c);
  }
  async function poll(c) {
    busy.add(c);
    const active=()=>!closed && transports.includes(c) && (engine.userUnlocked||engine.unlocked)();
    try {
      const item=await c.post('poll');
      if (!item || !active()) return;
      let payload;
      try {
        const req=await c.open('request',item);
        check(active() && await isCurrent(engine.account));
        await localRelease();
        const data=await engine.run(()=>dispatch(engine,req,active));
        if (req.action==='pagar' && data.status==='aguardando_autorizacao')
          notice('Pedido da API. Confira e autorize em Transferências.');
        payload={ok:true,data};
      } catch(err) {
        payload={ok:false,status:err.status||422,message:err.status?err.message:'Operação recusada. Confira os dados, limites e a conexão.'};
      }
      if (active()) await c.post('reply',{item:await c.pack('response',item.id,item.at,payload)});
    } catch { /* A fila retém o mesmo envelope para a próxima consulta. */ }
    finally {busy.delete(c);}
  }
  const trust=()=>refresh();
  globalThis.addEventListener?.('zy-trust',trust);
  const unsubscribe=subscribe(id=>{if (id===owner) refresh();});
  refresh();
  timer=setInterval(tick,2000);
  // Bootstraps confiáveis podem mudar sem evento nesta aba (outro aparelho, backup): confere a cada minuto.
  const recheck=setInterval(refresh,60000);
  return ()=>{closed=true;transports=[];config=null;unsubscribe();clearInterval(timer);clearInterval(recheck);globalThis.removeEventListener?.('zy-trust',trust);};
}
