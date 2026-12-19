// =============================================================================
// ZYPAY · KIT DE INTERFACE
// Peças únicas reaproveitadas por todas as telas (main.js, payments/ui.js e
// demais). Antes cada arquivo tinha a sua cópia; agora há uma só.
//
//   1. Ícones ............ ICONS + icon(nome)
//   2. Textos padrão ..... TEXT (botões, avisos e erros repetidos)
//   3. Estados ........... STATES + stateKey() + stateBadge()
//   4. Componentes ....... esc, hexValue, line, button, emptyState
//   5. Feedback .......... feedback() para mensagens dentro de formulários
//
// Regras completas (quando usar cada peça e como escrever os textos):
// GUIA-INTERFACE.md, na raiz do repositório.
// =============================================================================

// -----------------------------------------------------------------------------
// 1. ÍCONES · traço de 1,8 px, cor do texto (currentColor), caixa 24×24.
// -----------------------------------------------------------------------------
export const ICONS = {
  install: '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M12 6v9m-4-4 4 4 4-4m-5 8h2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
  transfer: '<path d="M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5"/>',
  market: '<path d="M3 3v18h18M7 14l4-4 4 4 6-7m-5 0h5v5"/>',
  up: '<path d="M6 18 18 6M6 6h12v12"/>',
  down: '<path d="M18 6 6 18M6 6v12h12"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  list: '<path d="M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 4h6m-6 4h4"/>',
  settings:
    '<path d="M10 3h4l1 3 3 1 3 3-2 2 2 2-3 3-3 1-1 3h-4l-1-3-3-1-3-3 2-2-2-2 3-3 3-1z"/><circle cx="12" cy="12" r="3"/>',
  moon: '<path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  exit: '<path d="M10 4H4v16h6m4-12 4 4-4 4m-5-4h12"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  nfc: '<rect x="3" y="5" width="9" height="14" rx="2"/><path d="M6 16h3m7-8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  qr: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h3v3h-3z"/>',
  code: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  // Símbolo do Pix (Manual de Uso da Marca do Banco Central, página 6) em contorno, no mesmo traço e cor dos demais ícones.
  pix: '<path stroke-width="1.6" transform="translate(1.2 1.2) scale(.9)" d="M6.177 17.513C6.994 17.513 7.761 17.195 8.339 16.618L11.459 13.498C11.678 13.278 12.06 13.279 12.279 13.498L15.411 16.63C15.988 17.207 16.756 17.525 17.572 17.525L18.187 17.525L14.235 21.477C13.001 22.711 11 22.711 9.765 21.477L5.801 17.513ZM17.572 6.475C16.756 6.475 15.988 6.793 15.411 7.37L12.279 10.503C12.054 10.728 11.685 10.729 11.459 10.502L8.339 7.381C7.761 6.805 6.994 6.487 6.177 6.487L5.802 6.487L9.765 2.523C11 1.289 13.001 1.289 14.235 2.523L18.187 6.475ZM2.523 9.765L4.884 7.404L6.178 7.404C6.741 7.404 7.292 7.633 7.69 8.031L10.81 11.151C11.102 11.443 11.486 11.59 11.869 11.59C12.253 11.59 12.636 11.443 12.928 11.152L16.06 8.019C16.458 7.621 17.009 7.393 17.572 7.393L19.105 7.393L21.477 9.765C22.711 10.999 22.711 13.001 21.477 14.235L19.105 16.607L17.572 16.607C17.009 16.607 16.458 16.379 16.06 15.981L12.928 12.849C12.362 12.283 11.375 12.283 10.81 12.849L7.69 15.969C7.292 16.367 6.741 16.596 6.178 16.596L4.884 16.596L2.523 14.235C1.289 13.001 1.289 10.999 2.523 9.765Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  clipboard:
    '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6m-6 4h6"/>',
  back: '<path d="m12 5-7 7 7 7M5 12h14"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff:
    '<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 15 15 0 0 1-4 4M6 6a15 15 0 0 0-4 6s4 7 10 7a12 12 0 0 0 4-1"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  offline: '<path d="m3 3 18 18M3 9a15 15 0 0 1 18 0M7 13a8 8 0 0 1 10 0m-7 4 2-1 2 1m-2 4h.01"/>',
  spinner: '<path d="M12 3a9 9 0 1 1-9 9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  undo: '<path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12"/>'
};
export function icon(name) {
  return `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.circle}</svg>`;
}

