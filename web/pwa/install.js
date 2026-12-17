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

const releases='https://github.com/luangcarlos/Zypay-Android/releases';
const api='https://api.github.com/repos/luangcarlos/Zypay-Android/releases';

export function androidDownload(build) {
  if (!/^[a-f0-9]{64}$/.test(build)) throw Error('Versão inválida.');
  return releases+'/download/teste-'+build.slice(0,12)+'/Zypay.apk';
}

function apk(release) {
  if (!release || release.draft) return;
  const url=release.assets?.find(a=>a.name==='Zypay.apk')?.browser_download_url;
  if (typeof url==='string' && url.startsWith(releases+'/download/') && url.endsWith('/Zypay.apk')) return url;
}

async function github(path) {
  const res=await fetch(api+path,{headers:{Accept:'application/vnd.github+json'},referrerPolicy:'no-referrer',
    credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000)});
  if (res.status===404) return;
  if (!res.ok) throw Error('GitHub indisponível.');
  return res.json();
}

// O APK publicado nem sempre acompanha a versão exata da PWA: usa a mesma versão quando existe
// e, senão, o APK mais recente publicado. Sem acesso à API, abre a página de versões.
export async function resolveDownload(build) {
  const exact=androidDownload(build);
  try {
    const same=apk(await github('/tags/'+exact.split('/').at(-2)));
    if (same) return same;
    const list=await github('?per_page=30');
    const latest=(Array.isArray(list)?list:[]).filter(r=>apk(r))
      .sort((a,b)=>Date.parse(b.published_at||b.created_at)-Date.parse(a.published_at||a.created_at))[0];
    return apk(latest) || releases;
  } catch {return releases;}
}

export async function installApp(toast) {
  if (!browserMode()) return;
  try {
    const url=await resolveDownload(await localRelease());
    const link=document.createElement('a');
    link.href=url;
    link.rel='noreferrer noopener';
    link.referrerPolicy='no-referrer';
    if (url===releases) link.target='_blank';
    link.click();
  } catch {toast('Não foi possível iniciar o download do APK.',false);}
}
