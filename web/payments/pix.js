import { accessStore } from '../integrations/store.js';
import { asaasAvailable, asaasRequest } from '../p2p/app.js';
import { check, digest, pixCode, units, valid } from './rules.js';
import { readJSON } from './response.js';

// A instituição informa reais com no máximo duas casas. Nunca arredondar
// uma resposta divergente para coincidir com o valor da ordem.
function exactCents(value,allowDebit=false) {
  if (typeof value!=='number' && typeof value!=='string') return null;
  const text=String(value);
  if (!/^-?\d{1,12}(?:\.\d{1,2})?$/.test(text) || (!allowDebit && text.startsWith('-'))) return null;
  try {return units(text.replace(/^-/,''),2);} catch {return null;}
}

// Texto vindo da instituição (nome do recebedor, banco): só caracteres visíveis, até 80.
export function label(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f-\u009f<>]/g,'').replace(/\s+/g,' ').trim().slice(0,80);
}
export const institutions = Object.freeze({woovi:'Woovi',asaas:'Asaas'});

const opts = () => ({credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',
  redirect:'error',signal:AbortSignal.timeout(16000)});
const unavailable = 'A instituição não confirmou a operação PIX. Confira a integração e o extrato.';
async function forward({bootstrap,token}, pix,owner) {
  check(await asaasAvailable(bootstrap,owner),unavailable);
  const request = await asaasRequest(bootstrap,bootstrap,token,pix,owner);
  check(request,unavailable);
  // Um POST financeiro ambíguo não deve ser repetido.
  let detail='';
  try {
    const reply=await fetch(bootstrap,{...opts(),method:'POST',headers:{'Content-Type':'application/json'},body:request.body});
    const response=reply.ok && await readJSON(reply,65536);
    if (response?.ok && response.service==='asaas' && response.nonce===request.nonce && response.pix) return response.pix;
    // O motivo vai para "Ver logs": 401/403 costuma ser a chave do Asaas sem a permissão da operação
    // (a consulta do PIX pago exige PIX_TRANSACTION:READ); 502 é recusa ou "não encontrado" no Asaas.
    detail=' (Asaas, operação '+pix.op+': HTTP '+reply.status+
      ([401,403].includes(reply.status) ? '. Confira se a chave de API do Asaas tem a permissão '+
        (pix.op==='payment' ? 'de leitura das transações Pix (PIX_TRANSACTION:READ)' : 'desta operação') : '')+')';
  } catch (err) { detail=' ('+(err?.name==='TimeoutError' ? 'tempo esgotado' : 'falha de conexão com o bootstrap')+')'; }
  throw Error(unavailable+detail);
}
async function woovi(token,path,body) {
  const headers = {Authorization:token,Accept:'application/json'};
  if (body) headers['Content-Type']='application/json';
  const response = await fetch('https://api.woovi.com/api/v1/'+path, {
    ...opts(),headers,method:body?'POST':'GET',body:body && JSON.stringify(body)
  });
  check(response.ok,unavailable);
  const data = await readJSON(response,1048576);
  check(!data.error && !data.errors?.length,unavailable);
  return data;
}

