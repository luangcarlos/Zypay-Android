import { addressOf } from './wallet.js';
import { verifyPlan, signStep } from '../payments/celo.js';
import { check } from '../payments/rules.js';

// Este worker vive somente durante uma autorização e não recebe transações arbitrárias.
let wrapped,sessionKey,iv,plan,index,deadline,busy=false;
function discard() {
  wrapped=null;
  sessionKey=null;
  self.close();
}
self.onmessage=async ({data})=>{
  if (busy) return discard();
  busy=true;
  try {
    if (!wrapped) {
      plan=data.plan;
      index=data.start;
      deadline=Date.now()+900000;
      setTimeout(discard,900000);
      await verifyPlan(data.agreement,plan);
      check(addressOf(data.secret)===plan.from && Number.isInteger(index) && index>=0 && index<plan.limits.length);
      sessionKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
      iv=crypto.getRandomValues(new Uint8Array(12));
      wrapped=await crypto.subtle.encrypt({name:'AES-GCM',iv},sessionKey,data.secret);
      self.postMessage({ok:true});
    } else {
      check(Date.now()<deadline && data.index===index && data.tag===plan.tag);
      const key=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv},sessionKey,wrapped));
      let tx;
      try {tx=await signStep(plan,key,index++);}
      finally {key.fill(0);}
      check(Date.now()<deadline);
      self.postMessage({ok:true,tx});
      if (index===plan.limits.length) discard();
    }
  } catch {
    self.postMessage({ok:false});
    discard();
  } finally {data.secret?.fill(0);busy=false;}
};
