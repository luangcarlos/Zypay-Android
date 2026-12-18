# Zypay para Android

[Aplicativo web e bootstrap](https://github.com/luangcarlos/Zypay) · [Versões e APK de teste](https://github.com/luangcarlos/Zypay-Android/releases)

O APK usa uma atividade Kotlin e uma interface React no Android System WebView. O cliente empacotado compartilha o protocolo, as rotinas da carteira Celo, a assinatura da edição e os componentes visuais da versão web. Os arquivos locais são lidos de uma lista fechada com SHA-256. O aplicativo acessa a rede por HTTPS e WebRTC. O servidor padrão é `https://app.zypay.com.br/p2p/bootstrap.php`.

## Uso

O pacote de teste é `br.com.zypay.app.teste`. Use um Android 8 ou mais recente com o WebView atualizado, Web Crypto, Web Locks, IndexedDB e WebRTC. O Android pede confirmação para instalar o APK. A câmera e o NFC dependem do aparelho e das permissões. O sistema pode interromper a execução em segundo plano.

O APK tem armazenamento separado do navegador. Antes de migrar, faça uma cópia cifrada e verifique a importação. Evite abrir simultaneamente a mesma identidade em dois dispositivos. Não desinstale o aplicativo para atualizar. Use o mesmo identificador, a mesma chave de assinatura Android e um código de versão crescente. A edição de teste não foi homologada para valores reais.

## Segurança no aparelho

- **Bloqueio do aplicativo.** Ao abrir e após 30 segundos em segundo plano, a carteira fica escondida até a biometria forte ou o PIN/padrão/senha do Android. Sem bloqueio de tela configurado, o aplicativo avisa e segue sem esse passo. Enquanto bloqueado, a ponte nativa recusa NFC, arquivos, câmera e links externos.
- **Chave no Android Keystore.** `window.ZypayAndroid.deviceKey` oferece `seal(bytes,aad)` e `open(blob,aad)` com AES-256-GCM em chave não exportável do Keystore (StrongBox quando existe), exigindo autenticação do aparelho nos últimos 60 segundos. A chave é perdida se o bloqueio de tela for removido; por isso a cópia cifrada por senha continua sendo a forma de recuperação.
- **Segundo plano.** Com a sessão aberta, um serviço em primeiro plano (notificação fixa "Zypay ativo", com a ação "Encerrar sessão") mantém o processo, a rede P2P, a mediação PIX e os assinantes em memória funcionando fora da tela. Ele usa uma trava de CPU de até 4 horas e para ao sair da conta ou fechar o aplicativo. No Android 13+ o aplicativo pede permissão de notificação; sem ela o serviço roda, mas a notificação fica oculta.
- **WebView.** Exige Android System WebView 120 ou mais recente, recusa preenchimento automático, recria a tela se o renderizador falhar, serve só arquivos do inventário com SHA-256 e libera para a rede apenas sub-requisições HTTPS.
- **Rede.** Só HTTPS e só autoridades certificadoras do sistema (certificados instalados pelo usuário não interceptam o tráfego).
- **Tarefa.** `taskAffinity` vazio impede que outro aplicativo se insira na pilha do Zypay.

## Compilar

Use Node.js 24, pnpm, JDK 17 ou 20, SDK Android 35, Build Tools 35.0.1 e Gradle Wrapper. Defina `JAVA_HOME` e `ANDROID_HOME`. No Windows use `gradlew.bat` no lugar de `./gradlew`.

```sh
pnpm install --frozen-lockfile --ignore-scripts
./gradlew --no-daemon clean assembleDebug
node verify.mjs
```

O Gradle usa a chave de depuração local para a variante de testes e desabilita a depuração do WebView. A variante de produção (`assembleRelease`, pacote `br.com.zypay.app`) usa R8 e só é assinada quando `ZY_KEYSTORE`, `ZY_KEYSTORE_PASSWORD`, `ZY_KEY_ALIAS` e `ZY_KEY_PASSWORD` estão definidas; `node verify.mjs --release` recusa um APK de produção assinado com a chave de depuração. A verificação também confere no manifesto compilado backup desligado, tráfego sem criptografia proibido, ausência de depuração e a lista fechada de permissões. A verificação confere a assinatura Android, compara os arquivos internos ao manifesto e só então copia `Zypay.apk` para a raiz. Preserve a chave fora dos repositórios e use uma chave de distribuição própria para uma versão de produção. Um APK recompilado em outra máquina com uma chave diferente não atualiza o APK de testes já instalado.

## Testes

```sh
./gradlew --no-daemon testDebugUnitTest   # regras da ponte, rotas, bloqueio e envelope do Keystore
pnpm exec playwright install chromium
pnpm test                                 # ponte React ↔ Kotlin no Chromium com o lado nativo simulado
```

O GitHub Actions (`.github/workflows/android.yml`) valida o Gradle Wrapper, roda os testes, compila o APK de testes, executa `verify.mjs` e publica o APK como artefato. Em tags `v*` gera o APK de produção com os segredos `ZY_KEYSTORE_BASE64`, `ZY_KEYSTORE_PASSWORD`, `ZY_KEY_ALIAS` e `ZY_KEY_PASSWORD`.

## F-Droid

O APK de testes também é distribuído por um repositório F-Droid próprio, atualizado pelo CI a cada push na `main` (job `publish`). No aplicativo F-Droid, abra Configurações → Repositórios → **+** e adicione:

```
https://raw.githubusercontent.com/luangcarlos/Zypay-Android/fdroid/repo?fingerprint=BCDE253A41910B64BBACD29FBB7F02E80278A8DCA5447891B18F44F7D01F7C39
```

O índice é assinado com a mesma chave fixa da edição de testes, então o app instalado pelo F-Droid e o baixado do GitHub Releases se atualizam um sobre o outro. A branch `fdroid` é recriada a cada publicação com só a versão mais recente. A configuração (sem segredos) e a descrição da loja ficam em `fdroid/`.

## Atualizações

**Aviso no aplicativo.** Ao abrir e a cada 6 horas de uso, o APK consulta a API pública do GitHub Releases deste repositório. Se houver um `Zypay.apk` com código de versão maior que o instalado, mostra a barra "Nova versão do Zypay disponível" com o botão Atualizar, que abre o download do APK no navegador; o Android instala por cima e mantém os dados. O código de versão vem do rótulo do arquivo no release (`Zypay 1.0.N`), que o CI grava ao publicar com `N = 1000 + número da execução`. Só são aceitos endereços `https://github.com/luangcarlos/Zypay-Android/releases/download/…/Zypay.apk`. A barra não aparece com o aplicativo bloqueado.

Para atualizar em conjunto, mantenha o projeto web na pasta irmã `../app`. Execute `node tools/sync.mjs` naquela pasta. O conteúdo de `web/` é derivado da distribuição assinada. Não edite suas cópias manualmente. Para mudanças nativas adicionais incremente o código de versão com `-PzyVersion=N`. A versão da rede está no SHA-256 de `web/p2p/release.json`.

O teste `node tests/android.mjs` do projeto web utiliza os arquivos compilados do APK em um perfil temporário do Chrome e um PHP local. Ele cobre a aplicação React e a comunicação entre clientes. Valide também em aparelho físico a instalação, o armazenamento seguro, a câmera, a leitura e gravação NFC e a recuperação por arquivo.
