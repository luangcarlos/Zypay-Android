import { check, credentials, IntegrationError, names, payments, providerIds } from './providers.js';
import { accessStore, maintenanceLock } from './store.js';
import { trustedRoutes } from '../p2p/trust.js';
import { asaasAvailable } from '../p2p/app.js';

const period = 15 * 60 * 1000;
const stale = 'A integração mudou em outra aba. Abra o serviço novamente.';

export async function overview(owner) {
  const routes=await trustedRoutes(owner);
  return accessStore(owner, state => {
    const view = {};
    for (const id of providerIds) {
      if (!state[id]) continue;
      if (state[id].environment === 'sandbox' || (id === 'asaas' && !state[id].bootstrap)) continue;
      const { phase, issue, revision, checked } = state[id];
      view[id] = { phase, issue, revision, checked };
      if (id==='asaas') {
        view[id].bootstrap=state[id].bootstrap;
        if (!routes.includes(state[id].bootstrap)) view[id].issue='trust';
      }
    }
    return view;
  });
}

export async function hasPaymentLink(owner) {
  const view = await overview(owner);
  if (view.woovi?.phase==='connected' && !view.woovi.issue) return true;
  return view.asaas?.phase==='connected' && !view.asaas.issue && asaasAvailable(view.asaas.bootstrap,owner);
}

function canConnect(state, id) {
  if (!payments.includes(id)) return;
  const other = payments.find(p => p !== id && state[p]?.environment !== 'sandbox' && (p !== 'asaas' || state[p]?.bootstrap) && state[p]?.phase === 'connected');
  if (other) throw new IntegrationError(`Cancele a conexão com ${names[other]} antes de conectar ${names[id]}.`);
}

export async function perform(owner, id, revision, action, fields, signal) {
  if (!providerIds.includes(id)) throw new IntegrationError('Serviço desconhecido.');
  const routes=id==='asaas' && action!=='disconnect'?await trustedRoutes(owner):[];
  const host=fields.bootstrap || routes[0];
  function current(state) {
    signal.throwIfAborted();
    let item = state[id];
    if (id==='asaas' && action!=='disconnect' && !routes.includes(action==='save'?host:item?.bootstrap))
      throw new IntegrationError('Autorize o endereço do Asaas na Rede P2P.');
    if (item?.environment === 'sandbox' || (id === 'asaas' && !item?.bootstrap)) item = undefined;
    if (item?.revision !== revision) throw new IntegrationError(stale);
    if (action !== 'disconnect') canConnect(state, id);
    return item;
  }
  if (action === 'save' || action === 'disconnect') {
    return accessStore(owner, state => {
      const item = current(state);
      if (action === 'disconnect' && item?.phase === 'connected') {
        state[id] = { ...item, phase: 'saved', issue: null, revision: crypto.randomUUID() };
      } else if (action === 'save' && (item?.phase !== 'connected' || item.issue)) {
        if (id==='asaas' && item?.bootstrap && host!==item.bootstrap && !fields.token?.trim())
          throw new IntegrationError('Digite a chave novamente para vinculá-la a outro endereço.');
        state[id] = { ...credentials(id, {...fields,bootstrap:host}, item), phase: 'saved', revision: crypto.randomUUID() };
      } else throw new IntegrationError(stale);
    }, true);
  }

  const required = { test: 'saved', connect: 'tested', health: 'connected' };
  const item = await accessStore(owner, current);
  if (!item || !Object.hasOwn(required, action) || item.phase !== required[action]) {
    throw new IntegrationError(stale);
  }
  const issue = await check(id, item, signal,owner);
  await accessStore(owner, state => {
    const latest = current(state);
    const temporary = ['bootstrap', 'unavailable', 'timeout', 'limit'].includes(issue);
    let phase = action === 'test' ? 'tested' : 'connected';
    if (issue && !(action === 'health' && temporary)) phase = 'saved';
    state[id] = { ...latest, issue, phase, checked: Date.now(), revision: crypto.randomUUID() };
  }, true);
}

// Só faz consultas de leitura. Não publica credenciais, respostas ou dados
// financeiros no canal entre abas. O bloqueio por inatividade mantém esta tarefa.
let background;
export function stopChecks() {
  background?.abort();
  background = undefined;
}
export function startChecks(owner) {
  stopChecks();
  const controller = background = new AbortController();
  const { signal } = controller;
  async function refresh(force = false) {
    if (signal.aborted || !navigator.onLine) return;
    try {
      await navigator.locks.request(maintenanceLock(owner), { ifAvailable: true }, async lock => {
        if (!lock || signal.aborted) return;
        const view = await overview(owner);
        for (const [id, item] of Object.entries(view)) {
          if (item.phase !== 'connected' || signal.aborted) continue;
          if (!force && Date.now() - item.checked < (id==='asaas' && item.issue==='bootstrap'?30000:period)) continue;
          // Um cancelamento concorrente não deve impedir a verificação do outro serviço.
          await perform(owner, id, item.revision, 'health', {}, signal).catch(() => {});
        }
      });
    } catch {
      // Uma alteração concorrente, saída ou armazenamento indisponível interrompe este ciclo.
    }
  }
  const timer = setInterval(() => refresh(), 30000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  window.addEventListener('online', () => refresh(true), { signal });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  }, { signal });
  refresh();
}
