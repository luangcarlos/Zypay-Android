import { names, payments, explain, IntegrationError } from './providers.js';
import { overview, perform } from './service.js';
import { subscribe } from './store.js';
import { trustedRoutes } from '../p2p/trust.js';
import { feedback } from '../pwa/kit.js';

const labels = { save: 'Salvar credenciais', test: 'Testar conexão com a API',
  connect: 'Conectar', disconnect: 'Cancelar conexão' };
const actionFor = item => ({ saved: 'test', tested: 'connect', connected: 'disconnect' })[item?.phase] || 'save';
const statusFor = item => {
  if (item?.issue) return item.phase === 'connected' ? 'Conexão instável' : 'Verifique a conexão';
  return { saved: 'Credenciais salvas', tested: 'Teste concluído', connected: 'Conectado' }[item?.phase] || 'Não conectado';
};
const bank = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 9l9-6 9 6H3zm2 2v7m5-7v7m4-7v7m5-7v7M3 21h18"/></svg>';
const sms = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 14a3 3 0 0 1-3 3H9l-6 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3zM7 8h10M7 12h6"/></svg>';

let close;
export function unmountIntegrations() {
  close?.();
  close = undefined;
}

export function mountIntegrations(root, access, ico) {
  unmountIntegrations();
  const owner = access.account.id;
  let page = 'home', view = {}, busy = false, dirty = false, epoch = 0, trusted=false;
  const controller = new AbortController();
  const { signal } = controller;
  const alive = () => !signal.aborted && root.isConnected && access.account?.id === owner;
  window.addEventListener('zy-trust',()=>{if(alive()){dirty=false;render();}},{signal});
  const find = selector => root.querySelector(selector);
  const unsubscribe = subscribe(changed => {
    if (changed === owner && !busy && alive()) render();
  });
  close = () => {
    controller.abort();
    unsubscribe();
    root.replaceChildren();
  };

  const blockedBy = (id, state = view) => id==='asaas' && !trusted && state.asaas?.phase!=='connected' ? 'trust' :
    payments.includes(id) && payments.find(p => p !== id && state[p]?.phase === 'connected');
  function card(target, title, info, icon, online) {
    const other = blockedBy(target);
    if (other==='trust') info='Autorize o bootstrap em Configurações → P2P';
    else if (other) info = 'Desconecte ' + names[other] + ' para habilitar';
    return `<button type="button" class="panel integration-card" data-open="${target}" ${other ? 'disabled' : ''}>
      <span class="integration-icon">${icon}</span>
      <span><strong>${title}</strong><small class="${online ? 'ok' : ''}">${info}</small></span>
      ${ico('chevron')}</button>`;
  }
  const back = target => `<button type="button" class="link back" data-open="${target}">${ico('back')} Voltar</button>`;
  const healthy = id => view[id]?.phase === 'connected' && !view[id].issue;
  function menu() {
    const active = payments.find(id => view[id]?.phase === 'connected');
    const paymentInfo = active ? `${names[active]} · ${statusFor(view[active])}` : 'Woovi ou Asaas';
    return `<div class="settings-stack">
      ${card('payments', 'Instituições de pagamento', paymentInfo, bank, healthy(active))}
      ${card('recovery', 'Recuperação de senha', 'TextBee · SMS · ' + statusFor(view.textbee), sms, healthy('textbee'))}
    </div>`;
  }
  function options() {
    const pay = page === 'payments';
    return `${back('home')}<div class="settings-stack">
      <h3 class="integration-heading">${pay ? 'Instituições de pagamento' : 'Recuperação de senha'}</h3>
      ${(pay ? payments : ['textbee']).map(id => card(id, names[id],
        statusFor(view[id]),
        pay ? bank : sms, healthy(id))).join('')}
      ${pay ? '<p class="settings-note">Conecte uma instituição por vez.</p>' : ''}
    </div>`;
  }
  function editor(id) {
    const item = view[id];
    const isSms = id === 'textbee';
    const other = !isSms && payments.find(p => p !== id && view[p]?.phase === 'connected');
    const action = actionFor(item);
    const connected = action === 'disconnect';
    const locked = connected && (!item.issue || (id==='asaas' && !trusted));
    const label = id === 'woovi' ? 'AppID' : 'Chave de API';
    const hint = item ? 'Salvo · digite para substituir' : id === 'woovi' ? 'Informe o AppID' : 'Informe a chave de API';
    const secondary = isSms
      ? `<label for="integrationDevice">ID do dispositivo</label>
          <input id="integrationDevice" spellcheck="false" autocomplete="off" maxlength="128"
            placeholder="${locked ? '••••••••••••' : item ? 'Salvo · digite para substituir' : 'Device ID do TextBee'}">`
      : '';
    return `${back(isSms ? 'recovery' : 'payments')}
      <section class="panel settings-panel integration-editor"><h3>${names[id]}</h3>
        <form id="integrationForm" novalidate autocomplete="off">
          <fieldset ${locked ? 'disabled' : ''}>
            ${id==='asaas'?'<label for="asaasRoute">Bootstrap de confiança do Asaas</label><select id="asaasRoute" style="width:100%"></select>':''}
            <label for="integrationToken">${label}</label>
            <div class="field"><input id="integrationToken" type="password" maxlength="4096"
              autocomplete="off" autocapitalize="none" spellcheck="false"
              placeholder="${locked ? '••••••••••••' : hint}">
              <button type="button" class="eye" aria-label="Mostrar credencial" data-eye="integrationToken">${ico('eye')}</button>
            </div>
            ${secondary}
          </fieldset>
          ${other ? `<p class="settings-note">Para conectar ${names[id]}, cancele a conexão com ${names[other]}.</p>` : ''}
          <div id="integrationStatus" role="status"></div>
          <button id="integrationAction" type="submit" class="primary ${connected ? 'visual-danger' : ''}"
            ${other && action === 'connect' ? 'disabled' : ''}>${labels[action]}</button>
        </form>
        ${isSms && connected ? '<button class="secondary" type="button" data-action="navigate|Conta">Configurar recuperação e segundo fator por SMS</button>':''}
      </section>`;
  }
  function message(text, error = false) {
    // Feedback padrão dentro do formulário (pwa/kit.js).
    feedback(find('#integrationStatus'), text, !error);
  }
  async function render(notice = '') {
    const request = ++epoch;
    const target = page;
    try {
      const next = await overview(owner);
      const routes = await trustedRoutes(owner);
      if (!alive() || request !== epoch) return;
      trusted=routes.length>0;
      if (dirty && !blockedBy(target, next)) return;
      view = next;
      if (blockedBy(target)) {
        dirty = false;
        page = 'payments';
        root.innerHTML = options();
        return;
      }
      if (target === 'home') root.innerHTML = menu();
      else if (['payments','recovery'].includes(target)) root.innerHTML = options();
      else {
        root.innerHTML = editor(target);
        const item = view[target];
        if (target==='asaas') {
          const select=find('#asaasRoute');
          for (const url of routes) select.add(new Option(url,url,false,item?.bootstrap===url));
          if (item?.phase==='connected' && item.issue==='trust') {
            select.replaceChildren(new Option(item.bootstrap,item.bootstrap));
          }
        }
        if (item && !item.issue && target === 'textbee') {
          for (const input of root.querySelectorAll('input')) {
            input.readOnly = true;
            input.onfocus = () => { input.readOnly = false; };
          }
        }
        if (item?.issue) message(explain(target, item.issue), true);
        else message(notice || (item ? statusFor(item) + '.' : ''));
      }
    } catch {
      if (alive() && request === epoch) root.textContent = 'Não foi possível acessar as integrações. Abra esta aba novamente.';
    }
  }
  function edit(event) {
    if (event.target.readOnly || !event.target.matches('#integrationToken,#integrationDevice,#asaasRoute')) return;
    if (!alive() || busy || (view[page]?.phase === 'connected' && !view[page].issue)) return;
    dirty = true;
    const button = find('#integrationAction');
    button.disabled = false;
    button.classList.remove('visual-danger');
    button.textContent = labels.save;
    message(view[page]?.phase === 'connected' ? 'Ao salvar, será necessário testar e conectar novamente.' : '');
  }
  async function submit() {
    if (!alive() || busy) return;
    const item = view[page];
    const action = dirty ? 'save' : actionFor(item);
    if (page==='textbee' && access.account?.phone && ['save','disconnect'].includes(action))
      return message('Desative a segurança por SMS em Conta antes de alterar o TextBee.',true);
    const button = find('#integrationAction');
    if (button.disabled) return;
    if (!alive() || !button.isConnected) return;
    const fields = action === 'save' ? {
      token: find('#integrationToken').value, device: find('#integrationDevice')?.value, bootstrap:find('#asaasRoute')?.value
    } : {};
    busy = true;
    ++epoch;
    const disabled = [...root.querySelectorAll('button:not(:disabled),fieldset:not(:disabled)')];
    disabled.forEach(el => el.disabled = true);
    button.textContent = ['test','connect'].includes(action) ? 'Verificando…' : 'Aguarde…';
    try {
      await perform(owner, page, item?.revision, action, fields, signal);
      if (!alive()) return;
      dirty = false;
      const notices = { disconnect: 'Conexão cancelada. As credenciais continuam salvas.',
        test: 'Teste concluído. Você já pode conectar.',
        connect: 'Conexão ativa.', save: 'Credenciais salvas.' };
      await render(notices[action]);
    } catch (error) {
      if (!alive()) return;
      if (payments.includes(page)) {
        const next = await overview(owner).catch(() => null);
        if (!alive()) return;
        if (next && blockedBy(page, next)) {
          await render();
          return;
        }
      }
      message(error instanceof IntegrationError ? error.message : 'Não foi possível concluir a operação.', true);
      button.textContent = labels[actionFor(dirty ? null : item)];
      disabled.forEach(el => el.disabled = false);
    } finally {
      busy = false;
    }
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || busy || !alive()) return;
    const target = button.dataset.open;
    if (button.disabled || blockedBy(target)) return;
    if (!['home', 'payments', 'recovery', ...Object.keys(names)].includes(target)) return;
    page = target;
    dirty = false;
    root.replaceChildren();
    render();
  }, { signal });
  root.addEventListener('input', edit, { signal });

  root.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  }, { signal });
  render();
}
