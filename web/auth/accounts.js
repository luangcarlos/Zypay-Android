// Identidades locais por instalação. Nenhuma credencial é enviada ao bootstrap.
import { createWallet, reencryptWallet, revealKey, WalletError, withSecret,signGrant,verifyGrant,sessionKey } from './wallet.js';
import { bindWallet } from '../payments/installation.js';
import { elevated } from '../payments/risk.js';
import { overDaily,recordSpend,clearSpend,dailyMessage,highMessage } from './daily.js';
export { overDaily,dailyFree,dailyMessage,highMessage } from './daily.js';
import { localRelease } from '../payments/release.js';
import { addressOf,seal } from './wallet.js';
import { sendToken,normalizePhone,protectRecovery,recovered,gateway } from './sms.js';

const databaseName = 'Zypay2-Accounts:' + new URL('../', import.meta.url).pathname.toLowerCase();
const algorithm = 'argon2id-v19-m65536-t3-p1';
const minute = 60000;
const invalid = 'Usuário ou senha incorretos.';
const duplicate = 'Esse nome de usuário já está em uso neste navegador.';
const unavailable = 'Não foi possível acessar as contas locais. Verifique o armazenamento e tente novamente.';
const randomSalt = () => crypto.getRandomValues(new Uint8Array(16));

export class AccountError extends Error {}
// A verificação começa enquanto a aba carrega, antes de depender do bootstrap.
localRelease().catch(()=>{});
async function verifyClient() {
  try {await localRelease();}
  catch(err) {throw new AccountError(err.message);}
}
export const validName = name => typeof name === 'string' && /^[a-z]{1,32}$/.test(name);
export const nameHint = 'Use de 1 a 32 letras minúsculas de a a z.';
export const normalize = value => value.normalize('NFC');
export const passwordRules = [
  'De 8 a 128 caracteres. Você pode usar uma frase.',
  'Evite sequências, repetições e senhas comuns.',
  'Escolha uma senha diferente do seu usuário e do nome do aplicativo.'
];

export function checks(password, username = '') {
  if (password.length > 1024) return [false, false, false];
  const normalized = normalize(password);
  const length = [...normalized].length;
  const lower = normalized.toLowerCase();
  const text = lower.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '') || lower.trim();
  const base = text.replace(/\d+$/u, '');
  const common = /^(?:senha|password|passw0rd|minhasenha|senhasegura|iloveyou|admin|administrator|qwerty|qwertyuiop|letmein|changeme|bemvindo|abcdefg|meuamor|eusoubrasileiro)$/;
  const sequence = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnm']
    .some(s => s.repeat(14).includes(text));
  return [
    length >= 8 && length <= 128,
    text.length >= 3 && !common.test(base) && !sequence && !/^(.{1,64})\1+$/u.test(text),
    !!text && base !== 'zypay' && (!username || base !== username)
  ];
}

function validateNew(username, password) {
  if (!validName(username)) throw new AccountError(nameHint);
  if (!checks(password, username).every(Boolean)) throw new AccountError('A senha precisa atender a todos os requisitos.');
}

// Carrega o código enquanto o site ainda está acessível. Uma vez carregado,
// o cálculo continua local mesmo se o servidor ficar indisponível.
let hasher;
function discardHasher() {
  hasher?.terminate();
  hasher = undefined;
}

function prepareHasher() {
  if (!hasher && isSecureContext && typeof Worker === 'function') {
    hasher = new Worker(new URL('./hash-worker.js', import.meta.url));
    hasher.onerror = discardHasher;
  }
  return hasher;
}

window.addEventListener('pageshow', prepareHasher);
window.addEventListener('pagehide', () => {
  if (!hasher?.onmessage) discardHasher();
});

function derive(password, salt) {
  return new Promise((resolve, reject) => {
    const worker = prepareHasher();
    const failure = new AccountError('Não foi possível processar a senha com segurança neste navegador.');
    if (!worker) return reject(failure);
    const timeout = setTimeout(() => finish(null), 30000);
    function finish(result) {
      clearTimeout(timeout);
      worker.onmessage = worker.onmessageerror = null;
      worker.onerror = discardHasher;
      if (result instanceof Uint8Array && result.length === 32) resolve(result);
      else {
        discardHasher();
        reject(failure);
      }
    }
    worker.onerror = () => finish(null);
    worker.onmessageerror = () => finish(null);
    worker.onmessage = e => finish(e.data);
    const bytes = new TextEncoder().encode(normalize(password));
    worker.postMessage({ password: bytes, salt }, [bytes.buffer]);
  });
}

