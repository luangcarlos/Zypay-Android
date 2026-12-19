// =============================================================================
// ZYPAY · TELAS DE PAGAMENTO (payments/ui.js)
// Pagar/Receber com Zypay e PIX, Conferir, janela de processamento, Mercado,
// tela da ordem (com e sem escrow), comprovante e notificações de pagamento.
// Componentes, estados e textos padrão: pwa/kit.js. Regras: GUIA-INTERFACE.md.
// =============================================================================
import { startEngine, pending, status, canStop, old, cancelable, manualClose } from './engine.js';
import {listenApi} from '../api/service.js';
import { brl, usdc, units, invoiceCode, pixCode, commissionAddress, check, fee, liquidityShortage, pageOf } from './rules.js';
import { balance } from './celo.js';
import {invoiceBRL,exchange,currentPrice,paired,centsFor} from './prices.js';
import { policy } from './reputation.js';
import { elevated,pixLimit } from './risk.js';
import { suspiciousVotes } from './witnesses.js';
import qrcode from './vendor/qrcode-generator/qrcode.js';
import { hasSession,forgetSession,overDaily,dailyMessage,highMessage } from '../auth/accounts.js';
import { Action, State, escrowAddress, minBond, tradeTerms } from './escrow.js';
import { receiptPdf } from './pdf.js';
import { authorizeTitle } from './escrow-desk.js';
import { esc, line, button, flow, TEXT } from '../pwa/kit.js';

const $ = id=>document.getElementById(id);
// Cartão do recebedor no Conferir PIX: nome em destaque, chave e valor (quando o código tem valor).
const payeeCard = pix => `<div class="payee-card"><span class="payee-icon" aria-hidden="true">${esc((pix.name||'?').trim().charAt(0).toUpperCase())}</span>
  <div class="payee-info"><small>Recebedor</small><strong>${esc(pix.name||'Não informado')}</strong><small class="payee-key">${esc(pix.key||'')}</small></div>
  ${pix.cents ? `<b class="payee-amount">${esc(brl(pix.cents))}</b>` : ''}</div>`;
// Linhas rótulo/valor, valores encurtados e botões: componentes únicos do kit.
const row = line;
const btn = button;
const when = time => new Date(time).toLocaleString('pt-BR');
const price = n => 'R$ '+(n/1e6).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:6});
// Nome pela ótica de quem vê: no Receber PIX o mediador envia USDC (vende) e no Pagar PIX
// recebe USDC (compra). O cliente vê Recebimento ou Pagamento PIX.
const kindName = o => o.kind==='zypay' ? 'Zypay' :
  o.maker ? (o.kind==='receivePix' ? 'Venda de USDC no Mercado' : 'Compra de USDC no Mercado') :
  o.kind==='payPix' ? 'Pagamento PIX' : 'Recebimento PIX';
const transferTab = 'navigate|Transferências';
const payerWarning = 'A troca depende do mediador. O envio de USDC é irreversível e a rede não consegue obrigar o mediador a pagar o PIX.';
const errorBox = '<div id="payError" role="alert" class="error"></div>';
// Regra do Luan (18/12): no PIX, comissão e gás são de quem usa o Zypay.
const pixFees = 'A comissão de 0,5% e o gás da rede (0,02 USDC) são cobrados de você. Quem paga ou recebe pelo app do banco não paga taxa.';
const pause = ms => new Promise(done=>setTimeout(done,ms));
// Falhas passageiras antes da assinatura: a transferência tenta de novo sozinha.
const passing = [/concordância de dois servidores/,/dois servidores disponíveis/,/consulta à rede Celo falhou/,
  /Mantenha os dois aplicativos/,/outro dispositivo não respondeu/,/outra parte não confirmou/,/cotação mudou/,
  /custo da rede mudou/,/Votação divergente/,/votação divergiu/,/ao menos um voto externo/,/Failed to fetch|NetworkError|tempo/i];
// Janela de processamento: círculo girando até concluir ou falhar.
function processing() {
  let box=document.getElementById('zyProcessing');
  if (!box) {
    box=document.createElement('div');
    box.id='zyProcessing';
    box.setAttribute('role','dialog');
    box.setAttribute('aria-modal','true');
    // Estilo em index.php (seção "Janela de processamento"). Textos em pwa/kit.js (TEXT).
    box.className='zy-overlay';
    box.innerHTML=`<div class="zy-box">
        <div class="zy-spin"></div>
        <div class="zy-icon" style="display:none"></div>
        <h3 class="zy-title">${TEXT.processing}</h3>
        <p class="zy-step" role="status"></p>
        <p class="zy-left"></p>
        <p class="zy-tries"></p>
        <p class="zy-text"></p>
        <form class="zy-ask" style="display:none"><label for="zySecond">${TEXT.secretLabel}</label>
          <input id="zySecond" type="password" autocomplete="off">
          <button class="primary">${TEXT.transfer}</button>
          <button type="button" class="secondary zy-cancel">${TEXT.cancel}</button></form>
        <details class="zy-logs" style="display:none"><summary class="zy-logs-title">${TEXT.logs}</summary>
          <textarea readonly rows="8"></textarea>
          <button type="button" class="secondary zy-copy">${TEXT.copyLogs}</button></details>
        <button type="button" class="primary zy-close" style="display:none">${TEXT.close}</button>
      </div>`;
    document.body.append(box);
  }
  const q=c=>box.querySelector(c);
  q('.zy-spin').style.display='';q('.zy-icon').style.display='none';q('.zy-close').style.display='none';
  q('.zy-ask').style.display='none';q('.zy-logs').style.display='none';
  q('.zy-title').textContent=TEXT.processing;q('.zy-text').textContent='';
  for (const c of ['.zy-step','.zy-left','.zy-tries']) q(c).textContent='';
  let heading=TEXT.processing;
  return {
    text:t=>{q('.zy-text').textContent=t;},
    title:t=>{heading=t;q('.zy-title').textContent=t;},
    // Só o número da etapa, quantas faltam e a tentativa. O detalhe vai para os logs.
    progress(step,total,tries=1) {
      const left=total-step;
      q('.zy-step').textContent='Etapa '+step+' de '+total;
      q('.zy-left').textContent=left>1?'Faltam '+left+' etapas':left===1?'Falta 1 etapa':'Última etapa';
      q('.zy-tries').textContent=tries>1?'Tentativa '+tries:'';
    },
    close:()=>box.remove(),
    // Senha de transações (contas antigas que a têm) ou senha da conta. Resolve null ao cancelar.
    secret(title=TEXT.confirmTransfer,text=TEXT.secretText,action=TEXT.transfer,label=TEXT.secretLabel) {
      return new Promise(resolve=>{
        const form=q('.zy-ask'), input=q('#zySecond');
        form.querySelector('label').textContent=label;
        q('.zy-spin').style.display='none';q('.zy-title').textContent=title;
        q('.zy-text').textContent=text;form.querySelector('button.primary').textContent=action;
        form.style.display='';input.value='';input.focus();
        const done=value=>{form.style.display='none';q('.zy-spin').style.display='';
          q('.zy-title').textContent=heading;q('.zy-text').textContent='';resolve(value);};
        form.onsubmit=ev=>{ev.preventDefault();const v=input.value;input.value='';done(v);};
        q('.zy-cancel').onclick=()=>{input.value='';box.remove();resolve(null);};
      });
    },
    finish(ok,message,done,logs,notice) {
      for (const c of ['.zy-left','.zy-tries']) q(c).textContent='';
      // Pedido do Luan: a mensagem de erro não mostra o motivo; ele vai só para os logs do erro.
      if (!ok && !notice) {
        logs='Motivo: '+(message||'desconhecido')+(logs?'\n\n'+logs:'');
        message=TEXT.failedText;
      }
      q('.zy-step').textContent='';
      if (logs) {
        const area=q('.zy-logs textarea');area.value=logs;q('.zy-logs').style.display='';
        q('.zy-logs-title').textContent=ok?TEXT.details:TEXT.logs;
        q('.zy-copy').onclick=async()=>{
          try {await navigator.clipboard.writeText(area.value);q('.zy-copy').textContent=TEXT.logsCopied;}
          catch {area.select();q('.zy-copy').textContent=TEXT.logsSelect;}
        };
      }
      q('.zy-spin').style.display='none';
      const icon=q('.zy-icon');icon.style.display='';icon.textContent=ok?'✓':'!';icon.className='zy-icon '+(ok?'zy-ok':'zy-bad');
      q('.zy-title').textContent=ok?TEXT.done:TEXT.failedTitle;
      q('.zy-text').textContent=message;
      const close=q('.zy-close');close.style.display='';close.focus();
      close.onclick=()=>{box.remove();done?.();};
    }
  };
}

// Etapas de cada operação, pela ótica de quem vê. Zypay e PIX têm 4 etapas para o
// cliente (pagador ou recebedor); o mediador acompanha 3.
const flowTitle = o => o.maker ? kindName(o) : o.kind==='zypay' ? (o.sender?'Transferência Zypay':'Recebendo transferência') :
  o.kind==='payPix' ? 'Pagamento PIX' : 'Recebimento PIX';
