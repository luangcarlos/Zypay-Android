// Testa a ponte React ↔ Kotlin (mobile.jsx) no Chromium, simulando o lado nativo com as mesmas regras do MainActivity.
// Uso: node tests/bridge.mjs  (requer Playwright com Chromium; ZYPAY_CHROMIUM aponta outro executável)
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const {chromium}=createRequire(import.meta.url)('playwright');
const bundle=(await build({entryPoints:['./mobile.jsx'],bundle:true,format:'esm',platform:'browser',external:['./main.js'],
  target:'chrome100',define:{LOGOS:'["a.png","b.png"]','process.env.NODE_ENV':'"production"'},write:false})).outputFiles[0].text;
const ORIGIN='https://appassets.androidplatform.net';
const html='<!doctype html><meta charset=utf-8><body><div id="android-root"></div><a id="api" href="'+ORIGIN+'/API.md">API</a>'+
  '<a id="bad" href="https://evil.example/">x</a><script type="module" src="./android.js"></script>';

// Simulação do MainActivity: valida id, aplica limites e responde com os mesmos códigos de erro.
const fakeNative=`(() => {
  const seen=[];window.__native=seen;
  const listeners=[];const add=window.addEventListener.bind(window);
  window.addEventListener=(type,fn,opts)=>{if(type==='message')listeners.push(fn);return add(type,fn,opts);};
  window.__connect=(state={})=>{
    const {port1,port2}=new MessageChannel();
    const store=new Map();
    port2.onmessage=({data})=>{
      const m=JSON.parse(data);seen.push(m.action==='session'?'session:'+m.data:m.action);
      if(!/^[0-9a-f-]{36}$/.test(m.id))return;
      const reply=(ok,value=true)=>port2.postMessage(JSON.stringify({id:m.id,ok,value}));
      if(state.locked&&!['capabilities','chunk','finish','cancel','seal','open','session','notify'].includes(m.action))return reply(false,'locked');
      switch(m.action){
        case 'capabilities':return reply(true,{keystore:!!state.keystore});
        case 'seal':{if(state.auth===false)return reply(false,'auth');const {value,aad}=JSON.parse(m.data);
          const blob=btoa(String.fromCharCode(1,...new Uint8Array(12),...new Uint8Array(16)))+'.'+store.size;store.set(blob,[value,aad]);
          return reply(true,btoa(String.fromCharCode(1,...new Uint8Array(12),...new Uint8Array(16),store.size)));}
        case 'open':{const {value,aad}=JSON.parse(m.data);const n=atob(value).charCodeAt(29);
          const entry=[...store.values()][n-1];if(!entry||entry[1]!==aad)return reply(false);return reply(true,entry[0]);}
        case 'session':return reply(m.data==='on'||m.data==='off');
        case 'notify':{const n=JSON.parse(m.data);(window.__alerts??=[]).push(n);return reply(!!n.title&&n.title.length<=80&&n.text.length<=240);}
        case 'external':return reply(m.data===${JSON.stringify(ORIGIN+'/API.md')});
        default:return reply(false);
      }
    };
    const ev={isTrusted:true,source:null,data:'zy-native',ports:[port1]};
    for(const fn of listeners)fn(ev);
  };
})();`;

const browser=await chromium.launch(process.env.ZYPAY_CHROMIUM?{executablePath:process.env.ZYPAY_CHROMIUM}:{});
let failures=0;
async function scenario(name,state,check) {
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(fakeNative);
  await page.route(ORIGIN+'/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/mobile.html')return route.fulfill({contentType:'text/html',body:html});
    if(path==='/android.js')return route.fulfill({contentType:'application/javascript',body:bundle});
    if(path==='/main.js')return route.fulfill({contentType:'application/javascript',body:'window.__main=true;'});
    return route.fulfill({status:403,body:''});
  });
  await page.goto(ORIGIN+'/mobile.html');
  await page.waitForFunction(()=>window.__main===true);
  await page.evaluate(s=>window.__connect(s),state);
  await page.waitForFunction(()=>window.__native.includes('capabilities'));
  try {await check(page);assert.deepEqual(errors,[]);console.log('OK',name);}
  catch(e){failures++;console.error('FALHOU',name,e);}
  await page.close();
}

