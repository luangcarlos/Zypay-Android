import { asaasAvailable, asaasRequest } from '../p2p/app.js';
import {readJSON} from '../payments/response.js';
export const names = Object.freeze({ woovi: 'Woovi', asaas: 'Asaas', textbee: 'TextBee' });
export const payments = ['woovi', 'asaas'];
export const providerIds = [...payments, 'textbee'];

export class IntegrationError extends Error {}

export function credentials(id, input, previous) {
  const token = input.token.trim() || previous?.token;
  if (!token || !/^[!-~]{1,4096}$/.test(token)) {
    throw new IntegrationError(id === 'woovi' ? 'Informe um AppID válido.' : 'Informe uma chave de API válida.');
  }
  if (id === 'textbee') {
    const device = input.device?.trim() || previous?.device;
    return { token, device: device || '' };
  }
  return id === 'asaas' ? {token, bootstrap: input.bootstrap} : {token};
}

async function checkAsaas(url, token, options, signal, owner) {
  if (await asaasAvailable(url,owner,signal)) {
    signal.throwIfAborted();
    const post = { ...options, method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json' } };
    try {
      const request = await asaasRequest(url, url, token,undefined,owner);
      if (!request) return 'bootstrap';
      const response = await fetch(url, { ...post, body: request.body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]) });
      if (response.status === 429) return 'limit';
      if ([400, 401, 403].includes(response.status)) return 'denied';
      if (!response.ok) return 'bootstrap';
      const data = await readJSON(response,65536);
      if (data.service === 'asaas' && data.nonce === request.nonce && data.ok === true) return null;
    } catch {
      signal.throwIfAborted();
    }
  }
  return 'bootstrap';
}

// Nenhum dado da resposta bruta passa para a interface ou para o armazenamento.
export async function check(id, config, signal,owner) {
  const { token, device, bootstrap } = config;
  const options = { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', signal, headers: { Accept: 'application/json' } };
  let url;
  if (id === 'woovi') {
    url = 'https://api.woovi.com/api/v1/company';
    options.headers.Authorization = token;
  } else if (id === 'asaas') {
    return checkAsaas(bootstrap, token, options, signal,owner);
  } else if (id === 'textbee') {
    if (!device || /\s/.test(device)) return 'device';
    url = 'https://api.textbee.dev/api/v1/gateway/devices';
    options.headers['x-api-key'] = token;
  } else {
    throw new IntegrationError('Serviço desconhecido.');
  }

  const timeout = AbortSignal.timeout(14000);
  options.signal = AbortSignal.any([timeout, signal]);
  try {
    const response = await fetch(url, options);
    if ([400, 401, 403].includes(response.status)) return 'denied';
    if (response.status === 429) return 'limit';
    if (!response.ok) return 'unavailable';
    const data = await readJSON(response,1048576);
    if (!data || data.error || data.errors?.length) return 'invalid';
    if (id === 'woovi') {
      return data.company && typeof data.company === 'object' && !Array.isArray(data.company) &&
        Object.keys(data.company).length ? null : 'invalid';
    }
    if (!Array.isArray(data.data)) return 'invalid';
    const phone = data.data.find(item => item?._id?.toLowerCase() === device.toLowerCase());
    if (!phone) return 'missing';
    if (phone.enabled !== true) return 'disabled';
    return null;
  } catch (error) {
    if (signal.aborted) throw error;
    return timeout.aborted ? 'timeout' : 'unavailable';
  }
}

export function explain(id, code) {
  if (code==='trust') return 'Autorize o bootstrap vinculado à chave do Asaas na Rede P2P.';
  const messages = {
    device: 'Informe o ID do dispositivo TextBee e salve novamente para testar.',
    bootstrap: 'Bootstrap do Asaas indisponível. Negociações suspensas até a reconexão.',
    denied: id === 'asaas' ? 'Acesso recusado. Verifique a chave,  a permissão ACCOUNT_INFO:READ.'
      : id === 'woovi' ? 'Acesso recusado. Confira o AppID,  a permissão de consulta da empresa.'
      : 'Acesso recusado. Confira a chave de API do TextBee.',
    limit: 'O serviço limitou as consultas. Aguarde antes de tentar novamente.',
    missing: 'Dispositivo não encontrado nesta conta TextBee. Confira o ID.',
    disabled: 'O dispositivo está desativado no TextBee. Ative-o no aplicativo do telefone.',
    invalid: 'Resposta inesperada da API. Tente novamente.',
    timeout: 'Tempo de conexão esgotado. Tente novamente.',
    unavailable: 'Não foi possível consultar a API. Verifique a rede e tente novamente.'
  };
  return messages[code] || '';
}
