import { balance, reserve } from './celo.js';
import { check, fee, valid, address } from './rules.js';

// Teste de liquidez sem custódia. Nenhum valor fica retido por terceiros:
// cada etapa só segue quando o saldo público da carteira na Celo e o saldo
// da instituição do mediador cobrem o que ainda falta enviar.
export const shortage = 'Saldo USDC insuficiente para concluir a operação. Nenhuma nova etapa foi enviada.';
export const counterpart = 'A outra parte não tem saldo USDC suficiente para concluir a operação.';

// Valor que a carteira de origem precisa manter: o principal ainda não
// enviado e a comissão. O gás é pago em USDC, mas só o remetente conhece o
// teto exato, por isso fica fora do mínimo conferido pela outra ponta.
export function owed(d, net, probeSent = false) {
  check(valid(d.gross) && valid(net) && net <= d.gross);
  return net - Number(!!probeSent) + fee(d.gross);
}

// O remetente confere o próprio saldo incluindo o teto de gás das etapas restantes.
export function pendingCost(plan, from) {
  check(Number.isInteger(from) && from >= 0 && from < plan.limits.length);
  const probe = plan.limits.length === 3;
  const amounts = [...(probe ? [1] : []), plan.net - Number(probe), plan.commission];
  let total = 0;
  for (let i = from; i < plan.limits.length; i++) total += amounts[i] + reserve(BigInt(plan.limits[i]), BigInt(plan.price));
  check(Number.isSafeInteger(total));
  return total;
}

export async function liquid(wallet, need, read = balance) {
  check(address(wallet) && Number.isSafeInteger(need) && need > 0);
  const available = await read(wallet);
  return {available, need, ok: available >= need};
}
