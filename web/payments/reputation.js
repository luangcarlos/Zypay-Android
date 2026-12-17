export const policy = Object.freeze({localFailures:3, minTrades:10, minReporters:3, percent:10});

// Antes da regra proporcional, o botão gravava um bloqueio definitivo já na
// primeira denúncia. Só recuperamos ocorrências associadas a uma ordem local.
export function migrateReports(state,me) {
  if (!state.blocked) return;
  const local = new Set(state.reports.filter(r=>r.notice.data.node===me)
    .map(r=>r.notice.data.other+'/'+r.notice.data.id));
  for (const o of state.orders) {
    if (o.peer && local.has(o.peer+'/'+o.id)) o.reportedAt ??= o.done || o.created;
  }
  delete state.blocked;
}

// O diário recebe blocos e denúncias somente após a validação criptográfica.
// Uma ordem pode estar no extrato, na malha e anexada à denúncia ao mesmo tempo.
export function reputation(state) {
  const peers = new Map();
  function get(node) {
    if (!peers.has(node)) peers.set(node,{
      trades:new Set(), disputed:new Set(), reporters:new Set(), alerts:0,
      conflicts:false, outcomes:[]
    });
    return peers.get(node);
  }
  for (const {block} of state.blocks) {
    for (const {data} of block) get(data.node).trades.add(data.id);
  }
  for (const pair of state.proofs) get(pair[0].data.node).conflicts=true;
  for (const {notice:{data},block} of state.reports) {
    const p=get(data.other);
    if (!block) {
      p.alerts++;
      continue;
    }
    for (const {data:r} of block) get(r.node).trades.add(r.id);
    if (p.disputed.has(data.id)) continue;
    p.disputed.add(data.id);
    p.reporters.add(data.node);
  }
  for (const o of state.orders) {
    if (!o.peer) continue;
    const p=get(o.peer);
    if (o.done && o.block) p.trades.add(o.id);
    // A falha definitiva e a denúncia da mesma tentativa contam uma vez.
    // A conclusão posterior a uma reclamação pendente restabelece a sequência.
    const failed=(!!o.failed && !o.stopped) || (!!o.reportedAt && (!o.done || o.reportedAt>=o.done));
    if (failed || o.done) p.outcomes.push({
      at:o.done || o.failedAt || o.reportedAt || o.created, failed
    });
  }
  const blocked=new Set(), stats=new Map();
  for (const [node,p] of peers) {
    const total=p.trades.size, disputed=p.disputed.size, reporters=p.reporters.size;
    const network=total>=policy.minTrades && reporters>=policy.minReporters &&
      disputed*100>=total*policy.percent;
    let failures=0;
    for (const outcome of p.outcomes.sort((a,b)=>b.at-a.at)) {
      if (!outcome.failed) break;
      failures++;
    }
    const local=failures>=policy.localFailures;
    if (local || network || p.conflicts) blocked.add(node);
    stats.set(node,{total,disputed,reporters,alerts:p.alerts,failures,local,network,conflict:p.conflicts});
  }
  return {blocked,stats};
}
