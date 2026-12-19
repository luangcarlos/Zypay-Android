import '../p2p/page.js';
import { sendPeer } from '../p2p/app.js';
import { cachedCases,cacheReport,serveCases } from './cases.js';
import { validateReport } from './journal.js';
import { brl,usdc } from './rules.js';

const $=id=>document.getElementById(id), net=window.ZypayP2P;
const records=new Map(),offsets=new Map(),protocol='zy-pay-1';
function add(parent,tag,text) {
  const element=document.createElement(tag);
  if (text) element.textContent=text;
  parent.append(element);
  return element;
}
function render() {
  const fragment=document.createDocumentFragment(),query=$('search').value.trim().toLowerCase();
  const list=[...records.values()].map(r=>r.notice.data)
    .filter(d=>[d.id,d.node,d.other,d.details.wallet].some(s=>s.toLowerCase().includes(query)))
    .sort((a,b)=>b.details.at-a.details.at);
  $('count').textContent=list.length?list.length+' relato(s) em análise':'Nenhum relato encontrado.';
  for (const {id,node,other,details:d} of list) {
    const card=add(fragment,'article');
    add(card,'h2',usdc(d.gross)+(d.cents?' · '+brl(d.cents):''));
    add(card,'small','Data informada em '+new Date(d.at).toLocaleString('pt-BR'));
    const dl=add(card,'dl');
    for (const [title,value] of [['Negociação',id],['Nó denunciado',other],['Nó reclamante',node],
      ['Carteira Celo do reclamante',d.wallet],['Descrição do relato',d.description]]) {
      add(dl,'dt',title);
      add(dl,'dd',value);
    }
  }
  // Nenhum conteúdo enviado por usuários participa do DOM ativo da aplicação.
  const doc=document.implementation.createHTMLDocument('Relatos assinados');
  const csp=doc.createElement('meta');
  csp.httpEquiv='Content-Security-Policy';
  csp.content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  doc.head.append(csp);
  const style=doc.createElement('style');
  // A folha da página (assets/css/fraudes.css) é copiada como texto para o quadro isolado.
  const rules=[...document.styleSheets].flatMap(sheet=>{try {return [...sheet.cssRules].map(r=>r.cssText);} catch {return [];}});
  style.textContent=rules.join('\n')+'body{margin:0}';
  doc.head.append(style);
  doc.body.append(fragment);
  const frame=$('cases');
  frame.hidden=!list.length;
  const html='<!doctype html>'+doc.documentElement.outerHTML;
  if (frame.srcdoc!==html) frame.srcdoc=html;
}
async function accept(report,save) {
  if (!report?.notice?.data?.details) return;
  const d=await validateReport(report);
  const id=[d.node,d.other,d.id].join('/');
  if (records.has(id)) return;
  if (records.size>=512) records.delete(records.keys().next().value);
  records.set(id,report);
  if (save) {render();await cacheReport(report);}
}
async function refresh() {
  const {onlinePeers:connected,status}=net.getState();
  $('network').textContent=(status==='online'?'Bootstrap conectado':'Bootstrap desconectado')+' · '+connected.length+' nó(s)';
  for (const node of connected)
    sendPeer(node,{protocol,action:'cases',offset:offsets.get(node)||0}).catch(()=>{});
  const stored=await cachedCases().catch(()=>[]);
  await Promise.allSettled(stored.filter(r=>{
    const d=r?.notice?.data;
    return d && !records.has([d.node,d.other,d.id].join('/'));
  }).map(r=>accept(r,false)));
  render();
}
net.onMessage(({route,from,live,payload:p})=>{
  if (!live || !['direct','assisted'].includes(route) || p?.protocol!==protocol) return;
  if (p.action==='report') accept(p.report,true).catch(()=>{});
  if (p.action==='page' && Number.isInteger(p.next) && p.next>=0 && p.next<512) offsets.set(from,p.next);
  if (p.action==='cases') serveCases(from,p,[...records.values()]).catch(()=>{});
});
$('search').addEventListener('input',render);
refresh();
setInterval(refresh,7500);