async function credentials(password) {
  const salt = randomSalt();
  return { algorithm, salt, hash: await derive(password, salt) };
}

const walletKdf = password => salt => derive(password, salt);
// Carteira destravada na sessão: assinar sem digitar a senha a cada transferência.
// Vale só nesta aba, para a mesma revisão da conta e o mesmo endereço.
const sessions = new Map();
async function unlock(entry, password) {
  if (!entry.wallet) return sessions.delete(entry.id);
  try {
    sessions.set(entry.id, {revision:entry.revision, address:entry.wallet.address,
      key:await sessionKey(entry, walletKdf(password))});
  } catch { sessions.delete(entry.id); }
}
export function forgetSession(id) {
  if (id) {sessions.delete(id);clearSpend(id);} else {sessions.clear();clearSpend();}
}
export function hasSession(current) {
  const s=current && sessions.get(current.id);
  return !!s && s.revision===current.revision && s.address===current.address;
}

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function open() {
  const request = indexedDB.open(databaseName, 2);
  request.onupgradeneeded = event => {
    if (event.oldVersion === 1) {
      // Só as contas anteriores à versão 2 recebem a opção de criar uma carteira.
      const cursor = request.transaction.objectStore('accounts').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        if (!Object.hasOwn(row.value, 'wallet')) row.update({ ...row.value, wallet: null });
        row.continue();
      };
      return;
    }
    const users = request.result.createObjectStore('accounts', { keyPath: 'id' });
    users.createIndex('username', 'username', { unique: true });
    request.result.createObjectStore('limits');
  };
  return result(request);
}

// O lock serializa inclusive a parte assíncrona do hash em todas as abas.
// As transações IndexedDB são curtas e só confirmam sucesso depois do commit.
async function exclusive(operation) {
  if (!isSecureContext || !globalThis.indexedDB || !crypto.subtle || !navigator.locks) {
    throw new AccountError('Use HTTPS ou localhost em um navegador com IndexedDB habilitado.');
  }
  try {
    return await navigator.locks.request(databaseName, async () => {
      const db = await open();
      try { return await operation(db); }
      finally { db.close(); }
    });
  } catch (error) {
    if (error instanceof AccountError) throw error;
    if (error instanceof WalletError) throw new AccountError(error.message);
    if (error.name === 'ConstraintError') throw new AccountError(duplicate);
    throw new AccountError(unavailable);
  }
}

function write(db, table, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(table, 'readwrite', {
      durability: table === 'accounts' ? 'strict' : 'default'
    });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    change(tx.objectStore(table));
  });
}

const find = (db, username) => result(db.transaction('accounts').objectStore('accounts').index('username').get(username));
const profile = ({ id, username, revision, wallet, transaction,sms },binding) =>
  Object.freeze({ id, username, revision, address: wallet === null ? null : wallet.address,binding,protected:!!transaction,
    phone:sms?.phone, twoFactor:!!sms?.twoFactor });

export function register(username, password) {
  validateNew(username, password);
  return exclusive(async db => {
    await verifyClient();
    if (await find(db, username)) throw new AccountError(duplicate);
    const id = Array.from(crypto.getRandomValues(new Uint32Array(2)), n => String(n % 1000000).padStart(6, '0')).join('');
    const entry = { id, username, revision: crypto.randomUUID(), ...await credentials(password) };
    entry.wallet = await createWallet(id, walletKdf(password));
    // A conta e sua carteira são uma única gravação, após a cifragem.
    await write(db, 'accounts', store => store.add(entry));
  });
}

