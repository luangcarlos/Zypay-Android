import {retired} from '../p2p/config.js';
import { backupMaterial,accountSnapshot,installSnapshot,AccountError,checks,normalize } from './accounts.js';
import { accessStore,homeStore } from '../integrations/store.js';
import { signingContext,name as networkName } from '../p2p/store.js';
import { offlineRestore } from '../p2p/app.js';
import { endpoint } from '../p2p/bootstrap.js';
import { exportIdentity,importIdentity,verifyCard } from '../p2p/protocol.js';
import { journal,lockKey,validateBlock,validateReport } from '../payments/journal.js';
import { address,uuid,peer,check,digest } from '../payments/rules.js';
import { trustedRoutes,trustedGrants,restoreGrants } from '../p2p/trust.js';
import { cachedCases,cacheReport } from '../payments/cases.js';

// Chaves do armazenamento 'local' da rede que fazem parte do backup. identity e
// outboxKey ficam de fora: a identidade vai em network.identity e a chave da fila
// local não é exportável (mensagens ainda não entregues ficam no aparelho antigo).
const localKeys=['logs','preferred','recent','manual','quality','verified','ages','anchors','federated'];
const prefix=new TextEncoder().encode('ZYPAY-BACKUP-2\n'),maximum=64*1024*1024;
const rnd=n=>crypto.getRandomValues(new Uint8Array(n));
const request=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
const committed=tx=>new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);});
const serialize=value=>new TextEncoder().encode(JSON.stringify(value,(_,v)=>v instanceof Uint8Array?{$bytes:[...v]}:v));
function parse(bytes) {
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),(k,v)=>{
    check(!['__proto__','prototype','constructor'].includes(k));
    if (v && typeof v==='object' && Object.hasOwn(v,'$bytes')) {
      check(Array.isArray(v.$bytes) && v.$bytes.length<=128 && v.$bytes.every(n=>Number.isInteger(n)&&n>=0&&n<=255));
      return Uint8Array.from(v.$bytes);
    }
    return v;
  });
}
async function directory() {
  const {identity}=await signingContext();
  const db=await request(indexedDB.open(networkName));
  try {
    const tx=db.transaction(['local','nodes','bootstraps','receipts']);
    const values=await Promise.all(localKeys.map(async key=>
      [key,await request(tx.objectStore('local').get(key))]).concat([
      request(tx.objectStore('nodes').getAll()),request(tx.objectStore('bootstraps').getAllKeys()),
      request(tx.objectStore('bootstraps').getAll()),
      request(tx.objectStore('receipts').getAllKeys()),request(tx.objectStore('receipts').getAll())]));
    const [nodes,boots,rows,keys,receipts]=values.splice(localKeys.length);
    // boots continua sendo a lista de endereços para que versões anteriores leiam o arquivo.
    return {identity:await exportIdentity(identity),local:Object.fromEntries(values),nodes,boots,
      bootRows:boots.map((url,i)=>[url,rows[i]]),receipts:keys.map((key,i)=>[key,receipts[i]])};
  } finally {db.close();}
}
export async function createBackup(owner,engine,{password,confirmation,login,second,theme}) {
  if (!engine || engine.account.id!==owner.id) throw new AccountError('Abra o backup na aba ativa desta conta.');
  if (!checks(password,owner.username).every(Boolean)||normalize(password)!==normalize(confirmation))
    throw new AccountError('Use uma senha forte de 8 a 128 caracteres e repita a mesma senha.');
  const account=await accountSnapshot(owner,login,second);
  const salt=rnd(16),iv=rnd(12);
  const key=await backupMaterial(password,salt);
  const snapshot=await engine.run(async()=>{
    await engine.guard();
    const [network,services,grants,trust,cases]=await Promise.all([directory(),accessStore(owner.id,state=>state),
      trustedRoutes(owner.id),trustedGrants(owner.id),cachedCases().catch(()=>[])]);
    check(network.identity.id===engine.me && engine.unlocked());
    const home=owner.address?await homeStore(owner,s=>s):null;
    return {account,services,grants,trust,cases,network,theme,home,created:Date.now(),journal:structuredClone(engine.state)};
  });
  const plain=serialize(snapshot);
  try {
    check(plain.length+128<maximum,'Backup maior que 64 MiB.');
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:prefix},key,plain);
    return {blob:new Blob([prefix,salt,iv,data],{type:'application/octet-stream'}),portable:!!snapshot.network.identity.signing};
  } finally {plain.fill(0);}
}
async function readArchive(file,password) {
  if (!file || file.size>maximum || file.size<60 || !password || password.length>512)
    throw new AccountError('Selecione um backup de até 64 MiB e informe a senha.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const n=prefix.length;
  const salt=bytes.slice(n,n+16),iv=bytes.slice(n+16,n+28);
  if (!prefix.every((b,i)=>bytes[i]===b)) throw new AccountError('Selecione um backup completo do Zypay.');
  const key=await backupMaterial(password,salt);
  const data=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:prefix},key,bytes.subarray(n+28)));
  try {return parse(data);} finally {data.fill(0);}
}
async function validate(data) {
  const {network:n,journal:j,services:s,account,theme}=data;
  check(['light','dark'].includes(theme) && peer(n.identity.id) && Array.isArray(n.nodes)&&Array.isArray(n.boots));
  check(n.local.logs.every(l=>typeof l==='string') && (!n.local.quality || n.local.quality.every(Array.isArray)));
  if (retired(n.local.preferred)) delete n.local.preferred;
  check(!n.local.preferred || endpoint(n.local.preferred));
  // Campos acrescentados depois da versão base: opcionais, para aceitar backups antigos.
  const pairs=v=>v==null || Array.isArray(v) && v.every(r=>Array.isArray(r) && r.length===2 && typeof r[0]==='string');
  check(pairs(n.bootRows) && pairs(n.local.ages) && pairs(n.local.federated) && pairs(data.trust));
  check(!n.local.anchors || n.local.anchors.every(id=>peer(id)));
  check(!n.local.manual || Array.isArray(n.local.manual) && n.local.manual.every(url=>typeof url==='string'));
  check(!n.local.verified || Array.isArray(n.local.verified) && n.local.verified.every(url=>typeof url==='string'));
  check(!data.cases || Array.isArray(data.cases) && data.cases.length<=4096);
  for (const node of n.nodes) check(await verifyCard(node));
  check(!(s.woovi?.phase==='connected' && s.asaas?.phase==='connected'));
  if (account.sms) check(s.textbee?.phase==='connected' && account.sms.gateway===
    await digest(['textbee',s.textbee.device,s.textbee.token]));
  check(peer(j.head) && Array.isArray(j.offers)&&Array.isArray(j.orders));
  for (const o of j.orders) {
    check(uuid(o.id) && ['zypay','payPix','receivePix'].includes(o.kind) && (!o.peer||peer(o.peer)));
    const d=o.agreement?.data;
    if (d) check(d.id===o.id && address(d.from) && address(d.to) && await digest(d)===o.tag);
    if (o.hashes) check(d && o.hashes.every(h=>/^0x[a-f0-9]{64}$/.test(h)));
    // Uma cópia não comprova que a outra instalação parou de executar a ordem.
    if (!o.done && !o.failed) o.archived=true;
  }
  // Contatos (ID do usuário e nome): opcionais; versões anteriores não têm o campo.
  if (j.contacts!==undefined) check(Array.isArray(j.contacts) && j.contacts.length<=500 &&
    j.contacts.every(c=>peer(c?.id) && typeof c.name==='string' && c.name.length>0 && c.name.length<=40));
  for (const {block} of j.blocks) await validateBlock(block);
  for (const report of j.reports) await validateReport(report);
  // As ofertas voltam como estavam: as abertas e ainda dentro do prazo seguem publicadas.
  for (const o of j.offers) check(uuid(o.id) && ['Compra','Venda'].includes(o.side) && Number.isSafeInteger(o.qty) &&
    o.qty>0 && Number.isSafeInteger(o.price) && o.price>0 && Number.isSafeInteger(o.expires) && (!o.closed || o.closed===true));
  if (s.api) s.api.enabled=false;
  return n.identity.signing?importIdentity(n.identity):null;
}
const urls=list=>Array.isArray(list)?list.filter(url=>typeof url==='string' && endpoint(url)):[];
function bootRow(value) {
  const row={discovered:Number.isSafeInteger(value?.discovered)?value.discovered:Date.now()};
  if (value?.federated===true) row.federated=true;
  return row;
}
async function restoreNetwork(n,identity,replace) {
  const db=await request(indexedDB.open(networkName));
  try {
    const tx=db.transaction(['local','nodes','bootstraps','receipts'],'readwrite',{durability:'strict'});
    const local=tx.objectStore('local');
    const rows=new Map(Array.isArray(n.bootRows)?n.bootRows:[]);
    for (const card of n.nodes) tx.objectStore('nodes').put(card,card.id);
    for (const url of n.boots) if (endpoint(url)) tx.objectStore('bootstraps').put(bootRow(rows.get(url)),url);
    if (replace) {
      if (identity) local.put(identity,'identity');
      for (const k of localKeys)
        if (n.local[k]!=null) local.put(n.local[k],k);
      if (identity) for (const [k,r] of n.receipts) tx.objectStore('receipts').put(r,k);
    } else {
      // Instalação com outras contas: soma os bootstraps adicionados e verificados sem
      // trocar o preferido nem o ID desta instalação.
      const read=key=>request(local.get(key));
      const [manual,verified,federated]=await Promise.all(['manual','verified','federated'].map(read));
      const merge=(saved,extra)=>[...new Set([...urls(saved),...urls(extra)])];
      if (urls(n.local.manual).length) local.put(merge(manual,n.local.manual),'manual');
      if (urls(n.local.verified).length) local.put(merge(verified,n.local.verified),'verified');
      const known=new Map(Array.isArray(federated)?federated:[]);
      for (const row of Array.isArray(n.local.federated)?n.local.federated:[])
        if (endpoint(row[0]) && !known.has(row[0])) known.set(row[0],row[1]);
      if (known.size) local.put([...known],'federated');
    }
    await committed(tx);
  } finally {db.close();}
}
export async function restoreBackup(file,password,login,active=()=>true) {
  let snapshot,identity;
  try {
    snapshot=await readArchive(file,password);
    identity=await validate(snapshot);
  } catch(e) {
    if (e instanceof AccountError) throw e;
    throw new AccountError('Arquivo inválido, alterado ou senha do backup incorreta.');
  }
  const {account,network,services,theme,grants}=snapshot;
  const id=account.id;
  if (!active()) throw new AccountError('Importação cancelada.');
  return offlineRestore(()=>installSnapshot(account,login,async (empty,commit)=>{
    return navigator.locks.request(lockKey(id),{ifAvailable:true},async lock=>{
      if (!lock||!active()) throw new AccountError('A conta está em uso.');
      const db=await journal(id);
      try {
        const current=structuredClone(db.state);
        if (current.orders.length || current.blocks.length) throw new AccountError('Há movimentações locais. Importe em um perfil vazio.');
        const previous=await accessStore(id,s=>s);
        if (Object.keys(previous).length) throw new AccountError('Há integrações locais. Importe em um perfil vazio.');
        let saved=false,wrote=false;
        try {
          Object.assign(db.state,snapshot.journal);
          await db.save();
          saved=true;
          await accessStore(id,s=>Object.assign(s,services),true);
          wrote=true;
          await restoreNetwork(network,identity,empty);
          await commit();
        } catch(err) {
          if (wrote) await accessStore(id,s=>{for(const k of Object.keys(s)) delete s[k];},true);
          if (saved) {
            for(const k of Object.keys(db.state)) delete db.state[k];
            Object.assign(db.state,current);
            await db.save();
          }
          throw err;
        }
        const home=snapshot.home;
        if (home && account.wallet) await homeStore({id,address:account.wallet.address},s=>{
          s.visible=home.visible===true;
          for(const k of ['amount','price']) if(Number.isSafeInteger(home[k]) && home[k]>=0) s[k]=home[k];
        },true).catch(()=>{});
        // Autorizações de bootstrap confiável: a assinatura é da carteira da conta e é
        // conferida de novo contra a conta recém-restaurada antes de gravar.
        const trusted=snapshot.trust?.length?await restoreGrants(id,snapshot.trust).catch(()=>0):0;
        for (const report of Array.isArray(snapshot.cases)?snapshot.cases:[]) await cacheReport(report).catch(()=>{});
        try {localStorage.setItem('zypay-theme',theme);} catch {}
        return {username:account.username,originalNode:network.identity.id,restoredNode:!!(empty&&identity),
          grants,trusted,pendingTrust:!snapshot.trust && grants?.length>0,theme};
      } finally {db.close();}
    });
  }));
}
