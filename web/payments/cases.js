import { sendPeer } from '../p2p/app.js';
import { validateReport } from './journal.js';
const name='Zypay2-Public:'+new URL('../',import.meta.url).pathname.toLowerCase();
const id=d=>[d.node,d.other,d.id].join('/');
function read(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function open() {
  const req=indexedDB.open(name,1);
  req.onupgradeneeded=()=>req.result.createObjectStore('reports',{keyPath:'id'});
  return read(req);
}
export async function cacheReport(report) {
  const d=await validateReport(report);
  if (!d.details) return;
  const db=await open();
  try {
    const tx=db.transaction('reports','readwrite');
    const store=tx.objectStore('reports');
    store.put({id:id(d),report});
    if (await read(store.count())>512) {
      const all=await read(store.getAll());
      all.sort((a,b)=>a.report.notice.data.details.at-b.report.notice.data.details.at);
      store.delete(all[0].id);
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    window.dispatchEvent(new Event('zy-public'));
  } finally {db.close();}
}
export async function cachedCases() {
  const db=await open();
  try {
    const entries=await read(db.transaction('reports').objectStore('reports').getAll());
    return entries.map(e=>e.report);
  } finally {db.close();}
}
const latest=new Map();
export async function serveCases(node,{offset},reports) {
  if (!Number.isInteger(offset) || offset<0 || offset>=512 || latest.get(node)>Date.now()-3500) return;
  if (latest.size>64) latest.clear();
  latest.set(node,Date.now());
  const list=reports.filter(r=>r.notice.data.details).reverse();
  const size=window.ZypayP2P.getState().assisted.includes(node)?1:6;
  for (const report of list.slice(offset,offset+size))
    await sendPeer(node,{protocol:'zy-pay-1',action:'report',report});
  await sendPeer(node,{protocol:'zy-pay-1',action:'page',next:offset+size<list.length?offset+size:0});
}