export async function bank(owner, expected) {
  const [id,config] = await accessStore(owner, state => {
    const key = ['woovi','asaas'].find(k => state[k]?.phase === 'connected' &&
      !state[k].issue && state[k].environment !== 'sandbox');
    return [key,state[key]];
  });
  check(config,'Vincule uma instituição de pagamento.');
  if (id==='asaas') check(await asaasAvailable(config.bootstrap,owner),
    'O bootstrap autorizado do Asaas está indisponível. Negociações suspensas até a reconexão.');
  const binding = await digest([id,config.bootstrap,config.token]);
  check(!expected || expected === binding,'A integração vinculada à negociação mudou.');
  const w = id === 'woovi';
  const call = (path, body) => woovi(config.token,path,body);
  const api = (op, args) => forward(config,{op,...args},owner);
  return {
    id, binding,
    // Saldo disponível em centavos (0 é aceito: confirma que a instituição responde).
    async balance() {
      const amount = w ? (await call('account')).accounts?.find(a => a.isDefault)?.balance?.available :
        exactCents((await api('balance')).balance);
      check(Number.isSafeInteger(amount) && amount >= 0,'Saldo PIX indisponível. Confira a integração com a instituição.');
      return amount;
    },
    async funds(cents) {
      const amount = await this.balance().catch(() => null);
      check(valid(amount) && amount >= cents,'Saldo PIX indisponível ou insuficiente.');
    },
    async decode(code, cents) { return (await this.inspect(code, cents)).expires; },
    // Confere o código na instituição e devolve validade, recebedor e banco de destino
    // (quando a instituição informa; senão, o nome gravado no próprio código).
    async inspect(code, cents) {
      const parsed = pixCode(code);
      check(!parsed.cents || parsed.cents === cents);
      let value,expires,name='',bankName='';
      if (w) {
        const data = await call('decode/emv',{emv:code});
        check(data.emv && !data.recLocation,unavailable);
        const payload = data.cobLocation?.payload;
        const calendar=payload?.calendario;
        if (calendar?.criacao && calendar.expiracao!=null)
          expires=Date.parse(calendar.criacao)+Number(calendar.expiracao)*1000;
        check(!payload?.status || payload.status==='ATIVA',unavailable);
        value = payload?.valor?.original ?? payload?.value?.original ?? data.emv.transactionAmount;
        name = label(payload?.recebedor?.nome) || label(payload?.recebedor?.nomeFantasia) || label(data.emv?.merchantName);
        bankName = label(payload?.recebedor?.banco) || label(data.pixKeyInfo?.bankName);
      } else {
        const data = await api('decode',{code});
        if (data.expirationDate) expires=Date.parse(data.expirationDate);
        value = data.finalValue ?? data.value ?? data.originalValue;
        name = label(data.receiver?.name) || label(data.receiver?.tradingName);
        bankName = label(data.receiver?.ispbName);
      }
      check(exactCents(value) === cents,'Valor do PIX ausente ou diferente do informado.');
      check(expires===undefined || expires>Date.now(),'Código PIX vencido ou com validade inválida.');
      return {expires, name: name || label(parsed.name), bank: bankName};
    },
    async create(cents, correlationID) {
      if (w) {
        const {charge} = await call('charge',{value:cents,correlationID,expiresIn:900});
        check(charge?.correlationID === correlationID && charge.value === cents,unavailable);
        return {ref:correlationID,code:charge.brCode};
      }
      const ref = (await api('keys')).data?.find(k => k.status === 'ACTIVE')?.key;
      check(ref,'O Asaas precisa de uma chave PIX ativa.');
      const charge = await api('create',{ref,cents});
      check(typeof charge.id==='string' && charge.id.length>0 && charge.id.length<=128 &&
        typeof charge.payload==='string' && charge.payload.length>0,unavailable);
      return {ref:charge.id,code:charge.payload.startsWith('000201') ? charge.payload : atob(charge.payload)};
    },
    async received(ref,cents) {
      if (w) {
        const {charge} = await call('charge/'+encodeURIComponent(ref));
        return charge?.correlationID === ref && charge.status === 'COMPLETED' && charge.value === cents;
      }
      return (await api('charge',{ref})).data?.some(p => p.pixQrCodeId === ref &&
        p.billingType === 'PIX' && p.status === 'RECEIVED' && exactCents(p.value) === cents);
    },
    // PIX recebido e depois devolvido pela instituição (MED ou estorno). Só o Asaas informa
    // no status da cobrança; na Woovi a devolução não aparece na cobrança.
    async refunded(ref,cents) {
      if (w) return false;
      return !!(await api('charge',{ref})).data?.some(p => p.pixQrCodeId === ref && p.billingType === 'PIX' &&
        exactCents(p.value) === cents &&
        /^(REFUNDED|REFUND_REQUESTED|REFUND_IN_PROGRESS|CHARGEBACK_REQUESTED|CHARGEBACK_DISPUTE|AWAITING_CHARGEBACK_REVERSAL)$/.test(p.status));
    },
    async pay(code,cents,correlationID,commitApproval) {
      if (w) {
        const matches=p=>p?.correlationID===correlationID && p.value===cents && p.type==='QR_CODE' &&
          p.status==='CREATED' && (!p.qrCode || p.qrCode===code);
        const {payment}=await call('payment',{type:'QR_CODE',qrCode:code,value:cents,correlationID,autoApprove:false});
        check(matches(payment),unavailable);
        const draft=(await call('payment/'+encodeURIComponent(correlationID))).payment;
        check(matches(draft) && (draft.qrCode===code || payment.qrCode===code ||
          draft.destinationAlias===pixCode(code).key),'A Woovi não confirmou o destino. Confira o pagamento pendente.');
        await this.decode(code,cents);
        await commitApproval();
        const approved=await call('payment/approve',{correlationID});
        check(approved.payment?.correlationID===correlationID && approved.payment.value===cents &&
          (!approved.payment.qrCode || approved.payment.qrCode===code),unavailable);
        return correlationID;
      }
      const payment = await api('pay',{code,cents,order:correlationID});
      check(typeof payment.id === 'string' && payment.id.length > 0,unavailable);
      return payment.id;
    },
    // info (opcional) recebe awaiting quando a instituição segura o PIX à espera de uma
    // aprovação manual da conta. Asaas: status AWAITING_CRITICAL_ACTION_AUTHORIZATION
    // (evento crítico, autorizado só com Token SMS/APP no painel ou app do Asaas; a API
    // pública não tem rota para aprovar). Woovi: o pagamento continua CREATED depois do
    // payment/approve; o motor aprova de novo pela API (approve) antes de avisar o mediador.
    // Woovi: aprova de novo pela API um pagamento já criado e aprovado que segue CREATED.
    // Mesmo correlationID: não cria outro PIX.
    async approve(correlationID,cents,code) {
      check(w,unavailable);
      const approved=await call('payment/approve',{correlationID});
      check(approved.payment?.correlationID===correlationID && approved.payment.value===cents &&
        (!approved.payment.qrCode || approved.payment.qrCode===code),unavailable);
    },
    async paid(ref,cents,code,info) {
      if (w) {
        const {payment,transaction} = await call('payment/'+encodeURIComponent(ref));
        const same = payment?.correlationID === ref && payment.value === cents &&
          (!payment.qrCode || payment.qrCode===code) && (!payment.type || payment.type==='QR_CODE');
        if (same && payment.status === 'CONFIRMED' && transaction?.value === cents) return transaction.endToEndId;
        if (info && same && payment.status === 'CREATED') info.awaiting = 'woovi';
        if (info) info.seen = 'Woovi: ' + (payment ? (same ? 'status ' + payment.status : 'pagamento diferente do combinado') : 'pagamento não encontrado');
      } else {
        const tx = await api('payment',{ref});
        const same = tx.id === ref && exactCents(tx.value,true) === cents;
        // Sem o E2E na resposta, o identificador da transação no Asaas serve de comprovante.
        if (same && tx.status === 'DONE') return tx.endToEndIdentifier || tx.endToEndId || tx.id;
        if (info && same && tx.status === 'AWAITING_CRITICAL_ACTION_AUTHORIZATION') info.awaiting = 'asaas';
        // Diagnóstico para "Ver logs" (sem dados sensíveis): o que o Asaas respondeu.
        if (info) info.seen = 'Asaas: ' + (tx?.id === ref ? 'status ' + tx.status + ', valor ' + tx.value + (same ? '' : ' (diferente de ' + cents / 100 + ')') +
          (tx.status === 'DONE' && !(tx.endToEndIdentifier || tx.endToEndId) ? ', sem E2E' : '') : 'transação não encontrada');
      }
    }
  };
}
