export const primary = 'https://app.zypay.com.br/p2p/bootstrap.php';
export const android = new URL(import.meta.url).origin==='https://appassets.androidplatform.net';
export const installation = android ? primary : new URL('./bootstrap.php', import.meta.url).href;
export const seeds = [installation];
// Somente para retirar endereços antigos de preferências, backups e anúncios.
export const retired = value => /^https?:\/\/(?:zypay\.loan|wordpress1797367664840\.app\.runonflux\.io)(?:[:/]|$)/i.test(value);
// Origens HTTPS adicionais que podem ser descobertas automaticamente pelos pares.
export const trustedOrigins = [];
export const loopback = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);
// O que determina a necessidade de STUN é a rota dos nós, não a origem da interface.
export function iceServers(local,remote) {
  if ([local,remote].every(url=>url && loopback(new URL(url).hostname))) return [];
  return [{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun.cloudflare.com:3478'}];
}
