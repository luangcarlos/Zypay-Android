import { address,check,commissionAddress,peer } from './rules.js';

// Um voto por identidade externa. Os negociantes só participam do desempate final.
// accepts: versões certificadas aceitas além da do pagador (histórico assinado recente).
export function majority(ballots,payer,accepts=release=>release===payer.release) {
  const unique=new Map();
  for (const {who,role,commission,release} of ballots) {
    check(address(commission) && peer(release) && ['node','bootstrap'].includes(role));
    const vote={role,commission:commission.toLowerCase(),release};
    const key=role+'/'+who;
    check(!unique.has(key) || JSON.stringify(unique.get(key))===JSON.stringify(vote),'Votos incompatíveis da mesma origem.');
    unique.set(key,vote);
  }
  check(unique.size>0,'É necessário ao menos um voto externo. Reconecte a rede P2P.');
  // A carteira da comissão decide o voto. Uma versão desconhecida com a carteira
  // oficial se abstém: a versão é declarada pelo próprio votante e um aparelho
  // desatualizado não pode derrubar a negociação dos outros.
  const official=b=>b.commission===commissionAddress.toLowerCase();
  const known=b=>b.release===payer.release || accepts(b.release);
  const rows=[...unique.values()].filter(b=>!official(b) || known(b));
  const good=b=>official(b) && known(b);
  const score=list=>list.reduce((n,b)=>n+(good(b)?1:-1),0);
  const nodes=rows.filter(b=>b.role==='node');
  const total=score(rows),tie=score(nodes);
  // Todos os votos externos com a carteira oficial, mas numa versão que este aparelho
  // ainda não conhece (ex.: o bootstrap acabou de publicar e o APK não consegue conferir):
  // a carteira está confirmada e a versão dos dois negociantes já foi conferida entre si.
  const abstained=[...unique.values()].filter(b=>official(b) && !known(b));
  if (!rows.length && abstained.length && payer.commission===commissionAddress && peer(payer.release))
    return {external:abstained.length,nodes:abstained.filter(b=>b.role==='node').length,agree:abstained.length,decision:'carteira'};
  check(payer.commission===commissionAddress && peer(payer.release) && rows.length>0 && (total>0 || total===0 && tie>=0),
    'A rede não confirmou a carteira da comissão e a versão do aplicativo.');
  return {external:rows.length,nodes:nodes.length,agree:rows.filter(good).length,
    decision:total?'maioria':tie?'nós':'pagador'};
}
