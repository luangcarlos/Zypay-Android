import './p2p/page.js';
import {android} from './p2p/config.js';
import {browserMode,installApp,startPWA} from './pwa/install.js';
import {about} from './pwa/about.js';
import {localRelease,releaseVersion} from './payments/release.js';
import {apiSettings,configure,apiRoutes,noRoutes} from './api/service.js';
import {createBackup,restoreBackup} from './auth/backup.js';
import { trustPanel } from './p2p/trust.js';
import { createAccess } from './auth/access.js';
import { nameHint, validName,authenticate } from './auth/accounts.js';
import * as p2p from './p2p/app.js';
import { mountIntegrations, unmountIntegrations } from './integrations/ui.js';
import { startChecks, stopChecks, hasPaymentLink } from './integrations/service.js';
import { homeStore,subscribe } from './integrations/store.js';
import { paymentUI, detector } from './payments/ui.js';
import { externalKey, sweepQuote, signSweep, sweepReceipt, publish } from './payments/celo.js';
import { addressOf } from './auth/wallet.js';
import { usdc } from './payments/rules.js';
let theme = 'light';
try {
  theme = localStorage.getItem('zypay-theme') || 'light';
} catch (e) {}
function apply() {
  document.documentElement.dataset.theme = theme;
  headerVisual();
  if (access.active()) {
    document.getElementById('theme').innerHTML = ico('menu');
    let sw = document.getElementById('themeSwitch');
    if (sw) sw.setAttribute('aria-checked', theme === 'dark');
    return;
  }
  document.getElementById('theme').innerHTML = ico(theme === 'dark' ? 'sun' : 'moon');
}
function toggleTheme() {
  theme = theme === 'light' ? 'dark' : 'light';
  try {
    localStorage.setItem('zypay-theme', theme);
  } catch (e) {}
  apply();
}
const $ = id => document.getElementById(id);
const access = createAccess(ico, enterAccount, leaveAccount, () => {
  payments.end();
  payments.start();
});
const { field, rules } = access;
const paths = {
  install: '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M12 6v9m-4-4 4 4 4-4m-5 8h2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  home: '<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/>',
  transfer: '<path d="M3 7h17l-4-4m4 4-4 4M21 17H4l4-4m-4 4 4 4"/>',
  market: '<path d="M3 3v18h18M6 15l5-5 4 3 6-8"/>',
  up: '<path d="M6 18 18 6M6 6h12v12"/>',
  down: '<path d="M18 6 6 18M6 6v12h12"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1"/>',
  settings:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3"/>',
  moon: '<path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/>',
  exit: '<path d="M10 4H4v16h6m4-12 4 4-4 4m-5-4h12"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>'
};
paths.copy =
  '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';
function ico(n) {
  return `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[n] || paths.circle}</svg>`;
}
const movements = [];
const payments = paymentUI({access,field,render:transferScreen,back:backTo,toast:toastVisual,ask:askVisual,movements,pagination:(...a)=>pagination(...a),
  refresh() {
    if ($('homeMovements')) {
      $('homeMovements').innerHTML=rows();
      wireMovements();
    }
    if ($('statementList')) statementGo(statementPage);
    notesRefresh();
  }
});
function enterAccount() {
  if (!access.active()) return;
  startChecks(access.account.id);
  payments.start();
  document.body.classList.add('signed');
  $('theme').onclick = openDrawer;
  $('theme').setAttribute('aria-label', 'Abrir menu');
  $('screen').setAttribute('aria-label', 'Conta');
  navigate('Início');
  apply();
}
function listEmpty(icon, title, description) {
  return `<div class="list-empty" role="status"><span class="bubble" aria-hidden="true">${ico(icon)}</span><strong>${title}</strong><small>${description}</small></div>`;
}
function rows(items = movements.slice(0, 4)) {
  if (!items.length) return listEmpty('list', 'Nenhuma movimentação', 'Suas movimentações aparecerão aqui.');
  return items
    .map(
      t =>
        `<div class="movement st-${statusKey(t)}"><span class="bubble ${t[3] ? 'incoming' : ''}">${ico(t[3] ? 'down' : 'up')}</span><div class="details">${t[0]}<small>${t[1]}</small>${t[6] ? `<small>Taxas: ${t[6]}</small>` : ''}${transactionStatus(t)}</div><strong class="${t[3] ? 'incoming' : 'outgoing'}">${t[2].replace(" · ","<small style=\"display:block;font-weight:400\">")}${t[2].includes(" · ")?"</small>":""}</strong></div>`
    )
    .join('');
}
function actions() {
  return `<div class="actions"><button class="action" data-action="navigate|Pagar">${ico('up')}Pagar</button><button class="action" data-action="navigate|Receber">${ico('down')}Receber</button></div>`;
}
function renderPage(page) {
  unmountIntegrations();
  clearWallet();
  stopCamera();
  closeDrawer();
  if (['Transferências', 'Pagar', 'Receber'].includes(page)) {
    transferTab = page === 'Receber' ? 'Receber' : 'Pagar';
    page = 'Transferências';
  }
  let h = '';
  if (page === 'Início')
    h = `<div class="wallet"><small>Saldo em reais</small><strong>…</strong><small>… USDC</small></div>${actions()}<section class="panel"><div class="panelhead"><h3>Últimas movimentações</h3><button class="link" data-action="navigate|Extrato">Ver extrato</button></div><div id="homeMovements">${rows()}</div></section>`;
  else if (page === 'Extrato') h = `<section class="panel"><h2>Extrato</h2>${statementBody()}</section>`;
  else if (page === 'Transferências') h = transferRoot();
  else if (page === 'Mercado') h = '<h2>Mercado</h2><p role="status">Verificando vínculo…</p>';
  else if (page === 'Conta') h = accountRoot();
  else if (page === 'Configurações') h = settingsRoot();
  else
    h = `<section class="panel"><h2>${page}</h2><div class="empty">Serviço indisponível no momento.</div><button class="link" data-action="navigate|Início">Voltar ao início</button></section>`;
  $('screen').innerHTML = h;
  if ($('accountName')) $('accountName').textContent = access.account.username;
  if ($('accountUser')) {
    $('accountUser').value = access.account.username;
    $('screen').querySelector('.account-stack').insertAdjacentHTML('beforeend','<section hidden class="panel account-panel" id="smsOptions"></section>');
    access.smsPanel(()=>{navigate('Conta');toastVisual('Segurança por SMS atualizada.');});
  }
  if (android) {
    window.ZypayAndroid.navigation(page,ico);
    window.scrollTo(0,0);
    return;
  }
  $('dock')?.remove();
  let nav = document.createElement('nav');
  nav.id = 'dock';
  nav.className = 'dock';
  nav.setAttribute('aria-label', 'Navegação principal');
  nav.innerHTML = [
    ['Início', 'home'],
    ['Transferências', 'transfer'],
    ['Mercado', 'market']
  ]
    .map(
      t =>
        `<button class="${page === t[0] ? 'active' : ''}" ${page === t[0] ? 'aria-current="page"' : ''} data-action="navigate|${t[0]}">${ico(t[1])}${t[0]}</button>`
    )
    .join('');
  document.body.append(nav);
  window.scrollTo(0, 0);
}
function openDrawer() {
  if (!access.active()) return;
  if ($('drawer')) return;
  let el = document.createElement('div');
  el.id = 'drawer';
  el.innerHTML = `<div class="shade" data-action="closeDrawer"></div><aside class="drawer" role="dialog" aria-label="Menu da conta"><div class="drawerhead"><h2>Menu</h2><button aria-label="Fechar menu" data-action="closeDrawer">${ico('close')}</button></div>${[
    ['Conta', 'user'],
    ['Extrato', 'list'],
    ['Configurações', 'settings']
  ]
    .map(t => `<button class="item" data-action="navigate|${t[0]}">${ico(t[1])}${t[0]}</button>`)
    .join(
      ''
    )}<button class="item" id="themeSwitch" role="switch" aria-checked="${theme === 'dark'}" data-action="toggleTheme">${ico('moon')}Modo escuro<span class="switch"><i></i></span></button>${browserMode()?'<button class="item" data-action="installApp">'+ico('install')+'Instalar aplicativo</button>':''}<button class="item" data-action="navigate|Sobre o Zypay">${ico('info')}Sobre o Zypay</button><button class="item logout" data-action="logout">${ico('exit')}Sair da conta</button><small class="app-version" data-version></small></aside>`;
  document.body.append(el);
  showVersion();
}
// Preenche os campos de versão com a versão assinada que esta aba conferiu.
async function showVersion() {
  let v = releaseVersion();
  if (!v) {
    try { await localRelease(); } catch { return; }
    v = releaseVersion();
  }
  if (!v) return;
  for (const el of document.querySelectorAll('[data-version]')) {
    el.textContent = el.dataset.version === 'full' ? 'Versão ' + v.name + ' (' + v.id + ')' : 'v' + v.name;
    el.title = 'Versão ' + v.name + ' · compilação ' + v.id;
  }
}
function closeDrawer() {
  let d = $('drawer');
  if (!d || d.classList.contains('closing')) return;
  d.classList.add('closing');
  d.style.pointerEvents = 'none';
  setTimeout(() => d.remove(), 240);
}
async function logout() {
  if (await askVisual('Sair da conta?', 'Você retornará à tela de acesso.', 'Sair')) access.logout();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDrawer();
});