const flowTotal = o => o?.maker ? 3 : 4;
export function stepOf(o) {
  if (o.escrow) {
    const st=o.chain?.state??0;
    if (o.role==='mediator') return st<State.Funded ? 1 : st<State.Paid ? 2 : 3;
    if (o.kind==='payPix') return o.pending ? 1 : !o.funded ? 2 : st<State.Paid ? 3 : 4;
    return o.pending ? 1 : o.markedPaid || st>=State.Paid ? 3 : 2;
  }
  if (o.maker) return !o.hashes ? 1 : !o.confirmed && !o.signature ? 2 : 3;
  if (o.kind==='zypay') return o.sender ? (!o.hashes ? 2 : !o.confirmed ? 3 : 4) :
    (!o.authorization ? 1 : !o.hashes ? 2 : !o.signature ? 3 : 4);
  if (o.kind==='payPix') return !o.hashes ? 2 : !o.confirmed ? 3 : 4;
  return !o.pixPaid ? 2 : !o.hashes ? 3 : 4;
}
// Janela com etapas e tentativas; as linhas detalhadas ficam no registro e só aparecem
// no fim (Ver detalhes / Ver logs do erro). Sem senha, chave ou dado bancário.
function tracker(title,total) {
  const box=processing();
  box.title(title);
  const logs=[], started=Date.now();
  let step=0,tries=1,seen='';
  const paint=()=>box.progress(step,total,tries);
  return {box,
    log(line) { if (line && !logs.at(-1)?.endsWith(' '+line)) logs.push('+'+((Date.now()-started)/1000).toFixed(1)+'s '+line); },
    // Avança a etapa; um erro novo na mesma etapa conta como nova tentativa.
    at(n,err='',attempts=0) {
      if (n!==step) { step=n; tries=1; seen=''; }
      if (err && err!==seen) { if (seen) tries++; seen=err; }
      tries=Math.max(tries,attempts);
      paint();
    },
    retry() { tries++; paint(); },
    report(o) {
      const st=window.ZypayP2P?.getState?.()||{};
      return ['Zypay · '+new Date(started).toISOString(),
        ...(o ? ['Ordem '+o.id+' · '+o.kind+' · '+status(o),'Erro da ordem: '+(o.error||'-'),
          ...(o.charges ? ['Cobranças ao mediador: '+o.charges+(o.chargedAt?' · última '+new Date(o.chargedAt).toISOString():'')] : []),
          'Transações: '+(o.hashes||o.txs||[]).join(', ')] : []),
        'Etapa '+step+' de '+total+' · tentativa '+tries,
        'Rede: '+(st.status||'-')+' · nós '+(st.onlinePeers?.length??'-')+' · WebRTC '+(st.connected?.length??'-')+' · bootstrap '+(st.host||'-'),
        'Navegador: '+navigator.userAgent,'',...logs].join('\n');
    }};
}

function codeBox(value, label) {
  const qr = qrcode(0,'M');
  qr.addData(value,'Byte');
  qr.make();
  return `<div style="text-align:center"><img alt="QR Code" style="width:100%;max-width:350px;image-rendering:pixelated" src="${qr.createDataURL(5,20)}"></div>
    <label for="receiveCode">${label}</label><input id="receiveCode" readonly value="${esc(value)}">
    ${btn('copyReceive','Copiar código','secondary')}`;
}

export async function detector() {
  if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats().catch(()=>[])).includes('qr_code'))
    return new BarcodeDetector({formats:['qr_code']});
  await import('./vendor/jsqr/jsQR.js');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  return {async detect(video) {
    if (!video?.videoWidth) return [];
    const scale = Math.min(1,1024/video.videoWidth);
    canvas.width = Math.floor(video.videoWidth*scale);
    canvas.height = Math.floor(video.videoHeight*scale);
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    const raw = ctx.getImageData(0,0,canvas.width,canvas.height);
    const found = window.jsQR(raw.data,raw.width,raw.height);
    return found ? [{rawValue:found.data}] : [];
  }};
}

