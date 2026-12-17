import {localRelease} from '../payments/release.js';
import {android} from '../p2p/config.js';

window.addEventListener('beforeinstallprompt',event=>event.preventDefault());

export async function startPWA() {
  if (android || !isSecureContext || !navigator.serviceWorker || navigator.serviceWorker.controller) return;
  try {
    const build=await localRelease();
    await navigator.serviceWorker.register(new URL('../service-worker.js?build='+build,import.meta.url),
      {type:'module',updateViaCache:'none'});
  } catch {
    // O navegador pode bloquear o armazenamento ou a instalação em modo privado.
    console.warn('Não foi possível preparar o Zypay para uso offline.');
  }
}

export function browserMode() {
  return !android && !navigator.standalone && !document.referrer.startsWith('android-app://') &&
    !['standalone','minimal-ui','fullscreen','window-controls-overlay'].some(mode=>matchMedia('(display-mode: '+mode+')').matches);
}

export function androidDownload(build) {
  if (!/^[a-f0-9]{64}$/.test(build)) throw Error('Versão inválida.');
  return 'https://github.com/luangcarlos/Zypay-Android/releases/download/teste-'+build.slice(0,12)+'/Zypay.apk';
}

export async function installApp(toast) {
  if (!browserMode()) return;
  try {
    const url=androidDownload(await localRelease());
    const link=document.createElement('a');
    link.href=url;
    link.rel='noreferrer noopener';
    link.referrerPolicy='no-referrer';
    link.click();
  } catch {toast('Não foi possível iniciar o download do APK.',false);}
}
