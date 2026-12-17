import { Network } from './network.js';
import { openStore, name, signingContext } from './store.js';
import { endpoint } from './bootstrap.js';
import { primary } from './config.js';
import { trustedRoutes } from './trust.js';
import { jsonPayload } from './messages.js';
import { readJSON } from '../payments/response.js';

import { signedRequest, advertise } from './protocol.js';

// A instituição usa exclusivamente o endereço autorizado ao salvar a credencial.
export async function paymentRoutes(saved,owner) {
  const trusted=await trustedRoutes(owner);
  return trusted.includes(saved) && endpoint(saved)===saved ? [saved] : [];
}

// Consulta sem credenciais. Não depende de qual servidor atende a sessão P2P.
export async function asaasAvailable(saved,owner,signal) {
  if (!(await paymentRoutes(saved,owner)).length) return false;
  const probe=crypto.randomUUID();
  const timeout=AbortSignal.timeout(4000);
  try {
    const response=await fetch(saved,{method:'POST',body:JSON.stringify({probe}),
      headers:{'Content-Type':'application/json'},credentials:'omit',redirect:'error',
      cache:'no-store',referrerPolicy:'no-referrer',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if (!response.ok) return false;
    const info=await readJSON(response,4096);
    return info.service==='zypay2-p2p-v2' && info.endpoint===saved && info.probe===probe && info.asaas===true;
  } catch {signal?.throwIfAborted();return false;}
}

export async function asaasRequest(saved, url, token, pix, owner) {
  if (!(await paymentRoutes(saved,owner)).includes(url) || endpoint(url) !== url) return null;
  const { identity } = await signingContext();
  if (identity?.id !== snapshot.id) return null;
  return signedRequest(identity, url, {
    action: pix ? 'asaas-pix' : 'asaas-status', session: crypto.randomUUID(), card: await advertise(identity, url), token, pix
  });
}

const byId = id => document.getElementById(id);
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
let node, controller, release, draft, lastPreferred;
let snapshot = { status: 'offline', enabled: false, host: primary, preferred: primary, connected: [], assisted: [], onlinePeers: [], active: [], registered: 0, bootstraps: [], logs: [] };
const statusText = { online: 'Bootstrap conectado', connecting: 'Conectando ao bootstrap…', offline: 'Bootstrap desconectado' };

function render() {
  if (byId('accountNode') && snapshot.id) byId('accountNode').textContent=snapshot.id;
  if (lastPreferred!==snapshot.preferred) {
    lastPreferred=snapshot.preferred;
    window.dispatchEvent(new Event('zy-trust'));
  }
  if (!byId('p2pState')) return;
  const { status, enabled, host, bootstraps, registered, connected, logs } = snapshot;
  byId('p2pState').textContent = status === 'online' && host !== snapshot.preferred ? 'Bootstrap alternativo conectado' : statusText[status];
  byId('p2pState').title = host;
  byId('p2pDot').classList.toggle('online', status === 'online');
  byId('p2pBoot').textContent = bootstraps.length;
  byId('p2pRegistered').textContent = registered;
  const assisted = snapshot.assisted?.length || 0;
  byId('p2pConnected').textContent = connected.length + assisted;
  const availability=byId('p2pAvailability');
  if (availability) {
    const count=snapshot.active.length;
    const detail=assisted && !connected.length?' Sessão cifrada de ponta a ponta.':
      !connected.length && count && status==='online'?' Verificando conexão com os outros nós…':'';
    const text='Nós ativos agora: '+count+' · WebRTC direto: '+connected.length+' · Via bootstrap: '+assisted+'.'+detail;
    if (availability.textContent!==text) availability.textContent=text;
  }
  byId('p2pConnect').textContent = draft !== undefined ? 'Salvar padrão e conectar' : enabled ? 'Desconectar bootstrap' : 'Conectar ao bootstrap';
  byId('p2pSend').disabled = !connected.length && !(status === 'online' && snapshot.active.length);
  const input = byId('p2pHost');
  if (byId('asaasTrust')) byId('asaasTrust').hidden=draft!==undefined;
  if (document.activeElement !== input) input.value = draft ?? snapshot.preferred;
  const log = byId('p2pLogs'), text = logs.join('\n') || 'Nenhum evento registrado.';
  if (text !== log.textContent) {
    log.textContent = text;
    log.scrollTop = log.scrollHeight;
  }
}

function publish(state) {
  snapshot = state;
  render();
  channel?.postMessage({ state });
}

function command(action, url) {
  if (node) node.command(action, url);
  else channel?.postMessage({ action, url });
}

// As abas espelho enviam pela mesma identidade. O conteúdo não entra nos logs.
const requests = new Map();
const listeners = new Set();
function notify(message) {
  for (const handler of listeners) {
    try { handler(structuredClone(message)); }
    catch (e) { console.error('Falha ao processar mensagem P2P.', e); }
  }
}

export const preferPeer = id => command('preferPeer', id);
export const sendDirect = (to, value) => send(to, value, true);
export const sendPeer = (to, value) => send(to, value, 'session');
async function send(to, value, direct = false) {
  const payload = jsonPayload(value);
  if (node && direct==='session' && !node.links.get(to)?.ready) return node.sessions.send(to,payload);
  if (node) return direct ? node.messages.direct(to, payload) : node.messages.send(to, { kind: 'data', payload });
  if (!channel || !snapshot.id || requests.size >= 32) throw Error('Rede P2P indisponível ou ocupada.');
  return new Promise((resolve, reject) => {
    const request = crypto.randomUUID();
    const timer = setTimeout(() => {
      requests.delete(request);
      reject(Error('A aba responsável não confirmou a entrega.'));
    }, 40000);
    requests.set(request, { resolve, reject, timer });
    channel.postMessage({ request, to, payload, direct });
  });
}

if (channel) channel.onmessage = async ({ data }) => {
  if (data.incoming) {
    notify(data.incoming);
  } else if (data.reply) {
    const task = requests.get(data.reply);
    if (!task) return;
    requests.delete(data.reply);
    clearTimeout(task.timer);
    if (data.error) task.reject(Error(data.error));
    else task.resolve(data.receipt);
  } else if (data.request && node) {
    try {
      const receipt = await send(data.to, data.payload, data.direct);
      channel.postMessage({ reply: data.request, receipt });
    } catch (e) {
      channel.postMessage({ reply: data.request, error: e.message });
    }
  } else if (node) {
    if (data.action === 'status') node.changed();
    else if (data.action) node.command(data.action, data.url);
  } else if (data.state) {
    snapshot = data.state;
    render();
  }
};

export { render };
export const clearDraft = () => { draft = undefined; };
export const edit = value => {
  byId('p2pHost').setCustomValidity('');
  draft = value.trim() === snapshot.preferred ? undefined : value.trim();
  render();
};
export const connect = () => {
  const target = draft ?? snapshot.preferred;
  if (!endpoint(target)) {
    const input = byId('p2pHost');
    input.setCustomValidity('Informe uma URL HTTPS de bootstrap.php ou localhost para testes.');
    input.reportValidity();
    return;
  }
  const action = snapshot.enabled && draft === undefined ? 'disconnect' : 'connect';
  draft = undefined;
  command(action, target);
};
export const sendTest = () => command('send');
export const clearLogs = () => command('clear');
export const testCelo = async () => {
  const out = byId('celoResult'), button = byId('celoTest');
  if (!out || button?.disabled) return;
  button.disabled = true;
  out.textContent = 'Consultando os servidores da Celo…';
  try {
    const { diagnose } = await import('../payments/rpc.js');
    const rows = await diagnose();
    const ok = rows.filter(r => r.ok);
    const blocks = ok.map(r => r.block);
    out.textContent = rows.map(r => new URL(r.url).hostname + ': ' + (r.ok ? 'OK, bloco ' + r.block + ', ' + r.ms + ' ms' :
      r.chain ? 'rede errada (' + r.chain + ')' : 'ERRO, ' + r.error)).join('\n') + '\n\n' +
      (ok.length >= 2 ? 'Pagamentos podem ser conferidos (' + ok.length + ' de 3 servidores).' +
        (Math.max(...blocks) - Math.min(...blocks) > 5 ? ' Os servidores estão em alturas diferentes; aguarde alguns segundos.' : '') :
        'Menos de 2 servidores responderam. Pagamentos ficam bloqueados nesta rede. Troque entre Wi-Fi e dados móveis ou desative VPN, bloqueador e DNS privado.');
  } catch (err) {
    out.textContent = 'Não foi possível testar: ' + (err?.message || err);
  } finally { button.disabled = false; }
};
export const copyLogs = async () => {
  const status = byId('p2pCopyStatus');
  try {
    await navigator.clipboard.writeText(snapshot.logs.join('\n'));
    status.textContent = 'Logs copiados.';
  } catch {
    status.textContent = 'Não foi possível copiar automaticamente. Selecione o texto dos logs.';
  }
};
window.ZypayP2P = Object.freeze({
  getState: () => structuredClone(snapshot),
  send,
  onMessage(handler) {
    if (typeof handler !== 'function') throw TypeError('Informe uma função para receber mensagens.');
    listeners.add(handler);
    return () => listeners.delete(handler);
  }
});

let restoring=false;
async function start() {
  if (controller || restoring) return;
  const current = controller = new AbortController();
  try {
    if (!isSecureContext || !crypto.subtle || !globalThis.indexedDB || !navigator.locks)
      throw Error('Abra em HTTPS ou localhost com IndexedDB disponível.');
    channel?.postMessage({ action: 'status' });
    const { signal } = current;
    await navigator.locks.request(name, { signal }, async () => {
      const store = await openStore();
      if (signal.aborted) return store.close();
      try {
        node = new Network(store, publish, incoming => {
          channel?.postMessage({ incoming });
          notify(incoming);
        });
        node.start();
        await new Promise(resolve => { release = resolve; });
      } finally {
        if (node) node.close();
        else store.close();
        node = release = null;
      }
    });
  } catch (e) {
    if (current.signal.aborted) return;
    snapshot = { ...snapshot, status: 'offline', enabled: false, connected: [], logs: ['Rede P2P indisponível. ' + e.message] };
    render();
  } finally {
    if (controller === current) controller = null;
  }
}

function suspend() {
  controller?.abort();
  controller = null;
  release?.();
}

export async function offlineRestore(fn) {
  if (restoring) throw Error('Já existe uma importação em andamento.');
  restoring=true;
  suspend();
  try {
    return await navigator.locks.request(name,{signal:AbortSignal.timeout(3500)},fn);
  } catch(err) {
    if (err.name==='TimeoutError') throw Error('Feche as outras abas do Zypay antes de importar.');
    throw err;
  } finally {restoring=false;start();}
}

window.addEventListener('pagehide', suspend);
document.addEventListener('freeze', suspend);
window.addEventListener('pageshow', start);
document.addEventListener('resume', start);
window.addEventListener('online', () => command('wake'));
navigator.connection?.addEventListener?.('change',()=>command('wake'));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { start(); command('wake'); }
});
start();