let transferTab = 'Pagar',
  method = 'Zypay',
  cameraStream = null,
  cameraEpoch = 0;
Object.assign(paths, {
  nfc: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 16V8l8 8V8M12 8v4"/>',
  qr: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM21 14v7h-7"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
  // Símbolo do Pix (Manual de Uso da Marca do Banco Central, página 6) em contorno, no mesmo traço e cor dos demais ícones.
  pix: '<path stroke-width="1.6" transform="translate(1.2 1.2) scale(.9)" d="M6.177 17.513C6.994 17.513 7.761 17.195 8.339 16.618L11.459 13.498C11.678 13.278 12.06 13.279 12.279 13.498L15.411 16.63C15.988 17.207 16.756 17.525 17.572 17.525L18.187 17.525L14.235 21.477C13.001 22.711 11 22.711 9.765 21.477L5.801 17.513ZM17.572 6.475C16.756 6.475 15.988 6.793 15.411 7.37L12.279 10.503C12.054 10.728 11.685 10.729 11.459 10.502L8.339 7.381C7.761 6.805 6.994 6.487 6.177 6.487L5.802 6.487L9.765 2.523C11 1.289 13.001 1.289 14.235 2.523L18.187 6.475ZM2.523 9.765L4.884 7.404L6.178 7.404C6.741 7.404 7.292 7.633 7.69 8.031L10.81 11.151C11.102 11.443 11.486 11.59 11.869 11.59C12.253 11.59 12.636 11.443 12.928 11.152L16.06 8.019C16.458 7.621 17.009 7.393 17.572 7.393L19.105 7.393L21.477 9.765C22.711 10.999 22.711 13.001 21.477 14.235L19.105 16.607L17.572 16.607C17.009 16.607 16.458 16.379 16.06 15.981L12.928 12.849C12.362 12.283 11.375 12.283 10.81 12.849L7.69 15.969C7.292 16.367 6.741 16.596 6.178 16.596L4.884 16.596L2.523 14.235C1.289 13.001 1.289 10.999 2.523 9.765Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>'
});
Object.assign(paths, {
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
  transfer: '<path d="M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5"/>',
  market: '<path d="M3 3v18h18M7 14l4-4 4 4 6-7m-5 0h5v5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  list: '<path d="M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 4h6m-6 4h4"/>',
  settings:
    '<path d="M10 3h4l1 3 3 1 3 3-2 2 2 2-3 3-3 1-1 3h-4l-1-3-3-1-3-3 2-2-2-2 3-3 3-1z"/><circle cx="12" cy="12" r="3"/>',
  nfc: '<rect x="3" y="5" width="9" height="14" rx="2"/><path d="M6 16h3m7-8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  qr: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h3v3h-3z"/>',
  code: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  clipboard:
    '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6m-6 4h6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  back: '<path d="m12 5-7 7 7 7M5 12h14"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff:
    '<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 15 15 0 0 1-4 4M6 6a15 15 0 0 0-4 6s4 7 10 7a12 12 0 0 0 4-1"/>',
  circle: '<circle cx="12" cy="12" r="8"/>'
});
function choice(icon, title, desc, action) {
  return `<button type="button" class="choice" data-action="${action}">${ico(icon)}<span><b>${title}</b><small>${desc}</small></span><span class="choice-arrow">${ico('chevron')}</span></button>`;
}
function transferHeader() {
  return `<h2>Transferências</h2><div class="tabs" role="tablist">${['Pagar', 'Receber'].map(t => `<button role="tab" aria-selected="${transferTab === t}" class="${transferTab === t ? 'active' : ''}" data-action="selectTab|${t}">${t}</button>`).join('')}</div>`;
}
function transferRoot() {
  return (
    transferHeader() +
    `<div id="transferContent" role="tabpanel"><section class="panel"><h3>${transferTab === 'Pagar' ? 'Como deseja pagar?' : 'Como deseja receber?'}</h3>${transferTab === 'Pagar' ? choice('transfer', 'Zypay', 'Entre contas Zypay', 'selectMethod|Zypay') + choice('pix', 'PIX', 'Pagamento instantâneo', 'selectMethod|PIX') : choice('transfer', 'Zypay', 'Entre contas Zypay', 'receivePage|Zypay') + choice('pix', 'PIX', 'Receba por PIX', 'receivePage|PIX')}</section><div id="pendingOrders">${payments.pendingHtml()}</div></div>`
  );
}
function selectTab(t) {
  stopCamera();
  transferTab = t;
  $('screen').innerHTML = transferRoot();
  window.scrollTo(0, 0);
}
function transferScreen(h) {
  if (!access.active()) return;
  stopCamera();
  let content = $('transferContent');
  if (!content) {
    navigate('Transferências');
    content = $('transferContent');
  }
  content.innerHTML = h;
  content.classList.remove('transfer-enter');
  void content.offsetWidth;
  content.classList.add('transfer-enter');
  window.scrollTo(0, 0);
}
function backTo(action) {
  return `<button class="link back" data-action="${action}">${ico('back')} Voltar</button>`;
}
function selectMethod(m) {
  method = m;
  if (m === 'PIX') {
    transferOptions();
    return;
  }
  transferScreen(
    backTo('selectTab|Pagar') +
      `<section class="panel"><h2>Pagar com ${method}</h2><p>Escolha a forma de pagamento.</p>${choice('nfc', 'Pagar por aproximação', 'Leia uma etiqueta NFC', 'nfcPage')}${choice('transfer', 'Transferir', 'QR Code ou código de transferência', 'transferOptions')}</section>`
  );
}
function nfcPage() {
  transferScreen(backTo('backMethod') +
    '<section class="panel"><h2>Pagar por aproximação</h2><p>Leia uma etiqueta NFC com o código Zypay.</p><button class="primary" data-action="enableNfc">Ler etiqueta NFC</button><button class="secondary" data-action="codePage">Digitar código</button><div id="payError" role="alert" class="error"></div></section>');
}
function transferOptions() {
  transferScreen(
    backTo(method === 'PIX' ? 'selectTab|Pagar' : 'backMethod') +
      `<section class="panel"><h2>${method === 'PIX' ? 'Pagar com PIX' : 'Transferir com Zypay'}</h2>${method==="PIX" ? payments.pixAvailability("payPix") : ""}<p>Escolha como deseja informar o destinatário.</p>${choice('qr', 'Ler QR Code', 'Utilize a câmera do dispositivo', 'qrPage')}${choice(method === 'PIX' ? 'clipboard' : 'code', method === 'PIX' ? 'PIX Copia e Cola' : 'Código de transferência', method === 'PIX' ? 'Cole o código do PIX' : 'Informe o código Zypay', 'codePage')}${method === 'PIX' ? '' : choice('user', 'Transferir para um contato', 'Informe o ID do usuário ou busque um contato', 'contactPage')}</section>`
  );
}
function codePage() {
  let pix = method === 'PIX';
  transferScreen(
    backTo('transferOptions') +
      `<section class="panel"><h2>${pix ? 'PIX Copia e Cola' : 'Código de transferência'}</h2><p>${pix ? 'Cole o código PIX para realizar o pagamento.' : 'Informe o código Zypay para realizar o pagamento.'}</p><form novalidate data-submit="reviewPayment"><label for="transferCode">${pix ? 'Código PIX Copia e Cola' : 'Código de transferência Zypay'}</label>${pix ? '<input id="transferCode" placeholder="Cole o código PIX" autocomplete="off" spellcheck="false">' : '<input id="transferCode" placeholder="Digite ou cole o código" autocomplete="off">'}<button class="primary">${pix ? 'Pagar' : 'Enviar'}</button></form><div id="payError" role="alert" class="error"></div></section>`
  );
}
function stopCamera() {
  payments.leave();
  cameraEpoch++;
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }
}
async function qrPage() {
  transferScreen(
    backTo('transferOptions') +
      `<section class="panel"><h2>Ler QR Code</h2><p>Posicione o QR Code dentro da área indicada.</p><div class="camera"><video id="cameraVideo" autoplay playsinline muted></video><div class="scanframe"></div></div><p id="cameraStatus" role="status">Solicitando acesso à câmera…</p><div id="payError" role="alert" class="error"></div><button class="secondary" data-action="codePage">Digitar código</button></section>`
  );
  let epoch = cameraEpoch;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Error();
    let stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    if (epoch !== cameraEpoch) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    cameraStream = stream;
    $('cameraVideo').srcObject = stream;
    $('cameraStatus').textContent = 'Aponte a câmera para o QR Code.';
    const scanner = await detector();
    async function scan() {
      if (epoch !== cameraEpoch) return;
      try {
        const codes = await scanner.detect($('cameraVideo'));
        if (epoch !== cameraEpoch) return;
        if (codes.length) {
          $('cameraStatus').textContent = 'Código lido.';
          payments.review(method,codes[0].rawValue);
          stream.getTracks().forEach(t => t.stop());
          return;
        }
      } catch {}
      setTimeout(scan,350);
    }
    scan();
  } catch (e) {
    if (epoch === cameraEpoch && $('cameraStatus'))
      $('cameraStatus').textContent =
        'Não foi possível acessar a câmera. Você pode digitar o código.';
  }
}