async function verified(db, username, password) {
  if (!validName(username) || !password || password.length > 1024 || [...normalize(password)].length > 128) {
    throw new AccountError(invalid);
  }
  const limits = await result(db.transaction('limits').objectStore('limits').get('attempts')) || {};
  const now = Date.now();
  // Não salvar o conteúdo digitado por engano no campo de usuário.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(username));
  const tag = 'user-' + btoa(String.fromCharCode(...new Uint8Array(digest)));
  for (const [key, entry] of Object.entries(limits)) {
    if (now - entry.last > 30 * minute) delete limits[key];
  }
  const until = Math.max(limits[tag]?.until || 0, limits.all?.until || 0);
  if (until > now) throw new AccountError('Muitas tentativas. Aguarde ' + Math.ceil((until - now) / 1000) + ' s e tente novamente.');

  const account = await find(db, username);
  const supported = account?.algorithm === algorithm && account.username === username &&
    typeof account.id === 'string' && /^\d{12}$/.test(account.id) && typeof account.revision === 'string' &&
    account.salt instanceof Uint8Array &&
    account.salt.length === 16 && account.hash instanceof Uint8Array && account.hash.length === 32;
  // Mesmo trabalho para um usuário ausente ou uma credencial malformada.
  const actual = await derive(password, supported ? account.salt : randomSalt());
  const expected = supported ? account.hash : new Uint8Array(32);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= actual[i] ^ expected[i];
  actual.fill(0);
  if (!supported || diff !== 0) {
    const last = Date.now();
    const count = (limits[tag]?.count || 0) + 1;
    const delay = count < 5 ? 0 : Math.min(15 * minute, 30000 * 2 ** (count - 5));
    limits[tag] = { count, last, until: last + delay };
    const total = (limits.all?.count || 0) + 1;
    limits.all = { count: total % 20, last, until: total >= 20 ? last + minute : 0 };
    await write(db, 'limits', store => store.put(limits, 'attempts'));
    throw new AccountError(delay || total >= 20 ? 'Muitas tentativas. Aguarde antes de tentar novamente.' : invalid);
  }
  delete limits[tag];
  delete limits.all;
  await write(db, 'limits', store => store.put(limits, 'attempts'));
  return account;
}

export function login(username, password) {
  return exclusive(async db => {
    await verifyClient();
    const entry = await verified(db, username, password);
    const binding=entry.wallet && await withSecret(entry,walletKdf(password),bindWallet);
    if (entry.sms?.twoFactor) {
      const complete=await challenge(db,entry,'login',entry.sms.phone,'entrar na conta');
      return {finish:code=>complete(code,async(_,next)=>{await unlock(next,password);return profile(next,binding);})};
    }
    await unlock(entry,password);
    return profile(entry,binding);
  });
}

async function reauthenticate(db, current, password) {
  await verifyClient();
  const entry = await verified(db, current.username, password);
  if (entry.id !== current.id || entry.revision !== current.revision ||
      (entry.wallet === null ? null : entry.wallet?.address) !== current.address) {
    throw new AccountError('Entre novamente na conta.');
  }
  return entry;
}

async function secondFactor(db,entry,password) {
  const saved=entry.transaction;
  if (!saved) throw new AccountError('Não há senha de transações cadastrada.');
  const tag='transaction:'+entry.id;
  const failure=await result(db.transaction('limits').objectStore('limits').get(tag));
  if (failure?.until>Date.now()) throw new AccountError('Aguarde para tentar a senha de transações novamente.');
  if (!password || password.length>256) throw new AccountError('Informe sua senha de transações.');
  const hash=await derive(password,saved.salt);
  let diff=0;
  for(let i=0;i<32;i++) diff|=hash[i]^saved.hash[i];
  hash.fill(0);
  if (diff) {
    const count=(failure?.count||0)+1;
    await write(db,'limits',s=>s.put({count,until:Date.now()+Math.min(900000,count<5?0:30000*2**(count-5))},tag));
    throw new AccountError('Senha de transações incorreta.');
  }
  if (failure) await write(db,'limits',s=>s.delete(tag));
}

