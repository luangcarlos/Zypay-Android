package br.com.zypay.app

import java.util.UUID

// Regras puras, sem dependência do Android, para permitir testes unitários na JVM.
object Policy {
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://$HOST"
    const val START = "$ORIGIN/mobile.html"
    // O pacote JavaScript é gerado para Chrome 100+, mas WebViews antigos têm falhas críticas conhecidas.
    const val MIN_WEBVIEW = 120
    // Tempo em segundo plano antes de exigir nova autenticação do aparelho.
    const val LOCK_GRACE_MS = 30_000L
    const val MAX_MESSAGE = 46_000
    // A trava de CPU expira sozinha; o serviço em primeiro plano continua depois disso.
    const val WAKE_LIMIT_MS = 4 * 60 * 60 * 1000L
    const val MAX_SEALED_INPUT = 8_192
    const val MAX_AAD = 256
    const val SEALED_VERSION: Byte = 1
    private const val REPO = "https://github.com/luangcarlos/Zypay"
    private val RELEASE = Regex("[a-f0-9]{64}")

    fun isRelease(value: String) = RELEASE.matches(value)

    fun isUuid(id: String?): Boolean =
        id != null && id.length == 36 && runCatching { UUID.fromString(id).toString() }.getOrNull() == id

    sealed interface Route {
        data class Asset(val path: String) : Route
        object Network : Route
        object Deny : Route
    }

    // Decide se uma requisição do WebView é servida do APK, liberada para a rede ou bloqueada.
    fun route(scheme: String?, host: String?, authority: String?, encodedPath: String?, query: String?,
              method: String, mainFrame: Boolean, url: String, known: (String) -> Boolean): Route {
        if (scheme != "https") return Route.Deny
        if (host != HOST) return if (mainFrame || method != "GET" && method != "POST" && method != "HEAD" &&
            method != "OPTIONS") Route.Deny else Route.Network
        val path = encodedPath?.removePrefix("/") ?: return Route.Deny
        if (authority != HOST || query != null || method != "GET" || (mainFrame && url != START) ||
            path.isEmpty() || path.contains("..") || path.contains('%') || path.contains('\\') || !known(path))
            return Route.Deny
        return Route.Asset(path)
    }

    fun mime(path: String) = when (path.substringAfterLast('.')) {
        "js", "mjs" -> "application/javascript"
        "json", "webmanifest" -> "application/json"
        "png" -> "image/png"
        "css" -> "text/css"
        "wasm" -> "application/wasm"
        "php", "html" -> "text/html"
        "txt", "md", "LICENSE" -> "text/plain"
        else -> "application/octet-stream"
    }

    fun navigationAllowed(url: String, mainFrame: Boolean) = mainFrame && url == START

    // Somente destinos fixos podem sair do aplicativo.
    fun externalTarget(data: String, release: String): String? {
        if (!isRelease(release)) return null
        val tag = "teste-" + release.take(12)
        return when (data) {
            "$ORIGIN/API.md" -> "$REPO/blob/$tag/API.md"
            "$ORIGIN/downloads/Zypay.zip", "$ORIGIN/downloads/Zypay-bootstrap.zip", "$ORIGIN/downloads/Zypay-api.zip" ->
                "$REPO/releases/download/$tag/" + data.substringAfterLast('/')
            REPO, "$REPO-Android",
            "https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados",
            "https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm" -> data
            else -> null
        }
    }

    // Aviso de versão nova do APK publicada pelo CI no GitHub Releases. O CI grava o código de versão no
    // rótulo do arquivo ("Zypay 1.0.N"), então uma única consulta à API basta para comparar.
    const val UPDATE_API = "https://api.github.com/repos/luangcarlos/Zypay-Android/releases?per_page=20"
    const val UPDATE_EVERY_MS = 6 * 60 * 60 * 1000L
    const val UPDATE_MAX_BYTES = 1_048_576
    private val UPDATE_LABEL = Regex("""Zypay 1\.0\.(\d{1,9})""")
    private val UPDATE_URL =
        Regex("""https://github\.com/luangcarlos/Zypay-Android/releases/download/(teste-[a-f0-9]{12}|v\d{1,4}(\.\d{1,4}){0,3})/Zypay\.apk""")

    fun updateVersion(label: String?): Int? = label?.let { UPDATE_LABEL.matchEntire(it.trim()) }?.groupValues?.get(1)?.toIntOrNull()

    fun updateUrl(url: String?): Boolean = url != null && UPDATE_URL.matches(url)

    data class Release(val draft: Boolean, val name: String?, val label: String?, val url: String?,
                       val digest: String? = null)
    // sha256 vem do campo "digest" que o próprio GitHub calcula para cada arquivo do release. Sem ele,
    // o aplicativo não instala sozinho e volta ao aviso que abre o download no navegador.
    data class Update(val version: Int, val url: String, val sha256: String? = null)

    // Download do APK para a atualização automática: até 5 redirecionamentos, só HTTPS e só os
    // servidores do GitHub que entregam arquivos de release.
    const val UPDATE_APK_MAX = 80L * 1024 * 1024
    const val UPDATE_REDIRECTS = 5
    private val UPDATE_HOSTS = setOf("github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")
    private val SHA256 = Regex("""sha256:([0-9a-f]{64})""")

    fun updateDigest(digest: String?): String? = digest?.let { SHA256.matchEntire(it.trim().lowercase()) }?.groupValues?.get(1)

    fun updateHost(url: String?): Boolean = runCatching {
        val u = java.net.URI(url)
        u.scheme == "https" && u.rawUserInfo == null && (u.port == -1 || u.port == 443) && u.host in UPDATE_HOSTS
    }.getOrDefault(false)