window.addEventListener('pagehide', stopCamera);

let marketTab = 'Compra';
let marketVisit = 0;
async function checkMarket() {
  const owner = access.account;
  const visit = marketVisit;
  if (!owner || visualPage !== 'Mercado') return false;
  const allowed = await hasPaymentLink(owner.id).catch(() => false);
  if (visit !== marketVisit || owner !== access.account || visualPage !== 'Mercado') return false;
  if (!allowed) {
    $('screen').innerHTML = `<h2>Mercado</h2><section class="panel result" id="marketLocked">
      <div class="success">${ico('lock')}</div><h3>Mercado bloqueado</h3>
      <p>Mercado indisponível</p>
      <button class="primary" data-action="linkPayment">Abrir integrações</button></section>`;
  } else if (!$('marketContent')) {
    $('screen').innerHTML = marketRoot();
  }
  return allowed;
}
subscribe(owner => {
  if (visualPage === 'Mercado' && access.account?.id === owner) checkMarket();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && visualPage === 'Mercado') checkMarket();
});

function marketRoot() {
  return `<h2>Mercado</h2><div class="tabs" role="tablist">${['Compra', 'Venda'].map(t => `<button role="tab" aria-selected="${marketTab === t}" class="${marketTab === t ? 'active' : ''}" data-action="marketSelect|${t}">${t}</button>`).join('')}</div><div id="marketContent" role="tabpanel">${marketBody()}</div>`;
}
function marketSelect(t) {
  marketTab = t;
  $('screen').innerHTML = marketRoot();
  $('marketContent').classList.add('transfer-enter');
}

function marketBody() {
  let buy = marketTab === 'Compra',
    side = buy ? 'Venda' : 'Compra';
  return `<section class="panel market-panel market-create"><div class="panelhead"><h3>${buy ? 'Comprar' : 'Vender'} USDC</h3><span class="market-pair">USDC / BRL</span></div><form novalidate data-submit="marketReview"><div class="market-fields"><div><label for="marketQty">Quantidade (USDC)</label><input id="marketQty" inputmode="decimal" placeholder="0,00" data-input="marketTotal"></div><div><label for="marketPrice">Preço unitário (R$)</label><input id="marketPrice" inputmode="decimal" placeholder="0,00" data-input="marketTotal"></div></div><div class="market-total"><span>Valor total</span><strong id="marketTotal">R$ 0,00</strong></div><p id="payError" role="alert" class="market-error"></p><button class="primary">Criar oferta de ${marketTab.toLowerCase()}</button></form></section><section class="panel market-panel"><div class="panelhead"><h3>Ofertas de ${side.toLowerCase()}</h3></div><div id="offerList" data-side="${side}">${payments.offersHtml(side)}</div></section>`;
}