export function authenticate(current,password,second,grantURL) {
  return exclusive(async db=>{
    const entry=await reauthenticate(db,current,password);
    if (entry.transaction) await secondFactor(db,entry,second);
    if (grantURL) return withSecret(entry,walletKdf(password),key=>signGrant(key,entry.id,grantURL));
    return true;
  });
}
export async function checkedGrants(owner,entries) {
  if (!entries.length) return [];
  const db=await open();
  try {
    const entry=await result(db.transaction('accounts').objectStore('accounts').get(owner));
    const valid=[];
    for (const [url,signature] of entries) {
      if (await verifyGrant(entry.wallet.address,owner,url,signature)) valid.push(url);
    }
    return valid;
  } finally {db.close();}
}
export function authorizeWallet(current, password, sign,second,agreement) {
  return exclusive(async db => {
    // Sem senha digitada: usar a carteira destravada no login desta aba.
    // Valores elevados continuam exigindo a senha de transações.
    if (!password && hasSession(current)) {
      await verifyClient();
      const entry = await result(db.transaction('accounts').objectStore('accounts').get(current.id));
      if (!entry || entry.revision!==current.revision || entry.wallet?.address!==current.address) {
        forgetSession(current.id);
        throw new AccountError('Entre novamente na conta.');
      }
      // Com senha de transações cadastrada, ela é pedida em toda transferência sem a senha da conta.
      if (entry.transaction) await secondFactor(db,entry,second);
      else if (elevated(agreement) || overDaily(current.id,agreement)) {
        // Sem senha de transações (o app não cria mais essa senha): valores acima de R$ 50 e
        // acima do total diário são confirmados com a senha da conta.
        if (!second) throw new AccountError(elevated(agreement)?highMessage:dailyMessage);
        await reauthenticate(db,current,second);
      }
      const done=await withSecret(entry, sessions.get(current.id).key, sign);
      recordSpend(current.id,agreement);
      return done;
    }
    const entry = await reauthenticate(db, current, password);
    // A senha da conta já foi digitada: sem senha de transações, ela basta para valores elevados.
    if (entry.transaction && elevated(agreement)) await secondFactor(db,entry,second);
    return withSecret(entry, walletKdf(password), sign);
  });
}

// Confere a senha que a mediação automática guarda na memória: a de transações (contas antigas
// que a têm) ou a da conta. Não assina nada e não conta no total diário.
export function checkMediationSecret(current,second) {
  return exclusive(async db=>{
    if (!hasSession(current)) throw new AccountError('Entre novamente na conta.');
    await verifyClient();
    const entry=await result(db.transaction('accounts').objectStore('accounts').get(current.id));
    if (!entry || entry.revision!==current.revision || entry.wallet?.address!==current.address) throw new AccountError('Entre novamente na conta.');
    if (entry.transaction) await secondFactor(db,entry,second);
    else {
      if (!second) throw new AccountError(highMessage);
      await reauthenticate(db,current,second);
    }
    return true;
  });
}
export function readPrivateKey(current, password,second) {
  return exclusive(async db => {
    const entry = await reauthenticate(db, current, password);
    if (entry.transaction) await secondFactor(db,entry,second);
    return revealKey(entry, walletKdf(password));
  });
}

