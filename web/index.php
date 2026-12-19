<!doctype html><html lang="pt-BR">
<!--
  ZYPAY · PÁGINA ÚNICA DO APLICATIVO (web, PWA e Android usam esta mesma página)
  Estrutura:
    1. Cabeçalho do documento: segurança (CSP), ícones e manifesto do PWA
    2. Folha de estilo (assets/css/app.css, com hash SRI) e filtro de dados (pwa/filter.js)
    3. Corpo: cabeçalho com logotipos, área das telas (#screen), rodapé e o script
  As telas são montadas pelo JavaScript dentro de #screen (main.js, payments/ui.js).
  Componentes, estados e textos padrão: pwa/kit.js. Guia: GUIA-INTERFACE.md.
  Imagens: assets/img. Estilos: assets/css. Nada de CSS, PHP ou imagem embutidos aqui.
  Esta página é estática: não pode ter código PHP (tools/package.mjs confere).
  O hash integrity da folha de estilo é gravado por tools/sign-release.mjs.
-->
<!-- ===== 1. CABEÇALHO DO DOCUMENTO ===== -->
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; object-src 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types default zypay-raw"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#4f0ec6"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./pwa/icon-192.png"><link rel="apple-touch-icon" href="./pwa/icon-180.png"><title>Zypay</title>
<!-- ===== 2. FOLHA DE ESTILO E FILTRO DE DADOS (antes de qualquer outro script) ===== -->
<link rel="stylesheet" href="./assets/css/app.css" integrity="sha256-4q1cK2b580bHuyoBo7OlH6BZwQ+m/Oamc3DI+AgW1xs=">
<script type="module" src="./pwa/filter.js"></script>
</head><body>
<!-- ===== 3. CORPO DA PÁGINA ===== -->
<!-- Cabeçalho: logotipo claro/escuro e botão de tema (vira o menu depois do login) -->
<header><img class="logo lightlogo" src="./assets/img/logo-claro.png" alt="Zypay"><img class="logo darklogo" src="./assets/img/logo-escuro.png" alt="Zypay"><button class="toggle" id="theme" aria-label="Alternar tema">☾ <span>Escuro</span></button></header>
<!-- Área das telas: o JavaScript desenha cada tela dentro de #screen -->
<main><section class="card" id="screen" aria-label="Autenticação"></section></main>
<!-- Rodapé -->
<footer>Zypay</footer>
<!-- Aplicativo: app.js carrega o resto (main.js, pagamentos, rede P2P) -->
<script type="module" src="app.js"></script></body></html>
