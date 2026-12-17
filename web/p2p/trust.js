import { primary,seeds } from './config.js';
import {endpoint} from './bootstrap.js';
function eligible() {
  const {preferred,manual=[]}=window.ZypayP2P.getState();
  return [...new Set([preferred,primary,...manual,...seeds])].filter(url=>url && endpoint(url)===url);
}

const name='Zypay2-Asaas-Trust:'+new URL('../',import.meta.url).pathname.toLowerCase();
const channel=typeof BroadcastChannel==='function' ? new BroadcastChannel(name) : null;
const notify=()=>window.dispatchEvent(new Event('zy-trust'));
if (channel) channel.onmessage=notify;
function result(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function access(owner,change) {
  if (!/^\d{12}$/.test(owner)) return [];
  const open=indexedDB.open(name,1);
  open.onupgradeneeded=()=>open.result.createObjectStore('trusted');
  const db=await result(open);
  try {
    const tx=db.transaction('trusted',change?'readwrite':'readonly');
    const store=tx.objectStore('trusted');
    const saved=await result(store.get(owner));
    const urls=new Map(saved?.version===3?saved.grants:[]);
    if (change) {
      if (change.enabled) urls.set(change.url,change.proof);
      else urls.delete(change.url);
      store.put({version:3,grants:[...urls]},owner);
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      channel?.postMessage(owner);
      notify();
    }
    if (!urls.size || change) return [];
    const {checkedGrants}=await import('../auth/accounts.js');
    const allowed=eligible();
    return checkedGrants(owner,[...urls].filter(([url])=>allowed.includes(url)));
  } finally { db.close(); }
}
export const trustedRoutes=owner=>access(owner).catch(()=>[]);
// Para o backup: as autorizações com a assinatura, sem filtrar pelos endereços
// salvos nesta instalação (o filtro volta a valer em quem restaurar).
async function grantsOf(owner,entries) {
  const {checkedGrants}=await import('../auth/accounts.js');
  const list=entries.filter(([url,proof])=>typeof url==='string' && endpoint(url)===url && typeof proof==='string').slice(0,64);
  const valid=new Set(await checkedGrants(owner,list));
  return list.filter(([url])=>valid.has(url));
}
async function stored(owner,change) {
  if (!/^\d{12}$/.test(owner)) return [];
  const open=indexedDB.open(name,1);
  open.onupgradeneeded=()=>open.result.createObjectStore('trusted');
  const db=await result(open);
  try {
    const tx=db.transaction('trusted',change?'readwrite':'readonly');
    const store=tx.objectStore('trusted');
    const saved=await result(store.get(owner));
    const urls=new Map(saved?.version===3?saved.grants:[]);
    if (change) {
      for (const [url,proof] of change) urls.set(url,proof);
      store.put({version:3,grants:[...urls]},owner);
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      channel?.postMessage(owner);
      notify();
    }
    return [...urls];
  } finally { db.close(); }
}
export const trustedGrants=owner=>stored(owner).then(entries=>grantsOf(owner,entries)).catch(()=>[]);
export async function restoreGrants(owner,entries) {
  const valid=await grantsOf(owner,entries);
  if (valid.length) await stored(owner,valid);
  return valid.length;
}
export async function trustRoute(account,url,enabled,password,second,active=()=>true) {
  let proof;
  if (enabled) {
    const {authenticate}=await import('../auth/accounts.js');
    proof=await authenticate(account,password,second,url);
  }
  if (!active() || !eligible().includes(url)) throw Error('Salve o endereço antes de autorizar.');
  await access(account.id,{url,enabled,proof});
}
export async function trustPanel(account,confirm) {
  const owner=account?.id;
  const root=document.getElementById('asaasTrust');
  if (!root || !owner) return;
  const {preferred}=window.ZypayP2P.getState();
  const urls=await trustedRoutes(owner);
  if (!root.isConnected || preferred!==window.ZypayP2P.getState().preferred) return;
  root.replaceChildren();
  for (const [index,url] of eligible().entries()) {
    const label=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';
    box.id=url===preferred?'trustPreferred':url===primary?'trustPrimary':'trustServer'+index;
    box.style.cssText='width:auto;height:auto;margin-right:8px;accent-color:var(--primary)';
    box.checked=urls.includes(url);
    box.onchange=async()=>{
      box.disabled=true;
      try {
        if (!box.checked) await trustRoute(account,url,false);
        else if (!await confirm(account,url,(password,second,active)=>trustRoute(account,url,true,password,second,active))) {
          box.checked=false;
          box.disabled=false;
        }
      }
      catch {box.checked=!box.checked;box.disabled=false;}
    };
    label.append(box,'Confio neste bootstrap');
    const address=document.createElement('small');
    address.style.overflowWrap='anywhere';
    address.textContent=url;
    root.append(label,address);
  }
}