export function updateAccount(current, password, changes, stillActive) {
  return exclusive(async db => {
    const entry = await reauthenticate(db, current, password);
    if (changes.removeTransaction===true) {
      if (!entry.transaction) throw new AccountError('Não há senha de transações cadastrada.');
      await secondFactor(db,entry,changes.old);
      delete entry.transaction;
    } else if (changes.transaction!==undefined) {
      // Pedido do Luan (18/12): o app não cria mais senha de transações. Quem já tem pode trocá-la ou removê-la.
      if (!entry.transaction && !globalThis.ZYPAY_TEST_TRANSACTION) throw new AccountError('O Zypay não cria mais senha de transações. Valores acima de R$ 50 são confirmados com a senha da conta.');
      if (entry.transaction) await secondFactor(db,entry,changes.old);
      validateNew(entry.username,changes.transaction);
      if (normalize(changes.transaction)===normalize(password))
        throw new AccountError('Use uma senha diferente da senha de acesso.');
      entry.transaction=await credentials(changes.transaction);
    } else if (changes.createWallet === true) {
      if (entry.wallet !== null) throw new AccountError('Esta conta já possui uma carteira.');
      entry.wallet = await createWallet(entry.id, walletKdf(password));
    } else if (changes.username !== undefined) {
      if (!validName(changes.username)) throw new AccountError(nameHint);
      if (entry.username === changes.username) throw new AccountError('Escolha um nome diferente do atual.');
      if (!checks(password, changes.username)[2]) throw new AccountError('Escolha um nome diferente da sua senha.');
      if (await find(db, changes.username)) throw new AccountError(duplicate);
      entry.username = changes.username;
    } else {
      validateNew(entry.username, changes.password);
      if (entry.transaction) {
        const candidate=await derive(changes.password,entry.transaction.salt);
        const same=candidate.every((b,i)=>b===entry.transaction.hash[i]);
        candidate.fill(0);
        if (same) throw new AccountError('Use uma senha diferente da senha de transações.');
      }
      if (normalize(changes.password) === normalize(password)) throw new AccountError('Escolha uma senha diferente da atual.');
      if (entry.wallet !== null) {
        entry.wallet = await reencryptWallet(entry, walletKdf(password), walletKdf(changes.password));
      }
      Object.assign(entry, await credentials(changes.password));
    }
    const binding=changes.createWallet ? await withSecret(entry,walletKdf(password),bindWallet) : current.binding;
    if (!stillActive()) throw new AccountError('A sessão terminou. Entre novamente.');
    entry.revision = crypto.randomUUID();
    await write(db, 'accounts', store => store.put(entry));
    // A revisão mudou: destravar de novo com a senha vigente.
    await unlock(entry, changes.password!==undefined && changes.transaction===undefined ? changes.password : password);
    return profile(entry,binding);
  });
}

export function isCurrent(current) {
  return exclusive(async db => {
    const entry = await find(db, current.username);
    return entry?.id === current.id && entry.revision === current.revision;
  });
}

const invalidCode='Código inválido, usado ou vencido. Solicite outro após um minuto.';
async function challenge(db,entry,purpose,phone,action) {
  const service=await gateway(entry.id);
  if (!service || entry.sms && entry.sms.gateway!==service.hash)
    throw new AccountError('O TextBee vinculado à conta está indisponível.');
  const key='sms:'+entry.id+':'+purpose;
  const previous=await result(db.transaction('limits').objectStore('limits').get(key));
  const now=Date.now(),recent=(previous?.times||[]).filter(t=>now-t<900000);
  if (recent.length>=5 || now-recent.at(-1)<60000)
    throw new AccountError('Aguarde antes de solicitar outro SMS.');
  const challengeId=crypto.randomUUID();
  await write(db,'limits',store=>store.put({times:[...recent,now],challengeId},key));
  const verify=await sendToken(service,phone,action).catch(()=>null);
  if (!verify) throw new AccountError('O TextBee não confirmou o envio. Tente novamente mais tarde.');
  return (code,commit)=>exclusive(async database=>{
    await verifyClient();
    const latest=await result(database.transaction('limits').objectStore('limits').get(key));
    const row=await find(database,entry.username);
    if (row?.revision!==entry.revision || latest?.challengeId!==challengeId ||
        !await verify(code) || (await gateway(entry.id))?.hash!==service.hash)
      throw new AccountError(invalidCode);
    return commit(database,row);
  });
}

const missingRecovery='Para recuperar a senha, é preciso integrar o TextBee e confirmar o celular previamente nesta conta.';
async function recoveryAccount(db,username) {
  const entry=validName(username) && await find(db,username);
  if (!entry?.sms || !/^\+[1-9]\d{9,14}$/.test(entry.sms.phone) ||
      !entry.sms.gateway || (await gateway(entry.id))?.hash!==entry.sms.gateway)
    throw new AccountError(missingRecovery);
  return entry;
}
export function checkRecovery(username) {
  return exclusive(async db=>{await recoveryAccount(db,username);});
}
export function startReset(username) {
  return exclusive(async db=>{
    await verifyClient();
    const entry=await recoveryAccount(db,username);
    const complete=await challenge(db,entry,'reset',entry.sms.phone,'redefinir a senha');
    const reset=(code,password)=>{
      validateNew(username,password);
      return complete(code,async (database,row)=>{
        if (row.transaction) {
          const next=await derive(password,row.transaction.salt);
          const same=next.every((b,i)=>b===row.transaction.hash[i]);
          next.fill(0);
          if (same) throw new AccountError('Use uma senha diferente da de transações e solicite outro código.');
        }
        const secret=await recovered(row);
        try {
          if (addressOf(secret)!==row.wallet.address) throw new AccountError('Carteira inválida.');
          row.wallet=await seal(row.id,secret,walletKdf(password));
        } finally {secret.fill(0);}
        Object.assign(row,await credentials(password),{revision:crypto.randomUUID()});
        await write(database,'accounts',s=>s.put(row));
        return {account:row.id,revision:row.revision};
      });
    };
    return {reset,suffix:entry.sms.phone.slice(-4)};
  });
}

