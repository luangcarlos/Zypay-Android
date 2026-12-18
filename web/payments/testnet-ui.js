// Painel do escrow de teste (Configurações → Rede P2P).
import { faucet, gasBalance, tokenBalance, stateName, net } from './testnet.js';
import { Action, State } from './escrow.js';
import { brl, units, usdc } from './rules.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function mountTestnet(el, { engine, toast, account }) {
  if (!el) return;
  const tn = () => engine()?.testnet;
  const $ = id => el.querySelector('#' + id);
  const second = () => $('tnSecond')?.value || undefined;
  let balances = '';
  function trades() {
    const list = tn()?.state.trades || [];
    if (!list.length) return '<p class="settings-note">Nenhuma negociação de teste.</p>';
    return list.slice(0, 20).map(t => {
      const c = t.chain, st = c?.state;
      const b = (label, act) => `<button class="secondary" data-tn="${act}|${t.id}">${label}</button>`;
      const buttons = [];
      if (t.role === 'client' && t.kind === 'receivePix') {
        if (st === State.Funded) buttons.push(b('PIX pago', 'paid'));
        if ([State.Funded, State.Paid, State.Disputed].includes(st)) buttons.push(b('Desistir (devolver ao mediador)', 'cancel'));
      }
      if (t.role === 'client' && t.kind === 'payPix') {
        if ([State.Funded, State.Paid, State.Disputed].includes(st)) buttons.push(b('Destinatário recebeu: liberar', 'release'));
        if (st === State.Paid) buttons.push(b('Contestar', 'dispute'));
      }
      if (t.role === 'mediator' && st === State.Disputed) buttons.push(b(t.kind === 'receivePix' ? 'Ceder: liberar ao cliente' : 'Ceder: devolver ao cliente', t.kind === 'receivePix' ? 'release' : 'cancel'));
      return `<div class="panel" style="margin:.5rem 0;padding:.75rem">
        <strong>${t.kind === 'receivePix' ? 'Receber PIX' : 'Pagar PIX'} · ${t.role === 'client' ? 'cliente' : 'mediador'} · ${brl(t.cents)} (${usdc(t.gross)})</strong>
        <p class="settings-note">${esc(t.step)}${t.error ? '<br>Erro: ' + esc(t.error) : ''}</p>
        ${c ? `<small>Escrow: ${esc(stateName(st))}${c.releaseBy && st === State.Paid ? ' · prazo ' + new Date(c.releaseBy * 1000).toLocaleString('pt-BR') : ''}</small>` : ''}
        ${t.role === 'client' && t.code && st === State.Funded ? `<label>PIX Copia e Cola</label><pre class="p2p-log" style="white-space:pre-wrap;word-break:break-all">${esc(t.code)}</pre>` : ''}
        <div class="p2p-actions">${buttons.join('')}</div></div>`;
    }).join('');
  }
  function render() {
    const offers = (tn()?.state.offers || []).filter(o => !o.closed);
    el.innerHTML = `<section class="panel settings-panel"><h3>Escrow de teste (Celo Sepolia)</h3>
      <p class="settings-note">Pagamentos PIX com o contrato de escrow, usando USDC de teste. Não movimenta saldo real. O PIX é real: use valores pequenos.</p>
      <p class="settings-note">Carteira: <code>${esc(account.address)}</code><br>${balances || 'Saldo não consultado.'}</p>
      <div class="p2p-actions"><button class="secondary" data-tn="balance">Atualizar saldo</button>
      <button class="secondary" data-tn="mint">Pegar 100 USDC de teste</button>
      <a class="secondary" href="${faucet}" target="_blank" rel="noopener noreferrer">CELO de teste (faucet)</a></div>
      ${account.protected ? '<label for="tnSecond">Senha de transações</label><input id="tnSecond" type="password" autocomplete="off">' : ''}
      <h4>Sou mediador</h4>
      <label for="tnSide">Tipo</label><select id="tnSide"><option value="Venda">Vendo USDC (cliente recebe PIX)</option><option value="Compra">Compro USDC (cliente paga PIX)</option></select>
      <label for="tnQty">Quantidade de USDC de teste</label><input id="tnQty" inputmode="decimal" placeholder="10">
      <label for="tnPrice">Preço em reais por USDC</label><input id="tnPrice" inputmode="decimal" placeholder="5,50">
      <div class="p2p-actions"><button class="primary" data-tn="offer">Criar oferta de teste</button></div>
      ${offers.map(o => `<p class="settings-note">${o.side === 'Venda' ? 'Venda' : 'Compra'} · ${usdc(o.qty)} · código para o cliente:</p><pre class="p2p-log" style="white-space:pre-wrap;word-break:break-all">${esc(tn().offerCode(o))}</pre><button class="secondary" data-tn="close|${o.id}">Encerrar oferta</button>`).join('')}
      <h4>Sou cliente</h4>
      <label for="tnKind">Operação</label><select id="tnKind"><option value="receivePix">Receber PIX (ganho USDC de teste)</option><option value="payPix">Pagar PIX (gasto USDC de teste)</option></select>
      <label for="tnCode">Código do mediador de teste</label><input id="tnCode" placeholder="zytn1:…">
      <label for="tnCents">Valor em reais</label><input id="tnCents" inputmode="decimal" placeholder="0,10">
      <label for="tnPix">PIX Copia e Cola a pagar (só em Pagar PIX)</label><input id="tnPix">
      <div class="p2p-actions"><button class="primary" data-tn="start">Iniciar</button></div>
      <h4>Negociações de teste</h4><div id="tnTrades">${trades()}</div></section>`;
  }
  async function refreshBalances() {
    const [g, t] = await Promise.all([gasBalance(account.address), tokenBalance(account.address)]);
    balances = `CELO de teste: ${(Number(g / 10n ** 12n) / 1e6).toLocaleString('pt-BR')} · USDC de teste: ${usdc(Number(t))}`;
  }
  const busy = new Set();
  el.addEventListener('click', async ev => {
    const btn = ev.target.closest('[data-tn]'); if (!btn) return;
    const [act, id] = btn.dataset.tn.split('|');
    if (busy.has(btn.dataset.tn)) return;
    busy.add(btn.dataset.tn); btn.disabled = true;
    try {
      const x = tn(); if (!x) throw Error('Entre na conta para usar o escrow de teste.');
      if (act === 'balance') await refreshBalances();
      if (act === 'mint') { await x.mint(second()); await refreshBalances(); toast('100 USDC de teste recebidos.'); }
      if (act === 'offer') { await x.createOffer($('tnSide').value, units($('tnQty').value), units($('tnPrice').value), second()); toast('Oferta de teste criada. Envie o código ao cliente.'); }
      if (act === 'close') x.closeOffer(id);
      if (act === 'start') {
        const kind = $('tnKind').value;
        await x.start(kind, $('tnCode').value, units($('tnCents').value, 2), $('tnPix').value.trim(), second());
        toast(kind === 'receivePix' ? 'USDC travado no escrow. O QR está na lista.' : 'USDC travado no escrow. O mediador vai pagar o PIX.');
      }
      if (act === 'paid') await x.act(id, Action.MarkPaid, second());
      if (act === 'release') await x.act(id, Action.Release, second());
      if (act === 'cancel') await x.act(id, Action.Cancel, second());
      if (act === 'dispute') await x.act(id, Action.Dispute, second());
    } catch (err) { toast(err.message, false); }
    finally { busy.delete(btn.dataset.tn); render(); }
  });
  render();
  const x = tn();
  const listener = () => { const box = $('tnTrades'); if (box && el.isConnected) box.innerHTML = trades(); else x?.listeners.delete(listener); };
  x?.listeners.add(listener);
  refreshBalances().then(render).catch(() => {});
  return net;
}
