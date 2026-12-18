import { history } from './risk.js';

// Somente rodadas já conferidas no diário influenciam a amostragem.
// Correlação também é normal numa malha pequena. Ela não gera denúncia.
const pair=(a,b)=>a<b?a+b:b+a;
export function correlations(orders) {
  const counts=new Map(),together=new Map();
  for (const o of orders.slice(0,80)) {
    for (const sides of [o.ballots,o.authorization?.ballots]) {
      if (!sides) continue;
      const seen=new Map();
      for (const side of sides) for (const {data:d} of side.votes) {
        seen.set(d.node,d.commission.toLowerCase()+'/'+d.release);
      }
      for (const [a,choice] of seen) {
        counts.set(a,(counts.get(a)||0)+1);
        for (const [b,other] of seen) if (b>a && choice===other) {
          const key=pair(a,b);
          together.set(key,(together.get(key)||0)+1);
        }
      }
    }
  }
  return (a,b)=>{
    const n=together.get(pair(a,b))||0;
    return n>=5 && n>=.8*Math.max(counts.get(a),counts.get(b));
  };
}
const random=()=>crypto.getRandomValues(new Uint32Array(1))[0]/4294967296;
// Informação local da malha: bootstrap declarado e idade observada neste dispositivo.
const meshInfo=()=>{try {return globalThis.ZypayP2P?.getState?.().peers||{};} catch {return {};}};
// Identidade com prova de trabalho provisória (v1, 12 bits): não testemunha e não media.
// Só a malha conectada conhece a prova; nó desconhecido segue as demais regras.
export const weakNode=(id,peers=meshInfo())=>!!peers[id]?.weak;
export function selectWitnesses(candidates,engine,rng=random,peers=meshInfo()) {
  const state=engine?.state||{orders:[]};
  const correlated=correlations(state.orders);
  const remaining=new Set(candidates.filter(n=>!engine?.blocked.has(n) && !weakNode(n,peers)));
  const score=new Map();
  for (const n of remaining) {
    const h=history(state,n),s=engine?.stats.get(n);
    const reputation=1+Math.min(3,h.days/7)+Math.min(4,h.diversity/3)+Math.min(2,h.count/20);
    score.set(n,reputation/(1+Math.min(3,s?.disputed||0)));
  }
  const selected=[];
  while (selected.length<3 && remaining.size) {
    // Contra maioria artificial (51%): identidades recém-vistas ou com prova provisória pesam menos e duas
    // testemunhas que usam o mesmo bootstrap são evitadas quando há alternativa.
    const via=n=>peers[n]?.via;
    const weights=[...remaining].map(n=>[n,score.get(n)*(selected.some(other=>correlated(n,other)) ? 0.125 : 1)*
      (peers[n] && peers[n].age<1800000 ? 0.5 : 1)*(via(n) && selected.some(other=>via(other)===via(n)) ? 0.5 : 1)]);
    let ticket=rng()*weights.reduce((total,[,w])=>total+w,0);
    const [winner]=weights.find(([,w])=>(ticket-=w)<0)||weights.at(-1);
    remaining.delete(winner);
    selected.push(winner);
  }
  return selected;
}
export function suspiciousVotes(orders) {
  const linked=correlations(orders);
  const ids=new Set();
  for (const o of orders.slice(0,80)) for (const sides of [o.ballots,o.authorization?.ballots]) {
    if (!sides) continue;
    const voters=sides.flatMap(s=>s.votes.map(v=>v.data.node));
    for (const a of voters) if (voters.some(b=>a!==b && linked(a,b))) ids.add(a);
  }
  return ids.size;
}
