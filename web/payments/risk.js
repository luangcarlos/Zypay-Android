import { brl,check } from './rules.js';
const day=86400000;
// Quantidade, centavos por negociação, contrapartes, dias observados, volume mínimo em USDC.
export const tiers=[[0,5000,0,0,0],[10,25000,3,1,10],[50,100000,10,7,100],
  [100,500000,20,15,500],[500,1000000,50,30,2500]];
export function history(state,node,now=Date.now()) {
  const peers=new Set(),seen=new Set();
  let volume=0, first=now;
  for (const a of state.audits||[]) {
    if (!a.nodes.includes(node) || seen.has(a.hash) || a.checked>now) continue;
    seen.add(a.hash);
    peers.add(a.nodes.find(n=>n!==node));
    first=Math.min(first,a.checked);
    volume+=a.volume;
  }
  return {count:seen.size,volume,diversity:peers.size,days:Math.floor((now-first)/day)};
}
export function pixLimit(state,node,stats,votes=8) {
  const h=history(state,node);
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
