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
  const rows=[...unique.values()];
  const good=b=>b.commission===commissionAddress.toLowerCase() && (b.release===payer.release || accepts(b.release));
  const score=list=>list.reduce((n,b)=>n+(good(b)?1:-1),0);
  const nodes=rows.filter(b=>b.role==='node');
  const total=score(rows),tie=score(nodes);
  check(payer.commission===commissionAddress && peer(payer.release) && (total>0 || total===0 && tie>=0),
    'A rede não confirmou a carteira da comissão e a versão do aplicativo.');
  return {external:rows.length,nodes:nodes.length,agree:rows.filter(good).length,
    decision:total?'maioria':tie?'nós':'pagador'};
}
