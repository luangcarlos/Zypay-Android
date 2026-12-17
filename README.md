# Zypay para Android

[Aplicativo web e bootstrap](https://github.com/luangcarlos/Zypay) · [Versões e APK de teste](https://github.com/luangcarlos/Zypay-Android/releases)

O APK usa uma atividade Kotlin e uma interface React no Android System WebView. O cliente empacotado compartilha o protocolo, as rotinas da carteira Celo, a assinatura da edição e os componentes visuais da versão web. Os arquivos locais são lidos de uma lista fechada com SHA-256. O aplicativo acessa a rede por HTTPS e WebRTC. O servidor padrão é `https://app.zypay.com.br/p2p/bootstrap.php`.

## Uso

O pacote de teste é `br.com.zypay.app.teste`. Use um Android 8 ou mais recente com o WebView atualizado, Web Crypto, Web Locks, IndexedDB e WebRTC. O Android pede confirmação para instalar o APK. A câmera e o NFC dependem do aparelho e das permissões. O sistema pode interromper a execução em segundo plano.

O APK tem armazenamento separado do navegador. Antes de migrar, faça uma cópia cifrada e verifique a importação. Evite abrir simultaneamente a mesma identidade em dois dispositivos. Não desinstale o aplicativo para atualizar. Use o mesmo identificador, a mesma chave de assinatura Android e um código de versão crescente. A edição de teste não foi homologada para valores reais.

## Compilar

Use Node.js 24, pnpm, JDK 17 ou 20, SDK Android 35, Build Tools 35.0.1 e Gradle Wrapper. Defina `JAVA_HOME` e `ANDROID_HOME`. No Windows use `gradlew.bat` no lugar de `./gradlew`.

```sh
pnpm install --frozen-lockfile --ignore-scripts
./gradlew --no-daemon clean assembleDebug
node verify.mjs
```

O Gradle usa a chave de depuração local para a variante de testes e desabilita a depuração do WebView. A verificação confere a assinatura Android, compara os arquivos internos ao manifesto e só então copia `Zypay.apk` para a raiz. Preserve a chave fora dos repositórios e use uma chave de distribuição própria para uma versão de produção. Um APK recompilado em outra máquina com uma chave diferente não atualiza o APK de testes já instalado.

## Atualizações

Para atualizar em conjunto, mantenha o projeto web na pasta irmã `../app`. Execute `node tools/sync.mjs` naquela pasta. O conteúdo de `web/` é derivado da distribuição assinada. Não edite suas cópias manualmente. Para mudanças nativas adicionais incremente o código de versão com `-PzyVersion=N`. A versão da rede está no SHA-256 de `web/p2p/release.json`.

O teste `node tests/android.mjs` do projeto web utiliza os arquivos compilados do APK em um perfil temporário do Chrome e um PHP local. Ele cobre a aplicação React e a comunicação entre clientes. Valide também em aparelho físico a instalação, o armazenamento seguro, a câmera, a leitura e gravação NFC e a recuperação por arquivo.