export function paymentUI({access,render,back,toast,ask,movements,refresh,field,pagination=()=>''}) {
  const pasted=new WeakMap(),reviewed=new WeakMap();
  document.addEventListener('paste',event=>{
    if (event.target.id!=='transferCode' || !event.clipboardData) return;
    pasted.set(event.target,event.clipboardData.getData('text/plain').trim());
  },true);
  document.addEventListener('input',event=>{
    if (event.target.id==='transferCode' && event.isTrusted && !event.target.value) pasted.delete(event.target);
    if (event.target.id==='receiveValue' || event.target.id==='pixAmount') liquidityCheck();
    if (event.target.id==='contactSearch' && $('contactList')) $('contactList').innerHTML=contactRows(event.target.value);
    if (event.target.id==='contactId' && $('contactName')) {
      const saved=contacts().find(c=>c.id===event.target.value.trim().toLowerCase());
      if (saved && !$('contactName').value) $('contactName').value=saved.name;
    }
  },true);
  let engine,close,controller,current,quote,loading,reason,version=0,shown='';
  const leave = () => {
    controller?.abort();
    current = quote = null;
    version++;
  };
  const history = () => {
    movements.length = 0;
    for (const o of engine.state.orders.filter(o=>o.hashes)) {
      const d = o.agreement.data;
      const amount = o.sender ? (o.kind==='receivePix' ? d.gross + fee(d.gross) + o.cost : d.gross) : o.net;
      const rate=d.price||currentPrice(engine)?.price;
      // Taxas pagas por quem enviou: comissão de 0,5% e o gás da Celo (cobrado em USDC).
      const fees=o.sender && o.failed!=='principal' ? fee(d.gross)+(o.cost||o.plan?.cost||0) : 0;
      // Só a transferência Zypay mantém Saída/Entrada no nome; nas demais o sinal e a cor já dizem.
      movements.push([kindName(o)+(o.kind==='zypay'?(o.sender?' · Saída':' · Entrada'):''),when(o.created),
        (o.sender?'− ':'+ ')+paired(o.failed==='principal'?o.partial||0:amount,rate),!o.sender,o.failed?'failed':o.done?'done':'pending',o,
        fees?paired(fees,rate):'']);
    }
    // Negociações com escrow: entram no extrato quando há valor travado ou já liquidado.
    for (const t of engine.state.escrows||[]) {
      if (!t.chain || t.chain.state<State.Funded && !t.done) continue;
      const out=t.kind==='receivePix' ? t.role==='mediator' : t.role==='client';
      const k=tradeTerms(t);
      const amount=t.role==='mediator' ? (t.kind==='receivePix' ? k.amount+k.fee : k.amount) : k.client;
      const moved=!t.done || t.settled==='buyer';
      t.chainEscrow=escrowAddress();
      // Regra do Luan (18/12, t.payer): comissão e gás do mediador são de quem usa o Zypay.
      // Negociações anteriores: a comissão saía de quem travava o valor (mediador no Receber PIX).
      const fees=!moved ? 0 : t.payer ? (t.role==='client' ? k.fee+k.gas : 0) :
        (t.kind==='receivePix' ? t.role==='mediator' : t.role==='client') ? k.fee : 0;
      movements.push([kindName(t),when(t.created),(out?'− ':'+ ')+paired(moved?amount:0,t.price),!out,
        t.failed?'failed':t.done?(t.settled==='buyer'?'done':'reversed'):'pending',t,fees?paired(fees,t.price):'']);
    }
    movements.sort((a,b)=>b[5].created-a[5].created);
  };
  // Comprovante completo (tela do extrato e PDF): dados do PIX e da rede numa lista
  // de [rótulo, valor] em texto puro. Quem exibe faz o escape.
  function receipt(o) {
    const lines=[], add=(a,b)=>{ if (b!==undefined && b!==null && b!=='') lines.push([a,String(b)]); };
    const esc0=o.escrow, d=o.agreement?.data||{};
    const rate=esc0 ? o.price : d.price||o.price;
    const gross=esc0 ? o.gross : d.gross||o.gross;
    const cents=esc0 ? o.cents : d.cents;
    const entry=movements.find(m=>m[5]===o);
    let code; try { code=o.code ? pixCode(o.code) : null; } catch { code=null; }
    add('Tipo',kindName(o));
    add('Situação',status(o));
    add('Data e horário',when(o.created));
    if (o.done) add('Conclusão',when(o.done));
    add('Identificação',o.id);
    if (o.kind!=='zypay') {
      lines.push('# Dados do PIX');
      add('Valor da transferência',cents ? brl(cents) : '');
      const name=o.receiver?.name || code?.name;
      add(o.kind==='receivePix' ? 'Recebedor do PIX (mediador)' : 'Recebedor do PIX',name||'Não informado');
      // O recebedor vem da instituição do mediador; se diferir do nome gravado no código, os dois aparecem.
      if (o.receiver?.name && code?.name && o.receiver.name.toLowerCase()!==code.name.toLowerCase()) add('Nome no código PIX',code.name);
      add('Banco de destino',o.receiver?.bank || 'Não informado pela instituição');
      if (code?.key) add('Chave ou localização',code.key);
      if (o.end) add('Identificador PIX (E2E)',o.end);
    }
    lines.push('# Dados da rede');
    const from=esc0 ? (o.kind==='receivePix' ? o.mediator : o.client) : d.from||(o.sender?access.account.address:'');
    const to=esc0 ? (o.kind==='receivePix' ? o.client : o.mediator) : d.to||o.to;
    add('Carteira de origem',from);
    add('Carteira de destino',to);
    add('Valor em USDC',gross ? usdc(gross) : '');
    const k=esc0 ? tradeTerms(o) : null;
    // Pedido do Luan (18/12): só o que esta carteira pagou; sem cobrança, R$ 0,00 (nada da outra parte).
    add('Taxas cobradas',entry?.[6] || brl(0));
    if (esc0 && o.payer && o.role==='client') { add('Comissão de 0,5%',paired(k.fee,rate)); add('Gás',paired(k.gas,rate)); }
    if (!esc0 && o.cost) add('Gás',rate ? paired(o.cost,rate) : usdc(o.cost));
    add('Valor por unidade USDC',rate ? price(rate) : '');
    if (o.balanceBefore!==undefined) add('Saldo USDC antes',usdc(o.balanceBefore));
    if (o.balance!==undefined) add('Saldo USDC após a transferência',usdc(o.balance));
    const hashes=o.txs?.length && esc0 ? o.txs : o.hashes||[];
    hashes.forEach((h,i)=>add(hashes.length>1 ? 'Transação na Celo '+(i+1) : 'Transação na Celo',typeof h==='string' ? h : h?.hash));
    if (o.peer) add('Nó da outra parte',o.peer);
    add('Moeda e rede','USDC · Celo (42220)');
    // Cartão Contrato só quando há escrow (pedido do Luan, 18/12: sem contrato, o cartão não aparece).
    if (esc0) {
      lines.push('# Contrato');
      add('Contrato',String(o.contract||o.chainEscrow||escrowAddress()||''));
      add('Caução do mediador',usdc(o.chain?.bond||minBond(o.gross)));
    }
    return {title:kindName(o),amount:entry?.[2]||'',lines};
  }
  // Logo do app (versão para fundo claro) em pixels RGB sobre branco, comprimido quando o aparelho permite.
  async function pdfLogo() {
    try {
      const img=document.querySelector('img.lightlogo');
      if (!img?.naturalWidth) return null;
      const width=400, height=Math.round(width*img.naturalHeight/img.naturalWidth);
      const c=document.createElement('canvas'); c.width=width; c.height=height;
      const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,width,height); g.drawImage(img,0,0,width,height);
      const px=g.getImageData(0,0,width,height).data, rgb=new Uint8Array(width*height*3);
      for (let i=0,j=0;i<px.length;i+=4) { rgb[j++]=px[i]; rgb[j++]=px[i+1]; rgb[j++]=px[i+2]; }
      if (typeof CompressionStream==='function') {
        const data=new Uint8Array(await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
        return {width,height,data,deflate:true};
      }
      return {width,height,data:rgb};
    } catch { return null; }
  }
  async function shareReceipt(id) {
    const o=engine?.order(id) || engine?.escrow?.trade(id);
    check(o,'Movimentação não encontrada.');
    const r=receipt(o);
    const blob=receiptPdf({title:'Comprovante · '+r.title,subtitle:r.amount,lines:r.lines,logo:await pdfLogo(),
      footer:'Comprovante gerado no aparelho pelo Zypay em '+new Date().toLocaleString('pt-BR')+'.'});
    const name='comprovante-zypay-'+String(o.id).slice(0,8)+'.pdf';
    if (window.ZypayAndroid?.sharePdf) return window.ZypayAndroid.sharePdf(blob,name);
    const file=new File([blob],name,{type:'application/pdf'});
    if (navigator.canShare?.({files:[file]})) {
      try { await navigator.share({files:[file],title:'Comprovante Zypay'}); return; }
      catch (err) { if (err.name==='AbortError') return; }
    }
    const url=URL.createObjectURL(blob), a=document.createElement('a');
    a.href=url; a.download=name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  const sideFor = kind => kind==='payPix'?'Compra':'Venda';
  const liquidity = kind => { try { return engine?.liquidity(kind) || 0; } catch { return 0; } };
  const available = kind => liquidity(kind)>0;
  // Regra de liquidez: o valor digitado é conferido contra as ofertas vigentes do Mercado
  // antes de prosseguir. Sem oferta única que atenda, o aviso aparece na hora e o botão trava.
  function liquidityInput() {
    const input=$('pixAmount') || ($('receiveValue')?.form?.dataset.method==='PIX' ? $('receiveValue') : null);
    return input && {input,kind:input.id==='pixAmount'?'payPix':'receivePix',hint:$('liquidityHint')};
  }
  function liquidityOver() {
    const f=liquidityInput();
    if (!f || !engine || !f.input.value.trim()) return false;
    let cents;
    try { cents=units(f.input.value,2); } catch { return false; }
    return cents>liquidity(f.kind);
  }
  // Ofertas com escrow: pergunta aos mediadores se estão prontos antes de liberar o Continuar.
  function escrowOffers(kind) {
    if (!engine?.escrow) return [];
    return engine.mesh.offers().filter(o=>o.escrow===1 && o.side===sideFor(kind));
  }
  function liquidityCheck() {
    const f=liquidityInput();
    if (!f?.hint) return;
    const pool=escrowOffers(f.kind);
    if (pool.length) engine.escrow.probe(pool).catch(()=>{});
    const max=engine ? liquidity(f.kind) : 0, over=liquidityOver();
    const why=!max && pool.length ? engine?.escrow?.reason(pool) : '';
    const text=!engine ? '' : !max && engine.escrow?.probing(pool) ? 'Confirmando que o mediador está pronto…' :
      why ? 'Há oferta no Mercado, mas o mediador não está pronto agora: '+why : over ? liquidityShortage(max) :
      max>0 ? 'Liquidez disponível no Mercado: até '+brl(max)+' por operação.' : liquidityShortage(0);
    if (f.hint.textContent!==text) f.hint.textContent=text;
    f.hint.className=over||engine&&!max ? 'error' : 'hint';
    // Barra: quanto do máximo por operação o valor digitado usa.
    const bar=$('liquidityBar');
    if (bar) {
      let cents=0; try { cents=f.input.value.trim() ? units(f.input.value,2) : 0; } catch {}
      bar.hidden=!(max>0);
      const fill=bar.firstElementChild;
      if (fill) { fill.style.width=(max>0 ? Math.min(100,Math.round(cents/max*100)) : 0)+'%'; fill.className=over?'over':''; }
      bar.setAttribute('aria-valuenow',String(max>0 ? Math.min(100,Math.round(cents/max*100)) : 0));
    }
    const button=f.input.form?.querySelector('button.primary');
    if (button && !f.input.form.hasAttribute('aria-busy')) button.disabled=!!engine && (over || !max);
  }
  function reputationHtml(o) {
    const s=engine.stats.get(o.peer);
    let html=row('Falhas locais consecutivas',(s?.failures || 0)+' de '+policy.localFailures);
    if (s?.total) {
      const percent=(s.disputed/s.total).toLocaleString('pt-BR',{style:'percent',maximumFractionDigits:2});
      html+=row('Transações denunciadas na rede',s.disputed+' de '+s.total+' ('+percent+')');
    }
    if (s?.reporters) html+=row('Nós que denunciaram',s.reporters);
    if (s?.alerts) html+=row('Alertas sem recibo bilateral',s.alerts);
    if (o.reportedAt) html+='<p>Falha registrada nesta negociação.</p>';
    if (s?.conflict) html+='<p>Nó bloqueado por assinaturas conflitantes.</p>';
    else if (s?.local) html+='<p>Nó bloqueado localmente após três falhas consecutivas.</p>';
    else if (s?.network) html+='<p>Novas negociações bloqueadas pela taxa de denúncias na rede.</p>';
    return html;
  }
  // live: só ordens dentro do prazo (tela Notificações). As de prazo encerrado seguem
  // vigiadas pelo motor (PIX atrasado ainda é liquidado), mas viram notificação apagável.
  function pendingHtml(live=false) {
    if (!engine) return `<p role="status">${esc(reason || 'Abrindo pagamentos. Se houver outra aba desta conta, use-a ou feche-a.')}</p>`;
    // Cobranças geradas a pedido de um contato só aparecem quando o pagador se conecta.
    const list = [...engine.state.orders.filter(o=>pending(o) && !(live && old(o)) && !(o.contact && !o.peer)),...(engine.state.escrows||[]).filter(pending)];
    return list.length ? `<section class="panel"><h3>Em andamento</h3>${secretNote()}${list.map(o=>
      btn('showOrder|'+o.id,kindName(o)+' · '+esc(status(o))+(o.api?' · API':''),'secondary')).join('')}</section>`:'';
  }
  // Última falha passageira do motor nesta ordem: fica só em "Ver logs" (pedido do Luan: sem motivo na tela).
  const orderLogs = o => !o.done && !o.failed && o.error ? `<details class="order-logs"><summary>${TEXT.logs}</summary>
    <textarea readonly rows="4">${esc(o.error)}</textarea></details>` : '';
  // Conta com senha de transações e app reaberto: as etapas assinadas das negociações em
  // andamento esperam a senha. Um aviso com o botão aparece na lista e na tela da ordem.
  const secretName=()=>access.account?.protected?'senha de transações':'senha da conta';
  function secretNote() {
    return engine?.escrow?.needsSecret() ? '<p class="error">Há negociações em andamento esperando a sua '+secretName()+' para continuar sozinhas.</p>'+
      btn('armMediation','Confirmar senha e continuar') : '';
  }
  // Contestações abertas viram notificação (uma por negociação) com o caminho para concluir.
  function disputeNotes() {
    if (!engine) return [];
    return (engine.state.escrows||[]).filter(t=>!t.done && !t.failed && t.chain?.state===State.Disputed).map(t=>
      [kindName(t)+' · Contestação aberta',(t.role==='client' && t.kind==='receivePix' ? 'Pague o código novo para concluir' : 'Prazo')+
        (t.chain.resolveBy ? ' até '+when(t.chain.resolveBy*1000) : ''),paired(t.gross,t.price),t.role==='client','dispute',t])
      // Pagar PIX: o mediador informou o PIX pago. O cliente confere com quem recebeu e libera ou contesta.
      .concat((engine.state.escrows||[]).filter(t=>!t.done && !t.failed && t.role==='client' && t.kind==='payPix' && t.chain?.state===State.Paid).map(t=>
        [kindName(t)+' · O mediador informou o PIX pago','Confira com quem recebeu e libere ou conteste'+
          (t.chain.releaseBy ? ' até '+when(t.chain.releaseBy*1000) : ''),paired(t.gross,t.price),true,'paid',t]))
      // Mediador: a instituição segura o PIX até a aprovação manual (evento crítico do Asaas ou
      // aprovação pendente na Woovi). Uma notificação por negociação, com o prazo do escrow.
      .concat((engine.state.escrows||[]).filter(t=>!t.done && !t.failed && t.role==='mediator' && t.authorize && !t.end).map(t=>
        [kindName(t)+' · '+authorizeTitle(t.authorizeKind),'A instituição pede aprovação manual'+
          (t.chain?.payBy ? '. Prazo até '+when(t.chain.payBy*1000) : ''),paired(t.gross,t.price),false,'authorize',t]));
  }
  function expiredNotes() {
    if (!engine) return [];
    return engine.state.orders.filter(o=>pending(o) && old(o)).map(o=>
      [kindName(o),when(o.expires)+' · '+status(o),'',!o.sender,'expired',o]);
  }
  function update() {
    const wallet=document.querySelector('.wallet');
    wallet?.onpricechange?.();
    if (wallet && engine && !currentPrice(engine)) exchange(engine).then(()=>wallet.onpricechange?.(),()=>{});
    if ($('pendingOrders')) $('pendingOrders').innerHTML = pendingHtml($('pendingOrders').dataset.live==='1');
    if ($('orderStatus') && current) {
      if ($('orderError')) $('orderError').textContent=current.error||'';
      const reputation=$('orderReputation');
      if (reputation) {
        if (reputation.dataset.settle!==String(engine.canSettle(current)) && !loading) return show(current);
        reputation.innerHTML=reputationHtml(current);
      }
      if (receiving(current) && !watching.size) {
        const seen=current.id;
        if (shown!==seen) { shown=seen; watched.add(seen); queueMicrotask(()=>watchReceive(current)); }
      }
      const next = status(current);
      if (($('orderStatus').textContent !== next ||
          !!$('apiWaiting')!==(engine.apiPermit?.id===current.id)) && !$('payPassword') && !loading) show(current);
    }
    // Quem recebe vê a janela de etapas em qualquer tela assim que a operação começa
    // (por exemplo, uma cobrança Zypay lida pelo pagador ou um PIX confirmado com o app em outra página).
    // Transferência por ID de usuário (contato) não abre janela para quem recebe: só a
    // notificação depois da conclusão (pedido do Luan, 18/12).
    if (engine && !watching.size && !transferring && !document.getElementById('zyProcessing')) {
      const incoming=engine.state.orders.find(o=>receiving(o) && !o.contact && !watched.has(o.id) && Date.now()-o.created<30*60000);
      if (incoming) { watched.add(incoming.id); queueMicrotask(()=>watchReceive(incoming)); }
    }
    if ($('offerList')) {
      const html=offersHtml($('offerList').dataset.side);
      if ($('offerList').innerHTML!==html) $('offerList').innerHTML=html;
    }
    const notice=$('pixAvailability');
    if (notice) {
      const pool=escrowOffers(notice.dataset.kind);
      if (pool.length) engine.escrow.probe(pool).catch(()=>{});
      const max=liquidity(notice.dataset.kind);
      const why=!max && pool.length ? engine?.escrow?.reason(pool) : '';
      notice.textContent=max ? 'Há ofertas no Mercado. O valor de cada operação é limitado à liquidez disponível.' :
        engine?.escrow?.probing(pool) ? 'Confirmando que o mediador está pronto…' :
        why ? 'Há oferta no Mercado, mas o mediador não está pronto agora: '+why :
        'PIX indisponível. Aguardando ofertas no Mercado.';
      for (const el of notice.closest('section').querySelectorAll('button')) {
        if (!el.form?.hasAttribute('aria-busy')) el.disabled=!max;
      }
    }
    liquidityCheck();
  }
  let session;
  function start() {
    const owner = access.account;
    if (session && session.owner.id===owner.id && session.owner.revision===owner.revision && engine) {
      session.locked=false; session.background=false;
      history();refresh();update();
      return;
    }
    end();
    const currentSession=session={owner,locked:false};
    // open: conta aberta na tela (API e ações do usuário). unlocked: o motor pode agir; com a
    // sessão expirada sozinha, segue em segundo plano enquanto houver oferta ou negociação aberta.
    const same=()=>session===currentSession && (access.account||currentSession.owner)?.revision===owner.revision;
    const open=()=>same() && !currentSession.locked && access.account?.revision===owner.revision;
    const unlocked=()=>same() && (!currentSession.locked || currentSession.background);
    let previous = '',notice = '';
    close = startEngine(owner,()=>session===currentSession,(e,err)=>{
      if (session!==currentSession) return;
      engine=e;
      if (e) e.userUnlocked=open;
      if (e && !currentSession.api) currentSession.api=listenApi(e,toast);
      reason=err;
      // Em segundo plano até acabar o que estava aberto; depois a carteira sai da memória.
      if (currentSession.locked && currentSession.background && e && !busy(e)) {
        currentSession.background=false;
        forgetSession(owner.id);
      }
      if (!open()) return;
      if (!engine) { update(); return; }
      const v = [...e.state.orders,...(e.state.escrows||[])].map(o=>o.id+status(o)).join()+'-'+(currentPrice(e)?.price||'');
      if (previous!==v) {
        history();
        refresh();
        previous=v;
      }
      const action = e.state.orders.find(o=>o.maker && !o.done && (o.credit&&!o.hashes || o.readyPix&&!o.paying));
      if (action && notice!==action.id) { notice=action.id; toast('Autorize a operação pendente em Transferências.'); }
      if (e.escrow?.needsSecret() && notice!=='secret') { notice='secret'; toast('Confirme a senha de transações em Transferências para concluir as negociações em andamento.',false); }
      update();
    },unlocked);
  }
  // Há algo que o motor precisa continuar fazendo sem ninguém na tela?
  function busy(e=engine) {
    if (!e?.state) return false;
    const t=Date.now();
    return e.state.offers?.some(o=>!o.closed && o.expires>t) || e.state.orders?.some(o=>pending(o) && !old(o)) ||
      (e.state.escrows||[]).some(x=>!x.done && !x.failed);
  }
  function end(automatic=false,background=false) {
    leave();
    if (automatic && session) {
      engine?.cancelApi();
      session.locked=true;
      session.background=!!background;
      loading=null;
      movements.length=0;
      return;
    }
    session?.api?.();
    session=null;
    close?.();
    close=null;
    engine = reason = loading = null;
    movements.length=0;
  }
  function error(err) {
    const msg = err instanceof TypeError ? 'Não foi possível consultar o serviço. Verifique a conexão.' : err.message;
    if ($('payError')) $('payError').textContent=msg;
    else toast(msg,false);
  }
  async function execute(fn,next,fail) {
    // Nunca ignorar o clique em silêncio: avisa que outra operação ainda está em andamento.
    if (loading) {
      const busy=Error('Aguarde: outra operação ainda está em andamento.');
      if (fail) return fail(busy);
      if ($('payError')) $('payError').textContent=busy.message;
      return;
    }
    if (!engine) { const err=Error(reason || 'Pagamentos indisponíveis. Confira se a conta está aberta em outra aba.'); return fail?fail(err):error(err); }
    const page=version, e=engine, token = loading={};
    const button = document.querySelector('#screen form button.primary, #orderMain');
    if (button) {button.disabled=true;button.form?.setAttribute('aria-busy','true');}
    if ($('payError')) $('payError').textContent='Verificando…';
    try {
      const result = await e.run(()=>{ check(page===version);return fn(e); });
      if (page===version && e===engine) next?.(result);
      else fail?.(null);
    } catch (err) {
      if (page===version && e===engine) {
        if (current?.hashes || current?.paying) show(current);
        if (fail) fail(err); else error(err);
      } else fail?.(null);
    } finally {
      if (button?.isConnected) {button.disabled=false;button.form?.removeAttribute('aria-busy');}
      if (loading===token) loading=null;
    }
  }
  // Esqueleto único das etapas (pwa/kit.js): Voltar, cartão, conteúdo e área de erro por último.
  const panel = (html,action=transferTab) => render(flow(action, html+errorBox));
  // Início de uma operação (conexão com o destinatário ou com o mediador): a janela de
  // etapas aparece na hora e fecha quando a tela da operação fica pronta.
  function opening(title,fn,next) {
    const t=tracker(title,4);
    t.at(1);
    t.log('Conectando à outra parte');
    $('payError') && ($('payError').textContent='');
    execute(fn,result=>{
      t.box.close();
      if ($('payError')) $('payError').textContent='';
      next(result);
    },err=>{
      if (!err) return t.box.close();
      t.log('erro: '+(err.message||err));
      const msg=err instanceof TypeError ? 'Não foi possível consultar o serviço. Verifique a conexão.' : err.message;
      if ($('payError')) $('payError').textContent='';
      t.box.finish(false,msg,null,t.report());
    });
  }
  const pixAvailability = kind => {
    queueMicrotask(update);
    return `<p id="pixAvailability" role="status" data-kind="${kind}"></p>`;
  };
  function receivePage(method) {
    const pix = method==='PIX';
    panel(`<h2>Receber com ${method}</h2>${pix ? pixAvailability('receivePix') : ''}
      <form data-submit="submitReceiveAmount" data-method="${method}"><label for="receiveValue">Valor a receber (R$)</label>
      <input id="receiveValue" required inputmode="decimal" maxlength="24" placeholder="0,00">${pix?'<p id="liquidityHint" role="status" class="hint"></p><div id="liquidityBar" class="liq-bar" role="progressbar" aria-label="Uso da liquidez do Mercado" aria-valuemin="0" aria-valuemax="100" hidden><i></i></div><p class="hint">'+pixFees+'</p>':''}<button class="primary">Continuar</button></form>`,'selectTab|Receber');
  }
  function receive() {
    const pix = $('receiveValue').form.dataset.method==='PIX', value=$('receiveValue').value;
    if (pix && liquidityOver()) return error(Error(liquidityShortage(liquidity('receivePix'))));
    if (pix) return opening('Recebimento PIX',e=>e.swap('receivePix',units(value,2)),show);
    execute(e=>invoiceBRL(e,units(value,2)),show);
  }
  function review(method,raw) {
    const value = (raw || $('transferCode')?.value || '').trim();
    if (!raw && pasted.has($('transferCode')) && value!==pasted.get($('transferCode')))
      return error(Error('O código mudou após ser colado. Confira a origem e cole novamente.'));
    if (method==='Zypay') return opening('Transferência Zypay',e=>e.payInvoice(value),o=>{show(o);prepare();});
    try {
      const pix = pixCode(value);
      panel(`<h2>Conferir PIX</h2>${payeeCard(pix)}
        <form data-submit="pixRequest"><input type="hidden" id="pixString" value="${esc(value)}">
        <label for="pixAmount">Valor do PIX (R$)</label><input id="pixAmount" inputmode="decimal" required
          ${pix.cents?'readonly value="'+(pix.cents/100).toFixed(2).replace('.',',')+'"':''}>
        <p id="liquidityHint" role="status" class="hint"></p><div id="liquidityBar" class="liq-bar" role="progressbar" aria-label="Uso da liquidez do Mercado" aria-valuemin="0" aria-valuemax="100" hidden><i></i></div>
        <p class="hint">${pixFees}</p><button class="primary">Buscar oferta</button></form>`,'codePage');
      reviewed.set($('pixString'),value);
      liquidityCheck();
    } catch(err) { error(err); }
  }
  function pixRequest() {
    const code=$('pixString').value,value=$('pixAmount').value;
    if (reviewed.get($('pixString'))!==code) return error(Error('O código mudou após a conferência. Leia novamente.'));
    if (liquidityOver()) return error(Error(liquidityShortage(liquidity('payPix'))));
    opening('Pagamento PIX',async e=>{
      const cents=units(value,2);
      const repeat=await e.repeatPix(code);
      if (repeat && !await ask('Pagar novamente?', 'Você já pagou este código estático. Confirme se deseja enviar mais '+brl(cents)+'.','Novo pagamento')) return;
      check(access.account===e.account || access.account?.revision===e.account.revision);
      return e.swap('payPix',cents,code,repeat);
    },o=>{if(o){show(o);prepare();}});
  }
  // Um clique: cotação, votação, assinatura com a carteira destravada no login e
  // acompanhamento até a conclusão. Só antes da assinatura é seguro repetir sozinho.
  // Vale para Zypay e PIX (pagador, mediador que envia USDC e mediador que paga o PIX),
  // sempre com as regras do PIX no motor: teste mínimo, restante, saldo conferido e denúncia.
  function automatic(o) {
    if (o?.escrow) return engine?.escrow?.canFund(o) && hasSession(access.account) ? 'escrowFund' : null;
    if (!o || o.api || o.done || o.failed || !engine || engine.apiPermit?.id===o.id || !hasSession(access.account)) return null;
    if (o.peer && !engine.canSettle(o)) return null;
    if (o.needsSigner) return 'resume';
    if (o.readyPix && !o.queuedPix && !o.paying) return 'payout';
    if (o.sender && !o.hashes && !o.txs && pending(o) && (o.kind!=='receivePix' || o.credit)) return 'pay';
    return null;
  }
  // Recebimento PIX: depois do PIX confirmado, a mesma janela de processamento acompanha
  // o envio de USDC pelo mediador. A cobrança ao mediador continua no motor mesmo com erro.
  const watching=new Set(), watched=new Set();
  function receiving(o) {
    // Recebimento PIX após o PIX confirmado, ou cobrança Zypay direta depois que o pagador leu o código.
    const pix=o?.kind==='receivePix' && !o.maker && o.pixPaid, direct=o?.kind==='zypay' && !o.sender && !!o.peer;
    return !!o && (pix || direct) && !o.done && !o.failed && !transferring && !watching.has(o.id);
  }
  async function watchReceive(o) {
    const e=engine;
    if (!receiving(o) || !e) return;
    watching.add(o.id);
    const pix=o.kind==='receivePix';
    const t=tracker(pix?'Recebendo USDC':'Recebendo transferência',flowTotal(o));
    try {
      const limit=Date.now()+10*60000;
      while (!o.done && !o.failed && !o.fraud && pending(o) && Date.now()<limit && e===engine && !transferring) {
        t.log(status(o)+(o.error?' · '+o.error:''));
        t.at(stepOf(o),o.error,pix?o.charges||0:0);
        await pause(1500);
      }
      // Uma transferência iniciada neste aparelho assume a janela.
      if (transferring) return t.box.close();
      t.log(status(o)+(o.error?' · '+o.error:''));
      if (o.done) t.box.finish(true,pix?'USDC recebido. Transação concluída.':'Transferência recebida. Transação concluída.',()=>show(o),t.report(o));
      else t.box.finish(false,o.error || (o.fraud||o.failed ? (pix?'O mediador não concluiu a entrega.':'O pagador não concluiu o envio.') :
        !pending(o) ? 'Prazo da cobrança encerrado sem o envio do pagador.' :
        (pix?'O mediador ainda não enviou o USDC. A cobrança continua automaticamente, com intervalo maior, até a entrega.':
          'O pagador ainda não concluiu o envio. A transferência segue sendo acompanhada em Transferências.')),
        ()=>show(o),t.report(o));
    } finally { watching.delete(o.id); }
  }
  let transferring=false;
  async function autoTransfer() {
    const o=current, e=engine;
    if (!o || !e || transferring) return;
    transferring=true;
    const t=tracker(flowTitle(o),flowTotal(o));
    const box=t.box;
    t.at(stepOf(o));
    // Avisos dos servidores entram no registro do botão "Ver logs".
    const warn=console.warn;
    console.warn=(...args)=>{try{t.log(args.map(a=>typeof a==='string'?a:JSON.stringify(a)).join(' '));}catch{} warn.apply(console,args);};
    let second;
    try {
      if (access.account?.protected) {
        second=await box.secret();
        if (second===null) return;
        t.at(stepOf(o));
      } else {
        // Sem senha de transações: acima de R$ 50 ou do total diário sem senha, a senha da conta confirma.
        const d=o.agreement?.data||{};
        const agreement={kind:o.kind,cents:o.cents??d.cents,gross:d.gross,ref:o.trade??d.id??o.id};
        const high=elevated(agreement) || o.estimate>5000;
        if (high || overDaily(access.account.id,agreement)) {
          second=await box.secret('Confirmar transferência',high?highMessage:dailyMessage,'Transferir','Senha da conta');
          if (second===null) return;
          t.at(stepOf(o));
        }
      }
      const step=automatic(o);
      if (step==='escrowFund') {
        t.log('Travando o USDC no escrow');
        await e.escrow.fund(o,second);
        const limit=Date.now()+10*60000;
        while (!o.done && !o.failed && (o.chain?.state??0)<State.Paid && Date.now()<limit && e===engine) {
          t.log(status(o)+(o.error?' · '+o.error:''));
          t.at(stepOf(o),o.error);
          await pause(5000);
          await e.escrow.step(o).catch(err=>t.log(err.message));
        }
        t.log(status(o));
        if (o.done || (o.chain?.state??0)>=State.Paid) box.finish(true,'Transferência concluída. O PIX foi pago pelo mediador.',()=>show(o),t.report(o));
        else box.finish(true,'USDC travado no escrow. O mediador tem 30 min para pagar o PIX; se não pagar, o USDC volta com a caução dele.',()=>show(o),t.report(o));
        return;
      }
      if (step==='resume' || step==='payout') {
        t.log(step==='resume'?'Retomando a assinatura':'Autorizando o PIX');
        await e.run(()=>step==='resume' ? e.resume(o,null,second) : e.payout(o,null,second));
      }
      for (let attempt=1;step==='pay' && !o.txs && !o.hashes;attempt++) {
        try {
          t.log('Conferindo saldo, taxas e testemunhas'+(attempt>1?' (tentativa '+attempt+')':''));
          await e.run(async()=>{
            const q=await e.review(o);
            t.log('Assinando e enviando');
            await e.pay(o,q,null,second,true,null,()=>true);
          });
        } catch (err) {
          t.log('tentativa '+attempt+': '+(err?.message||err));
          if (o.txs || o.hashes) break;
          if (attempt>=6 || !passing.some(r=>r.test(err?.message||''))) throw err;
          t.retry();
          await pause(Math.min(2000*attempt,8000));
        }
      }
      // Daqui em diante a rede confirma cada etapa; o motor segue sozinho a cada 10 s.
      const limit=Date.now()+30*60000;
      while (!o.done && !o.failed && Date.now()<limit && e===engine) {
        t.log(status(o)+(o.error?' · '+o.error:''));
        t.at(stepOf(o),o.error);
        await pause(1500);
        if (!o.done && !o.failed) await e.run(()=>e.advance(o)).catch(err=>t.log(err.message));
      }
      t.log(status(o));
      if (o.done) box.finish(true,'Transferência concluída.',()=>show(o),t.report(o));
      else if (o.failed) box.finish(false,o.error||'A transferência falhou.',()=>show(o),t.report(o));
      else box.finish(false,'A rede ainda está confirmando. Acompanhe em Transferências; o envio continua sozinho.',()=>show(o),t.report(o),true);
    } catch (err) {
      t.log('erro final: '+(err?.message||err));
      box.finish(false,err?.message||'Falha na transferência.',()=>show(o),t.report(o));
    } finally { second=''; console.warn=warn; transferring=false; }
  }
  function prepare() {
    const o=current;
    if (o?.escrow) return;
    queueMicrotask(()=>execute(e=>e.review(o),q=>show(o,q)));
  }
  // Negociação com escrow: QR (Receber PIX), Transferir (Pagar PIX), liberar ou contestar.
  function showEscrow(o) {
    if (o.id!==current?.id) shown='';
    const c=o.chain||{}, st=c.state??0, value=n=>paired(n,o.price), client=o.role==='client';
    let html=`<h2>${kindName(o)}</h2><p id="orderStatus" role="status">${esc(status(o))}</p>`;
    // Dados do PIX e da rede, os mesmos do extrato.
    let p=null; try { p=o.code ? pixCode(o.code) : null; } catch {}
    html+='<h4 class="market-subhead">Dados do PIX</h4>'+
      row(o.kind==='receivePix'?'Recebedor do PIX (mediador)':'Recebedor do PIX',o.receiver?.name||p?.name||'Não informado')+
      (o.receiver?.name && p?.name && o.receiver.name.toLowerCase()!==p.name.toLowerCase() ? row('Nome no código PIX',p.name) : '')+
      row('Banco de destino',o.receiver?.bank||'Não informado pela instituição')+row('Valor da transferência',brl(o.cents));
    if (p?.key) html+=row('Chave ou localização',p.key);
    // Quem paga as taxas: com a regra nova (o.payer), sempre quem usa o Zypay; antes, quem travava o valor.
    const k=tradeTerms(o), payer=o.payer ? client : o.kind==='receivePix' ? o.role==='mediator' : o.role==='client';
    html+='<h4 class="market-subhead">Dados da rede</h4>'+
      row('Carteira de origem',o.kind==='receivePix'?o.mediator:o.client)+row('Carteira de destino',o.kind==='receivePix'?o.client:o.mediator)+
      row('Valor em USDC',usdc(o.gross))+row('Valor por unidade USDC',price(o.price))+
      row(payer?'Comissão de 0,5% (sua, no contrato)':'Comissão de 0,5% (paga pela outra parte)',value(k.fee))+
      (k.gas ? row(payer?'Gás do mediador (seu)':'Gás (pago pela outra parte)',value(k.gas)) : '')+
      (client && k.gas ? row(o.kind==='receivePix'?'Você recebe':'Sai da sua carteira',value(k.client)) : '');
    if (o.balanceBefore!==undefined) html+=row('Saldo USDC antes',usdc(o.balanceBefore));
    if (o.balance!==undefined) html+=row('Saldo USDC após a transferência',usdc(o.balance));
    html+=row('Caução do mediador',value(c.bond||minBond(o.gross)))+row('Contrato',o.contract||escrowAddress()||'')+row('Nó',o.peer);
    if (c.resolveBy && st===State.Disputed) html+=row('Prazo da contestação',when(c.resolveBy*1000));
    if (c.payBy && st===State.Funded) html+=row(o.kind==='receivePix'?'Prazo para o PIX':'Prazo para o mediador pagar',when(c.payBy*1000));
    if (c.releaseBy && st>=State.Paid && !o.done) html+=row('Prazo para liberar ou contestar',when(c.releaseBy*1000));
    if (o.end) html+=row('Identificador PIX',o.end);
    for (const h of o.txs||[]) html+=row('Transação na Celo',h);
    if (o.done) html+=row('Conclusão',when(o.done));
    const open=!o.done && !o.failed;
    const v2=!!c.disputeWindow;
    if (open && client && o.kind==='receivePix' && st===State.Funded && !o.pending && o.code && !o.cancelling) {
      html+=(v2 ? '<p>O USDC já está travado no contrato. Quando o PIX cair na instituição do mediador, o USDC é liberado sozinho. Se o PIX não cair no prazo, abre-se uma contestação e você recebe um código novo.</p>' :
        '<p>O USDC já está travado no contrato. O mediador libera assim que o PIX cair na instituição dele. Se ele não liberar, marque o PIX como pago: sem liberação em 6 h, você resgata o USDC e a caução.</p>')+
        codeBox(o.code,'PIX Copia e Cola');
    }
    // Contestação da v2: os dados para concluir (código novo) e a opção de desistir.
    if (open && client && o.kind==='receivePix' && st===State.Disputed && c.unpaid) {
      html+='<p class="error">Contestação aberta: o mediador não recebeu o PIX no prazo. Para concluir, pague o código abaixo até '+when(c.resolveBy*1000)+
        '. Quando a instituição confirmar, o USDC é liberado sozinho. Sem pagamento até lá, o USDC volta ao mediador.</p>'+
        (o.disputeCode ? codeBox(o.disputeCode,'PIX Copia e Cola para concluir') : '<p>Buscando o código novo com o mediador…</p>');
    }
    if (open && client && o.kind==='payPix' && st<=State.Open) html+='<p>A caução do mediador está travada no contrato. Ao transferir, o seu USDC fica no escrow até o PIX ser pago. Sem PIX pago em 30 min, ele volta com a caução.</p>';
    if (open && client && o.kind==='payPix' && st===State.Paid) html+='<p>O mediador informou o PIX pago. Confira com quem recebeu. Sem contestação em 6 h, o USDC vai ao mediador.</p>';
    const acts=[];
    if (open && client && o.kind==='receivePix' && st===State.Funded && !o.pending && !v2) acts.push(['escrowAct|'+Action.MarkPaid,'Já pagaram: marcar PIX como pago','secondary']);
    if (open && client && o.kind==='receivePix' && st===State.Disputed) acts.push([v2?'escrowGiveUp':'escrowAct|'+Action.Cancel,'Desistir e devolver o USDC ao mediador','link']);
    if (open && client && o.kind==='payPix' && [State.Paid,State.Disputed].includes(st)) acts.push(['escrowAct|'+Action.Release,'PIX recebido: liberar o USDC']);
    if (open && client && o.kind==='payPix' && st===State.Paid) acts.push(['escrowAct|'+Action.Dispute,'Contestar: o PIX não chegou','secondary']);
    if (open && !client && o.kind==='receivePix' && st===State.Disputed) acts.push(['escrowAct|'+Action.Release,'Liberar o USDC mesmo assim','secondary']);
    if (open && !client && o.kind==='payPix' && st===State.Disputed) acts.push(['escrowAct|'+Action.Cancel,'Desistir e devolver o USDC ao cliente','link']);
    const stop=engine.escrow?.cancelOption(o);
    if (stop) acts.push(['escrowCancel','Cancelar operação','secondary']);
    if (open) html+=secretNote()+orderLogs(o);
    if (acts.length && access.account.protected) html+=field('escrowSecond','Senha de transações','Confirme sua senha de transações','password');
    else if (acts.length && o.cents>5000) html+=field('escrowSecond','Senha da conta','Confirme sua senha','password');
    if (automatic(o)) html+=btn('autoTransfer','Transferir');
    for (const [a,t,s] of acts) html+=btn(a,t,s);
    panel(html);
    current=o;
    quote=null;
  }
  function show(o,q=null) {
    if (!o) return;
    if (o.escrow) return showEscrow(o);
    if (o.id!==current?.id) shown='';
    const d=o.agreement?.data;
    let html=`<h2>${kindName(o)}</h2><p id="orderStatus" role="status">${esc(status(o))}</p>`;
    const rate=d?.price||o.price||currentPrice(engine)?.price;
    const value=n=>paired(n,rate);
    if (o.api) html+=row('Origem da solicitação','API Zypay');
    if (o.kind!=='zypay' && d?.cents) html+=row('PIX',brl(d.cents));
    if (rate) html+=row('Preço por USDC',price(rate));
    if (o.authorization || d?.certificate) {
      const c=o.authorization?.certificate || d.certificate;
      html+=row('Versão e comissão',c.agree+' de '+c.external+' votos externos · '+c.decision)+
        row('Testemunhas',c.nodes+' nó(s) e '+(c.external-c.nodes)+' bootstrap(s)');
      const linked=suspiciousVotes(engine.state.orders);
      if (linked) html+=row('Testemunhas recorrentes no histórico',String(linked)+' · seleção diversificada quando possível');
    }
    if (o.code) {
      const p=pixCode(o.code);
      html+=row('Nome no PIX',p.name)+row('Chave ou localização',p.key);
    }
    if (o.peer) {
      html+=row('Nó',o.peer);
      html+=`<div id="orderReputation" data-settle="${engine.canSettle(o)}">${reputationHtml(o)}</div>`;
    }
    html+=row('Valor',value(d?.gross || o.gross))+row('Destino na Celo',d?.to || o.to);
    if (!o.sender && d && !o.hashes) html+=row('Crédito mínimo',value(d.minimum));
    if (o.kind==='zypay' && !o.archived && o.node && !o.peer && pending(o)) {
      html+=codeBox(invoiceCode(o),'Código de transferência Zypay')+btn('writeNfc','Gravar em etiqueta NFC','secondary');
    }
    if (o.kind==='receivePix' && !o.archived && !o.maker && !o.hashes && !o.pixPaid && pending(o)) {
      if (d.remainder) html+=o.pixChecked ?
        '<p>Teste confirmado. Pague somente o restante de '+brl(d.cents-1)+' com o novo código.</p>':
        '<p>Primeiro pague R$ 0,01. Após a confirmação, o código muda para o restante de '+brl(d.cents-1)+'. Não repita o PIX.</p>';
      html+='<p>O PIX será recebido pelo mediador. Confira o beneficiário no banco. A entrega de USDC depende do mediador.</p>'+
        codeBox(o.code,'PIX Copia e Cola');
    }
    if (o.kind==='receivePix' && !o.maker && o.pixPaid && !o.done && !o.hashes && o.charges)
      html+=row('Cobranças ao mediador',o.charges+' · próxima às '+new Date(o.chargeNext).toLocaleTimeString('pt-BR'));
    if (o.kind==='payPix' && !o.maker && !o.hashes) html+='<p>'+payerWarning+'</p>';
    if (!o.hashes) html+=row('Validade',when(o.expires));
    if (q) {
      html+=row('Saldo disponível',value(q.available))+row('Comissão de 0,5%',value(q.commission))+
        row('Carteira da comissão',commissionAddress)+row('Gás máximo',value(q.cost))+row('Líquido no destino',value(q.net))+
        row('Saída',value(q.required))+(q.probeTag?
          '<p>O outro aparelho usa uma versão anterior e exige um envio de teste de 0,000001 USDC antes do restante.</p>':
          '<p>São dois envios na Celo: o valor e a comissão. A sobra do gás fica na sua carteira.</p>');
    }
    const payout = o.readyPix && !o.queuedPix && !o.paying && !o.done;
    if (o.queuedPix) html+=btn('cancelQueuedPix','Cancelar autorização pendente','secondary');
    const count=o.plan?.limits.length||o.hashes?.length;
    if (count===3) html+=row('Hash do teste',o.hashes[0]);
    if (o.hashes) html+=row('Crédito líquido',value(o.failed==='principal'?o.partial||0:o.net))+
      (o.hashes[count-2]?row('Hash do envio',o.hashes[count-2]):'')+
      (o.hashes[count-1]?row('Hash da comissão',o.hashes[count-1]):'');
    if (o.needsSigner) html+=row('Comissão',value(o.plan.commission))+row('Carteira da comissão',commissionAddress)+
      row('Saída da ordem',value(o.plan.required))+row('Etapas já assinadas',o.txs.length+' de '+count);
    if (o.end) html+=row('Identificador PIX',o.end)+(o.maker?'':'<p>O mediador informou o pagamento. Confira o crédito no banco de destino.</p>');
    if (o.done) html+=row('Assinaturas','2 de 2')+row('Conclusão',when(o.done));
    if (!o.done && !o.failed && o.peer && engine.canSettle(o)) {
      if (engine.apiPermit?.id===o.id) {
        html+='<p id="apiWaiting">Aguardando confirmação pela API até '+when(engine.apiPermit.plan.until)+'.</p>'+
          btn('cancelApi','Cancelar autorização da API','secondary');
      } else if (!automatic(o) && (payout || q || o.needsSigner)) {
        const high=o.estimate>5000 || elevated(d);
        // A senha da conta já é pedida aqui; a de transações só para contas antigas que a têm.
        html+=`<form data-submit="authorizePayment">${field('payPassword','Senha da conta','Confirme sua senha','password')}
          ${high && access.account.protected?field('paySecond','Senha de transações','Confirme sua senha de transações','password'):''}
          ${q && o.api?'<label><input id="apiConsent" type="checkbox" style="width:auto;height:auto"> Aguardar a API confirmar esta ordem até '+when(q.until)+'</label>':''}
          <button class="primary">${payout?'Autorizar pagamento PIX':o.needsSigner?'Retomar assinatura':q&&o.api?'Autorizar envio':'Assinar e enviar USDC'}</button></form>`;
      }
      if (automatic(o)) html+=btn('autoTransfer','Transferir');
      // Sem a carteira destravada no login (ou ordens da API), a autorização manual continua disponível.
      else if (engine.apiPermit?.id!==o.id && o.sender && !o.hashes && pending(o) && (o.kind!=='receivePix'||o.credit) && !q)
        html+=btn('prepareOrder','Conferir valor e taxas');
    }
    if (canStop(o)) html+=btn('stopAfterTest','Encerrar após o teste','secondary');
    if (cancelable(o)) html+=btn('cancelOrder','Cancelar operação','secondary');
    if (manualClose(o)) html+='<p>A instituição ainda não confirmou este PIX pela API. Se ele já aparece como pago no extrato da instituição, conclua a ordem.</p>'+
      btn('closePaidOrder','O PIX já foi pago: concluir','secondary');
    html+=orderLogs(o);
    // Falhas e fraudes são registradas e denunciadas automaticamente pelo motor (sem botão).
    // Sem "Consultar andamento" (pedido do Luan, 18/12): o motor avança a ordem sozinho a cada 10 s e a tela
    // se atualiza; erros passageiros da tentativa não aparecem embaixo (a falha final aparece no estado).
    panel(html);
    current=o;
    quote=q;
  }
  function authorize() {
    const pass=$('payPassword').value, o=current, q=quote;
    const second=$('paySecond')?.value;
    if ($('paySecond')) $('paySecond').value='';
    $('payPassword').value='';
    // A prova da comissão é sempre compartilhada para os limites do Mercado.
    const share=true;
    if (q && o.api && $('apiConsent')?.checked)
      return execute(e=>e.approveApi(o,q,pass,second,share),()=>show(o));
    execute(e=>o.needsSigner?e.resume(o,pass,second):q?e.pay(o,q,pass,second,share):e.payout(o,pass,second),()=>show(o));
  }
  async function nfc(write) {
    try {
      check('NDEFReader' in window,'Web NFC indisponível neste navegador. Use QR Code ou o código manual.');
      const reader=new NDEFReader();
      controller?.abort();
      controller=new AbortController();
      const {signal}=controller;
      $('payError').textContent='Aproxime uma etiqueta NFC compatível.';
      if (write) {
        check(current?.node && !current.peer && pending(current), 'Cobrança indisponível.');
        await reader.write(invoiceCode(current),{signal,overwrite:false});
        if (!signal.aborted) $('payError').textContent='Código gravado. Aguardando o pagador.';
      } else {
        reader.onreading=({message})=>{
          if (signal.aborted) return;
          const record=message.records.find(r=>r.recordType==='text');
          if (!record) return error(Error('Etiqueta sem código Zypay.'));
          controller.abort();
          review('Zypay',new TextDecoder().decode(record.data));
        };
        reader.onreadingerror=()=>error(Error('Não foi possível ler a etiqueta NFC.'));
        await reader.scan({signal});
      }
    } catch (err) { if (err.name!=='AbortError') error(err); }
  }
  // Paginação da lista de ofertas: 10 por página, preço crescente; as próprias ficam no topo.
  const offerSize=10, offerPage={Compra:0,Venda:0};
  let offerSide='Venda';
  function offerGo(page) {
    offerPage[offerSide]=Number.isInteger(page) && page>=0 ? page : 0;
    if ($('offerList')) $('offerList').innerHTML=offersHtml($('offerList').dataset.side);
  }
  function offersHtml(side) {
    offerSide=side;
    const all=engine?.mesh.offers().filter(o=>o.side===side).sort((a,b)=>a.price-b.price || a.id.localeCompare(b.id)) || [];
    const {page,items:other}=pageOf(all,offerPage[side],offerSize);
    offerPage[side]=page;
    // A aba mostra só a própria oferta do mesmo tipo (aba Venda: a sua oferta de venda)
    // e, na lista, as ofertas dos outros nós do tipo oposto, que são a contraparte.
    const own=engine?.state.offers.filter(o=>!o.closed && o.expires>Date.now() && o.side!==side) || [];
    const offer = (o,mine)=>`<div class="market-order compact-order"><div class="compact-person">
      <b>${mine?'Minha oferta de '+o.side.toLowerCase():'Nó '+o.node.slice(0,12)}</b><small>${usdc(o.qty)}</small></div>
      <div class="compact-price"><strong>${price(o.price)}</strong><small>${brl(Number(BigInt(o.qty)*BigInt(o.price)/10000000000n))}</small></div>
      ${mine?btn('marketCancel|'+o.id,'Cancelar','market-outline'):btn(o.side==='Venda'?'receivePage|PIX':'selectMethod|PIX',o.side==='Venda'?'Receber PIX':'Pagar PIX','market-outline')}</div>`;
    const limit=engine?'<p>Seu limite atual por negociação é '+brl(pixLimit(engine.state,engine.me,engine.stats.get(engine.me)))+
      '</p>':'';
    // Senha de transações perdida ao recarregar: sem ela o app não media sozinho e a oferta não aparece como pronta.
    const big=own.some(o=>Number(BigInt(o.qty)*BigInt(o.price)/10000000000n)>5000);
    const arm=own.length && (engine?.account.protected || big) && !engine.mediationSecret() ?
      '<p class="error">Sua oferta está publicada, mas a mediação automática está pausada. Confirme a '+secretName()+' para voltar a atender.</p>'+
      btn('armMediation','Confirmar senha e voltar a mediar') : '';
    const held=engine?.reserved?.()||0;
    // Pedido do Luan (18/12): uma linha só, sempre visível, com o total congelado em todas as ofertas e mediações.
    const frozenNote=(engine ? row('Saldo congelado',usdc(held)) : '')+
      (engine?.offerNotice ? '<p class="error">'+esc(engine.offerNotice)+'</p>' : '');
    const mine=(own.length ? '<h4 class="market-subhead">Sua oferta</h4>'+frozenNote+arm+own.map(o=>offer(o,true)).join('') : frozenNote)+(own.length ?
      '<h4 class="market-subhead">Ofertas de '+side.toLowerCase()+' da rede</h4>' : '');
    return limit+mine+(other.length ? other.map(o=>offer(o,false)).join(''):'<p>Sem ofertas disponíveis.</p>')+
      pagination(page,all.length,offerSize,'offerGo');
  }
  // Transferir para um contato: ID do usuário de destino (digitado ou de um contato salvo)
  // e valor. Ao enviar, o ID pode ser salvo com um nome para as próximas transferências.
  const contacts=()=>engine?.state.contacts||[];
  // Contatos só aparecem depois da busca (pedido do Luan, 18/12), em lista com inicial, nome e ID encurtado.
  function contactRows(filter='') {
    const all=contacts(), f=String(filter).trim().toLowerCase();
    if (!all.length) return '<p class="hint">Nenhum contato salvo ainda.</p>';
    if (!f) return '';
    const list=all.filter(c=>c.name.toLowerCase().includes(f) || c.id.includes(f));
    if (!list.length) return '<p class="hint">Nenhum contato encontrado.</p>';
    return '<ul class="contact-list">'+list.map(c=>`<li class="contact-row">
      <span class="payee-icon" aria-hidden="true">${esc(c.name.trim().charAt(0).toUpperCase()||'?')}</span>
      <span class="contact-info"><b>${esc(c.name)}</b><small title="${esc(c.id)}">${esc(c.id.slice(0,8))}…${esc(c.id.slice(-6))}</small></span>
      ${btn('contactPick|'+c.id,'Selecionar','market-outline')}${btn('contactDelete|'+c.id,'Apagar','link')}</li>`).join('')+'</ul>';
  }
  function contactPage() {
    panel(`<h2>Transferir para um contato</h2>
      <p>Informe o ID do usuário de destino ou escolha um contato salvo. O destinatário precisa estar com o Zypay aberto e conectado.</p>
      <div id="contactFind"><label for="contactSearch">Buscar contato salvo</label><input id="contactSearch" type="search" autocomplete="off" placeholder="Digite o nome ou o ID">
      <div id="contactList" aria-live="polite">${contactRows()}</div></div>
      <form data-submit="contactTransfer"><label for="contactId">ID do usuário de destino</label>
      <div id="contactChosen" class="contact-list" hidden></div>
      <input id="contactId" required autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="64" placeholder="64 letras e números">
      <label for="contactValue">Valor a enviar (R$)</label><input id="contactValue" required inputmode="decimal" maxlength="24" placeholder="0,00">
      <label for="contactName">Salvar contato com o nome (opcional)</label><input id="contactName" maxlength="40" autocomplete="off" placeholder="Ex.: Maria">
      <button class="primary">Continuar</button></form>`,'transferOptions');
  }
  // Um destinatário por vez: o contato escolhido fica no lugar do campo de ID, com o botão
  // Retirar. Enquanto houver um escolhido, a busca de contatos some (pedido do Luan, 18/12).
  function contactChoose(c) {
    const chosen=$('contactChosen'), input=$('contactId');
    if (!chosen || !input) return;
    chosen.hidden=!c; input.hidden=!!c; input.readOnly=!!c;
    if ($('contactFind')) $('contactFind').hidden=!!c;
    chosen.innerHTML=c ? `<div class="contact-row">
      <span class="payee-icon" aria-hidden="true">${esc(c.name.trim().charAt(0).toUpperCase()||'?')}</span>
      <span class="contact-info"><b>${esc(c.name)}</b><small title="${esc(c.id)}">${esc(c.id.slice(0,8))}…${esc(c.id.slice(-6))}</small></span>
      ${btn('contactClear','Retirar','link')}</div>` : '';
    input.value=c ? c.id : '';
    if ($('contactName')) $('contactName').value=c ? c.name : '';
    (c ? $('contactValue') : input)?.focus();
  }
  // Continuar: a janela primeiro procura o ID na rede e pede os dados de pagamento ao
  // destinatário. Sem resposta válida, a janela diz "Usuário não encontrado" e o detalhe
  // fica nos logs. Só depois disso a transferência começa.
  function contactTransfer() {
    const id=$('contactId').value.trim().toLowerCase(), value=$('contactValue').value, name=$('contactName').value.trim();
    const t=tracker('Transferência Zypay',4);
    t.at(1);
    t.log('Procurando o usuário '+id.slice(0,8)+'… na rede');
    if ($('payError')) $('payError').textContent='';
    execute(async e=>{
      let code;
      try { code=await e.askInvoice(id,units(value,2)); }
      catch (err) {
        const why=err?.message||String(err);
        if (/valor|próprio ID|Entre novamente/.test(why)) throw err;
        throw Object.assign(Error(why),{notFound:true});
      }
      t.log('Usuário encontrado. Dados de pagamento recebidos e conferidos');
      // Salva o contato depois que o destinatário respondeu (ID confirmado).
      if (name) await e.saveContact(id,name);
      return e.payInvoice(code);
    },o=>{
      t.box.close();
      if ($('payError')) $('payError').textContent='';
      show(o);prepare();
    },err=>{
      if (!err) return t.box.close();
      t.log('erro: '+(err.message||err));
      if ($('payError')) $('payError').textContent='';
      if (err.notFound) return t.box.finish(false,'Usuário não encontrado. Confira o ID; a pessoa precisa estar com o Zypay aberto, conectado e atualizado.',
        null,'Motivo: '+err.message+'\n\n'+t.report(),true);
      t.box.finish(false,err instanceof TypeError ? 'Não foi possível consultar o serviço. Verifique a conexão.' : err.message,null,t.report());
    });
  }
  function marketReview(side) {
    const qty=$('marketQty').value,unit=$('marketPrice').value;
    execute(async e=>{
      const n=units(qty),p=units(unit);
      const confirmed=await ask('Publicar oferta de '+side.toLowerCase()+'?',
        usdc(n)+' a '+price(p)+' por USDC. O app confere a instituição e o saldo USDC e congela '+
        (side==='Venda'?'o valor, a comissão e a caução de 20%':'a caução de 20%')+' enquanto a oferta estiver aberta.','Publicar');
      if (!confirmed) return false;
      // Com senha de transações (contas antigas) ou com a senha da conta, pedida uma vez aqui:
      // as entregas da mediação ficam automáticas (inclusive acima de R$ 50 e do limite diário).
      const box=processing();
      let second=await box.secret('Autorizar mediação automática',
        'Informe sua '+secretName()+'. Enquanto esta aba estiver aberta, as negociações desta oferta serão entregues sem aprovação manual.','Publicar',
        access.account?.protected?'Senha de transações':'Senha da conta');
      if (second===null) return false;
      box.text('Publicando oferta…');
      try { await e.createOffer(side,n,p,second); } finally { second=''; box.remove?.(); document.getElementById('zyProcessing')?.remove(); }
      return true;
    },ok=>{if(ok){$('marketQty').form.reset();$('marketTotal').textContent=brl(0);toast('Oferta publicada.');}
      if ($('payError')) $('payError').textContent='';});
  }
  return {start,end,leave,background:()=>!!session && busy(),review,receivePage,receive,pendingHtml,expiredNotes,offersHtml,offerGo,pixAvailability,marketReview,receipt,shareReceipt,disputeNotes,
    engine:()=>engine,
    balance:async()=>balance(access.account.address),
    valuation(amount,lastPrice) {
      const rate=currentPrice(engine) || (lastPrice ? {price:lastPrice} : null);
      return {brl:rate||amount===0 ? brl(centsFor(amount,rate?.price||0)):'Cotação indisponível',
        usdc:usdc(amount),price:rate?.price,source:rate?.source||''};
    },
    exchange:()=>exchange(engine),
    forms:{authorizePayment:authorize,pixRequest,contactTransfer},
    actions:{
      cancelApi:()=>{engine.cancelApi();show(current);},
      enableNfc:()=>nfc(false),writeNfc:()=>nfc(true),
      armMediation:async()=>{
        if (!engine) return;
        const box=processing();
        const second=await box.secret('Autorizar mediação automática',
          'Informe sua '+secretName()+'. Enquanto o app estiver aberto, as suas ofertas e as negociações em andamento seguem sem aprovação manual.','Confirmar',
          access.account?.protected?'Senha de transações':'Senha da conta');
        if (second===null) return;
        box.text('Conferindo…');
        try { await engine.armMediation(second,Date.now()+15*60000+7200000); box.finish(true,'Mediação automática ativa.',()=>update()); }
        catch (err) { box.finish(false,err.message||'Senha não confirmada.',()=>update()); }
      },
      prepareOrder:prepare,autoTransfer,contactPage,
      contactPick:id=>{
        const c=contacts().find(x=>x.id===id);
        if (!c || !$('contactId')) return;
        contactChoose(c);
      },
      contactClear:()=>contactChoose(null),
      contactDelete:async id=>{
        const c=contacts().find(x=>x.id===id);
        if (!c || !await ask('Apagar contato?',c.name+' sai da sua lista de contatos.','Apagar')) return;
        execute(e=>e.deleteContact(id),()=>{ if ($('contactList')) $('contactList').innerHTML=contactRows($('contactSearch')?.value||''); });
      },showOrder:id=>show(engine?.order(id) || engine?.escrow?.trade(id)),
      escrowAct:async action=>{
        const o=current, n=Number(action), second=$('escrowSecond')?.value;
        if ($('escrowSecond')) $('escrowSecond').value='';
        const texts={[Action.Release]:'O USDC sai do escrow para o outro lado. Não dá para desfazer.',[Action.Dispute]:'O USDC fica travado até um dos lados ceder ou os dois assinarem um acordo.',
          [Action.Cancel]:'O USDC volta para o outro lado. Não dá para desfazer.',[Action.MarkPaid]:'Confirme que quem pagou já fez o PIX. Se o mediador não liberar em 6 h, você resgata o USDC e a caução.'};
        if (!o?.escrow || !await ask('Confirmar?',texts[n]||'','Confirmar') || current!==o) return;
        execute(e=>e.escrow.act(o,n,second),()=>show(o));
      },
      escrowGiveUp:async()=>{
        const o=current, second=$('escrowSecond')?.value;
        if ($('escrowSecond')) $('escrowSecond').value='';
        if (!o?.escrow || !await ask('Desistir da contestação?','O USDC volta ao mediador. Só faça isso se o PIX não foi e não será pago.','Desistir') || current!==o) return;
        execute(e=>e.escrow.giveUp(o,second),()=>show(o));
      },
      escrowCancel:async()=>{
        const o=current, second=$('escrowSecond')?.value;
        if ($('escrowSecond')) $('escrowSecond').value='';
        const opt=engine?.escrow?.cancelOption(o);
        if (!opt || !await ask('Cancelar operação?',opt.text,'Cancelar operação') || current!==o) return;
        const box=processing();
        box.title('Cancelando…');
        try { await engine.escrow.cancel(o,second); box.finish(true,status(o),()=>show(o)); }
        catch (err) { box.finish(false,err.message,()=>show(o),'',true); }
      },
      closePaidOrder:async()=>{
        const o=current;
        const value=o?.agreement?.data?.cents ? brl(o.agreement.data.cents) : '';
        if (!manualClose(o) || !await ask('Concluir a ordem?','Confira no extrato da instituição que o PIX de '+value+
          ' saiu. O USDC já está na sua carteira; a ordem fecha como concluída neste aparelho.','Concluir') || current!==o) return;
        execute(e=>e.closePaidOrder(o),()=>show(o));
      },
      cancelOrder:async()=>{
        const o=current;
        const text=o.kind==='receivePix' ? 'A cobrança deixa de ser acompanhada. Só cancele se ninguém pagou: um PIX pago depois fica com o mediador.' :
          'A ordem é encerrada e nenhum valor sai da sua carteira.';
        if (!cancelable(o) || !await ask('Cancelar operação?',text,'Cancelar operação') || current!==o) return;
        execute(e=>e.cancelOrder(o),()=>show(o));
      },
      escrowRefresh:()=>{const o=current;execute(e=>e.escrow.step(o),()=>show(o));},
      cancelQueuedPix:()=>{
        const o=current;
        execute(e=>{
          check(o.queuedPix && !o.paying,'Consulte o andamento do PIX.');
          e.payouts.delete(o.id);o.queuedPix=false;
        },()=>show(o));
      },
      stopAfterTest:async()=>{
        const o=current;
        if (await ask('Encerrar após o teste?','O teste e o gás são irreversíveis. Só é possível encerrar enquanto o restante ainda aguarda a confirmação do outro nó.','Encerrar') && current===o)
          execute(e=>e.stopAfterTest(o),()=>show(o));
      },
      refreshOrder:()=>{const o=current;execute(e=>e.advance(o),()=>show(o));},
      marketCancel:id=>execute(e=>e.cancelOffer(id),()=>{ $('payError').textContent='';update(); }),
      copyReceive:async()=>{
        const code=current?.kind==='zypay'?invoiceCode(current):current?.code;
        if (!code || code!==$('receiveCode')?.value) return error(Error('Código alterado. Cópia bloqueada.'));
        try {
          await navigator.clipboard.writeText(code);
          let copy;
          try {copy=await navigator.clipboard.readText();} catch {}
          if (copy!==undefined && code!==copy) return error(Error('A área de transferência mudou. Descarte a cópia.'));
          toast(copy===undefined?'Copiado. Confira o código no destino.':'Código copiado e conferido.');
        }
        catch { $('receiveCode')?.select(); toast('Selecione e copie o código.',false); }
      }
    }
  };
}