await scenario('capacidades sem Keystore',{},async page=>{
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>typeof window.NDEFReader),'undefined');
  assert.equal(await page.evaluate(()=>window.ZypayAndroid.deviceKey.available()),false);
  assert.equal(await page.evaluate(()=>Object.isFrozen(window.ZypayAndroid)),true);
  assert.equal(await page.evaluate(()=>{try{window.ZypayAndroid=1}catch{}return typeof window.ZypayAndroid}),'object');
});
await scenario('capacidades com Keystore e sem NFC',{nfc:true,keystore:true},async page=>{
  await page.waitForFunction(()=>window.ZypayAndroid.deviceKey.available());
  assert.equal(await page.evaluate(()=>typeof window.NDEFReader),'undefined');
  assert.equal(await page.evaluate(()=>window.ZypayAndroid.deviceKey.available()),true);
});
await scenario('envelope do Keystore: ida e volta com AAD',{keystore:true},async page=>{
  const out=await page.evaluate(async()=>{
    const k=window.ZypayAndroid.deviceKey,aad=new TextEncoder().encode('conta-1');
    const sealed=await k.seal(new Uint8Array([1,2,3,4]),aad);
    const back=await k.open(sealed,aad);
    let wrongAad;try{await k.open(sealed,new TextEncoder().encode('conta-2'))}catch(e){wrongAad=e.code}
    return {len:sealed.length,first:sealed[0],back:[...back],wrongAad};
  });
  assert.deepEqual(out,{len:30,first:1,back:[1,2,3,4],wrongAad:'failed'});
});
await scenario('entradas inválidas são recusadas antes do nativo',{keystore:true},async page=>{
  const out=await page.evaluate(async()=>{
    const k=window.ZypayAndroid.deviceKey,r=[];
    for(const f of [()=>k.seal('texto'),()=>k.seal(new Uint8Array()),()=>k.seal(new Uint8Array(8193)),
      ()=>k.seal(new Uint8Array(1),new Uint8Array(257)),()=>k.open(new Uint8Array(28))])
      try{await f();r.push('aceito')}catch(e){r.push(e.name)}
    return r;
  });
  assert.deepEqual(out,['TypeError','TypeError','TypeError','TypeError','TypeError']);
  assert.ok(!(await page.evaluate(()=>window.__native)).includes('seal'));
});
await scenario('códigos de erro do nativo chegam ao JavaScript',{keystore:true,auth:false,locked:true},async page=>{
  const out=await page.evaluate(async()=>{
    const r={};
    try{await window.ZypayAndroid.deviceKey.seal(new Uint8Array([9]))}catch(e){r.auth=[e.code,e.message]}
    try{await window.ZypayAndroid.saveBackup(new Blob([new Uint8Array(100)]))}catch(e){r.locked=[e.code,e.message]}
    return r;
  });
  assert.equal(out.auth[0],'auth');
  assert.match(out.auth[1],/Autenticação/);
  assert.equal(out.locked[0],'locked');
  assert.match(out.locked[1],/Desbloqueie/);
});
await scenario('notificação do celular passa com o app bloqueado e corta textos longos',{locked:true},async page=>{
  await page.evaluate(()=>window.ZypayAndroid.notify('Transferência Zypay · Entrada','Agora · + R$ 10,00','id-1'));
  await page.evaluate(()=>window.ZypayAndroid.notify('T'.repeat(200),'x'.repeat(500)));
  const got=await page.evaluate(()=>window.__alerts);
  assert.equal(got.length,2);
  assert.deepEqual(got[0],{title:'Transferência Zypay · Entrada',text:'Agora · + R$ 10,00',tag:'id-1'});
  assert.equal(got[1].title.length,80);
  assert.equal(got[1].text.length,240);
});
await scenario('links externos passam pela lista fechada do nativo',{},async page=>{
  await page.click('#api');
  await page.click('#bad');
  await page.waitForTimeout(100);
  const sent=await page.evaluate(()=>window.__native);
  assert.equal(sent.filter(a=>a==='external').length,2);
  assert.equal(page.url(),ORIGIN+'/mobile.html');
});
await scenario('segunda porta nativa é ignorada',{},async page=>{
  await page.evaluate(()=>window.__connect({keystore:true}));
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.ZypayAndroid.deviceKey.available()),false);
});
await scenario('sessão aberta antes da porta é enviada ao conectar e encerrada no logout',{},async page=>{
  // O cenário conecta a porta depois de main.js; aqui a sessão começa só depois, então testamos os dois sentidos.
  await page.evaluate(()=>window.ZypayAndroid.navigation('Início',()=>''));
  await page.evaluate(()=>window.ZypayAndroid.navigation('Mercado',()=>''));
  await page.evaluate(()=>window.ZypayAndroid.navigation(null));
  await page.waitForTimeout(100);
  assert.deepEqual((await page.evaluate(()=>window.__native)).filter(a=>a.startsWith('session')),['session:on','session:off']);
});
{
  // Sessão já aberta quando a porta nativa chega: o estado é reenviado na conexão.
  const page=await browser.newPage();
  await page.addInitScript(fakeNative);
  await page.route(ORIGIN+'/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/mobile.html')return route.fulfill({contentType:'text/html',body:html});
    if(path==='/android.js')return route.fulfill({contentType:'application/javascript',body:bundle});
    if(path==='/main.js')return route.fulfill({contentType:'application/javascript',body:"window.ZypayAndroid.navigation('Início',()=>'');window.__main=true;"});
    return route.fulfill({status:403,body:''});
  });
  await page.goto(ORIGIN+'/mobile.html');
  await page.waitForFunction(()=>window.__main===true);
  await page.evaluate(()=>window.__connect({}));
  await page.waitForTimeout(150);
  try {
    assert.deepEqual((await page.evaluate(()=>window.__native)).filter(a=>a.startsWith('session')),['session:on']);
    console.log('OK sessão aberta antes da porta nativa');
  } catch(e){failures++;console.error('FALHOU sessão antes da porta',e);}
  await page.close();
}
await browser.close();
if(failures) {console.error(failures,'cenário(s) falharam');process.exit(1);}
