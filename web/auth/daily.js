// Sem senha de transações, o clique único vale até um total por 24 h nesta sessão. Acima disso,
// a transferência pede a senha da conta. A sessão some ao recarregar, e o total junto com ela.
export const dailyFree=Object.freeze({cents:15000,gross:30000000});
const spent=new Map();
export function clearSpend(id) { if (id) spent.delete(id); else spent.clear(); }
const amount=a=>a?.kind==='zypay' && !a.cents ? {gross:Number(a.gross)||0,cents:0} : {cents:Number(a?.cents)||0,gross:0};
export function overDaily(id,agreement,now=Date.now()) {
  const ref=agreement?.ref??agreement?.id;
  const rows=(spent.get(id)||[]).filter(r=>r.at>now-86400000);
  if (ref!==undefined && rows.some(r=>r.ref===ref)) return false;
  const add=amount(agreement);
  if (!add.cents && !add.gross) return false;
  const sum=k=>rows.reduce((t,r)=>t+r[k],0)+add[k];
  return sum('cents')>dailyFree.cents || sum('gross')>dailyFree.gross;
}
export function recordSpend(id,agreement,now=Date.now()) {
  const ref=agreement?.ref??agreement?.id;
  const rows=(spent.get(id)||[]).filter(r=>r.at>now-86400000);
  if (ref===undefined || !rows.some(r=>r.ref===ref)) rows.push({at:now,ref,...amount(agreement)});
  spent.set(id,rows);
}
export const dailyMessage='Limite diário de transferências sem senha atingido. Confirme com a senha da conta.';
export const highMessage='Para valores acima de R$ 50, confirme com a senha da conta.';
