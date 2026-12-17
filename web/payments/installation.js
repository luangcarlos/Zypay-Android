import { Point,recoverPublicKeyAsync,signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes } from '../auth/vendor/hashes/utils.js';
import { newIdentity,proofValid } from '../p2p/protocol.js';
import { check,encode,hex } from './rules.js';
import { signed,verify } from './journal.js';

const name='Zypay2-Installation:'+new URL('../',import.meta.url).pathname.toLowerCase();
function read(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
// Identidade aleatória desta instalação. Nunca usar hardware, IP, localização ou dados do navegador.
function installation() {
  return navigator.locks.request(name,async()=>{
    const open=indexedDB.open(name,1);
    open.onupgradeneeded=()=>open.result.createObjectStore('device');
    const db=await read(open);
    try {
      const stored=await read(db.transaction('device').objectStore('device').get('signing'));
      if (stored) return stored;
      const {id,key,work,privateKey}=await newIdentity();
      const signer={id,key,work,privateKey};
      const tx=db.transaction('device','readwrite',{durability:'strict'});
      tx.objectStore('device').put(signer,'signing');
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      return signer;
    } finally {db.close();}
  });
}
const message=id=>keccak_256(encode(['Zypay2/installation/1',42220,id]));
export async function bindWallet(secret) {
  const {id}=await installation();
  const signature=await signAsync(message(id),secret,{format:'recovered',prehash:false});
  return Object.freeze({id,signature:hex(signature)});
}
export async function present(account,id,owner,other) {
  const device=await installation();
  check(account.binding?.id===device.id,'Entre novamente para verificar esta instalação.');
  return signed(device,{type:'device',id,node:device.id,owner,other,work:device.work,proof:account.binding.signature});
}
export async function verifyInstallation(record,id,owner,other,wallet) {
  const d=await verify(record,'device');
  check(d.id===id && d.owner===owner && d.other===other && typeof d.proof==='string' && /^[a-f0-9]{130}$/.test(d.proof)
    && Number.isInteger(d.work) && d.work>=0 && d.work<2**32 && await proofValid(d.node,d.work));
  const key=await recoverPublicKeyAsync(hexToBytes(d.proof),message(d.node),{prehash:false});
  const recovered='0x'+hex(keccak_256(Point.fromBytes(key).toBytes(false).subarray(1)).slice(-20));
  check(recovered===wallet.toLowerCase(),'A carteira não pertence à instalação apresentada.');
  return {device:d.node,wallet:recovered};
}
