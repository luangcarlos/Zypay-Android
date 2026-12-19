// ZYPAY · FILTRO DE DADOS
// Carregado antes de qualquer outro script (index.php e app.js). Três camadas:
//  1. Saída para a tela: todo HTML montado pelo app passa por sanitize() antes de entrar
//     no DOM (Trusted Types onde o navegador suporta; nos demais, innerHTML e
//     insertAdjacentHTML são filtrados do mesmo jeito). Remove scripts, quadros,
//     estilos injetados (<style>, <link>, url()/expression() em style=) e eventos on*.
//  2. Rede: inbound() confere todo dado recebido de outro nó ou do bootstrap e
//     outbound() confere o que sai, antes da cifragem. Bloqueia caracteres de controle,
//     inversões bidirecionais (texto que se disfarça na tela), surrogates soltos e
//     chaves que poluem protótipos.
//  3. Digitação: campos de texto descartam esses mesmos caracteres ao digitar ou colar.
// Funciona também no Node (testes), onde só a camada 2 se aplica.

const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const FORBIDDEN_ALL = new RegExp(FORBIDDEN.source, 'g');
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Confere um valor JSON inteiro. Devolve o próprio valor ou lança erro.
function inspect(value, message, depth = 0) {
  if (depth > 32) throw Error(message);
  if (typeof value === 'string') {
    if (FORBIDDEN.test(value)) throw Error(message);
  } else if (Array.isArray(value)) {
    for (const item of value) inspect(item, message, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (BAD_KEYS.has(key) || FORBIDDEN.test(key)) throw Error(message);
      inspect(value[key], message, depth + 1);
    }
  }
  return value;
}
export const inbound = value => inspect(value, 'Dados recebidos bloqueados pelo filtro de segurança.');
export const outbound = value => inspect(value, 'Dados com caracteres não permitidos. Revise o texto e tente de novo.');
// Remove os caracteres bloqueados de um texto digitado (não altera dados assinados).
export const cleanText = text => String(text).replace(FORBIDDEN_ALL, '');

// Escapa texto para HTML, inclusive aspas simples.
export const escapeHtml = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

// ---------------------------------------------------------------------------
// Camada 1: HTML que vai para a tela
// ---------------------------------------------------------------------------
const BAD_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'meta',
  'link', 'style', 'noscript', 'portal', 'template', 'set', 'animate', 'animatemotion', 'animatetransform',
  'foreignobject', 'handler', 'listener', 'xml', 'xss']);
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'cite',
  'data', 'ping', 'srcset', 'codebase', 'manifest', 'lowsrc', 'dynsrc']);
const SAFE_DATA = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i;
const BAD_CSS = /url\s*\(|expression\s*\(|@import|behaviou?r\s*:|-moz-binding|javascript:|\\/i;

export function safeUrl(value, image = false) {
  const v = String(value).replace(/[\u0000-\u0020\u007F-\u009F]/g, '').toLowerCase();
  if (SAFE_DATA.test(String(value).trim())) return image;
  if (v.startsWith('blob:')) return image;
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(v);
  return !scheme || ['http', 'https', 'mailto', 'tel'].includes(scheme[1]);
}

function scrub(root) {
  const walker = root.ownerDocument.createTreeWalker(root, 1);
  const remove = [];
  for (let el = walker.nextNode(); el; el = walker.nextNode()) {
    if (BAD_TAGS.has(el.localName.toLowerCase())) { remove.push(el); continue; }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const image = el.localName === 'img' && name === 'src';
      if (name.startsWith('on') || name === 'srcdoc' || name === 'is' ||
          (URL_ATTRS.has(name) && !safeUrl(attr.value, image)) ||
          (name === 'style' && BAD_CSS.test(attr.value)))
        el.removeAttribute(attr.name);
    }
  }
  for (const el of remove) el.remove();
}

const hasDom = typeof document !== 'undefined' && typeof document.createElement === 'function';
let raw = null;
let setInner = null;
export function sanitize(html) {
  if (!hasDom) return String(html);
  const template = document.createElement('template');
  const text = String(html);
  if (raw) template.innerHTML = raw.createHTML(text);
  else if (setInner) setInner.call(template, text);
  else template.innerHTML = text;
  scrub(template.content);
  // A serialização de template.innerHTML não passa de novo pelo filtro.
  return template.innerHTML;
}

function sameOrigin(url) {
  try {
    const u = new URL(String(url), document.baseURI);
    return (u.protocol === 'blob:' ? new URL(u.pathname).origin : u.origin) === location.origin;
  } catch { return false; }
}

if (hasDom && !window.__zypayFilter) {
  window.__zypayFilter = true;
  const tt = window.trustedTypes;
  if (tt?.createPolicy) {
    raw = tt.createPolicy('zypay-raw', { createHTML: s => s });
    tt.createPolicy('default', {
      createHTML: s => sanitize(s),
      // Workers e service worker: só arquivos do próprio aplicativo.
      createScriptURL: s => (sameOrigin(s) ? s : null),
      createScript: () => null
    });
  } else {
    // Navegadores sem Trusted Types: o mesmo filtro nos pontos de entrada de HTML.
    const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    setInner = inner.set;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      ...inner, set(value) { inner.set.call(this, this instanceof HTMLTemplateElement ? value : sanitize(value)); }
    });
    const adjacent = Element.prototype.insertAdjacentHTML;
    Element.prototype.insertAdjacentHTML = function (where, value) { return adjacent.call(this, where, sanitize(value)); };
  }
  // Camada 3: digitação e colagem.
  document.addEventListener('input', event => {
    const el = event.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.type === 'password') return;
    if (!FORBIDDEN.test(el.value)) return;
    const at = el.selectionStart;
    const before = el.value.length;
    el.value = cleanText(el.value);
    if (at != null) try { el.setSelectionRange(at - (before - el.value.length), at - (before - el.value.length)); } catch {}
  }, true);
}
