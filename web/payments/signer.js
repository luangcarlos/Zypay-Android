import { authorizeWallet } from '../auth/accounts.js';
import { verifyPlan } from './celo.js';
import { digest,check } from './rules.js';

export async function orderSigner(account,password,second,agreement,plan,start,estimate=0) {
  await verifyPlan(agreement,plan);
  const expected=await digest(plan);
  const worker=new Worker(new URL('../auth/order-worker.js',import.meta.url),{type:'module'});
  let disposed=false,pending;
  const timer=setTimeout(close,900000);
  function close() {
    disposed=true;
    clearTimeout(timer);
    worker.terminate();
    pending?.reject(Error('Autorização encerrada. Confirme a continuação da ordem.'));
    pending=null;
  }
  worker.onerror=worker.onmessageerror=close;
  worker.onmessage=({data})=>{
    if (!data.ok || !pending) return close();
    pending.resolve(data.tx);
    pending=null;
  };
  function request(message) {
    check(!pending && !disposed,'Autorização de assinatura indisponível.');
    return new Promise((resolve,reject)=>{
      pending={resolve,reject};
      worker.postMessage(message);
    });
  }
  try {
    const risk=estimate>agreement.cents ? {...agreement,cents:estimate} : agreement;
    await authorizeWallet(account,password,secret=>request({secret,agreement,plan,start}),second,risk);
    return {
      close, valid:()=>!disposed,
      async sign(current,index) {
        check(await digest(current)===expected,'A cotação autorizada foi alterada.');
        const tx=await request({index,tag:plan.tag});
        if (index===plan.limits.length-1) close();
        return tx;
      }
    };
  } catch (err) {close();throw err;}
}
