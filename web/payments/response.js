// Limite aplicado aos bytes recebidos após a descompressão. Content-Length
// pode estar ausente ou descrever somente a resposta comprimida.
export async function readJSON(response,limit=262144) {
  const reader=response.body?.getReader();
  if (!reader) throw Error('Resposta vazia.');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let text='',total=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>limit) throw Error('Resposta acima do limite.');
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } catch {
    reader.cancel().catch(()=>{});
    throw Error('Resposta inválida.');
  } finally {reader.releaseLock();}
}
