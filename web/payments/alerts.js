// Alertas automáticos do escrow, sem nada visual para os usuários. Cada alerta aponta para
// uma negociação real na Celo, que todo nó confere antes de aceitar:
// - denied: Receber PIX que terminou com o mediador contestando "PIX não recebido" e
//   recuperando tudo (o cliente informa). Muitos casos em poucos dias tiram o mediador do
//   Receber PIX (sugestão 5).
// - med: o mediador recebeu o PIX, entregou o USDC e depois a instituição devolveu o PIX
//   (MED). O cliente (só o ID e a carteira, sem nome ou CPF) deixa de receber PIX (sugestão 7).
import { signed, verify } from './journal.js';
import { history } from './risk.js';
import { check, peer, uuid } from './rules.js';

export const kinds = Object.freeze(['denied', 'med']);
const day = 86400000;
export const deniedWindow = 30 * day, medWindow = 180 * day;
// Limite do Receber PIX para cliente novo (menos de 3 negociações auditadas), em centavos.
export const newClientCents = 30000;
export async function makeAlert(identity, kind, t, other) {
  return signed(identity, { type: 'esAlert', id: t.id, node: identity.id, other, kind, trade: t.trade,
    contract: t.contract, at: Date.now() });
}
export async function readAlert(record) {
  const d = await verify(record, 'esAlert');
  check(kinds.includes(d.kind) && peer(d.other) && d.other !== d.node && uuid(d.id) &&
    /^0x[0-9a-f]{64}$/.test(d.trade) && /^0x[0-9a-f]{40}$/.test(d.contract) &&
    Number.isSafeInteger(d.at) && d.at <= Date.now() + 60000);
  return d;
}
// O que a cadeia mostra para cada tipo: quem é o acusado (carteira) ou null se não confere.
export function accused(kind, c, States) {
  if (!c?.sellerIsMediator) return null;
  if (kind === 'denied') return c.state === States.Refunded && c.unpaid === true ? c.seller.toLowerCase() : null;
  return c.state === States.Released ? c.buyer.toLowerCase() : null;
}
// state.esAlerts: [{record, wallet, seen}]. reputable(node): o autor conta (prova forte etc.).
export function alertPolicy(state, now = Date.now(), reputable = () => true) {
  const denied = new Map(), med = { nodes: new Set(), wallets: new Set() };
  for (const a of state.esAlerts || []) {
    const d = a.record.data;
    if (d.kind === 'denied' && a.seen > now - deniedWindow && reputable(d.node)) {
      const row = denied.get(d.other) || { trades: new Set(), reporters: new Set(), wallets: new Set() };
      row.trades.add(d.trade); row.reporters.add(d.node); row.wallets.add(a.wallet);
      denied.set(d.other, row);
    }
    // MED só conta vindo de mediador com histórico (10 negociações auditadas): um mediador novo
    // não consegue tirar clientes do Receber PIX.
    if (d.kind === 'med' && a.seen > now - medWindow && reputable(d.node) && history(state, d.node, now).count >= 10) {
      med.nodes.add(d.other); med.wallets.add(a.wallet);
    }
  }
  const deniedNodes = new Set(), deniedWallets = new Set();
  for (const [node, row] of denied) {
    // Pelo menos 3 casos de clientes diferentes e 1 caso para cada 4 negociações do mediador.
    const count = Math.min(row.trades.size, row.reporters.size);
    if (count >= 3 && count * 4 >= Math.max(count, history(state, node, now).count)) {
      deniedNodes.add(node);
      for (const w of row.wallets) deniedWallets.add(w);
    }
  }
  return { deniedNodes, deniedWallets, medNodes: med.nodes, medWallets: med.wallets };
}