function marketNumber(s) {
  s = String(s).trim();
  if (/^\d+(?:[,.]\d{1,6})?$/.test(s)) return Number(s.replace(',', '.'));
  return 0;
}
function marketTotal() {
  let q = marketNumber($('marketQty').value),
    p = marketNumber($('marketPrice').value);
  $('marketTotal').textContent = (q > 0 && p > 0 && Number.isFinite(q * p) ? q * p : 0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  $('payError').textContent = '';
}

function accountRoot() {
  return `<div class="account-stack"><h2>Conta</h2><section class="panel account-panel"><div class="account-id"><span class="bubble">${ico('user')}</span><div><small>ID do usuário</small><strong id="accountNode">${window.ZypayP2P.getState().id||"…"}</strong></div></div></section><section class="panel account-panel"><form novalidate data-submit="saveAccountUser"><label for="accountUser" style="margin-top:0;font-size:15px;font-weight:650">Nome de usuário</label><input id="accountUser" autocomplete="username" autocapitalize="none" spellcheck="false" data-input="accountUserHint"><div class="hint" id="accountUserHint">${nameHint}</div>${field('renamePassword', 'Senha atual', 'Confirme sua senha', 'password')}<div class="error" id="accountUserError" role="alert"></div><button class="primary">Salvar nome de usuário</button><div class="hint ok" id="accountUserSuccess" role="status"></div></form></section><section class="panel account-panel">${choice('lock', 'Alterar senha', 'Defina uma nova senha', 'accountPassword')}</section></div>`;
}
Object.assign(paths, {
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>'
});
function accountUserHint() {
  $('accountUserError').textContent = '';
  $('accountUserSuccess').textContent = '';
  let h = $('accountUserHint');
  h.className = validName($('accountUser').value) ? 'hint ok' : 'hint';
  h.textContent = validName($('accountUser').value) ? 'Nome de usuário válido.' : nameHint;
}
function saveAccountUser() {
  access.change('username', () => {
    $('accountUser').value = access.account.username;
    $('accountUserSuccess').textContent = 'Nome de usuário alterado com sucesso.';
  });
}
function accountPassword() {
  $('screen').innerHTML =
    backTo('navigate|Conta') +
    `<section class="panel account-panel"><h2>Alterar senha</h2><form novalidate data-submit="saveAccountPassword">${field('accountCurrent', 'Senha atual', 'Digite sua senha atual', 'password')}${field('accountNew', 'Nova senha', 'Digite a nova senha', 'password')}${rules()}${field('accountConfirm', 'Confirmar nova senha', 'Repita a nova senha', 'password')}<div id="accountPasswordError" class="error" role="alert"></div><button class="primary">Alterar senha</button></form></section>`;
  $('accountNew').oninput = () => {
    $('accountPasswordError').textContent = '';
    access.showRules();
  };
  access.showRules();
  window.scrollTo(0, 0);
}
function saveAccountPassword() {
  access.change('password', () => accountPasswordResult(true));
}
function accountPasswordResult(ok) {
  $('screen').innerHTML =
    `<section class="panel result"><div class="success ${ok ? '' : 'failure'}">${ico(ok ? 'check' : 'close')}</div><h2>${ok ? 'Senha alterada!' : 'Erro ao alterar senha'}</h2><p>${ok ? 'Sua senha foi alterada com sucesso.' : 'Não foi possível alterar sua senha.'}</p><button class="primary" data-action="${ok ? 'navigate|Conta' : 'accountPassword'}">${ok ? 'Voltar à conta' : 'Tentar novamente'}</button></section>`;
  window.scrollTo(0, 0);
}

let statementPage = 0;
function pagination(page, count, size, handler) {
  const pages = Math.ceil(count / size);
  if (pages <= 1) return '';
  return `<nav class="pagination" aria-label="Paginação"><button type="button" aria-label="Página anterior" ${page === 0 ? 'disabled' : ''} data-action="${handler}|${page - 1}">${ico('back')}</button><span aria-live="polite">Página ${page + 1} de ${pages}</span><button type="button" aria-label="Próxima página" ${page >= pages - 1 ? 'disabled' : ''} data-action="${handler}|${page + 1}">${ico('chevron')}</button></nav>`;
}
function statementBody() {
  statementPage = Math.max(0, Math.min(statementPage, Math.ceil(movements.length / 10) - 1));
  return `<div id="statementList">${rows(movements.slice(statementPage * 10, statementPage * 10 + 10))}${pagination(statementPage, movements.length, 10, 'statementGo')}</div>`;
}
function statementGo(p) {
  statementPage = p;
  const el = $('statementList');
  if (el) el.outerHTML = statementBody();
}

let settingsTab = 'Backup';
const settingsTabs = ['Backup', 'Carteira', 'Integrações', 'API', 'P2P'];
function settingsRoot() {
  queueMicrotask(settingsHydrate);
  return `<h2>Configurações</h2><div class="tabs settings-tabs" role="tablist" aria-label="Configurações">${settingsTabs.map(t => `<button type="button" role="tab" id="settings-tab-${settingsTabs.indexOf(t)}" aria-controls="settingsContent" aria-selected="${settingsTab === t}" class="${settingsTab === t ? 'active' : ''}" data-action="settingsSelect|${t}">${t}</button>`).join('')}</div><div id="settingsContent" role="tabpanel" aria-labelledby="settings-tab-${settingsTabs.indexOf(settingsTab)}">${settingsBody()}</div>`;
}
function settingsBody() {
  if (settingsTab !== 'Backup') return settingsExtra();
  return `<div class="backup-stack"><section class="panel settings-panel backup-panel"><h3>Salvar backup</h3><form novalidate data-submit="backupSave">${field('backupLogin','Senha da conta','Confirme sua senha','password')}${access.account.protected?field('backupSecond','Senha de transações','Confirme sua senha','password'):''}${field('backupPassword','Senha do backup','8 a 128 caracteres','password')}${field('backupConfirmation','Confirmar senha do backup','Repita a senha','password')}<button class="primary" type="submit">Salvar backup</button><div id="backupSaveStatus" class="hint" role="status"></div></form></section>${importPanel()}</div>`;
}
function importPanel(){
  return `<section class="panel settings-panel backup-panel"><h3>Importar backup</h3><p>Selecione o arquivo de backup do Zypay.</p><form novalidate data-submit="backupImport"><label for="backupFile">Arquivo de backup</label><div class="backup-file-picker"><input id="backupFile" type="file" accept=".zypay,.json,application/json" data-change="backup"><span class="backup-file-action" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6m-3-3h6"/></svg>Escolher arquivo</span><span id="backupFileName" class="backup-file-name" aria-live="polite">Nenhum arquivo selecionado</span></div>${field('backupImportPassword','Senha do backup','Digite a senha do arquivo','password')}${field('originalLogin','Senha da conta no dia do backup','Confirme a senha de acesso','password')}<p class="hint">Use apenas uma cópia sua. A restauração preserva contas existentes. Não use o mesmo nó em dois dispositivos.</p><button class="primary" type="submit">Importar backup</button><div id="backupImportStatus" class="hint" role="status"></div></form></section>`;
}
function backupStatus(id, msg, ok) {
  const el = $(id);
  if (el) {
    el.className = ok ? 'hint ok' : 'error';
    el.textContent = msg;
  }
}
async function backupKey(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey'
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    key,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}
async function backupSave() {
  const owner = access.account;
  try {
    const form=$('backupPassword').form;
    if (form.hasAttribute('aria-busy')) return;
    form.setAttribute('aria-busy','true');
    let result;
    try {
      result=await createBackup(owner,payments.engine(),{password:$('backupPassword').value,
        confirmation:$('backupConfirmation').value,login:$('backupLogin').value,second:$('backupSecond')?.value,theme});
    } finally {form.reset();form.removeAttribute('aria-busy');}
    if (!form.isConnected || access.account!==owner) return;
    if (android) {
      await window.ZypayAndroid.saveBackup(result.blob);
      if (form.isConnected && access.account===owner) backupStatus('backupSaveStatus','Backup criptografado gerado.',true);
      return;
    }
    const url=URL.createObjectURL(result.blob);
    const a=document.createElement('a');
    a.href = url;
    a.download = 'Zypay-backup.zypay';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    backupStatus('backupSaveStatus',result.portable?'Backup criptografado gerado.':'Backup gerado. Este nó antigo tem chave não exportável e receberá outro ID ao migrar.',true);
  } catch (e) {
    backupStatus('backupSaveStatus',e.message||'Falha ao gerar o backup.',false);
  }
}
async function backupImport() {
  const form=$('backupFile').form;
  if (form.hasAttribute('aria-busy')) return;
  const file=$('backupFile').files[0],owner=access.account;
  if (!file) return backupStatus('backupImportStatus','Selecione o arquivo de backup.',false);
  if (owner && (await file.slice(0,1).text())==='{') return legacyImport();
  form.setAttribute('aria-busy','true');
  try {
    const data=await restoreBackup(file,$('backupImportPassword').value,$('originalLogin').value,
      ()=>form.isConnected && access.account===owner);
    theme=data.theme;
    access.logout();
    $('error').textContent='Backup importado. Entre em '+data.username+'. '+(data.restoredNode?'ID P2P restaurado.':'Foi mantido o ID P2P desta instalação.')+(data.trusted?' Bootstraps confiáveis restaurados.':data.pendingTrust?' Este backup é de uma versão anterior: marque de novo os bootstraps confiáveis.':'')+' Confira as integrações e reative a API antes de usar.';
    $('user').value=data.username;
    apply();
  } catch(err) {
    backupStatus('backupImportStatus',err.message||'Falha ao importar.',false);
  } finally {form.removeAttribute('aria-busy');}
}
function importAtLogin(){
  $('screen').innerHTML='<button type="button" class="link" data-show="login">← Voltar ao login</button>'+importPanel();
}
async function legacyImport() {
  const owner = access.account;
  try {
    const file = $('backupFile').files[0];
    if (!file) {
      backupStatus('backupImportStatus', 'Selecione um arquivo de backup.', false);
      return;
    }
    if (file.size > 1000000) throw Error();
    const out = JSON.parse(await file.text());
    if (!owner || access.account !== owner) return;
    if (out.format !== 'zypay-settings' || out.version !== 1) throw Error();
    let data = out.data;
    if (out.protected) {
      const password = $('backupImportPassword').value;
      if (!password) {
        backupStatus('backupImportStatus', 'Informe a senha do backup.', false);
        return;
      }
      const key = await backupKey(password, new Uint8Array(out.salt));
      data = JSON.parse(
        new TextDecoder().decode(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(out.iv) },
            key,
            new Uint8Array(out.payload)
          )
        )
      );
    }
    if (access.account !== owner) return;
    if (!data || !['light', 'dark'].includes(data.theme)) throw Error();
    theme = data.theme;
    try {
      localStorage.setItem('zypay-theme', theme);
    } catch (e) {}
    apply();
    backupStatus('backupImportStatus', 'Backup importado com sucesso.', true);
  } catch (e) {
    backupStatus('backupImportStatus', 'Arquivo inválido ou senha incorreta.', false);
  }
}
function settingsSelect(t) {
  if (!settingsTabs.includes(t)) return;
  unmountIntegrations();
  clearWallet();
  settingsTab = t;
  const content = $('settingsContent');
  document.querySelectorAll('.settings-tabs button').forEach((b, i) => {
    const active = settingsTabs[i] === t;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  content.setAttribute('aria-labelledby', 'settings-tab-' + settingsTabs.indexOf(t));
  content.innerHTML = settingsBody();
  settingsHydrate();
  content.classList.remove('transfer-enter');
  void content.offsetWidth;
  content.classList.add('transfer-enter');
}


function settingsExtra() {
  if (settingsTab === 'P2P') {
    queueMicrotask(()=>{p2p.render();trustPanel(access.account,confirmTrust);});
    return p2pBody();
  }
  const copy = id =>
    `<button type="button" class="secondary" aria-label="Copiar" data-action="settingsCopy|${id}">${ico('copy')}</button>`;
  const panel = (title, body) => `<section class="panel settings-panel"><h3>${title}</h3>${body}</section>`;
  const status = '<div id="settingsStatus" class="hint" role="status"></div>';
  if (settingsTab === 'Carteira')
    return walletPanel(panel, copy, status);
  if (settingsTab === 'Integrações')
    return '<div id="integrations" aria-live="polite">Carregando integrações…</div>';

  return `<div class="settings-stack">${panel('API Zypay',`
    <p id="apiSummary">Consultando configuração…</p>
    <form data-submit="saveApiHost">
      <label for="apiHost">Endereços da API (bootstraps confiáveis)</label>
      <textarea id="apiHost" readonly rows="3" style="width:100%;resize:vertical"></textarea>
      <p class="hint">A API funciona só nos bootstraps marcados como confiáveis em Configurações → Rede P2P. Use todos no seu servidor: se um sair do ar, o próximo assume.</p>
      ${field('apiLogin','Senha da conta','Confirme sua senha','password')}
      ${access.account.protected?field('apiSecond','Senha de transações','Confirme sua senha de transações','password'):''}
      <button class="primary" id="apiSubmit" disabled>Gerar credencial</button>
    </form>
    <div id="apiKeyBox" hidden><label for="apiCredential">Chave de acesso</label>
      <div class="settings-copy"><div class="field"><input id="apiCredential" type="password" readonly>
      <button type="button" class="eye" data-eye="apiCredential" aria-label="Mostrar credencial">${ico('eye')}</button></div>${copy('apiCredential')}</div>
    </div>
    <button hidden class="primary api-revoke" id="apiRevoke" data-action="revokeApiCredential">Revogar credencial</button>
    ${status}`)}
    ${panel('Como usar',`<p>Instale o Zypay no servidor ou use um bootstrap atualizado. Mantenha a conta aberta. A API consulta o saldo e o extrato, cria cobranças e solicita pagamentos. Autorize cada envio em Transferências.</p>
    <p>Guarde a credencial apenas no seu servidor. Ao revogar, os pedidos já autorizados continuam em andamento.</p>
    <details><summary>Exemplo com o cliente JavaScript</summary><pre>import { zypay } from './api/client.js'
const api = zypay([url1, url2], chave)
await api.saldo()
await api.receber(1500, 'pedido-001')
await api.transacao(id)</pre><a href="./API.md" target="_blank" rel="noopener noreferrer">Documentação da API</a></details>`)}
    </div>`;
}
function settingsHydrate() {
  if ($('integrations') && access.active()) mountIntegrations($('integrations'), access, ico);
  if ($('walletAddress')) $('walletAddress').value = access.account.address;
  if ($('apiHost')) hydrateApi();
}
async function settingsCopy(id) {
  if (!['walletAddress', 'walletSecret', 'apiCredential'].includes(id)) return;
  const el = $(id);
  if (!el?.value) return backupStatus('settingsStatus', 'Nenhum conteúdo disponível.', false);
  if (id === 'walletSecret') {
    if (!await askVisual('Copiar chave privada?', 'A chave ficará na área de transferência, onde outros aplicativos podem lê-la.', 'Copiar')) return;
    if (!el.isConnected || !el.value) return;
  }
  if (id==='walletAddress' && el.value!==access.account?.address)
    return backupStatus('settingsStatus','O endereço exibido mudou. Cópia bloqueada.',false);
  try {
    const value=el.value;
    await navigator.clipboard.writeText(value);
    if (id==='walletAddress') {
      let read;
      try { read=await navigator.clipboard.readText(); } catch {}
      if (read===undefined) return backupStatus('settingsStatus','Copiado. Confira o endereço completo no destino.',true);
      if (read!==value) return backupStatus('settingsStatus','A cópia diverge da carteira. Não use o endereço colado.',false);
    }
    backupStatus('settingsStatus', 'Copiado com sucesso.', true);
  } catch (e) {
    backupStatus('settingsStatus', 'Não foi possível copiar automaticamente.', false);
  }
}
async function hydrateApi() {
  const submit=$('apiSubmit'),account=access.account;
  try {
    const config=await apiSettings(account.id);
    if (!submit.isConnected || access.account!==account) return;
    const routes=await apiRoutes(account.id);
    if (!submit.isConnected || access.account!==account) return;
    $('apiHost').value=routes.join('\n');
    if (!routes.length) {
      $('apiSummary').textContent=noRoutes;
      $('apiRevoke').hidden=!config.configured;
      submit.disabled=true;
      return;
    }
    $('apiSummary').textContent=config.enabled?'API ativa. Confirme sua senha para visualizar a chave ou atualizar o endereço.':
      config.configured?'API restaurada e desativada. Confirme o endereço para reativar.':'Nenhuma credencial gerada.';
    submit.textContent=config.configured?'Salvar e mostrar credencial':'Gerar credencial';
    $('apiRevoke').hidden=!config.configured;
    submit.disabled=false;
  } catch {if (submit.isConnected) backupStatus('settingsStatus','Falha ao ler a configuração.',false);}
}
async function saveApiHost(){
  const account=access.account,form=$('apiHost').form;
  if (!account || form.hasAttribute('aria-busy')) return;
  form.setAttribute('aria-busy','true');
  const active=()=>form.isConnected && account===access.account;
  try {
    const key=await configure(account,$('apiLogin').value,$('apiSecond')?.value,null,'save',active);
    if (!active()) return;
    const el=$('apiCredential');
    el.type='password';
    el.value=key;
    $('apiKeyBox').hidden=false;
    await hydrateApi();
    backupStatus('settingsStatus','Credencial disponível por 60 segundos.',true);
    setTimeout(()=>{if(el.isConnected && el.value===key){el.value='';$('apiKeyBox').hidden=true;}},60000);
  } catch(e) {if (active()) backupStatus('settingsStatus',e.message,false);}
  finally {
    form.removeAttribute('aria-busy');
    if (active()) { $('apiLogin').value='';if ($('apiSecond')) $('apiSecond').value=''; }
  }
}
async function revokeApiCredential(){
  const account=access.account;
  if (!await askVisual('Revogar credencial?', 'A chave atual deixará de funcionar.', 'Revogar')) return;
  try {
    await configure(account,null,null,null,'revoke',()=>account===access.account);
    if ($('apiHost')) settingsSelect('API');
    toastVisual('Credencial revogada.');
  } catch(e) {toastVisual(e.message,false);}
}

function confirmTrust(account,url,authorize) {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='visual-dialog';
    dialog.innerHTML=`<form autocomplete="off"><h2>Autorizar bootstrap</h2>
      <p>Confira o endereço completo antes de autorizar.</p>
      <b style="display:block;overflow-wrap:anywhere"></b>
      ${field('trustPassword','Senha da conta','Confirme sua senha','password')}
      ${account.protected?field('trustSecond','Senha de transações','Confirme a senha de transações','password'):''}
      <p role="alert" class="error"></p><button type="submit" class="primary">Autorizar</button>
      <button type="button" class="secondary">Voltar</button></form>`;
    dialog.querySelector('b').textContent=url;
    dialog.onclose=()=>{dialog.remove();resolve(null);};
    dialog.querySelector('.secondary').onclick=()=>dialog.close();
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      const button=dialog.querySelector('.primary');
      if (button.disabled) return;
      button.disabled=true;
      const password=$('trustPassword').value,second=$('trustSecond')?.value;
      event.target.reset();
      try {
        if (authorize) await authorize(password,second,()=>dialog.open && account===access.account);
        else await authenticate(account,password,second);
        if (!dialog.open || account!==access.account) return;
        resolve(true);
        dialog.close();
      } catch(err) {dialog.querySelector('.error').textContent=err.message;}
      finally {button.disabled=false;}
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
window.addEventListener('zy-trust',()=>{
  if ($('asaasTrust')) trustPanel(access.account,confirmTrust);
  if (visualPage==='Mercado') checkMarket();
});
function p2pBody() {
  return `<div class="p2p-stack"><section class="panel settings-panel"><h3>Rede P2P</h3><div class="p2p-status"><span id="p2pDot" class="p2p-dot"></span><span id="p2pState">Bootstrap desconectado</span></div><div class="p2p-metrics"><div class="p2p-metric"><small>Endereços bootstrap encontrados</small><strong id="p2pBoot">0</strong></div><div class="p2p-metric"><small>Nós registrados</small><strong id="p2pRegistered">0</strong></div><div class="p2p-metric"><small>Nós conectados</small><strong id="p2pConnected">0</strong></div></div><small id="p2pAvailability" class="settings-note" aria-live="polite"></small><label for="p2pHost">Endereço do bootstrap padrão</label><input id="p2pHost" type="url" placeholder="https://bootstrap.exemplo.com/p2p/bootstrap.php" data-input="p2p"><div id="asaasTrust"></div><p class="settings-note">Marque somente servidores que você confia</p><div class="p2p-actions"><button id="p2pConnect" class="primary" data-action="p2pConnect">Conectar ao bootstrap</button></div></section><section class="panel settings-panel"><h3>Servidores da Celo</h3><p class="settings-note">Pagamentos exigem que pelo menos 2 dos 3 servidores respondam neste aparelho.</p><div class="p2p-actions"><button id="celoTest" class="secondary" data-action="celoTest">Testar servidores da Celo</button></div><pre id="celoResult" class="p2p-log" aria-live="polite"></pre></section><section class="panel settings-panel"><h3>Mensagem de teste</h3><div class="p2p-actions"><button id="p2pSend" class="primary" data-action="p2pSend" disabled>Enviar mensagem de teste</button></div></section><section class="panel settings-panel"><div class="p2p-head"><h3>Logs de conexão</h3><button class="secondary" aria-label="Copiar logs" data-action="p2pCopy">${ico('copy')}</button></div><pre id="p2pLogs" class="p2p-log" tabindex="0"></pre><div id="p2pCopyStatus" class="hint" role="status"></div><button class="secondary" data-action="p2pClear">Limpar logs</button></section></div>`;
}

Object.assign(paths, {
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  offline: '<path d="m3 3 18 18M3 9a15 15 0 0 1 18 0M7 13a8 8 0 0 1 10 0m-7 4 2-1 2 1m-2 4h.01"/>',
  spinner: '<path d="M12 3a9 9 0 1 1-9 9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
});
let visualPage = '',
  notesCleared = null,
  notesOwner = null,
  notesShown = [],
  filterPeriod = 'all',
  filterType = 'all',
  toastTimer;
function toastVisual(message, ok = true) {
  if (!access.active()) return;
  $('visualToast')?.remove();
  const el = document.createElement('div');
  el.id = 'visualToast';
  el.className = 'visual-toast';
  el.setAttribute('role', 'status');
  el.innerHTML =
    ico(ok ? 'check' : 'info') +
    '<span></span><button class="visual-icon" aria-label="Fechar aviso" data-action="closeToast">' +
    ico('close') +
    '</button>';
  el.querySelector('span').textContent = message;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 3500);
}
function askVisual(title, description, action) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'visual-dialog';
    d.innerHTML = `<div class="visual-status">${ico('info')}<h2></h2><p></p></div><button class="primary visual-danger" value="yes"></button><button class="secondary" value="no">Voltar</button>`;
    d.querySelector('h2').textContent = title;
    d.querySelector('p').textContent = description;
    d.querySelector('.primary').textContent = action;
    function finish(accepted) {
      d.onclose = null;
      if (d.open) d.close();
      d.remove();
      resolve(accepted && access.active());
    }
    d.querySelectorAll('button').forEach(b => (b.onclick = () => finish(b.value === 'yes')));
    d.onclose = () => finish(false);
    document.body.append(d);
    d.showModal();
  });
}
const oldBackupStatus = backupStatus;
backupStatus = function (id, msg, ok) {
  oldBackupStatus(id, msg, ok);
  toastVisual(msg, ok);
};

