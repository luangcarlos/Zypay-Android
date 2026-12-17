import { sendPeer } from '../p2p/app.js';
import { readJSON } from './response.js';
import { signingContext } from '../p2p/store.js';
import { proofValid } from '../p2p/protocol.js';
import { endpoint, trustedEndpoint } from '../p2p/bootstrap.js';
import { signed,verify } from './journal.js';
import { address,check,commissionAddress,peer,digest,uuid } from './rules.js';
import { majority } from './majority.js';
import { selectWitnesses } from './witnesses.js';
import { localRelease,rememberRelease,compatible,learn } from './release.js';

const protocol='zy-vote-1', net=window.ZypayP2P;
const pending=new Map(), last=new Map();
const limit=5000;
const valid=b=>peer(b?.release) && address(b.commission);
const challengeFor=(id,client,provider,tag)=>digest([protocol,id,client,provider,tag]);
async function incoming({from,route,live,payload:p}) {
  if (live!==true || !['direct','assisted'].includes(route) || p?.protocol!==protocol || !uuid(p.id) || !peer(p.challenge)) return;
  if (p.vote) {
    const finish=pending.get(from+p.challenge);
    if (p.vote.data?.node===from) finish?.(p.vote);
    return;
  }
  if (!net.getState().onlinePeers.includes(from) || last.get(from)>Date.now()-100) return;
  if (last.size>64) last.clear();
  last.set(from,Date.now());
  const [{identity},release]=await Promise.all([signingContext(),localRelease()]);
  const {id,challenge}=p;
  const vote=await signed(identity,{type:'vote',node:identity.id,id,challenge,at:Date.now(),work:identity.work,
    commission:commissionAddress,release});
  await sendPeer(from,{protocol,id,challenge,vote});
}
net.onMessage(m=>incoming(m).catch(()=>{}));

function ask(node,id,challenge) {
  return new Promise(resolve=>{
    const key=node+challenge;
    const finish=vote=>{clearTimeout(timer);pending.delete(key);resolve(vote);};
    const timer=setTimeout(()=>finish(),net.getState().assisted.includes(node)?13000:limit);
    pending.set(key,finish);
    sendPeer(node,{protocol,id,challenge}).catch(()=>finish());
  });
}
// Cada participante consulta diretamente o endpoint. Nunca aceitar uma resposta
// HTTP retransmitida pelo par como se fosse um voto independente.
async function bootstrap(url,challenge) {
  const {host,status,preferred,checkedBootstraps=[]}=net.getState();
  if (!url || endpoint(url)!==url || !(status==='online' && host===url || checkedBootstraps.includes(url) ||
    trustedEndpoint(url,[preferred]))) return;
  const probe=crypto.randomUUID();
  try {
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',
      cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(limit),
      body:JSON.stringify({probe,challenge})});
    if (!r.ok) return;
    const b=await readJSON(r,4096);
    if (b.service==='zypay2-p2p-v2' && b.probe===probe && b.challenge===challenge && b.endpoint===url && valid(b))
      return {who:new URL(url).origin,role:'bootstrap',commission:b.commission,release:b.release};
  } catch {}
}
async function nodeBallot(record,id,challenge,client,provider) {
  const b=await verify(record,'vote');
  check(valid(b) && b.id===id && b.challenge===challenge && ![client,provider].includes(b.node) &&
    Number.isSafeInteger(b.at) && Math.abs(Date.now()-b.at)<90000 && Number.isInteger(b.work) &&
    b.work>=0 && b.work<2**32 && await proofValid(b.node,b.work));
  return {role:'node',who:b.node,commission:b.commission,release:b.release};
}
export async function collect(id,client,provider,tag='',engine) {
  const {onlinePeers:connected,status,host}=net.getState();
  const challenge=await challengeFor(id,client,provider,tag);
  const nodes=selectWitnesses(connected.filter(n=>![client,provider].includes(n)),engine);
  const [release,boot,answers]=await Promise.all([localRelease(),bootstrap(status==='online'?host:null,challenge),
    Promise.allSettled(nodes.map(async n=>{
      const vote=await ask(n,id,challenge);
      await nodeBallot(vote,id,challenge,client,provider);
      return vote;
    }))]);
  return {commission:commissionAddress,release,server:boot?host:'',votes:answers.filter(a=>a.status==='fulfilled').map(a=>a.value)};
}
export async function certify(id,client,provider,kind,a,b,tag='') {
  const release=await localRelease(),challenge=await challengeFor(id,client,provider,tag);
  // Versões vizinhas no histórico assinado continuam negociando entre si após uma publicação.
  // Uma aba aberta antes da publicação aprende a versão nova da outra parte no servidor.
  for (const side of [a,b]) if (peer(side?.release) && side.release!==release) await learn(side.release);
  for (const side of [a,b]) check(side?.commission===commissionAddress && (side.release===release || compatible(side.release)) &&
    Array.isArray(side.votes) && side.votes.length<=3 && typeof side.server==='string' && side.server.length<=512,
    'A versão ou a carteira da comissão diverge entre os participantes.');
  const records=[...a.votes,...b.votes];
  const ballots=await Promise.all(records.map(v=>nodeBallot(v,id,challenge,client,provider)));
  // Votos assinados com outra carteira viram prova contra o nó que votou.
  const deviants=records.filter((v,i)=>ballots[i].commission.toLowerCase()!==commissionAddress.toLowerCase());
  const boots=await Promise.all([...new Set([a.server,b.server])].map(url=>bootstrap(url,challenge)));
  ballots.push(...boots.filter(Boolean));
  // Um bootstrap que acabou de publicar: a aba confere a versão nova no servidor antes da contagem.
  for (const r of new Set(ballots.map(v=>v.release))) if (r!==release && peer(r)) await learn(r);
  let result;
  const payer=tag || kind!=='receivePix'?a:b;
  try { result=majority(ballots,payer,r=>r===release || compatible(r)); }
  catch (err) { err.deviants=deviants; throw err; }
  await rememberRelease(release);
  // A versão do pagador: os dois lados chegam ao mesmo certificado mesmo com versões vizinhas.
  const certificate={...result,commission:commissionAddress,release:payer.release,evidence:await digest([a,b,ballots])};
  // Fora do JSON, do digest e do IndexedDB: só o motor usa a lista.
  Object.defineProperty(certificate,'deviants',{value:deviants,enumerable:false});
  return certificate;
}
export function checkCertificate(d) {
  const c=d.certificate;
  check(c?.external>0 && c.commission===commissionAddress && peer(c.release),
    'Esta negociação exige a mesma versão certificada e a carteira de comissão fixa.');
}