// -----------------------------------------------------------------------------
// 2. TEXTOS PADRÃO · o mesmo texto para a mesma situação, em todas as telas.
//    Tom: frases curtas, no presente, sem jargão técnico na janela principal.
//    Detalhes técnicos (hash, motivo do erro) vão só para "Ver logs do erro".
// -----------------------------------------------------------------------------
export const TEXT = {
  back: 'Voltar',
  close: 'Fechar',
  cancel: 'Cancelar',
  copy: 'Copiar',
  copied: 'Copiado.',
  copyFailed: 'Não foi possível copiar. Selecione o texto.',
  processing: 'Processando transferência',
  done: 'Concluído',
  failedTitle: 'Não foi possível concluir',
  failedText: 'A operação não foi concluída. Os detalhes estão em Ver logs do erro.',
  logs: 'Ver logs do erro',
  details: 'Ver detalhes',
  copyLogs: 'Copiar logs',
  logsCopied: 'Copiado',
  logsSelect: 'Selecione e copie o texto acima',
  secretLabel: 'Senha de transações',
  confirmTransfer: 'Confirmar transferência',
  secretText: 'Informe sua senha de transações.',
  transfer: 'Transferir',
  waitDone: 'Aguarde a conclusão da transferência.',
  pdfFailed: 'Não foi possível gerar o comprovante.',
  offline: 'Sem conexão com a internet.'
};

// -----------------------------------------------------------------------------
// 3. ESTADOS · um nome, um ícone e uma cor para cada situação de uma operação.
//    O mesmo selo aparece no Início, no Extrato, no comprovante e em Notificações.
//    A classe CSS é sempre tx-<chave> (selo) e st-<chave> (linha/cartão).
// -----------------------------------------------------------------------------
export const STATES = {
  done: { label: 'Concluído', icon: 'check' },
  pending: { label: 'Em andamento', icon: 'clock' },
  failed: { label: 'Falhou', icon: 'close' },
  expired: { label: 'Prazo encerrado', icon: 'clock' },
  cancelled: { label: 'Cancelado', icon: 'ban' },
  reversed: { label: 'Estornado', icon: 'undo' },
  dispute: { label: 'Em contestação', icon: 'clock' },
  paid: { label: 'PIX informado como pago', icon: 'clock' },
  authorize: { label: 'Aguardando sua aprovação na instituição', icon: 'clock' }
};
export const stateKey = key => (Object.hasOwn(STATES, key) ? key : 'done');
export function stateBadge(key) {
  const k = stateKey(key);
  return `<span class="tx-status tx-${k}">${icon(STATES[k].icon)}${STATES[k].label}</span>`;
}
// Estado de uma ordem do motor de pagamentos (o texto detalhado continua em status()).
export const orderState = o => (o.done ? 'done' : o.failed ? 'failed' : 'pending');

// -----------------------------------------------------------------------------
// 4. COMPONENTES
// -----------------------------------------------------------------------------
// Escapa texto para HTML. Use em todo valor que veio do usuário ou da rede.
// O HTML final ainda passa pelo filtro de pwa/filter.js antes de entrar na tela.
export const esc = s =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

// Endereços e hashes da Celo: encurtados na tela (0x5aE6…E93D), com botão que
// copia o valor inteiro (ação copyText, registrada em main.js).
export const isHex = v => /^0x[0-9a-fA-F]{40,}$/.test(String(v));
export function hexValue(v) {
  if (!isHex(v)) return esc(v);
  return `<span class="hex-value" title="${v}">${v.slice(0, 6)}…${v.slice(-4)}</span><button type="button" class="copy-mini" data-action="copyText|${v}" aria-label="${TEXT.copy} ${v}">${icon('copy')}</button>`;
}

// Linha rótulo/valor do Conferir e do comprovante.
export const line = (label, value) =>
  `<div class="review-line"><span>${esc(label)}</span><b class="receipt-value">${hexValue(value)}</b></div>`;

// Botão de ação. Estilos: primary (ação principal, um por tela), secondary, link.
export const button = (action, title, style = 'primary') =>
  `<button type="button" class="${style}" data-action="${action}">${title}</button>`;

// Lista vazia ou carregando: ícone, título e uma frase.
export const emptyState = (name, title, description) =>
  `<div class="list-empty" role="status"><span class="bubble" aria-hidden="true">${icon(name)}</span><strong>${title}</strong><small>${description}</small></div>`;

// -----------------------------------------------------------------------------
// 5. FEEDBACK DENTRO DE FORMULÁRIOS
//    Mensagem no próprio formulário: verde (ok) ou vermelha (erro).
//    Os outros tipos de feedback ficam em main.js (toast e janela de confirmação)
//    e em payments/ui.js (janela de processamento). Veja GUIA-INTERFACE.md.
// -----------------------------------------------------------------------------
export function feedback(el, message, ok = true) {
  if (!el) return;
  el.className = ok ? 'hint ok' : 'error';
  el.textContent = message;
}

// -----------------------------------------------------------------------------
// 6. ESQUELETO DE FLUXO · toda etapa de Pagar, Receber, PIX e Conta segue:
//      [‹ Voltar]  →  cartão (section.panel) com título h2, frase curta,
//      conteúdo/formulário, botão principal e, por último, a área de erro.
//    flow() monta isso; quem chama só informa o destino do Voltar e o miolo.
// -----------------------------------------------------------------------------
export const backLink = action =>
  `<button class="link back" data-action="${action}">${icon('back')} ${TEXT.back}</button>`;
export const flow = (backAction, body, panelClass = '') =>
  backLink(backAction) + `<section class="panel${panelClass ? ' ' + panelClass : ''}">${body}</section>`;
