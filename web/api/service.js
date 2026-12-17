import {channel,endpoint,generateKey} from './client.js';
import {accessStore,subscribe} from '../integrations/store.js';
import {authenticate,isCurrent} from '../auth/accounts.js';
import {localRelease} from '../payments/release.js';
import {digest,check,invoiceCode,parseInvoice,pixCode,valid,uuid} from '../payments/rules.js';
import {exchange,invoiceBRL,centsFor} from '../payments/prices.js';
import {balance} from '../payments/celo.js';

const read=owner=>accessStore(owner,state=>state.api);
export async function apiSettings(owner) {
  const item=await read(owner);
  return {host:item?.host,configured:!!item?.secret,enabled:!!item?.enabled};
}
export async function configure(account,password,second,host,action,active) {
  if (action!=='revoke') {
    host=endpoint(host);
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
function transaction(o,includeCode=true) {
  check(o,'Transação não encontrada.');
  const d=o.agreement?.data||o;
  const expired=o.expires<=Date.now() && !o.hashes && !o.credit;
  const status=o.done?'concluida':o.failed?'falhou':o.archived?'conciliar':expired?'expirada':
    o.hashes?'processando':o.sender?'aguardando_autorizacao':'pendente';
  const code=includeCode && !o.archived && !expired && !o.done && !o.failed && !o.hashes &&
    (o.kind==='zypay' && o.node && !o.peer?invoiceCode(o):o.kind==='receivePix' && !o.maker && !o.pixPaid?o.code:null);
  return {id:o.id,tipo:o.kind,status,concluida:!!o.done,criada_em:o.created,validade:o.expires,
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
  const order=e.state.orders.find(o=>o.api===id);
  return {id,prior,order};
}
export async function dispatch(e,{action,params:p,key},stillActive) {
  check(e.unlocked() && stillActive(),'Desbloqueie a conta para usar a API.');
  check(p && typeof p==='object' && !Array.isArray(p));
  if (action==='cotacao') return exchange(e);
  if (action==='saldo') {
    const [amount,rate]=await Promise.all([balance(e.account.address),exchange(e).catch(()=>null)]);
    return {endereco:e.account.address,usdc_micro:amount,centavos:rate?centsFor(amount,rate.price):null,cotacao:rate};
  }
  if (action==='extrato') {
    check(Number.isSafeInteger(p.offset) && p.offset>=0);
    return {total:e.state.orders.length,itens:e.state.orders.slice(p.offset,p.offset+10).map(o=>transaction(o,false))};
  }
  if (action==='transacao'||action==='confirmar') {
    if (!uuid(p.id) || !e.order(p.id)) failure(404,'Transação não encontrada.');
    const o=e.order(p.id);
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
  check(stillActive() && e.unlocked());
  // Reservar antes de conversar com o par. Falhas ambíguas nunca iniciam outra negociação.
  e.state.apiRequests??={};
  e.state.apiRequests[id]={at:Date.now(),digest:fingerprint,status:'iniciada'};
  await e.save();
  try {
    check(stillActive() && e.unlocked());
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
  let closed=false,busy=false,config,transport,timer,version=0;
  const owner=engine.account.id;
  async function refresh() {
    const token=++version;
    try {
      const next=await read(owner);
      if (closed||token!==version||next?.revision===config?.revision) return;
      engine.cancelApi();
      config=next;
      transport=null;
      if (config?.enabled) {
        const link=await channel(config.host,config.secret);
        if (token===version && !closed) transport=link;
      }
    } catch {transport=null;}
  }
  async function poll() {
    if (closed || busy || !transport || !engine.unlocked()) return;
    busy=true;
    const c=transport;
    const active=()=>!closed && c===transport && engine.unlocked();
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
    finally {busy=false;}
  }
  const unsubscribe=subscribe(id=>{if (id===owner) refresh();});
  refresh();
  timer=setInterval(poll,2000);
  return ()=>{closed=true;transport=null;config=null;unsubscribe();clearInterval(timer);};
}
