const repo='https://github.com/luangcarlos/Zypay';

export function about() {
  return `<h2>Sobre o Zypay</h2>
  <div class="account-stack">
  <article class="panel about-content">
    <p class="about-version" data-version="full">Versão em verificação…</p>
    <p>O Zypay é um aplicativo de pagamentos descentralizado, desenvolvido para facilitar a compra, a venda, a transferência e a autocustódia de ativos financeiros, sem a necessidade de depender de uma instituição centralizadora.</p>
    <p>Diferente das plataformas tradicionais, o Zypay foi idealizado para funcionar diretamente no dispositivo do usuário, proporcionando autonomia financeira e permitindo que você tenha controle sobre seu próprio dinheiro, sem depender de instituições financeiras controladas e fiscalizadas por órgãos do governo para guardar seus ativos.</p>
    <p>Seu dinheiro não fica sob a custódia de um banco ou de uma corretora. Você guarda as chaves que dão acesso aos seus ativos, no seu dispositivo, sob o seu controle.</p>
    <h3>Principais características:</h3>
    <ul>
      <li><strong>Autocustódia:</strong> controle exclusivo sobre suas chaves privadas e seus ativos digitais.</li>
      <li><strong>Serviço P2P:</strong> compra, venda e transferência de ativos diretamente entre usuários, sem intermediários.</li>
      <li><strong>PIX:</strong> pagamentos e recebimentos, sem split payment.</li>
      <li><strong>Privacidade:</strong> armazenamento local, sem bancos de dados centralizados.</li>
    </ul>
    <p>O principal diferencial do Zypay é a possibilidade de fazer pagamentos no cotidiano, usando o sistema PIX, por meio de negociações diretas entre os usuários.</p>
    <p>O Zypay não atua como banco, corretora ou custodiante de recursos financeiros. É uma ferramenta tecnológica que conecta pessoas, proporcionando autonomia, liberdade e independência em suas negociações.</p>
    <a class="secondary" href="${repo}" target="_blank" rel="noopener noreferrer">Ver repositório no GitHub</a>
    <a class="secondary" href="${repo}-Android" target="_blank" rel="noopener noreferrer">Zypay para Android no GitHub</a>
    <a class="secondary" href="./downloads/Zypay.zip" download>Baixar Zypay completo</a>
    <a class="secondary" href="./downloads/Zypay-bootstrap.zip" download>Baixar somente o bootstrap</a>
    <a class="secondary" href="./downloads/Zypay-api.zip" download>Baixar somente a API</a>
  </article>
  <details class="panel about-content" id="licencas">
    <summary>Licenças</summary>
    <p>O Zypay usa as bibliotecas de código aberto abaixo. Cada uma segue a licença do seu autor, e a cópia integral do texto acompanha os arquivos do aplicativo.</p>
    <ul>
      <li><strong>hash-wasm</strong> (Argon2 das senhas): licença MIT, © 2020 Dani Biró. <a href="${repo}/blob/main/auth/vendor/hash-wasm.LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
      <li><strong>noble-hashes</strong> (SHA-3 e Keccak da carteira): licença MIT, © 2022 Paul Miller. <a href="${repo}/blob/main/auth/vendor/hashes/LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
      <li><strong>noble-secp256k1</strong> (assinaturas da carteira): licença MIT, © 2019 Paul Miller. <a href="${repo}/blob/main/auth/vendor/secp256k1/LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
      <li><strong>jsQR</strong> (leitura de QR Code): licença Apache 2.0, © Cosmo Wolfe. <a href="${repo}/blob/main/payments/vendor/jsqr/LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
      <li><strong>qrcode-generator</strong> (geração de QR Code): licença MIT, © 2009 Kazuhiko Arase. <a href="${repo}/blob/main/payments/vendor/qrcode-generator/LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
      <li><strong>React e React DOM</strong> (interface do app Android): licença MIT, © Meta Platforms, Inc. e afiliadas. <a href="https://github.com/facebook/react/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Ver licença</a></li>
    </ul>
    <p>QR Code é marca registrada da DENSO WAVE INCORPORATED.</p>
  </details>
  <details class="panel about-content" id="termos">
    <summary>Termos de uso</summary>
    <p>Versão de 16 de dezembro de 2026. O Zypay é uma ferramenta para negociações diretas entre participantes de uma rede descentralizada (P2P). Ao negociar, você assume os riscos da escolha da contraparte e das condições que aceitar. O Zypay não é parte da negociação e, nos limites da legislação aplicável, não responde pelo descumprimento de acordos entre participantes.</p>
    <h3>Quem pode usar</h3>
    <p>Use o aplicativo somente se tiver capacidade legal para realizar as operações e autorização para movimentar os ativos e contas envolvidos. Verifique a legislação e as obrigações fiscais aplicáveis. É proibido usar o serviço para fraude, lavagem de dinheiro, uso de dados de terceiros sem autorização, manipulação de preços, denúncias falsas ou interferência na rede.</p>
    <h3>Carteira e acesso</h3>
    <p>O aplicativo cria uma carteira no seu dispositivo. Proteja suas senhas, chaves, celular e cópias de segurança. Quem controla a chave privada pode transferir os ativos. Limpar o navegador ou perder o aparelho sem uma cópia válida pode causar perda definitiva. A recuperação por SMS exige configuração prévia e os dados locais da conta.</p>
    <h3>Custos e confirmação</h3>
    <p>O saldo em reais é uma estimativa baseada em ofertas do mercado ou em fontes externas. A liquidação em USDC ocorre na rede Celo. O preço pode variar, o ativo pode perder valor e uma oferta pode ficar indisponível. Antes de confirmar, confira o destinatário, a rede, o valor líquido, o gás, a comissão de 0,5% quando aplicável e eventuais tarifas do provedor.</p>
    <p>PIX e USDC são liquidados separadamente. A contraparte pode falhar mesmo depois de uma primeira parcela bem-sucedida. Verifique o crédito na instituição de pagamento e o estado da transação na rede. Em caso de dúvida, consulte o histórico antes de repetir o envio. Uma transferência confirmada na blockchain pode ser irreversível. Não há garantia de liquidez ou reembolso.</p>
    <h3>Disponibilidade e integrações</h3>
    <p>O dispositivo, a rede, a versão do aplicativo, e os servidores e os provedores externos de bootstrap são descentralizados e podem afetar a disponibilidade. O sistema operacional pode suspender o uso do aplicativo em segundo plano. Bloquear a tela não cancela operações já autorizadas. Revogue integrações e credenciais de API quando deixar de usá-las.</p>
    <h3>Disputas e alterações</h3>
    <p>Se suspeitar de fraude, contate sua instituição imediatamente e preserve os comprovantes. Publique apenas informações verdadeiras e necessárias. Uma denúncia registra uma alegação, sem determinar culpa. Consulte a data destes termos após atualizações. Permanecem resguardados os direitos previstos na legislação aplicável.</p>
  </details>
  <details class="panel about-content" id="privacidade">
    <summary>Política de privacidade</summary>
    <p>Versão de 16 de dezembro de 2026. O Zypay é uma ferramenta para negociar diretamente com outros participantes em uma rede descentralizada (P2P). Você decide quais dados compartilhar na negociação e assume os riscos de divulgá-los à contraparte. O Zypay não controla as cópias mantidas por outros participantes.</p>
    <h3>No dispositivo</h3>
    <p>O navegador guarda no IndexedDB o nome de usuário, verificadores de senha, endereço público, chave privada cifrada, configurações, integrações, identidade P2P, endereços conhecidos, histórico e registros de segurança. Esses dados permitem autenticar, assinar, consultar e acompanhar operações. O aplicativo instalado também guarda arquivos de interface para abertura sem internet. O arquivo de backup é cifrado e fica onde você decidir salvá-lo.</p>
    <h3>Na rede e nos serviços externos</h3>
    <p>Para encontrar participantes e transmitir mensagens, a rede usa identificadores, chaves públicas, endereços de bootstrap e dados de conexão. A hospedagem, servidores de conexão e pares WebRTC podem observar seu IP e horários de acesso. A criptografia das mensagens não oculta todos esses dados. Ofertas, reputação e provas compartilhadas podem ser replicadas por outros nós.</p>
    <p>Endereços, valores e transações confirmadas na rede Celo são públicos e podem ser permanentes. Servidores de consulta recebem os dados necessários para verificar saldos e transferências. Serviços de cotação podem receber seu IP e a moeda consultada. Em negociações PIX, as partes e as instituições podem conhecer seus dados de pagamento.</p>
    <p>Se integrar o Asaas, o servidor escolhido como confiável recebe a chave de API para executar consultas e ordens. Seu operador tem acesso a essa credencial. Escolha um servidor sob seu controle ou de sua confiança. A Woovi recebe as requisições da integração. Se habilitar SMS, o TextBee, o dispositivo de envio e a operadora processam o número e a mensagem com o código. Os serviços podem tratar dados fora do Brasil.</p>
    <p>Antes de publicar uma denúncia, considere que identificadores dos envolvidos, carteira, valor e descrição podem aparecer na página pública e ser copiados. Nunca inclua documentos, senhas, chaves, telefone ou comprovantes com dados pessoais na descrição.</p>
    <h3>Prazos e controle</h3>
    <p>Dados locais permanecem até sua exclusão, substituição ou limpeza pelo navegador. O bootstrap utiliza arquivos para presença, filas e prevenção de abuso. Mensagens da API expiram em até dois minutos e identificadores de repetição podem permanecer por sete dias, com limpeza durante o uso. Registros de hospedagem e dos provedores seguem os prazos de cada operador. A remoção local não apaga cópias de terceiros, backups ou a blockchain.</p>
    <p>Você pode consultar e corrigir seu cadastro, exportar um backup, revogar acessos e limpar os dados locais após proteger a carteira. Não publique dados pessoais no GitHub. Consulte a <a href="https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm" target="_blank" rel="noopener noreferrer">LGPD</a> e os <a href="https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados" target="_blank" rel="noopener noreferrer">canais da ANPD</a>.</p>
  </details></div>`;
}
