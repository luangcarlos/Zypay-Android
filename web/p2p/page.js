// Executar antes dos módulos que abrem a rede, o armazenamento e a sessão.
// Também protege uma instalação estática sem suporte aos cabeçalhos do Apache.
if (window.top !== window.self) {
  document.body.replaceChildren('Abra o Zypay diretamente em uma nova aba.');
  throw Error('O Zypay não permite abertura em frames.');
}

// WebViews que têm Web Locks e AbortController, mas ainda não expõem os
// atalhos mais recentes. Manter o cancelamento e os mesmos prazos.
if (!AbortSignal.timeout) AbortSignal.timeout=ms=>{
  const controller=new AbortController();
  setTimeout(()=>controller.abort(new DOMException('Tempo esgotado','TimeoutError')),ms);
  return controller.signal;
};
if (!AbortSignal.any) AbortSignal.any=signals=>{
  const controller=new AbortController();
  const stop=event=>{
    controller.abort(event.target.reason);
    for (const signal of signals) signal.removeEventListener('abort',stop);
  };
  const cancelled=signals.find(signal=>signal.aborted);
  if (cancelled) return cancelled;
  for (const signal of signals) signal.addEventListener('abort',stop,{once:true});
  return controller.signal;
};
if (!AbortSignal.prototype.throwIfAborted) AbortSignal.prototype.throwIfAborted=function(){
  if (this.aborted) throw this.reason||new DOMException('Cancelado','AbortError');
};