export function configureSms(account,password,second,number,twoFactor,remove) {
  return exclusive(async db=>{
    const entry=await reauthenticate(db,account,password);
    if (entry.transaction) await secondFactor(db,entry,second);
    const phone=entry.sms?.phone||normalizePhone(number),service=await gateway(entry.id);
    if (!phone || !entry.wallet || !service) throw new AccountError('Informe um celular válido e conecte o TextBee.');
    const options={phone,twoFactor,gateway:service.hash};
    const candidate=remove?null:await withSecret(entry,walletKdf(password),key=>protectRecovery(entry,options,key));
    const complete=await challenge(db,entry,'settings',phone,remove?'desativar a seguranca por SMS':'confirmar seu celular');
    return (code,active)=>complete(code,async (database,row)=>{
      if (!active()) throw new AccountError('Sessão encerrada.');
      if (remove) delete row.sms;
      else row.sms=candidate;
      row.revision=crypto.randomUUID();
      await write(database,'accounts',s=>s.put(row));
      return profile(row,account.binding);
    });
  });
}

export function backupMaterial(password,salt) {
  return exclusive(async()=>{
    await verifyClient();
    const raw=await derive(password,new Uint8Array([...new TextEncoder().encode('Zypay2/backup/1/'),...salt]));
    try {return await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);}
    finally {raw.fill(0);}
  });
}
export function accountSnapshot(current,password,second) {
  return exclusive(async db=>{
    const entry=await reauthenticate(db,current,password);
    if (entry.transaction) await secondFactor(db,entry,second);
    if (entry.wallet) await withSecret(entry,walletKdf(password),()=>true);
    if (entry.sms) {
      const {phone,twoFactor,gateway}=entry.sms;
      entry.sms={phone,twoFactor,gateway};
    }
    return entry;
  });
}
export function installSnapshot(data,password,apply) {
  return exclusive(async db=>{
    await verifyClient();
    const {id,username,hash,salt,transaction,wallet,sms}=data;
    const proper=row=>row?.algorithm===algorithm && row.salt instanceof Uint8Array && row.salt.length===16 &&
      row.hash instanceof Uint8Array && row.hash.length===32;
    if (!validName(username)||!/^\d{12}$/.test(id)||!proper(data)||transaction && !proper(transaction))
      throw new AccountError('Conta inválida no arquivo.');
    const row={id,username,algorithm,hash,salt,transaction,wallet,revision:crypto.randomUUID()};
    const actual=await derive(password,salt);
    const ok=actual.every((b,i)=>b===hash[i]);
    actual.fill(0);
    if (!ok) throw new AccountError('Informe a senha de acesso usada na data do backup.');
    if (wallet) await withSecret(row,walletKdf(password),async secret=>{
      if (sms) {
        if (normalizePhone(sms.phone)!==sms.phone || typeof sms.twoFactor!=='boolean') throw Error();
        row.sms=await protectRecovery(row,sms,secret);
      }
    });
    const store=db.transaction('accounts').objectStore('accounts');
    const [byId,byName,count]=await Promise.all([result(store.get(id)),result(store.index('username').get(username)),result(store.count())]);
    if (byId || byName) throw new AccountError('Já existe uma conta com esse ID ou nome. Use um perfil vazio para restaurar sem sobrescrever dados.');
    return apply(!count,()=>write(db,'accounts',s=>s.add(row)));
  });
}