function filteredMovements() {
  return movements.filter(
    t =>
      (filterType === 'all' || t[3] === (filterType === 'in')) &&
      (filterPeriod === 'all' || (filterPeriod === 'today'
        ? new Date(t[5].created).toDateString() === new Date().toDateString()
        : t[5].created >= Date.now()-7*86400000))
  );
}
statementBody = function () {
  const items = filteredMovements();
  statementPage = Math.max(0, Math.min(statementPage, Math.ceil(items.length / 10) - 1));
  return `<div id="statementList">${rows(items.slice(statementPage * 10, statementPage * 10 + 10))}${pagination(statementPage, items.length, 10, 'statementGo')}</div>`;
};
const oldStatementGo = statementGo;
statementGo = function (p) {
  oldStatementGo(p);
  wireMovements();
};
function filtersVisual() {
  return `<div class="visual-filters">${[
    [
      'Período',
      'filterPeriod',
      filterPeriod,
      [
        ['all', 'Todos'],
        ['today', 'Hoje'],
        ['week', 'Últimos 7 dias']
      ]
    ],
    [
      'Tipo',
      'filterType',
      filterType,
      [
        ['all', 'Todos'],
        ['in', 'Recebidos'],
        ['out', 'Enviados']
      ]
    ]
  ]
    .map(
      ([label, id, value, opts]) =>
        `<div><label for="${id}">${label}</label><select id="${id}" data-change="filter">${opts.map(([v, t]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`
    )
    .join('')}</div>`;
}
function changeFilter(el) {
  if (el.id === 'filterPeriod') filterPeriod = el.value;
  if (el.id === 'filterType') filterType = el.value;
  statementGo(0);
}
function wireMovements() {
  const items =
    visualPage === 'Extrato'
      ? filteredMovements().slice(statementPage * 10, statementPage * 10 + 10)
      : movements.slice(0, 4);
  document.querySelectorAll('#screen .movement').forEach((el, i) => {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.onclick = () => movementDetail(movements.indexOf(items[i]));
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.click();
      }
    };
  });
}
const escText = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
// Endereços e hashes da Celo: encurtados na tela (0x5aE6…E93D), com botão de copiar o valor inteiro.
const isHex = v => /^0x[0-9a-fA-F]{40,}$/.test(v);
function receiptValue(v) {
  if (!isHex(v)) return escText(v);
  return `<span class="hex-value" title="${escText(v)}">${v.slice(0, 6)}…${v.slice(-4)}</span><button type="button" class="copy-mini" data-action="copyText|${v}" aria-label="Copiar ${escText(v)}">${ico('copy')}</button>`;
}
// Extrato em cartões: cada "# Título" abre um cartão (Resumo, Dados do PIX, Dados da rede, Contrato).
function receiptCards(lines) {
  const cards = [];
  let card = { title: 'Resumo', rows: [] };
  for (const l of lines) {
    if (typeof l === 'string') { if (card.rows.length) cards.push(card); card = { title: l.replace(/^#\s*/, ''), rows: [] }; continue; }
    card.rows.push(`<div class="review-line"><span>${escText(l[0])}</span><b class="receipt-value">${receiptValue(l[1])}</b></div>`);
  }
  if (card.rows.length) cards.push(card);
  return cards.map(c => `<div class="receipt-card"><h4 class="market-subhead">${escText(c.title)}</h4>${c.rows.join('')}</div>`).join('');
}
async function copyText(value) {
  if (!isHex(value)) return;
  try { await navigator.clipboard.writeText(value); toastVisual('Copiado.'); }
  catch { toastVisual('Não foi possível copiar. Selecione o texto.', false); }
}
// Extrato numa tela só: dados do PIX, da rede, data, identificação e contrato escrow.
function movementDetail(i) {
  if (!access.active()) return;
  const t = movements[i];
  if (!t) return;
  const back = visualPage;
  const r = payments.receipt(t[5]);
  const open = !t[5].done && !t[5].failed;
  $('screen').innerHTML =
    `<button class="link back" data-action="navigate|${back}">${ico('back')} Voltar</button><section class="panel"><div class="receipt-brand">Zypay</div><div class="visual-status receipt-hero st-${statusKey(t)}"><span class="success">${ico('check')}</span><h2>${t[0]}</h2><strong class="receipt-amount ${t[3] ? 'incoming' : 'outgoing'}">${t[2]}</strong>${transactionStatus(t)}</div>${receiptCards(r.lines)}${open || t[5].failed ? `<button class="secondary" data-action="showOrder|${t[5].id}">${open ? 'Acompanhar a negociação' : 'Ver a falha e a reputação do nó'}</button>` : ''}
      <button class="primary" data-action="shareMovement|${t[5].id}">Compartilhar comprovante (PDF)</button></section>`;
  window.scrollTo(0, 0);
}
async function shareMovement(id) {
  const t = movements.find(item=>item[5].id===id);
  if (!t || !t[5].done) return toastVisual('Aguarde a conclusão da transferência.',false);
  try { await payments.shareReceipt(id); }
  catch (e) { if (e?.name !== 'AbortError') toastVisual('Não foi possível gerar o comprovante.', false); }
}
function headerVisual() {
  let el = $('visualTools');
  if (!access.active()) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'visualTools';
    el.className = 'visual-tools';
    $('theme').before(el);
  }
  el.innerHTML = `<button class="visual-icon" aria-label="Notificações" data-action="navigate|Notificações">${ico('bell')}${noteList().length ? '<i class="unread-dot"></i>' : ''}</button>`;
}
function balanceVisual() {
  const w = document.querySelector('.wallet');
  if (!w) return;
  const first = w.querySelector('small');
  if (!first) return;
  const top = document.createElement('div');
  top.className = 'wallet-top';
  first.before(top);
  top.append(first);
  const b = document.createElement('button');
  b.className = 'visual-icon';
  const owner=access.account;
  let visible=false,edited=false,amount,price,failed=false,refreshing=false;
  const active=()=>w.isConnected && access.active() && access.account?.id===owner.id;
  const save=changes=>homeStore(owner,state=>Object.assign(state,changes),true).catch(()=>{});
  b.onclick = () => {
    edited=true;
    visible=!visible;
    save({visible});
    updateBalance();
  };
  top.append(b);
  function updateBalance() {
    if (!active()) return;
    b.innerHTML=ico(visible?'eye':'eyeoff');
    b.setAttribute('aria-label',visible?'Ocultar saldos':'Mostrar saldos');
    const value=Number.isSafeInteger(amount)?payments.valuation(amount,price):{};
    if (value.price && price!==value.price) {
      price=value.price;
      save({price});
    }
    const empty=failed?'Indisponível':'…';
    w.querySelector('strong').textContent=visible?(value.brl||empty):'••••••';
    w.querySelectorAll('small')[1].textContent=visible?(value.usdc||empty):'•••• USDC';
    w.title=visible?value.source||'':'';
  }
  async function refreshBalance() {
    if (!active() || refreshing) return;
    refreshing=true;
    try {
      if (!navigator.onLine) throw Error();
      const next=await payments.balance();
      if (!active() || !Number.isSafeInteger(next) || next<0) return;
      if (next!==amount) save({amount:next});
      amount=next;
      failed=false;
    } catch {failed=true;}
    finally {refreshing=false;}
    if (!active()) return;
    updateBalance();
    if (amount && navigator.onLine) payments.exchange().then(updateBalance,updateBalance);
  }
  updateBalance();
  w.onpricechange=updateBalance;
  homeStore(owner,state=>state).catch(()=>({})).then(state=>{
    if (!active()) return;
    if (!edited) visible=state.visible===true;
    if (Number.isSafeInteger(state.amount) && state.amount>=0) amount=state.amount;
    if (Number.isSafeInteger(state.price) && state.price>0) price=state.price;
    w.refreshBalance=refreshBalance;
    updateBalance();
    refreshBalance();
  });
}
// Notificações: cada movimentação concluída ou com falha vira uma notificação.
// Ao abrir a tela ela é lida e apagada (o id vai para notesCleared, guardado
// cifrado no IndexedDB da conta); continua visível só até sair da tela ou
// tocar em "Apagar notificações". Ordens em andamento ficam em "Em andamento".
const NOTES_MAX = 2000;
const noteId = t => t[5]?.id && (t[4] === 'expired' || t[4] === 'dispute' || t[4] === 'paid' ? t[5].id + ':' + t[4] : t[5].id);
function noteList() {
  if (!notesCleared || notesOwner !== access.account?.id) return [];
  return [...movements.filter(t => t[4] !== 'pending'), ...payments.expiredNotes(), ...payments.disputeNotes()]
    .filter(t => noteId(t) && !notesCleared.has(noteId(t)));
}
function notesLoad() {
  const owner = access.account;
  if (!owner || notesOwner === owner.id) return;
  notesOwner = owner.id;
  notesCleared = null;
  homeStore(owner, state => state.notesCleared).catch(() => null).then(list => {
    if (access.account?.id !== owner.id || notesOwner !== owner.id) return;
    notesCleared = new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
    notesRefresh();
  });
}
function notesSave(ids) {
  const owner = access.account;
  if (!owner || !notesCleared || !ids.length) return;
  for (const id of ids) notesCleared.add(id);
  homeStore(owner, state => {
    const list = new Set(Array.isArray(state.notesCleared) ? state.notesCleared : []);
    for (const id of ids) list.add(id);
    state.notesCleared = [...list].slice(-NOTES_MAX);
  }, true).catch(() => {});
}
// Mediador (o.maker): a negociação do Mercado aparece com destaque e, se acabou de
// ser concluída com o app aberto, também gera um aviso na tela.
function noteView(t) {
  if (!t[5]?.maker || t[4] === 'expired') return t;
  const what = t[4] === 'failed' ? 'Negociação com falha' : 'Negociação concluída';
  return ['Mercado · ' + what, t[0].split(' · ')[0] + ' · ' + t[1], t[2], t[3], t[4], t[5]];
}
const notesToasted = new Set();
function notesAlert() {
  const recent = noteList().filter(t => t[5].maker && t[4] === 'done' && Date.now() - t[5].done < 120000 && !notesToasted.has(noteId(t)));
  for (const t of recent) notesToasted.add(noteId(t));
  const disputes = noteList().filter(t => t[4] === 'dispute' && !notesToasted.has(noteId(t)));
  for (const t of disputes) notesToasted.add(noteId(t));
  if (disputes.length) toastVisual('Contestação aberta: ' + disputes[0][0].split(' · ')[0] + '. Veja em Notificações.', false);
  const paid = noteList().filter(t => t[4] === 'paid' && !notesToasted.has(noteId(t)));
  for (const t of paid) notesToasted.add(noteId(t));
  if (paid.length) toastVisual('O mediador informou o PIX pago. Confira com quem recebeu em Notificações.', false);
  if (recent.length) toastVisual(recent.length > 1 ? recent.length + ' negociações concluídas no Mercado.' : 'Negociação concluída no Mercado: ' + noteSummary(recent[0]) + '.');
}
const noteSummary = t => t[0].split(' · ')[0] + ', ' + t[2].replace(' · ', ' / ');
function notesRender() {
  const box = $('notesList');
  if (!box) return;
  if (!notesCleared) {
    box.innerHTML = listEmpty('bell', 'Carregando notificações', 'Aguarde um instante.');
    return;
  }
  const fresh = noteList();
  // Lidas ao aparecer na tela: já ficam apagadas para a próxima visita.
  notesSave(fresh.map(noteId));
  notesShown = [...fresh, ...notesShown];
  box.innerHTML = notesShown.length
    ? rows(notesShown.map(noteView)) + '<button class="secondary" id="notesDelete" data-action="notesDelete">Apagar notificações</button>'
    : listEmpty('bell', 'Nenhuma notificação', 'Avisos de pagamentos e recebimentos aparecerão aqui.');
}
function notesRefresh() {
  if (visualPage !== 'Notificações') notesAlert();
  if (visualPage === 'Notificações') notesRender();
  headerVisual();
}
function notesDelete() {
  notesSave(notesShown.map(noteId).filter(Boolean));
  notesShown = [];
  notesRender();
  toastVisual('Notificações apagadas.');
}
function connectivityVisual() {
  $('visualOffline')?.remove();
  if (!navigator.onLine) {
    const e = document.createElement('div');
    e.id = 'visualOffline';
    e.className = 'visual-offline';
    e.setAttribute('role', 'status');
    e.textContent = 'Sem conexão com a internet.';
    $('screen').prepend(e);
  }
}
window.addEventListener('online',()=>{connectivityVisual();document.querySelector('.wallet')?.refreshBalance?.();});
window.addEventListener('offline', connectivityVisual);
const pages = new Set([
  'Início',
  'Extrato',
  'Transferências',
  'Pagar',
  'Receber',
  'Mercado',
  'Conta',
  'Configurações',
  'Notificações',
  'Sobre o Zypay'
]);
function navigate(page) {
  if (!access.active() || !pages.has(page)) return;
  marketVisit++;
  visualPage = page;
  renderPage(page);
  if (page === 'Mercado') checkMarket();
  if (page === 'Início') {
    balanceVisual();
    wireMovements();
  }
  if (page === 'Extrato') {
    $('statementList').insertAdjacentHTML('beforebegin', filtersVisual());
    wireMovements();
  }
  if (page === 'Notificações') {
    notesShown = [];
    $('screen').innerHTML = '<h2>Notificações</h2><div id="pendingOrders" data-live="1">'+payments.pendingHtml(true)+'</div><section class="panel" id="notesList"></section>';
    notesRender();
  }
  if (page === 'Sobre o Zypay') {
    $('screen').innerHTML=about();
    showVersion();
  }
  notesLoad();
  headerVisual();
  connectivityVisual();
}
const splash = document.createElement('div');
splash.className = 'visual-splash';
splash.setAttribute('aria-hidden', 'true');
const logo = document.querySelector(theme === 'dark' ? '.darklogo' : '.lightlogo').cloneNode();
logo.className = '';
splash.append(logo);
document.body.append(splash);
setTimeout(() => splash.remove(), 650);

const statusKeys = ['done','pending','failed','expired','cancelled','reversed','dispute','paid'];
const statusKey = t => statusKeys.includes(t[4]) ? t[4] : 'done';
function transactionStatus(t) {
  const states = {
    done: ['Concluído', 'check'],
    pending: ['Pendente', 'clock'],
    failed: ['Falhou', 'close'],
    expired: ['Prazo encerrado', 'clock'],
    cancelled: ['Cancelado', 'ban'],
    reversed: ['Estornado', 'undo'],
    dispute: ['Em contestação', 'clock'],
    paid: ['PIX informado como pago', 'clock']
  };
  const key = Object.hasOwn(states, t[4]) ? t[4] : 'done';
  const [label, icon] = states[key];
  return `<span class="tx-status tx-${key}">${ico(icon)}${label}</span>`;
}
paths.ban = '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>';
paths.undo = '<path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12"/>';
paths.clock = '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';
function walletForm(create) {
  return `<form id="walletForm" data-submit="confirmWallet" novalidate>
    ${field('walletPassword', 'Senha atual', 'Confirme sua senha', 'password')}
    ${create?'':field('exportCheck','Últimos 6 caracteres da sua carteira','Confira o endereço acima','text')}
    ${!create && access.account.protected?field('exportPassword','Senha de transações','Confirme a senha de transações','password'):''}
    <div class="error" id="walletError" role="alert"></div>
    <button class="primary" type="submit">${create ? 'Criar carteira' : 'Mostrar por 30 segundos'}</button>
  </form>`;
}

function walletPanel(panel, copy, status) {
  const body = access.account.address === null
    ? `<p>Esta conta ainda não possui carteira. Confirme sua senha para criar uma neste navegador.</p>
       ${walletForm(true)}`
    : `<label for="walletAddress">Endereço da carteira</label>
       <div class="settings-copy">
         <output id="walletAddress" class="wallet-value" translate="no" dir="ltr"></output>${copy('walletAddress')}
       </div>
       <label for="walletSecret">Chave privada</label>
       <div class="settings-copy">
         <div class="field">
           <textarea id="walletSecret" rows="1" class="wallet-value" readonly translate="no" dir="ltr" autocomplete="off" spellcheck="false" placeholder="••••••••••••••••"></textarea>
           <button type="button" id="walletEye" class="eye" data-action="revealWallet" aria-label="Mostrar chave privada">${ico('eye')}</button>
         </div>
         <button type="button" id="walletCopy" class="secondary" disabled aria-label="Copiar chave privada" data-action="settingsCopy|walletSecret">${ico('copy')}</button>
       </div>
       <div id="walletPrompt"></div>
       <details><summary>Senha de transações</summary>
       <p>Use uma senha diferente para movimentar negociações acima de R$ 50. Guarde-a em segurança. Para trocá-la será preciso informar a atual.</p>
       <form data-submit="setTransactionPassword" autocomplete="off">
       ${field('transactionLogin','Senha da conta','Confirme sua senha','password')}
       ${access.account.protected?field('transactionOld','Senha de transações atual','Senha atual','password'):''}
       ${field('transactionNew','Nova senha de transações','8 a 128 caracteres','password')}
       ${field('transactionConfirm','Repita a nova senha','Repita a senha','password')}
       <p class="error" role="alert" id="transactionError"></p>
       <button class="primary">Salvar senha de transações</button></form>
       ${access.account.protected?`<form data-submit="removeTransactionPassword" autocomplete="off" class="remove-transaction">
       <h4>Remover senha de transações</h4>
       <p>Sem ela, transferências de até R$ 50 seguem sem pedir senha extra. Valores acima de R$ 50 ficam bloqueados até você cadastrar uma nova senha.</p>
       ${field('removeTransactionLogin','Senha da conta','Confirme sua senha','password')}
       ${field('removeTransactionOld','Senha de transações atual','Senha atual','password')}
       <p class="error" role="alert" id="removeTransactionError"></p>
       <button class="primary danger">Remover senha de transações</button></form>`:''}</details>`;
  const details = `${body}
    <p class="settings-note">Guarde uma cópia segura da chave privada antes de receber valores. Quem tiver essa chave poderá movimentar seus ativos.</p>${status}`;
  return `<div class="settings-stack">${panel('USDC - Celo', details)}${access.account.address===null?'':panel('Importar de carteira externa',sweepForm())}</div>`;
}

// Transfere todo o USDC de uma carteira externa para a carteira Zypay.
// A chave digitada nunca é salva nem enviada à rede P2P: só assina a transação nesta aba.
function sweepForm() {
  return `<p>Informe o endereço e a chave privada de outra carteira USDC na rede Celo. Todo o saldo USDC dela será transferido para a sua carteira Zypay. A taxa da rede é paga em USDC, então a carteira externa não precisa de CELO.</p>
    <form id="sweepForm" data-submit="sweepWallet" novalidate autocomplete="off">
      <label for="sweepAddress">Endereço da carteira externa</label>
      <input id="sweepAddress" placeholder="0x…" autocomplete="off" autocapitalize="none" spellcheck="false" translate="no" dir="ltr" required>
      <label for="sweepKey">Chave privada da carteira externa</label>
      <div class="field"><input id="sweepKey" type="password" placeholder="64 caracteres hexadecimais" autocomplete="off" autocapitalize="none" spellcheck="false" translate="no" dir="ltr" required>
      <button class="eye" type="button" data-eye="sweepKey" aria-label="Mostrar chave">${ico('eye')}</button></div>
      <p class="hint">A chave é usada só para assinar esta transferência, neste aparelho. O Zypay não guarda nem envia a chave. Depois da importação, deixe de usar a carteira externa se a chave já esteve exposta.</p>
      <button class="primary" id="sweepSubmit">Transferir todo o saldo</button>
      <div id="sweepStatus" class="hint" role="status" aria-live="polite"></div>
    </form>`;
}
let sweeping=false;
async function sweepWallet() {
  if (sweeping) return;
  const out=$('sweepStatus'), button=$('sweepSubmit'), keyInput=$('sweepKey');
  const say=(msg,ok)=>{ if (out) { out.className=ok===false?'error':ok?'hint ok':'hint'; out.textContent=msg; } };
  const from=$('sweepAddress').value.trim();
  let secret;
  try { secret=externalKey(keyInput.value); }
  catch (err) { return say(err.message,false); }
  finally { keyInput.value=''; }
  sweeping=true; button.disabled=true;
  try {
    if (!/^0x[0-9a-f]{40}$/i.test(from)) throw Error('Endereço da carteira externa inválido.');
    if (addressOf(secret).toLowerCase()!==from.toLowerCase()) throw Error('A chave privada não pertence a esse endereço.');
    say('Consultando o saldo da carteira externa…');
    const q=await sweepQuote(from,access.account.address);
    const tx=await signSweep(q,secret);
    secret.fill(0);
    say(`Enviando ${usdc(q.amount)} (taxa da rede ${usdc(q.cost)})…`);
    let sent=false;
    for (let i=0;i<3 && !sent;i++) {
      try { await publish(tx); sent=true; }
      catch (err) { if (i===2) throw err; await new Promise(r=>setTimeout(r,2000)); }
    }
    say(`Transação enviada. Aguardando confirmação na Celo… ${tx.hash}`);
    const ok=await sweepReceipt(q,tx.hash);
    if (ok===null) say(`Ainda sem confirmação. Confira mais tarde: https://celoscan.io/tx/${tx.hash}`);
    else if (!ok) throw Error(`Transferência revertida na Celo: https://celoscan.io/tx/${tx.hash}`);
    else {
      say(`${usdc(q.amount)} importados para a sua carteira Zypay. Taxa da rede: ${usdc(q.cost)}. Transação: ${tx.hash}`,true);
      $('sweepAddress').value='';
      document.querySelector('.wallet')?.refreshBalance?.();
      toastVisual(`${usdc(q.amount)} importados da carteira externa.`);
    }
  } catch (err) {
    say(err?.message||'Falha na importação.',false);
  } finally {
    secret?.fill(0);
    sweeping=false;
    if (button?.isConnected) button.disabled=false;
  }
}

let walletTimer;
function clearWallet() {
  clearTimeout(walletTimer);
  if ($('walletPassword')) $('walletPassword').value = '';
  if ($('sweepKey')) $('sweepKey').value = '';
  if (!$('walletSecret')) return;
  $('walletSecret').value = '';
  $('walletSecret').style.height = '';
  $('walletCopy').disabled = true;
  $('walletPrompt').replaceChildren();
  $('walletEye').innerHTML = ico('eye');
  $('walletEye').setAttribute('aria-label', 'Mostrar chave privada');
}

function revealWallet() {
  if ($('walletSecret').value || $('walletForm')) return clearWallet();
  $('walletEye').setAttribute('aria-label', 'Cancelar');
  $('walletPrompt').innerHTML = walletForm(false);
  $('walletPassword').focus();
}

function confirmWallet() {
  access.change('wallet', secret => {
    if (!secret) return settingsSelect('Carteira');
    clearWallet();
    $('walletSecret').value = secret;
    $('walletSecret').style.height = $('walletSecret').scrollHeight + 2 + 'px';
    $('walletCopy').disabled = false;
    $('walletEye').innerHTML = ico('eyeoff');
    $('walletEye').setAttribute('aria-label', 'Ocultar chave privada');
    walletTimer = setTimeout(clearWallet, 30000);
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearWallet();
});

function leaveAccount(automaticLock) {
  if (android) window.ZypayAndroid.navigation(null);
  payments.end(automaticLock);
  unmountIntegrations();
  if (!automaticLock) stopChecks();
  clearWallet();
  stopCamera();
  for (const el of document.querySelectorAll('#dock,#drawer,#visualTools,#visualToast,dialog')) {
    if (el.open) el.close('no');
    el.remove();
  }
  clearTimeout(toastTimer);
  document.body.classList.remove('signed');
  $('theme').onclick = toggleTheme;
  $('theme').setAttribute('aria-label', 'Alternar tema');
  $('screen').setAttribute('aria-label', 'Autenticação');
  $('screen').replaceChildren();
  visualPage = '';
  settingsTab = 'Backup';
  transferTab = 'Pagar';
  method = 'Zypay';
  notesCleared = notesOwner = null;
  notesShown = [];
  notesToasted.clear();
  statementPage = 0;
  filterPeriod = filterType = 'all';
  marketTab = 'Compra';

  p2p.clearDraft();
  apply();
}

// Somente estas ações podem ser chamadas pelo HTML interno. A sessão é privada
// do módulo e verificada antes de qualquer navegação ou envio de formulário.
const actionsByName = {
  copyText,
  linkPayment: () => {
    settingsTab = 'Integrações';
    navigate('Configurações');
  },
  navigate,
  closeDrawer,
  toggleTheme,
  logout,
  selectTab,
  selectMethod: value => {
    if (!$('transferContent')) navigate('Pagar');
    selectMethod(value);
  },
  ...payments.actions,
  nfcPage,
  transferOptions,
  qrPage,
  codePage,
  receivePage: value => {
    if (!$('transferContent')) navigate('Receber');
    payments.receivePage(value);
  },
  marketSelect,
  accountPassword,
  settingsSelect,
  settingsCopy,
  revokeApiCredential,
  backMethod: () => selectMethod(method),

  statementGo: page => statementGo(Number(page)),
  offerGo: page => payments.offerGo(Number(page)),
  shareMovement,
  revealWallet,
  closeToast: () => $('visualToast')?.remove(),
  notesDelete,
  p2pConnect:p2p.connect,
  installApp:()=>{closeDrawer();installApp(toastVisual);},
  p2pSend: p2p.sendTest,
  p2pClear: p2p.clearLogs,
  celoTest: p2p.testCelo,
  p2pCopy: p2p.copyLogs
};

const forms = {
  confirmWallet,
  sweepWallet,
  setTransactionPassword:()=>access.change('transaction',()=>{settingsSelect('Carteira');toastVisual('Senha de transações salva.');}),
  removeTransactionPassword:()=>access.change('removeTransaction',()=>{settingsSelect('Carteira');toastVisual('Senha de transações removida.');}),
  ...payments.forms,
  reviewPayment: () => payments.review(method),
  submitReceiveAmount: payments.receive,
  marketReview: () => payments.marketReview(marketTab),
  saveAccountUser,
  saveAccountPassword,
  backupSave,
  backupImport,
  saveApiHost
};

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-action]');
  if (el?.dataset.action==='importAtLogin' && !access.active()) return importAtLogin();
  if (!el || !access.active()) return;
  const [action, value] = el.dataset.action.split('|');
  if (action.startsWith('market') || action === 'backMarket' || action === 'offerGo') {
    if (!$('marketContent') || !await checkMarket() || !el.isConnected) return;
  }
  if (Object.hasOwn(actionsByName, action)) actionsByName[action](value, el);
});

document.addEventListener('submit', async event => {
  event.preventDefault();
  const action = event.target.dataset.submit;
  if (action === 'marketReview' && (!$('marketContent') || !await checkMarket() || !event.target.isConnected)) return;
  if (action==='backupImport' && !access.active()) return backupImport();
  if (access.active() && Object.hasOwn(forms, action)) forms[action]();
});

document.addEventListener('input', event => {
  const el = event.target;
  if (!el.dataset.input || !access.active()) return;
  switch (el.dataset.input) {

    case 'marketTotal':
      marketTotal();
      break;
    case 'accountUserHint':
      accountUserHint();
      break;
    case 'p2p':
      p2p.edit(el.value);
      break;
  }
});

document.addEventListener('change', event => {
  const el = event.target;
  if (el.dataset.change!=='backup' && !access.active()) return;
  if (el.dataset.change === 'filter') changeFilter(el);
  if (el.dataset.change === 'backup') {
    const filename = el.files[0]?.name;
    $('backupFileName').textContent = filename || 'Nenhum arquivo selecionado';
    $('backupFileName').title = filename || '';
  }
});

$('theme').onclick = toggleTheme;
apply();
access.start();
startPWA();