    // Instala sozinho só fora da tela e sem sessão aberta: com a carteira aberta o processo pode estar
    // mediando um PIX, e a instalação encerra o aplicativo. Nesse caso basta um toque em "Instalar agora".
    fun autoInstall(background: Boolean, session: Boolean, silent: Boolean) = background && !session && silent

    // Escolhe o APK publicado de maior código de versão, se for mais novo que o instalado. Rascunhos,
    // arquivos com outro nome, rótulo fora do formato ou endereço fora do repositório são ignorados.
    fun pickUpdate(releases: List<Release>, installed: Long): Update? = releases
        .filter { !it.draft && it.name == "Zypay.apk" && updateUrl(it.url) }
        .mapNotNull { r -> updateVersion(r.label)?.let { Update(it, r.url!!, updateDigest(r.digest)) } }
        .maxByOrNull { it.version }
        ?.takeIf { it.version > installed }

    fun updateDue(lastCheck: Long, now: Long, every: Long = UPDATE_EVERY_MS) =
        lastCheck == 0L || now < lastCheck || now - lastCheck >= every

    fun backupSize(data: String): Long? = data.toLongOrNull()?.takeIf { it in 64L..(65L * 1024 * 1024) }

    fun backupHeader(bytes: ByteArray) =
        bytes.size >= 15 && String(bytes, 0, 15, Charsets.UTF_8) == "ZYPAY-BACKUP-2\n"

    // Comprovante em PDF gerado pela PWA: nome fixo e conteúdo começando por %PDF-, até 1 MB.
    private val pdfPattern = Regex("^comprovante-zypay-[0-9a-f-]{1,36}\\.pdf$")
    fun pdfName(name: String): String? = name.takeIf { pdfPattern.matches(it) }
    fun pdfBytes(bytes: ByteArray) =
        bytes.size in 64..(1024 * 1024) && String(bytes, 0, 5, Charsets.ISO_8859_1) == "%PDF-"

    // Notificação do sistema pedida pela PWA: título até 80 e texto até 240 caracteres, sem
    // caracteres de controle; tag só para agrupar repetições (até 120).
    data class Alert(val title: String, val text: String, val tag: String)
    private fun clean(s: String, max: Int) = s.length <= max && s.none { it.isISOControl() }
    fun alert(title: String, text: String, tag: String): Alert? =
        if (title.isNotBlank() && clean(title, 80) && clean(text, 240) && clean(tag, 120)) Alert(title, text, tag) else null
    // No máximo 10 notificações por minuto, para uma página com defeito não inundar a barra.
    const val ALERTS_PER_MINUTE = 10
    fun alertAllowed(recent: List<Long>, now: Long) = recent.count { now - it in 0 until 60_000 } < ALERTS_PER_MINUTE

    fun nfcPayload(data: String) = data.length in 10..2048 && (data.startsWith("ZYPAY1") || data.startsWith("ZYPAY2"))

    // Ações que iniciam algo (arquivo, NFC, outro aplicativo) exigem a tela desbloqueada. Continuações de uma
    // gravação já autorizada, cancelamentos e o Keystore (que pede a própria autenticação) seguem permitidos.
    private val whileLocked = setOf("capabilities", "cancelNfc", "chunk", "finish", "cancel", "seal", "open", "session", "notify")
    fun needsUnlocked(action: String) = action !in whileLocked

    // "on" quando há sessão aberta na PWA, "off" ao sair. Qualquer outro valor é recusado.
    fun session(data: String): Boolean? = when (data) { "on" -> true; "off" -> false; else -> null }

    fun lockDue(backgroundAt: Long, now: Long, grace: Long = LOCK_GRACE_MS) =
        backgroundAt > 0 && (now < backgroundAt || now - backgroundAt >= grace)

    fun webViewMajor(versionName: String?): Int =
        versionName?.substringBefore('.')?.trim()?.toIntOrNull() ?: 0

    fun webViewSupported(versionName: String?) = webViewMajor(versionName) >= MIN_WEBVIEW

    // Formato do envelope do Keystore: versão (1) || IV (12) || texto cifrado com tag GCM (>=16).
    fun packSealed(iv: ByteArray, ciphertext: ByteArray): ByteArray {
        require(iv.size == 12 && ciphertext.size >= 16)
        return byteArrayOf(SEALED_VERSION) + iv + ciphertext
    }

    fun unpackSealed(blob: ByteArray): Pair<ByteArray, ByteArray>? {
        if (blob.size < 1 + 12 + 16 || blob.size > MAX_SEALED_INPUT + 1 + 12 + 16 || blob[0] != SEALED_VERSION) return null
        return blob.copyOfRange(1, 13) to blob.copyOfRange(13, blob.size)
    }
}

// Máquina de estados do bloqueio do aplicativo, separada das views para ser testável.
class LockMachine(private val grace: Long = Policy.LOCK_GRACE_MS) {
    var locked = false
        private set
    private var pending = true
    private var backgroundAt = 0L

    fun onStart(now: Long, prompting: Boolean) {
        if (!prompting && (locked || Policy.lockDue(backgroundAt, now, grace))) pending = true
    }

    // O próprio prompt de autenticação pode parar a atividade; isso não conta como saída.
    fun onStop(now: Long, prompting: Boolean) {
        if (!prompting) backgroundAt = now
    }

    // Retorna true quando a interface deve ser escondida e a autenticação pedida.
    fun onResume(prompting: Boolean, secure: Boolean): Boolean {
        if (!pending || prompting) return false
        pending = false
        if (!secure) return false
        locked = true
        return true
    }

    fun unlocked() {
        locked = false
        backgroundAt = 0
    }
}
