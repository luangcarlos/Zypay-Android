export const commissionAddress = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
export const address = a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0+$/i.test(a);
export const peer = p => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p);
export const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
export const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 99999999999999;
export const fee = units => Math.ceil(units / 200);
export const check = (ok, message = 'Dados da negociação inválidos.') => { if (!ok) throw Error(message); };
export const usdc = n => (n / 1e6).toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:6}) + ' USDC';
export const brl = n => (n / 100).toLocaleString('pt-BR', {style:'currency',currency:'BRL'});
export const encode = value => new TextEncoder().encode(JSON.stringify(value));
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
export const digest = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encode(value))));

export function units(input, decimals = 6) {
  const [whole, part = '', ...rest] = String(input).trim().replace(',', '.').split('.');
  const n = Number(whole + part.padEnd(decimals, '0'));
  check(/^\d+$/.test(whole) && /^\d*$/.test(part) && part.length <= decimals && !rest.length && valid(n),
    'Informe um valor positivo com até ' + decimals + ' casas decimais.');
  return n;
}

// BRL em centavos, preço em milionésimos de real por USDC. Nunca dividir em várias ofertas.
export function convert(cents, price) {
  check(valid(cents) && cents <= 9999999999 && valid(price));
  const result = Number((BigInt(cents) * 10000000000n + BigInt(price) - 1n) / BigInt(price));
  check(valid(result));
  return result;
}
export function candidates(offers, side, cents, blocked, now = Date.now()) {
  return offers.filter(o => o.side === side && o.expires > now && !blocked.has(o.node) &&
      valid(o.qty) && valid(o.price) && BigInt(o.qty) * BigInt(o.price) >= BigInt(cents) * 10000000000n)
    // Primeiro a oferta mais vantajosa para o cliente: no Receber PIX o mediador vende USDC
    // (menor preço de venda); no Pagar PIX o mediador compra USDC (maior preço de compra).
    .sort((a,b) => (side === 'Compra' ? b.price - a.price : a.price - b.price) || a.id.localeCompare(b.id));
}
// Faixa de preço justo em relação à cotação externa. Oferta de compra muito abaixo ou de
// venda muito acima dela é ignorada: protege o cliente de oferta-armadilha quando é a única.
export const priceBand = 0.25;
export function fairOffer(o, ref) {
  if (!valid(ref)) return true;
  return o.side === 'Compra' ? o.price >= ref * (1 - priceBand) : o.price <= ref * (1 + priceBand);
}

// Liquidez do mercado: maior valor em centavos que uma única oferta consegue atender
// (as ofertas nunca são somadas). limit(o) devolve o teto em centavos daquele mediador.
export function capacity(offers, side, blocked, limit = () => Infinity, now = Date.now()) {
  let best = 0;
  for (const o of offers) {
    if (o.side !== side || o.expires <= now || blocked.has(o.node) || !valid(o.qty) || !valid(o.price)) continue;
    const cents = Number(BigInt(o.qty) * BigInt(o.price) / 10000000000n);
    best = Math.max(best, Math.min(cents, limit(o)));
  }
  return best;
}
// Página de uma lista: corrige páginas fora do intervalo e devolve só os itens daquela página.
export function pageOf(list, page, size) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(Math.max(0, Number.isInteger(page) ? page : 0), pages - 1);
  return {page: current, pages, items: list.slice(current * size, current * size + size)};
}
export const liquidityShortage = max => max > 0
  ? 'Valor acima da liquidez disponível no Mercado. Máximo por operação agora: ' + brl(max) + '.'
  : 'Sem liquidez no Mercado para esta operação. Aguarde novas ofertas.';
export function invoiceCode(o) {
  if (o.cents) return ['ZYPAY2',o.node,o.id,o.to,o.gross,o.expires,o.cents,o.price].join('.');
  return ['ZYPAY1', o.node, o.id, o.to, o.gross, o.expires].join('.');
}
export function parseInvoice(code) {
  const [prefix,node,id,to,n,t,c,p] = code.split('.');
  const o = {node,id,to,gross:Number(n),expires:Number(t)};
  if (prefix==='ZYPAY2') {
    o.cents=Number(c);
    o.price=Number(p);
    check(o.gross===convert(o.cents,o.price),'O valor em reais diverge da cobrança em USDC.');
  }
  check(['ZYPAY1','ZYPAY2'].includes(prefix) && peer(node) && uuid(id) && address(to) && valid(o.gross) &&
    Number.isSafeInteger(o.expires) && invoiceCode(o) === code, 'Código Zypay inválido.');
  check(o.expires > Date.now() && o.expires <= Date.now() + 960000, 'Cobrança expirada ou relógio incorreto.');
  return o;
}

export function crc(text) {
  let value = 0xffff;
  for (const b of new TextEncoder().encode(text)) {
    value ^= b << 8;
    for (let i=0; i<8; i++) value = (value << 1 ^ (value & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return value.toString(16).padStart(4,'0').toUpperCase();
}
function fields(code) {
  const out = {};
  for (let i=0; i<code.length;) {
    const head = code.slice(i,i+4), key = head.slice(0,2);
    const end = i + 4 + Number(head.slice(2));
    check(/^\d{4}$/.test(head) && end <= code.length && end > i+4 && !Object.hasOwn(out,key));
    out[key] = code.slice(i+4,end);
    i = end;
  }
  return out;
}
export function pixCode(code) {
  const error = 'Use um PIX Copia e Cola válido em reais.';
  check(typeof code === 'string' && code.length <= 1024 && /^[ -~]+$/.test(code) &&
    code.startsWith('000201') && code.slice(-8,-4) === '6304' && crc(code.slice(0,-4)) === code.slice(-4), error);
  const f = fields(code);
  const accounts = Object.keys(f).filter(k => +k >= 26 && +k <= 51).map(k => fields(f[k]))
    .filter(a => a['00']?.toLowerCase() === 'br.gov.bcb.pix');
  check(accounts.length === 1 && !!accounts[0]['01'] !== !!accounts[0]['25'] &&
    f['53'] === '986' && f['58'] === 'BR' && f['59'] && f['60'] && !f['55'] && !f['56'] && !f['57'], error);
  check(!f['54'] || /^\d+(\.\d{1,2})?$/.test(f['54']),error);
  const reference=f['62'] && fields(f['62'])['05'];
  return { cents:f['54'] ? units(f['54'],2) : null, name:f['59'], key: accounts[0]['01'] || accounts[0]['25'],
    unique:!!(accounts[0]['25'] || reference && reference!=='***') };
}
