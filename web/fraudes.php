<!doctype html>
<html lang="pt-BR">
<!--
  ZYPAY · DENÚNCIAS PÚBLICAS. Página estática (sem código PHP): o aplicativo confere o
  hash assinado destes bytes. Estilo em assets/css/fraudes.css; lógica em payments/public.js.
-->
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; object-src 'none'; form-action 'none'">
  <title>Denúncias públicas · Zypay</title>
  <link rel="stylesheet" href="./assets/css/fraudes.css" integrity="sha256-YCR4Wkehw+0BiHvEutAgfOax1Dnihenh0xFjyAeARcc=">
  <script type="module" src="./payments/public.js"></script>
</head>
<body>
  <main>
    <header><strong>Zypay</strong><output id="network">Conectando à rede P2P…</output></header>
    <h1>Denúncias públicas</h1>
    <label for="search">Buscar por nó, carteira ou negociação</label>
    <input id="search" type="search" autocomplete="off" placeholder="Digite um ID ou endereço">
    <output id="count" aria-live="polite"></output>
    <iframe id="cases" title="Relatos assinados" sandbox referrerpolicy="no-referrer" hidden></iframe>
    <small>A lista reúne os relatos autorizados disponíveis nos nós conectados e neste navegador. Pode estar incompleta.</small>
  </main>
</body>
</html>
