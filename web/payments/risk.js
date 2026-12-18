import { brl,check } from './rules.js';
const day=86400000;
// Quantidade, centavos por negociação, contrapartes, dias observados, volume mínimo em USDC.
export const tiers=[[0,5000,0,0,0],[10,25000,3,1,10],[50,100000,10,7,100],
  [100,500000,20,15,500],[500,1000000,50,30,2500]];
// Contra reputação comprada com negociações consigo mesmo (várias identidades): cada
// contraparte conta no máximo uma vez por semana, e identidades com prova de trabalho
// provisória não contam. Subir de nível exige tempo e contrapartes de verdade.
const week=7*day;
export function history(state,node,now=Date.now(),weak=()=>false) {
  const peers=new Set(),seen=new Set(),buckets=new Map();
  let first=now;
  for (const a of state.audits||[]) {
    if (!a.nodes.includes(node) || seen.has(a.hash) || a.checked>now) continue;
    seen.add(a.hash);
    const other=a.nodes.find(n=>n!==node);
    if (weak(other)) continue;
    const key=other+'/'+Math.floor(a.checked/week);
    if (!buckets.has(key) || buckets.get(key).volume<a.volume) buckets.set(key,a);
  }
  let volume=0;
  for (const [key,a] of buckets) {
    peers.add(key.slice(0,key.lastIndexOf('/')));
    first=Math.min(first,a.checked);
    volume+=a.volume;
  }
  return {count:buckets.size,volume,diversity:peers.size,days:Math.floor((now-first)/day)};
}
let meshPeers={},meshAt=0;
const meshWeak=id=>{
  if (Date.now()-meshAt>2000) {
    meshAt=Date.now();
    try {meshPeers=globalThis.ZypayP2P?.getState?.().peers||{};} catch {meshPeers={};}
  }
  return !!meshPeers[id]?.weak;
};
export function pixLimit(state,node,stats,votes=8) {
  const h=history(state,node,Date.now(),meshWeak);
  let level=tiers.findLastIndex(([n,,p,d,v])=>h.count>=n && h.diversity>=p && h.days>=d && h.volume>=v*1e6);
  if (stats?.disputed || stats?.alerts) level=Math.max(0,level-1);
  const maxLevel=votes<2?0:votes<3?1:votes<4?2:votes<5?3:4;
  return tiers[Math.min(level,maxLevel)][1];
}
export function checkLimit(state,mediator,stats,cents,certificate) {
  const cap=pixLimit(state,mediator,stats,certificate?.agree);
  check(cents<=cap,'Limite atual do mediador por negociação com as testemunhas disponíveis é '+brl(cap)+'.');
}
export const elevated=d=>d?.kind==='zypay' && !d.cents?d.gross>=10000000:d?.cents>5000;
